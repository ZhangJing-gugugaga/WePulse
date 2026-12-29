//! 诊断命令：`diag_text`。
//!
//! 红线：诊断文本**只含计数与错误码**，绝不含群名、聊天原文、账号完整 id、密钥。
//! 输出前由 `runtime::diagnostics::build` 统一脱敏，本模块不自行拼敏感字段。

use tauri::State;

use crate::error::{AppError, AppResult};
use crate::ipc::dto::DiagTextView;
use crate::runtime::diagnostics::{self, DiagInput};
use crate::state::AppState;
use crate::store::{account_repo, coverage_repo, queue_repo, usage_repo};

/// 生成诊断文本（托盘「复制诊断信息」也走这里）。
pub fn build_diag_text(state: &AppState) -> AppResult<String> {
    // 复制诊断不应触发一次新的微信连接。只报告已记录的版本、上次成功读取时间和覆盖错误。
    let account = account_repo::current(&state.db)?;
    let account_masked = account
        .as_ref()
        .map(|row| account_repo::mask_id(&row.id));

    let summary = usage_repo::summary(&state.db)?;
    let account_id = state.account();
    let pending = queue_repo::pending_count_for(&state.db, &account_id)?;
    let gaps = coverage_repo::gap_total(&state.db, &account_id)?;
    let last_error_code = coverage_repo::list(&state.db, &account_id)?.into_iter()
        .filter(|row| row.last_error_code.is_some())
        .max_by_key(|row| row.last_error_at.clone())
        .and_then(|row| row.last_error_code);

    let input = DiagInput {
        app_version: env!("CARGO_PKG_VERSION"),
        last_ok_read_at: account.as_ref().and_then(|a| a.last_ok_read_at.as_deref()),
        wx_version: account.as_ref().and_then(|a| a.wx_version.as_deref()),
        account_masked: account_masked.as_deref(),
        key_source: state.key_source(),
        model: &state.model_name(),
        today_calls: summary.today_calls,
        pending_analysis: pending,
        last_error_code: last_error_code.as_deref(),
        gap_total: gaps,
    };
    diagnostics::build(&state.db, &account_id, &input)
}

/// 诊断文本命令。
#[tauri::command(async)]
pub fn diag_text(state: State<'_, AppState>) -> Result<DiagTextView, AppError> {
    Ok(DiagTextView {
        text: crate::util::run_blocking(|| build_diag_text(state.inner()))?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    #[test]
    fn 诊断文本不含敏感内容() {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        let state = AppState::new(db, preset, std::env::temp_dir().join("wepulse-diag-test"));
        account_repo::upsert(&state.db, "sample_account_id", "sample_alias", Some("test-version"), None).unwrap();
        account_repo::mark_read_ok(&state.db, "sample_account_id").unwrap();
        let text = build_diag_text(&state).expect("生成");
        assert!(text.contains("test-version"));
        assert!(text.contains("lastOkReadAt"));
        assert!(!text.contains("sample_account_id") && !text.contains("sample_alias"));
        assert!(text.contains("WePulse"));
        assert!(!text.contains("Bearer"));
        assert!(!text.to_lowercase().contains("secret"));
        assert!(text.contains("apiKey"));
        assert!(text.contains("REDACTED"));
    }
}
