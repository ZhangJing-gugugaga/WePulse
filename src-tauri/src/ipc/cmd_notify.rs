//! 提醒命令：`notify_pause` / `notify_resume` / `notify_status`。
//!
//! 「暂停」写进设置表（`notify.pausedUntil`），重启后仍然有效；
//! 同时同步内存缓存，岛首行能立刻显示「提醒已暂停」。

use tauri::State;

use crate::config::{keys, Defaults};
use crate::error::{AppError, AppResult};
use crate::ipc::dto::*;
use crate::ipc::emit_island_view;
use crate::runtime::notify_service;
use crate::state::AppState;
use crate::store::settings_repo;

/// 暂停提醒（默认 60 分钟）。
#[tauri::command]
pub fn notify_pause(
    state: State<'_, AppState>,
    minutes: Option<i64>,
) -> Result<NotifyPauseResult, AppError> {
    let inner = state.inner();
    let minutes = minutes.unwrap_or(60).clamp(1, 24 * 60);
    let until = notify_service::pause_until(Some(minutes));
    settings_repo::set(&inner.db, keys::NOTIFY_PAUSED_UNTIL, &until)?;
    sync_state(inner, Some(until.clone()));
    emit_island_view(inner);
    tracing::info!(minutes, "提醒已暂停");
    Ok(NotifyPauseResult {
        paused: true,
        until: Some(until),
    })
}

/// 恢复提醒。
#[tauri::command]
pub fn notify_resume(state: State<'_, AppState>) -> Result<NotifyResumeResult, AppError> {
    let inner = state.inner();
    settings_repo::set(&inner.db, keys::NOTIFY_PAUSED_UNTIL, "")?;
    sync_state(inner, None);
    emit_island_view(inner);
    tracing::info!("提醒已恢复");
    Ok(NotifyResumeResult { paused: false })
}

/// 当前提醒状态。
#[tauri::command]
pub fn notify_status(state: State<'_, AppState>) -> Result<NotifyStatusView, AppError> {
    let inner = state.inner();
    let stored = settings_repo::get(&inner.db, keys::NOTIFY_PAUSED_UNTIL)?.unwrap_or_default();
    let paused = notify_service::is_paused(Some(stored.as_str()));
    let enabled = settings_repo::get_bool_or(&inner.db, keys::REMIND_ENABLED, Defaults::REMIND_ENABLED)?;
    Ok(NotifyStatusView {
        system_allowed: inner.app().as_ref().and_then(crate::platform::notify::allowed),
        last_failure: inner.notify.lock().ok().and_then(|n| n.last_failure.clone()),
        paused,
        until: if paused && !stored.trim().is_empty() {
            Some(stored)
        } else {
            None
        },
        enabled,
    })
}

/// 把暂停时刻同步到内存（岛首行与托盘判定共用）。
fn sync_state(state: &AppState, until: Option<String>) {
    if let Ok(mut slot) = state.notify.lock() {
        slot.paused_until = until;
    }
}

/// 便利函数：读一次暂停状态并写回内存（启动时调用，保证重启后一致）。
pub fn restore_state(state: &AppState) -> AppResult<()> {
    let stored =
        settings_repo::get(&state.db, keys::NOTIFY_PAUSED_UNTIL)?.unwrap_or_default();
    let paused = notify_service::is_paused(Some(stored.as_str()));
    sync_state(state, if paused { Some(stored) } else { None });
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
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-notify-test"))
    }

    #[test]
    fn 暂停与恢复往返() {
        let state = state();
        let until = notify_service::pause_until(Some(30));
        settings_repo::set(&state.db, keys::NOTIFY_PAUSED_UNTIL, &until).expect("写");
        sync_state(&state, Some(until.clone()));
        assert!(notify_service::is_paused(Some(until.as_str())));
        assert!(state.notify.lock().expect("锁").until_iso().is_some());

        settings_repo::set(&state.db, keys::NOTIFY_PAUSED_UNTIL, "").expect("写");
        sync_state(&state, None);
        assert!(state.notify.lock().expect("锁").until_iso().is_none());
    }

    #[test]
    fn 空字符串视为未暂停() {
        assert!(!notify_service::is_paused(Some("")));
        assert!(!notify_service::is_paused(None));
    }
}
