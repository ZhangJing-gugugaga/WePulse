//! 系统 Toast：`notification` 插件 + `todo_id+event` 去重。
//!
//! 只在「岛不可见 / 仅托盘 / 高时效」时走系统通知；岛内卡片由前端渲染。

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use crate::error::AppResult;

/// 发送系统通知（去重由调用方用 `notify_log` 保证）。
pub fn toast(app: &AppHandle, title: &str, body: &str) -> AppResult<()> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|error| {
            crate::error::AppError::new(crate::error::ErrCode::Unknown).detail(error.to_string())
        })?;
    Ok(())
}

/// 通知是否被系统允许（用户关掉时界面要能解释）。
pub fn permission_granted(app: &AppHandle) -> bool {
    matches!(
        app.notification().permission_state(),
        Ok(tauri_plugin_notification::PermissionState::Granted)
    )
}

/// 请求通知权限（首次引导用）。
pub fn request_permission(app: &AppHandle) -> AppResult<()> {
    let _ = app.notification().request_permission();
    Ok(())
}
