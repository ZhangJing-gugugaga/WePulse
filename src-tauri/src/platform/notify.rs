//! 直接检查 Windows 的通知策略与提交结果。系统接受请求后仍可能被免打扰隐藏。
use tauri::AppHandle;
use crate::error::{AppError, AppResult, ErrCode};
use windows::{core::HSTRING, UI::Notifications::{NotificationSetting, ToastNotificationManager}};

pub fn allowed(app: &AppHandle) -> Option<bool> {
    let id = HSTRING::from(&app.config().identifier);
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&id).ok()?;
    Some(notifier.Setting().ok()? == NotificationSetting::Enabled)
}

pub fn toast(app: &AppHandle, title: &str, body: &str) -> AppResult<()> {
    if allowed(app) == Some(false) {
        return Err(AppError::new(ErrCode::Unknown).detail("系统通知已停用"));
    }
    notify_rust::Notification::new()
        .app_id(&app.config().identifier)
        .summary(title)
        .body(body)
        .show()
        .map_err(|_| AppError::new(ErrCode::Unknown).detail("系统未接受提醒"))?;
    Ok(())
}
