//! 托盘：7 个入口（6 项可用 + 「打开历史」禁用占位），退出必须停调度、无残留。

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppResult;
use crate::ipc::events;
use crate::platform::{notify, windows};
use crate::runtime::notify_service;
use crate::state::AppState;

/// 托盘图标 id。
const TRAY_ID: &str = "wepulse-tray";

/// 菜单项 id。
pub mod ids {
    pub const OPEN_TODOS: &str = "tray.open_todos";
    pub const READ_NOW: &str = "tray.read_now";
    pub const SETTINGS: &str = "tray.settings";
    pub const TOGGLE_PAUSE: &str = "tray.toggle_pause";
    pub const COPY_DIAG: &str = "tray.copy_diag";
    pub const OPEN_HISTORY: &str = "tray.open_history";
    pub const QUIT: &str = "tray.quit";
}

/// 创建托盘（在 `setup` 中调用一次）。
pub fn setup(app: &AppHandle) -> AppResult<()> {
    let open_todos = MenuItem::with_id(app, ids::OPEN_TODOS, "打开待办", true, None::<&str>)?;
    let read_now = MenuItem::with_id(app, ids::READ_NOW, "立即读取", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, ids::SETTINGS, "连接与设置", true, None::<&str>)?;
    let toggle_pause = MenuItem::with_id(app, ids::TOGGLE_PAUSE, "暂停或恢复提醒", true, None::<&str>)?;
    let copy_diag = MenuItem::with_id(app, ids::COPY_DIAG, "复制诊断信息", true, None::<&str>)?;
    // 「打开历史」首轮不做（S19[N]），保留禁用入口让用户知道未来会有
    let open_history = MenuItem::with_id(app, ids::OPEN_HISTORY, "打开历史（暂不可用）", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, ids::QUIT, "退出", true, None::<&str>)?;

    let separator_one = PredefinedMenuItem::separator(app)?;
    let separator_two = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_todos,
            &read_now,
            &settings,
            &toggle_pause,
            &copy_diag,
            &separator_one,
            &open_history,
            &separator_two,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("WePulse · 桌面待办")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                crate::ipc::show_panel_from_settings(app);
                let _ = app.emit(events::TRAY_OPEN_TODOS, serde_json::json!({}));
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    tracing::info!("托盘已创建（6 项可用 + 1 项禁用占位）");
    Ok(())
}

/// 菜单点击分发。
fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        ids::OPEN_TODOS => {
            crate::ipc::show_panel_from_settings(app);
            let _ = app.emit(events::TRAY_OPEN_TODOS, serde_json::json!({}));
        }
        ids::READ_NOW => trigger_read(app),
        ids::SETTINGS => {
            let _ = windows::open_settings(app, None);
        }
        ids::TOGGLE_PAUSE => toggle_pause(app),
        ids::COPY_DIAG => copy_diagnostics(app),
        ids::OPEN_HISTORY => {
            tracing::info!("「打开历史」首轮未开放");
        }
        ids::QUIT => quit(app),
        other => {
            tracing::debug!(id = other, "未处理的托盘项");
        }
    }
}

/// 立即读取：后台线程执行，不阻塞托盘响应。
fn trigger_read(app: &AppHandle) {
    match crate::ipc::cmd_read::spawn_read(app.clone(), "manual", Vec::new(), None, None) {
        Ok(run_id) => tracing::info!(%run_id, "托盘已触发读取"),
        Err(error) => tracing::warn!(code = ?error.code, "托盘触发读取失败"),
    }
}

/// 暂停 / 恢复提醒。
fn toggle_pause(app: &AppHandle) {
    let state = app.state::<AppState>();
    let current = crate::store::settings_repo::get(&state.db, crate::config::keys::NOTIFY_PAUSED_UNTIL)
        .ok()
        .flatten();
    if notify_service::is_paused(current.as_deref()) {
        let _ = crate::store::settings_repo::set(&state.db, crate::config::keys::NOTIFY_PAUSED_UNTIL, "");
        tracing::info!("提醒已恢复");
    } else {
        let until = notify_service::pause_until(Some(60));
        let _ = crate::store::settings_repo::set(&state.db, crate::config::keys::NOTIFY_PAUSED_UNTIL, &until);
        tracing::info!("提醒已暂停 60 分钟");
    }
}

/// 复制诊断信息（不含群名、原文、密钥）。
fn copy_diagnostics(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(text) = crate::ipc::cmd_diag::build_diag_text(state.inner()) {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        if let Err(error) = app.clipboard().write_text(text) {
            tracing::warn!(%error, "写剪贴板失败");
        } else {
            let _ = notify::toast(app, "WePulse", "诊断信息已复制");
        }
    }
}

/// 显式退出：停调度 → 取消读取 → 退出（无残留）。
fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    tracing::info!("托盘退出：停止调度与读取");
    state.sched.stop();
    state.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
    app.exit(0);
}
