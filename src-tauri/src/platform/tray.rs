//! 托盘：7 个入口（6 项可用 + 「打开历史」禁用占位），退出必须停调度、无残留。

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::error::AppResult;
use crate::platform::{notify, windows};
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
    pub const LIBRARY: &str = "tray.library";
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
    let library = MenuItem::with_id(app, ids::LIBRARY, "微信与待办", true, None::<&str>)?;
    let open_history = MenuItem::with_id(app, ids::OPEN_HISTORY, "查看原话与补建", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, ids::QUIT, "退出", true, None::<&str>)?;

    let separator_one = PredefinedMenuItem::separator(app)?;
    let separator_two = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_todos,
            &library,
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
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    tracing::info!("托盘已创建");
    Ok(())
}

/// 菜单点击分发。
fn handle_menu(app: &AppHandle, id: &str) {
    if id != ids::QUIT && app.try_state::<AppState>().is_some_and(|s| crate::ipc::cmd_lock::is_locked(&s)) {
        crate::ipc::cmd_lock::show_unlock(app);
        return;
    }
    match id {
        ids::OPEN_TODOS => {
            crate::ipc::show_panel_from_settings(app);
        }
        ids::READ_NOW => trigger_read(app),
        ids::SETTINGS => {
            let _ = windows::open_settings(app, None);
        }
        ids::TOGGLE_PAUSE => toggle_pause(app),
        ids::COPY_DIAG => copy_diagnostics(app),
        ids::LIBRARY => {
            let handle=app.clone();
            std::thread::spawn(move || {
                if let Err(err)=crate::ipc::cmd_library::open(&handle) {
                    tracing::warn!(code=?err.code,"主窗口打开失败");
                }
            });
        }
        ids::OPEN_HISTORY => {
            let _ = windows::open_settings(app, Some("history"));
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
    let paused = state.notify.lock().map(|s| s.until_iso().is_some()).unwrap_or(false);
    if paused {
        let _ = crate::ipc::cmd_notify::notify_resume(state);
    } else {
        let _ = crate::ipc::cmd_notify::notify_pause(state, Some(60));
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
