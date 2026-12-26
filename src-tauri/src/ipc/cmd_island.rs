//! 灵动岛与窗口命令：`island_state` / `island_layout` / `island_set_pinned` /
//! `island_set_mode` / `island_show_panel` / `island_hide` / `note_open` / `note_close` / `settings_open`。

use tauri::{Manager, State};
use std::sync::atomic::Ordering;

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
) -> Result<serde_json::Value, AppError> {
    // 前端每次事件后都会回查这份快照，用 debug 级记录执行线程（默认不打印）
    tracing::debug!(
        thread = std::thread::current().name().unwrap_or("unnamed"),
        "island_state 被调用"
    );
    let mut view = serde_json::to_value(state.inner().island_view())?;
    view["detached"] = windows::DETACHED.load(Ordering::SeqCst).into();
    view["panelVisible"] = state.inner().app()
        .and_then(|app| app.get_webview_window(windows::PANEL_LABEL))
        .is_some_and(|w| w.is_visible().unwrap_or(false)).into();
    Ok(view)
}

/// 拖动期间传入最初的抓取点，松手时按系统光标位置计算最终锚点。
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
    resize_edge: Option<String>,
    motion_off: Option<bool>,
    detached: Option<bool>,
    dock: Option<bool>,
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

    let requested_size = width.zip(height).map(|(width, height)| Size { width, height });
    // 清单拖动不参与贴边判定，也不在每帧读写偏好或触发业务刷新。
    if island_state == IslandState::Panel {
        if let (Some(x), Some(y), Some(app)) = (drag_x, drag_y, inner.app()) {
            if !x.is_finite() || !y.is_finite() || x.abs() > 32768. || y.abs() > 32768. {
                return Err(AppError::new(ErrCode::InvalidArg).detail("无效的抓取位置"));
            }
            return windows::edit_list_bounds(&app, (x, y), resize_edge.as_deref(), requested_size, commit.unwrap_or(false));
        }
        let app = inner.app().ok_or_else(|| AppError::new(ErrCode::Unknown))?;
        return windows::apply_panel_layout(&app, true);
    }
    let token = inner.bump_island_seq();
    // 拖动帧无需查询数据库，松手后才解析与保存锚点。
    if commit != Some(true) && dock != Some(true) {
        if let Some(grab) = drag_x.zip(drag_y).filter(|(x, y)| x.is_finite() && y.is_finite()) {
            let app = inner.app().ok_or_else(|| AppError::new(ErrCode::Unknown))?;
            windows::drag(&app, Some(grab), false)?;
            return Ok(());
        }
    }
    let (saved_anchor, saved_offset, reduce_motion) = settings_repo::island_layout(&inner.db)?;
    let anchor_text = anchor.unwrap_or(saved_anchor);
    let mut anchor_value = Anchor::parse(&anchor_text)
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail(format!("未知锚点：{anchor_text}")))?;
    let mut offset_dip = offset.unwrap_or(saved_offset);

    let drag_point = drag_x.zip(drag_y).filter(|(x, y)| x.is_finite() && y.is_finite());
    let docking = dock.unwrap_or(false);
    if docking || drag_point.is_some() {
        let app = inner.app().ok_or_else(|| AppError::new(ErrCode::Unknown))?;
        let grab = if docking { None } else { drag_point };
        let Some((edge, distance)) = windows::drag(&app, grab, commit.unwrap_or(false))? else {
            return Ok(());
        };
        anchor_value = edge;
        offset_dip = distance;
    } else if let Some(floating) = detached {
        windows::DETACHED.store(floating, Ordering::SeqCst);
    }

    if let Ok(mut slot) = inner.island.lock() {
        if inner.island_seq.load(std::sync::atomic::Ordering::SeqCst) != token { return Ok(()); }
        slot.state = island_state;
        slot.anchor = anchor_value;
    }

    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    // 只在松手时保存落点，下一次操作打断吸附动画时仍能取到新位置。
    if docking || (drag_point.is_some() && commit.unwrap_or(false)) {
        persist_island_placement(inner, anchor_value, offset_dip)?;
    }
    // 桌面合成同步在工作线程上执行，避免阻塞窗口主线程。
    {
        let app = app.clone();
        let seq = &inner.island_seq;
        crate::util::run_blocking(|| {
            windows::apply_layout_watched(
                &app,
                island_state.as_str(),
                anchor_value.as_str(),
                requested_size,
                Some(offset_dip),
                reduce_motion || motion_off.unwrap_or(false),
                Some(seq),
                token,
            )
        })?;
    }
    emit_island_view(inner);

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
        crate::ipc::apply_saved_layout_instant(inner);
    }
    emit_island_view(inner);
    Ok(())
}

/// 展开面板（托盘 / 通知点击）。
#[tauri::command]
pub fn island_show_panel(
    state: State<'_, AppState>,
    bucket: Option<String>,
    view: Option<String>,
    todo_id: Option<String>,
) -> Result<(), AppError> {
    let inner = state.inner();
    let app = inner.app().ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    let view = view.as_deref().unwrap_or("todos");
    if !matches!(view, "todos" | "articles") {
        return Err(AppError::new(ErrCode::InvalidArg).detail("未知清单视图"));
    }
    if let Some(id) = &todo_id {
        crate::store::todo_repo::require_for(&inner.db, &inner.account(), id)?;
    }
    if let Some(raw) = bucket.as_deref().filter(|value| !value.is_empty()) {
        let target = crate::domain::model::Bucket::from_str(raw)
            .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("未知的分组"))?;
        crate::ipc::emit_or_log(&app, crate::ipc::events::SELECT_BUCKET, serde_json::json!({ "bucket": target.as_str() }));
    }
    windows::apply_panel_layout(&app, true)?;
    crate::ipc::emit_or_log(&app, "wp://select-view", serde_json::json!({ "view": view, "todoId": todo_id }));
    Ok(())
}

/// 仅隐藏清单，灵动岛继续接收提醒。
#[tauri::command]
pub fn island_hide(state: State<'_, AppState>) -> Result<(), AppError> {
    let app = state.inner().app().ok_or_else(|| AppError::new(ErrCode::Unknown))?;
    windows::PANEL_OPEN.store(false, Ordering::SeqCst);
    if let Some(panel) = app.get_webview_window(windows::PANEL_LABEL) {
        panel.hide()?;
    }
    Ok(())
}

/// 在后台创建 WebView，避免 Windows 主线程同步创建导致死锁。
#[tauri::command(async)]
pub fn note_open(state: State<'_, AppState>, todo_id: String) -> Result<(), AppError> {
    let inner = state.inner();
    let todo = todo_repo::require_for(&inner.db, &inner.account(), &todo_id)?;
    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    windows::open_note(&app, &todo.id)?;
    Ok(())
}

/// 关闭 Pin 便签。
#[tauri::command]
pub fn note_close(state: State<'_, AppState>, todo_id: String) -> Result<(), AppError> {
    let app = state
        .inner()
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    todo_repo::require_for(&state.db, &state.account(), &todo_id)?;
    todo_repo::apply_patch(&state.db, &todo_id, todo_repo::Patch { pinned_note: Some(false), ..Default::default() })?;
    crate::ipc::emit_todos_changed(&state, "unpin");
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
