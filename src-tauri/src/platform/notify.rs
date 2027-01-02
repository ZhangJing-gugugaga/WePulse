//! 直接检查 Windows 的通知策略与提交结果。系统接受请求后仍可能被免打扰隐藏。
use crate::error::{AppError, AppResult, ErrCode};
use tauri::{AppHandle, Manager};
use tauri_winrt_notification::Toast;
use windows::{
    core::HSTRING,
    UI::Notifications::{NotificationSetting, ToastNotificationManager},
};

pub fn allowed(app: &AppHandle) -> Option<bool> {
    let id = HSTRING::from(&app.config().identifier);
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&id).ok()?;
    Some(notifier.Setting().ok()? == NotificationSetting::Enabled)
}

pub fn toast(app: &AppHandle, title: &str, body: &str) -> AppResult<()> {
    show(app, title, body, None)
}

#[derive(Clone)]
pub(crate) enum Target {
    Todo(String),
    Message(i64),
}

pub(crate) fn actionable(
    app: &AppHandle,
    title: &str,
    body: &str,
    account: &str,
    target: Target,
) -> AppResult<()> {
    show(app, title, body, Some((account.to_owned(), target)))
}

fn show(
    app: &AppHandle,
    title: &str,
    body: &str,
    action: Option<(String, Target)>,
) -> AppResult<()> {
    if allowed(app) == Some(false) {
        return Err(AppError::new(ErrCode::Unknown).detail("系统通知已停用"));
    }
    let mut toast = Toast::new(&app.config().identifier)
        .title(title)
        .text1(body);
    if let Some((account, target)) = action {
        // 目标只留在本进程的回调里，不将账号、原话或内部编号写进系统启动参数。
        let handle = app.clone();
        toast = toast.on_activated(move |_| {
            let (app, account, target) = (handle.clone(), account.clone(), target.clone());
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = activate(&app, &account, target) {
                    tracing::warn!(code = ?error.code, "无法打开通知对应的内容");
                }
            });
            Ok(())
        });
    }
    toast
        .show()
        .map_err(|_| AppError::new(ErrCode::Unknown).detail("系统未接受提醒"))?;
    Ok(())
}

fn activate(app: &AppHandle, account: &str, target: Target) -> AppResult<()> {
    use crate::ipc::{cmd_island, cmd_lock, cmd_preferences};
    let state = app.state::<crate::state::AppState>();
    if cmd_lock::is_locked(&state) {
        cmd_lock::show_unlock(app);
        return Ok(());
    }
    if state.account() != account {
        return Ok(());
    }
    match target {
        Target::Todo(id) => {
            if !crate::store::todo_repo::reminder_candidates(&state.db, account, Some(&id))?
                .is_empty()
                && state.account() == account
                && !cmd_lock::is_locked(&state)
            {
                cmd_island::island_show_panel(state, None, None, Some(id))?;
            }
        }
        Target::Message(id) => cmd_preferences::open_notice(app, &state, account, id)?,
    }
    Ok(())
}
