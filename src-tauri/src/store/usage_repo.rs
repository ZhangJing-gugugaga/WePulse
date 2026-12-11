//! 本机估算用量仓储（`usage_counter`）。
//!
//! 注意：这只是**本机估算**，真实余额以服务商返回为准（设计文档 5.1 注释）。

use chrono::Datelike;
use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::store::db::Db;
use crate::util::now_utc;

/// 聚合视图。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub today_calls: i64,
    pub month_calls: i64,
    pub today_est_micro: i64,
    pub month_est_micro: i64,
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn month_prefix() -> String {
    let now = chrono::Local::now();
    format!("{:04}-{:02}", now.year(), now.month())
}

/// 记录一次调用。
pub fn record(db: &Db, tokens_in: i64, tokens_out: i64, est_cost_micro: i64) -> AppResult<()> {
    let day = today();
    db.with(|conn| {
        conn.execute(
            "INSERT INTO usage_counter(day, calls, tokens_in, tokens_out, est_cost_micro, updated_at)
             VALUES (?1, 1, ?2, ?3, ?4, ?5)
             ON CONFLICT(day) DO UPDATE SET calls = calls + 1,
               tokens_in = tokens_in + excluded.tokens_in,
               tokens_out = tokens_out + excluded.tokens_out,
               est_cost_micro = est_cost_micro + excluded.est_cost_micro,
               updated_at = excluded.updated_at",
            rusqlite::params![day, tokens_in, tokens_out, est_cost_micro, now_utc()],
        )?;
        Ok(())
    })
}

/// 今日与本月汇总。
pub fn summary(db: &Db) -> AppResult<UsageSummary> {
    let day = today();
    let prefix = month_prefix();
    db.with(|conn| {
        let (today_calls, today_est): (i64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(calls),0), COALESCE(SUM(est_cost_micro),0)
             FROM usage_counter WHERE day = ?1",
            [day.as_str()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let (month_calls, month_est): (i64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(calls),0), COALESCE(SUM(est_cost_micro),0)
             FROM usage_counter WHERE day LIKE ?1",
            [format!("{prefix}%")],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(UsageSummary {
            today_calls,
            month_calls,
            today_est_micro: today_est,
            month_est_micro: month_est,
        })
    })
}

/// 是否已达本机估算上限（上限为 `None` 表示不限）。
pub fn over_cap(db: &Db, cap_daily: Option<i64>, cap_monthly: Option<i64>) -> AppResult<bool> {
    let summary = summary(db)?;
    if let Some(cap) = cap_daily {
        if cap > 0 && summary.today_calls >= cap {
            return Ok(true);
        }
    }
    if let Some(cap) = cap_monthly {
        if cap > 0 && summary.month_calls >= cap {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 按 token 估算费用（微元）。价目来自预设，缺失时按 0 计。
pub fn estimate_cost_micro(tokens_in: i64, tokens_out: i64, input_per_k: i64, output_per_k: i64) -> i64 {
    let in_cost = tokens_in * input_per_k / 1000;
    let out_cost = tokens_out * output_per_k / 1000;
    in_cost + out_cost
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 累计用量与上限判定() {
        let db = Db::in_memory().expect("建库");
        record(&db, 100, 50, 10).expect("记录");
        record(&db, 100, 50, 10).expect("记录");
        let summary = summary(&db).expect("汇总");
        assert_eq!(summary.today_calls, 2);
        assert_eq!(summary.month_calls, 2);
        assert_eq!(summary.today_est_micro, 20);
        assert!(over_cap(&db, Some(2), None).expect("判定"));
        assert!(!over_cap(&db, Some(3), None).expect("判定"));
        assert!(!over_cap(&db, None, None).expect("判定"));
    }

    #[test]
    fn 费用按千token折算() {
        assert_eq!(estimate_cost_micro(1000, 1000, 2000, 6000), 8000);
    }
}
