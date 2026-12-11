//! 灵动岛与窗口命令：`island_state` / `island_layout` / `island_set_pinned` /
//! `island_set_mode` / `island_show_panel` / `island_hide` / `note_open` / `note_close` / `settings_open`。

use tauri::{Manager, State};

use crate::config::{keys, Defaults};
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
#[tauri::command]
pub fn island_layout(
    app_state: State<'_, AppState>,
    state: Option<String>,
    anchor: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    offset: Option<f64>,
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

    let saved_anchor = settings_repo::get_or(&inner.db, keys::ISLAND_ANCHOR, Defaults::ISLAND_ANCHOR)?;
    let anchor_text = anchor.unwrap_or(saved_anchor);
    let anchor_value = Anchor::parse(&anchor_text)
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail(format!("未知锚点：{anchor_text}")))?;

    let saved_offset =
        settings_repo::get_i64_or(&inner.db, keys::ISLAND_OFFSET, Defaults::ISLAND_OFFSET)?;
    let offset_dip = offset.unwrap_or(saved_offset as f64);

    if let Ok(mut slot) = inner.island.lock() {
        slot.state = island_state;
        slot.anchor = anchor_value;
    }

    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    let custom = match (width, height) {
        (Some(w), Some(h)) => Some(Size { width: w, height: h }),
        _ => None,
    };
    windows::apply_layout(&app, island_state.as_str(), anchor_value.as_str(), custom, Some(offset_dip))?;
    emit_island_view(inner);
    Ok(())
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
    let app = inner
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    windows::show_panel(&app)?;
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
}
