//! 灵动岛与窗口命令：`island_state` / `island_layout` / `island_set_pinned` /
//! `island_set_mode` / `island_show_panel` / `island_hide` / `note_open` / `note_close` / `settings_open`。

use tauri::{Manager, State};

use crate::config::keys;
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::IslandLayoutArgs;
use crate::ipc::emit_island_view;
use crate::platform::windows::{self, Anchor, IslandState, Size};
use crate::state::AppState;
use crate::store::{settings_repo, todo_repo};

/// 当前岛视图（前端首屏与事件刷新共用同一结构）。
#[tauri::command]
pub fn island_state(
    state: State<'_, AppState>,
) -> Result<crate::domain::model::IslandView, AppError> {
    // 前端每次事件后都会回查这份快照，用 debug 级记录执行线程（默认不打印）
    tracing::debug!(
        thread = std::thread::current().name().unwrap_or("unnamed"),
        "island_state 被调用"
    );
    Ok(state.inner().island_view())
}

/// 切换岛的四态尺寸与位置。
///
/// 注意：受管状态参数命名为 `app_state`，避免与前端入参 `state`（岛的四态名）重名。
///
/// 拖动相关（全部**可选**，老前端不传也照旧工作）：
/// - `drag_x` / `drag_y`：指针在岛窗口内的 CSS 坐标。宿主换算成屏幕物理坐标后，
///   用「最近边 + 死区」决定锚点与偏移 —— 前端拿不到屏幕尺寸，
///   按窗口尺寸算最近边就是「稍微一动就从上面吸到下面」的根因；
/// - `commit`：一次拖动结束时置 true，把权威锚点/偏移落库（不要再用 `cfg_patch` 写）。
///
/// 位置变化走分帧平滑（见 `windows::slide_window`），`display.reduceMotion` 时直接落位。
#[tauri::command(async)]
pub fn island_layout(
    app_state: State<'_, AppState>,
    state: Option<String>,
    anchor: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    offset: Option<f64>,
    drag_x: Option<f64>,
    drag_y: Option<f64>,
    commit: Option<bool>,
) -> Result<(), AppError> {
    let inner = app_state.inner();
    let target = state.unwrap_or_else(|| {
        inner
            .island
            .lock()
            .map(|slot| slot.state.as_str().to_string())
            .unwrap_or_else(|_| "strip".to_string())
    });
    let island_state = IslandState::parse(&target)
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail(format!("未知岛状态：{target}")))?;

    let (saved_anchor, saved_offset, reduce_motion) = settings_repo::island_layout(&inner.db)?;
    let anchor_text = anchor.unwrap_or(saved_anchor);
    let mut anchor_value = Anchor::parse(&anchor_text)
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail(format!("未知锚点：{anchor_text}")))?;
    let mut offset_dip = offset.unwrap_or(saved_offset);

    // 拖动落点权威解析：屏幕绝对坐标 + 死区（纯函数已在 windows.rs 单测）
    let drag_point = match (drag_x, drag_y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => Some((x, y)),
        _ => None,
    };
    if let (Some((client_x, client_y)), Some(app)) = (drag_point, inner.app()) {
        if let Some((decided, decided_offset)) =
            windows::resolve_drag_layout(&app, anchor_value, client_x, client_y)
        {
            anchor_value = decided;
            offset_dip = decided_offset;
        }
    }

    // 防抖：锚点切换太频繁（拖在边界上反复翻转）就继续用当前锚点
    let cached_anchor = inner
        .island
        .lock()
        .map(|slot| slot.anchor)
        .unwrap_or(anchor_value);
    if anchor_value != cached_anchor {
        let since_last = inner
            .island
            .lock()
            .ok()
            .and_then(|slot| slot.last_anchor_switch)
            .map(|at| at.elapsed());
        let min_interval = std::time::Duration::from_millis(windows::ANCHOR_SWITCH_MIN_INTERVAL_MS);
        if windows::should_switch_anchor(cached_anchor, anchor_value, since_last, min_interval) {
            if let Ok(mut slot) = inner.island.lock() {
                slot.anchor = anchor_value;
                slot.last_anchor_switch = Some(std::time::Instant::now());
            }
        } else {
            anchor_value = cached_anchor;
        }
    }

    if let Ok(mut slot) = inner.island.lock() {
        slot.state = island_state;
    }

    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    let custom = match (width, height) {
        (Some(w), Some(h)) => Some(Size { width: w, height: h }),
        _ => None,
    };
    let token = inner.bump_island_seq();
    // 平滑移动会 sleep 到 120ms：放独立线程，绝不占 async worker / 主线程
    {
        let app = app.clone();
        let seq = &inner.island_seq;
        crate::util::run_blocking(|| {
            windows::apply_layout_watched(
                &app,
                island_state.as_str(),
                anchor_value.as_str(),
                custom,
                Some(offset_dip),
                reduce_motion,
                Some(seq),
                token,
            )
        })?;
    }
    emit_island_view(inner);

    // 拖动结束：把宿主判定的锚点/偏移落库（下次启动直接落在这里）
    if drag_point.is_some() && commit.unwrap_or(false) {
        persist_island_placement(inner, anchor_value, offset_dip)?;
    }
    Ok(())
}

/// 记住岛贴在哪（只在与已存值不同的时候写库，避免拖动过程刷库）。
pub fn persist_island_placement(
    state: &AppState,
    anchor: Anchor,
    offset_dip: f64,
) -> AppResult<()> {
    let offset = offset_dip.round().clamp(-windows::MAX_OFFSET_DIP, windows::MAX_OFFSET_DIP) as i64;
    let (saved_anchor, saved_offset, _) = settings_repo::island_layout(&state.db)?;
    if saved_anchor == anchor.as_str() && saved_offset.round() as i64 == offset {
        return Ok(());
    }
    settings_repo::set_many(
        &state.db,
        &[
            (keys::ISLAND_ANCHOR, anchor.as_str().to_string()),
            (keys::ISLAND_OFFSET, offset.to_string()),
        ],
    )
}

/// 固定展开（用户希望岛一直显示）。
#[tauri::command]
pub fn island_set_pinned(state: State<'_, AppState>, pinned: bool) -> Result<(), AppError> {
    let inner = state.inner();
    settings_repo::set_bool(&inner.db, keys::ISLAND_PINNED, pinned)?;
    if let Ok(mut slot) = inner.island.lock() {
        slot.pinned = pinned;
    }
    if let Some(app) = inner.app() {
        if let Some(window) = app.get_webview_window(windows::ISLAND_LABEL) {
            let _ = window.set_always_on_top(true);
        }
    }
    crate::ipc::apply_saved_layout(inner);
    emit_island_view(inner);
    Ok(())
}

/// 显示模式：岛 / 仅托盘。
#[tauri::command]
pub fn island_set_mode(state: State<'_, AppState>, mode: String) -> Result<(), AppError> {
    let inner = state.inner();
    if !matches!(mode.as_str(), "island" | "trayOnly") {
        return Err(AppError::new(ErrCode::InvalidArg).detail("显示模式只能是 island 或 trayOnly"));
    }
    settings_repo::set(&inner.db, keys::DISPLAY_MODE, &mode)?;
    if let Ok(mut slot) = inner.island.lock() {
        slot.tray_only = mode == "trayOnly";
    }
    let Some(app) = inner.app() else {
        return Ok(());
    };
    if mode == "trayOnly" {
        windows::hide_island(&app)?;
    } else {
        crate::ipc::apply_saved_layout(inner);
    }
    emit_island_view(inner);
    Ok(())
}

/// 展开面板（托盘 / 通知点击）。
#[tauri::command]
pub fn island_show_panel(state: State<'_, AppState>) -> Result<(), AppError> {
    let inner = state.inner();
    if let Ok(mut slot) = inner.island.lock() {
        slot.state = IslandState::Panel;
    }
    if inner.app().is_none() {
        return Err(AppError::new(ErrCode::Unknown).detail("应用尚未就绪"));
    }
    // 贴回用户设置的位置（旧实现写死 top，用户贴在下边时展开会瞬移到顶部）
    crate::ipc::apply_layout_for(inner, IslandState::Panel, true);
    emit_island_view(inner);
    Ok(())
}

/// 隐藏岛。
#[tauri::command]
pub fn island_hide(state: State<'_, AppState>) -> Result<(), AppError> {
    let inner = state.inner();
    if let Ok(mut slot) = inner.island.lock() {
        slot.state = IslandState::Strip;
    }
    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    windows::hide_island(&app)?;
    emit_island_view(inner);
    Ok(())
}

/// 打开 Pin 便签。
#[tauri::command]
pub fn note_open(state: State<'_, AppState>, todo_id: String) -> Result<(), AppError> {
    let inner = state.inner();
    let todo = todo_repo::require(&inner.db, &todo_id)?;
    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    windows::open_note(&app, &todo.id, &todo.title)?;
    Ok(())
}

/// 关闭 Pin 便签。
#[tauri::command]
pub fn note_close(state: State<'_, AppState>, todo_id: String) -> Result<(), AppError> {
    let app = state
        .inner()
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    windows::close_note(&app, &todo_id)?;
    Ok(())
}

/// 打开设置窗口（`section` 决定初始页签）。
#[tauri::command]
pub fn settings_open(state: State<'_, AppState>, section: Option<String>) -> Result<(), AppError> {
    let app = state
        .inner()
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    windows::open_settings(&app, section.as_deref())?;
    Ok(())
}

/// 校验 `IslandLayoutArgs`（保留结构体通道，便于未来批量布局）。
pub fn validate_args(args: &IslandLayoutArgs) -> AppResult<()> {
    if IslandState::parse(&args.state).is_none() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("未知岛状态"));
    }
    if let Some(anchor) = args.anchor.as_deref() {
        if Anchor::parse(anchor).is_none() {
            return Err(AppError::new(ErrCode::InvalidArg).detail("未知锚点"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-island-test"))
    }

    #[test]
    fn 岛状态与锚点白名单() {
        assert!(IslandState::parse("panel").is_some());
        assert!(IslandState::parse("fullscreen").is_none());
        assert_eq!(IslandState::parse("toast").map(|value| value.as_str()), Some("toast"));
        assert!(Anchor::parse("bottom").is_some());
        assert!(Anchor::parse("center").is_none());
    }

    #[test]
    fn 布局入参校验() {
        let ok = IslandLayoutArgs {
            state: "capsule".to_string(),
            anchor: Some("top".to_string()),
            width: None,
            height: None,
            offset: None,
        };
        assert!(validate_args(&ok).is_ok());
        let bad = IslandLayoutArgs {
            state: "unknown".to_string(),
            anchor: None,
            width: None,
            height: None,
            offset: None,
        };
        assert_eq!(validate_args(&bad).expect_err("应拒绝").code, ErrCode::InvalidArg);
    }

    #[test]
    fn 拖动结束只在与已存值不同时落库并夹紧偏移() {
        let state = state();
        persist_island_placement(&state, Anchor::Bottom, 42.0).expect("首次写入");
        let (anchor, offset, _) = settings_repo::island_layout(&state.db).expect("读回");
        assert_eq!(anchor, "bottom");
        assert_eq!(offset.round() as i64, 42);

        // 沿边偏移可以是负数（屏幕中线左侧）
        persist_island_placement(&state, Anchor::Bottom, -760.0).expect("负数写入");
        let (anchor, offset, _) = settings_repo::island_layout(&state.db).expect("读回");
        assert_eq!(anchor, "bottom");
        assert_eq!(offset.round() as i64, -760);

        // 超出契约范围（±MAX_OFFSET_DIP）时夹紧，避免下次 `cfg_patch` 判非法
        persist_island_placement(&state, Anchor::Right, windows::MAX_OFFSET_DIP + 4000.0)
            .expect("夹紧写入");
        let (anchor, offset, _) = settings_repo::island_layout(&state.db).expect("读回");
        assert_eq!(anchor, "right");
        assert_eq!(offset.round() as i64, windows::MAX_OFFSET_DIP as i64);

        // 同值重复写入不应报错（拖动过程会反复调用）
        persist_island_placement(&state, Anchor::Right, windows::MAX_OFFSET_DIP).expect("同值");
    }
}
