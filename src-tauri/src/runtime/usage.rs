//! 本机估算用量与上限判定（真实余额以服务商返回为准）。

use crate::error::AppResult;
use crate::store::usage_repo::{self, UsageSummary};
use crate::store::Db;

/// 上限设置。
#[derive(Debug, Clone, Default)]
pub struct Caps {
    pub daily_calls: Option<i64>,
    pub monthly_calls: Option<i64>,
}

/// 读取上限（设置表）。
pub fn load_caps(db: &Db) -> AppResult<Caps> {
    let daily = crate::store::settings_repo::get(db, crate::config::keys::CAP_DAILY)?
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0);
    let monthly = crate::store::settings_repo::get(db, crate::config::keys::CAP_MONTHLY)?
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value > 0);
    Ok(Caps {
        daily_calls: daily,
        monthly_calls: monthly,
    })
}

/// 当前汇总。
pub fn summary(db: &Db) -> AppResult<UsageSummary> {
    usage_repo::summary(db)
}

/// 是否还有额度（超限则入队不发请求）。
pub fn has_quota(db: &Db) -> AppResult<bool> {
    let caps = load_caps(db)?;
    Ok(!usage_repo::over_cap(db, caps.daily_calls, caps.monthly_calls)?)
}

/// 记录一次调用并按预置价目估算费用。
pub fn record_call(db: &Db, tokens_in: i64, tokens_out: i64, input_per_k: i64, output_per_k: i64) -> AppResult<()> {
    let cost = usage_repo::estimate_cost_micro(tokens_in, tokens_out, input_per_k, output_per_k);
    usage_repo::record(db, tokens_in, tokens_out, cost)
}

/// 广播用量变化（前端 `wp://usage-changed`）。
pub fn emit_usage(app: &tauri::AppHandle, state: &crate::state::AppState) -> AppResult<()> {
    use tauri::Emitter;
    let summary = summary(&state.db)?;
    let pending = crate::store::queue_repo::pending_count_for(&state.db, &state.account())?;
    let _ = app.emit(
        crate::ipc::events::USAGE_CHANGED,
        serde_json::json!({
            "todayCalls": summary.today_calls,
            "monthCalls": summary.month_calls,
            "pendingAnalysis": pending,
        }),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::keys;
    use crate::store::Db;

    #[test]
    fn 上限生效后不再放行() {
        let db = Db::in_memory().expect("建库");
        assert!(has_quota(&db).expect("判定"));
        crate::store::settings_repo::set(&db, keys::CAP_DAILY, "1").expect("写上限");
        record_call(&db, 10, 10, 2000, 6000).expect("记录");
        assert!(!has_quota(&db).expect("判定"), "达到上限后应拒绝");
    }

    #[test]
    fn 上限为零视为不限() {
        let db = Db::in_memory().expect("建库");
        crate::store::settings_repo::set(&db, keys::CAP_DAILY, "0").expect("写上限");
        record_call(&db, 10, 10, 2000, 6000).expect("记录");
        assert!(has_quota(&db).expect("判定"));
    }
}
