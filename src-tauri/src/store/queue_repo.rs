//! 待分析队列仓储（`candidate` / `analysis_batch`）。

use crate::error::{AppResult, ErrCode};
use crate::store::db::{Db, QueryDb};
use crate::util::now_utc;

/// 队列阶段常量。
pub mod stage {
    pub const FILTERED: &str = "filtered";
    pub const QUEUED: &str = "queued";
    pub const ANALYZED: &str = "analyzed";
    pub const FAILED: &str = "failed";
    pub const DROPPED: &str = "dropped";
}

/// 入队（同一 `msg_id` 唯一，重复插入忽略）。
pub fn enqueue(db: &Db, msg_id: i64, group_id: &str, run_id: Option<&str>) -> AppResult<()> {
    let now = now_utc();
    db.with(|conn| {
        conn.execute(
            "INSERT INTO candidate(msg_id, group_id, run_id, stage, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'queued', ?4, ?4)
             ON CONFLICT(msg_id) DO UPDATE SET stage = 'queued', error_code = NULL,
                    updated_at = excluded.updated_at WHERE stage IN ('queued','failed')",
            rusqlite::params![msg_id, group_id, run_id, now],
        )?;
        Ok(())
    })
}

/// 标记为本地预筛过滤掉（不入队分析）。
pub fn mark_filtered(db: &Db, msg_id: i64, group_id: &str, run_id: Option<&str>) -> AppResult<()> {
    let now = now_utc();
    db.with(|conn| {
        conn.execute(
            "INSERT INTO candidate(msg_id, group_id, run_id, stage, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'filtered', ?4, ?4)
             ON CONFLICT(msg_id) DO UPDATE SET stage='filtered', error_code = NULL, attempt = 0,
                    updated_at=excluded.updated_at WHERE stage IN ('queued','failed')",
            rusqlite::params![msg_id, group_id, run_id, now],
        )?;
        Ok(())
    })
}

/// 标记分析完成。
pub fn mark_analyzed(db: &impl QueryDb, msg_id: i64) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "UPDATE candidate SET stage = 'analyzed', error_code = NULL, updated_at = ?2 WHERE msg_id = ?1",
            rusqlite::params![msg_id, now_utc()],
        )?;
        Ok(())
    })
}

/// 标记失败并累加重试次数（保留在队列里等恢复后重放）。
pub fn mark_failed(db: &impl QueryDb, msg_id: i64, error_code: &str) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "UPDATE candidate SET stage = 'failed', attempt = attempt + 1, error_code = ?2,
                                  updated_at = ?3
             WHERE msg_id = ?1",
            rusqlite::params![msg_id, error_code, now_utc()],
        )?;
        Ok(())
    })
}

/// 待分析条数（`IslandView.modelPending`）。
pub fn pending_count(db: &Db) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM candidate WHERE stage IN ('queued','failed')",
            [],
            |row| row.get::<_, i64>(0),
        )?)
    })
}

/// 只计入当前帐号仍允许分析的消息。暂停不会删除积压。
pub fn pending_count_for(db: &Db, account: &str) -> AppResult<i64> {
    db.with(|conn| Ok(conn.query_row(
        "SELECT count(*) FROM candidate c JOIN msg m ON m.id=c.msg_id AND m.group_id=c.group_id
         JOIN chat_group g ON g.id=m.group_id AND g.account_id=m.account_id
         WHERE m.account_id=?1 AND c.stage IN ('queued','failed')
         AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')",
        [account], |row| row.get(0))?))
}

/// 读取已完成仍可能有待识别数据。仅回传当前已授权群的错误类别。
pub fn pending_error_for(db: &Db, account: &str, group: &str) -> AppResult<Option<ErrCode>> {
    use rusqlite::OptionalExtension;
    db.with(|conn| {
        let code: Option<String> = conn.query_row(
            "SELECT c.error_code FROM candidate c JOIN msg m ON m.id=c.msg_id AND m.group_id=c.group_id
             JOIN chat_group g ON g.id=m.group_id AND g.account_id=m.account_id
             WHERE m.account_id=?1 AND m.group_id=?2 AND c.stage='failed' AND c.error_code IS NOT NULL
             AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')
             ORDER BY c.updated_at DESC,c.id DESC LIMIT 1",
            [account,group], |row| row.get(0)).optional()?;
        Ok(code.map(|v| serde_json::from_value(serde_json::Value::String(v)).unwrap_or(ErrCode::Unknown)))
    })
}

/// 取待分析消息 id（按入队顺序，便于「恢复后顺序重放」）。
pub fn pending_ids(db: &Db, limit: i64) -> AppResult<Vec<i64>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT msg_id FROM candidate WHERE stage IN ('queued','failed')
             ORDER BY created_at ASC, id ASC LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], |row| row.get::<_, i64>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 该群排队中的候选全部丢弃（S16 移除群）。
pub fn drop_by_group(db: &Db, group_id: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.execute(
            "UPDATE candidate SET stage = 'dropped', updated_at = ?2
             WHERE group_id = ?1 AND stage IN ('queued','failed')",
            rusqlite::params![group_id, now_utc()],
        )? as i64)
    })
}

/// 记录一次分析批。
pub fn record_batch(
    db: &Db,
    batch_id: &str,
    group_id: &str,
    batch_key: &str,
    msg_ids: &[i64],
    status: &str,
    model: &str,
    error_code: Option<&str>,
    tokens_in: i64,
    tokens_out: i64,
) -> AppResult<()> {
    let now = now_utc();
    let ids = serde_json::to_string(msg_ids)?;
    db.with(|conn| {
        conn.execute(
            "INSERT INTO analysis_batch(id, group_id, batch_key, msg_ids, status, attempt, model,
                                         error_code, tokens_in, tokens_out, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?10)
             ON CONFLICT(id) DO UPDATE SET status = excluded.status,
               attempt = analysis_batch.attempt + 1, error_code = excluded.error_code,
               tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out,
               updated_at = excluded.updated_at",
            rusqlite::params![
                batch_id,
                group_id,
                batch_key,
                ids,
                status,
                model,
                error_code,
                tokens_in,
                tokens_out,
                now
            ],
        )?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 入队去重且失败可重放() {
        let db = Db::in_memory().expect("建库");
        enqueue(&db, 1, "g1", Some("r1")).expect("入队");
        enqueue(&db, 1, "g1", Some("r1")).expect("重复入队");
        assert_eq!(pending_count(&db).expect("计数"), 1);
        mark_failed(&db, 1, "MODEL_TIMEOUT").expect("标记失败");
        assert_eq!(pending_count(&db).expect("计数"), 1);
        assert_eq!(pending_ids(&db, 10).expect("取列表"), vec![1]);
        mark_analyzed(&db, 1).expect("完成");
        enqueue(&db, 1, "g1", None).expect("重复扫描");
        assert_eq!(pending_count(&db).expect("计数"), 0);
    }

    #[test]
    fn 失败后本地过滤会清除旧错误且重放会清错误() {
        let db = Db::in_memory().expect("建库");
        enqueue(&db, 1, "g1", None).expect("入队");
        mark_failed(&db, 1, "MODEL_BAD_OUTPUT").expect("标记失败");
        enqueue(&db, 1, "g1", None).expect("重放");
        db.with(|conn| {
            let (stage, error): (String, Option<String>) = conn.query_row(
                "SELECT stage, error_code FROM candidate WHERE msg_id=1", [], |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            assert_eq!(stage, "queued");
            assert_eq!(error, None);
            Ok(())
        }).expect("检查重放");
        mark_failed(&db, 1, "MODEL_BAD_OUTPUT").expect("再次失败");
        mark_filtered(&db, 1, "g1", None).expect("过滤");
        db.with(|conn| {
            let (stage, error, attempt): (String, Option<String>, i64) = conn.query_row(
                "SELECT stage, error_code, attempt FROM candidate WHERE msg_id=1", [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            assert_eq!(stage, "filtered");
            assert_eq!(error, None);
            assert_eq!(attempt, 0);
            Ok(())
        }).expect("检查过滤");
        assert_eq!(pending_error_for(&db, "a", "g1").expect("错误查询"), None);
    }
}
