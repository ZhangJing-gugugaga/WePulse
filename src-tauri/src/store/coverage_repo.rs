//! 覆盖与缺口仓储（`scan_coverage` / `coverage_gap` / `scan_run`）。

use crate::error::{AppResult, ErrCode};
use crate::store::db::Db;
use crate::util::{now_utc, to_local_string, to_utc_string};

/// 覆盖行。
#[derive(Debug, Clone)]
pub struct CoverageRow {
    pub group_id: String,
    pub account_id: String,
    pub source: String,
    pub covered_from: Option<String>,
    pub covered_to: Option<String>,
    pub last_ok_at: Option<String>,
    pub last_error_code: Option<String>,
    pub last_error_at: Option<String>,
    pub cursor_utc: Option<String>,
    pub gap_count: i64,
}

fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CoverageRow> {
    Ok(CoverageRow {
        group_id: row.get(0)?,
        account_id: row.get(1)?,
        source: row.get(2)?,
        covered_from: row.get(3)?,
        covered_to: row.get(4)?,
        last_ok_at: row.get(5)?,
        last_error_code: row.get(6)?,
        last_error_at: row.get(7)?,
        cursor_utc: row.get(8)?,
        gap_count: row.get(9)?,
    })
}

/// 读取全部覆盖。
pub fn list(db: &Db) -> AppResult<Vec<CoverageRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT group_id, account_id, source, covered_from, covered_to, last_ok_at,
                    last_error_code, last_error_at, cursor_utc, gap_count
             FROM scan_coverage ORDER BY group_id",
        )?;
        let rows = stmt.query_map([], map_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 单个群的覆盖。
pub fn get(db: &Db, group_id: &str) -> AppResult<Option<CoverageRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT group_id, account_id, source, covered_from, covered_to, last_ok_at,
                    last_error_code, last_error_at, cursor_utc, gap_count
             FROM scan_coverage WHERE group_id = ?1",
        )?;
        let mut rows = stmt.query([group_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_row(row)?)),
            None => Ok(None),
        }
    })
}

/// 一次成功读取后前移游标。
///
/// **纪律**：只有「该批消息全部落库 + 分析入队成功」后调用本函数；
/// 失败时不得前移（设计文档 3.1）。
pub fn advance(
    db: &Db,
    account_id: &str,
    source: &str,
    group_id: &str,
    read_from_utc: Option<&str>,
    read_to_utc: &str,
) -> AppResult<()> {
    let now = now_utc();
    db.with(|conn| {
        conn.execute(
            "INSERT INTO scan_coverage(group_id, account_id, source, covered_from, covered_to,
                                        last_ok_at, cursor_utc, gap_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?5, 0)
             ON CONFLICT(group_id) DO UPDATE SET
               covered_from = COALESCE(MIN(scan_coverage.covered_from, excluded.covered_from), scan_coverage.covered_from, excluded.covered_from),
               covered_to = MAX(COALESCE(scan_coverage.covered_to, excluded.covered_to), excluded.covered_to),
               last_ok_at = excluded.last_ok_at,
               cursor_utc = MAX(COALESCE(scan_coverage.cursor_utc, excluded.cursor_utc), excluded.cursor_utc),
               last_error_code = NULL,
               source = excluded.source",
            rusqlite::params![group_id, account_id, source, read_from_utc, read_to_utc, now],
        )?;
        Ok(())
    })
}

/// 记录一次失败（游标不前移）。
pub fn mark_error(db: &Db, group_id: &str, code: ErrCode) -> AppResult<()> {
    let code_text = code.as_text();
    db.with(|conn| {
        conn.execute(
            "INSERT INTO scan_coverage(group_id, account_id, source, last_error_code, last_error_at, gap_count)
             VALUES (?1, '', 'builtin', ?2, ?3, 0)
             ON CONFLICT(group_id) DO UPDATE SET last_error_code = excluded.last_error_code,
               last_error_at = excluded.last_error_at",
            rusqlite::params![group_id, code_text, now_utc()],
        )?;
        Ok(())
    })
}

/// 记录一个缺口。
pub fn add_gap(db: &Db, group_id: &str, from_utc: &str, to_utc: &str, reason: &str) -> AppResult<()> {
    db.transaction(|tx| {
        tx.execute(
            "INSERT INTO coverage_gap(group_id, from_utc, to_utc, reason, detected_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![group_id, from_utc, to_utc, reason, now_utc()],
        )?;
        tx.execute(
            "UPDATE scan_coverage SET gap_count = gap_count + 1 WHERE group_id = ?1",
            [group_id],
        )?;
        Ok(())
    })
}

/// 缺口列表（本地 ISO 输出）。
pub fn gaps_of(db: &Db, group_id: &str) -> AppResult<Vec<(String, String, String)>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT from_utc, to_utc, reason FROM coverage_gap
             WHERE group_id = ?1 AND resolved_at IS NULL ORDER BY from_utc",
        )?;
        let rows = stmt.query_map([group_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (from, to, reason) = row?;
            out.push((to_local_string(&from), to_local_string(&to), reason));
        }
        Ok(out)
    })
}

/// 缺口条数（`read_finished` 载荷用）。
pub fn gap_total(db: &Db) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM coverage_gap WHERE resolved_at IS NULL",
            [],
            |row| row.get(0),
        )?)
    })
}

/// 某个群的未解决缺口数（移除群前的预览要按群统计，别把别的群算进来）。
pub fn gap_total_of_group(db: &Db, group_id: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM coverage_gap WHERE resolved_at IS NULL AND group_id = ?1",
            [group_id],
            |row| row.get::<_, i64>(0),
        )?)
    })
}

/// 删除群覆盖与缺口（S16）。
pub fn delete_by_group(db: &Db, group_id: &str) -> AppResult<i64> {
    db.transaction(|tx| {
        let gaps = tx.execute("DELETE FROM coverage_gap WHERE group_id = ?1", [group_id])? as i64;
        tx.execute("DELETE FROM scan_coverage WHERE group_id = ?1", [group_id])?;
        Ok(gaps)
    })
}

/// 记录一次读取运行的开始。
pub fn start_run(db: &Db, run_id: &str, account_id: Option<&str>, trigger: &str, group_ids: &[String]) -> AppResult<()> {
    let ids = serde_json::to_string(group_ids)?;
    db.with(|conn| {
        conn.execute(
            "INSERT INTO scan_run(id, account_id, trigger, group_ids, started_at, status, stats)
             VALUES (?1, ?2, ?3, ?4, ?5, 'running', '{}')
             ON CONFLICT(id) DO UPDATE SET status = 'running', started_at = excluded.started_at",
            rusqlite::params![run_id, account_id, trigger, ids, now_utc()],
        )?;
        Ok(())
    })
}

/// 结束一次运行。
pub fn finish_run(db: &Db, run_id: &str, status: &str, stats: &serde_json::Value) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "UPDATE scan_run SET finished_at = ?2, status = ?3, stats = ?4 WHERE id = ?1",
            rusqlite::params![run_id, now_utc(), status, stats.to_string()],
        )?;
        Ok(())
    })
}

/// 运行条数（群影响范围预览）。
pub fn run_count_for_groups(db: &Db, group_ids: &[String]) -> AppResult<i64> {
    let mut total = 0;
    for group_id in group_ids {
        total += db.with(|conn| {
            let pattern = format!("%\"{group_id}\"%");
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM scan_run WHERE group_ids LIKE ?1",
                [pattern],
                |row| row.get::<_, i64>(0),
            )?)
        })?;
    }
    Ok(total)
}

/// 最近一次成功读取时间（`WxDetect.lastOkReadAt`）。
pub fn latest_ok_at(db: &Db) -> AppResult<Option<String>> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT MAX(last_ok_at) FROM scan_coverage")?;
        let mut rows = stmt.query([])?;
        match rows.next()? {
            Some(row) => Ok(row.get::<_, Option<String>>(0)?),
            None => Ok(None),
        }
    })
}

/// 判断游标是否已覆盖给定时间（避免重复外发）。
pub fn covers(db: &Db, group_id: &str, instant_utc: &str) -> AppResult<bool> {
    let Some(row) = get(db, group_id)? else {
        return Ok(false);
    };
    let Some(cursor) = row.cursor_utc else {
        return Ok(false);
    };
    Ok(to_utc_string(&cursor) >= to_utc_string(instant_utc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 成功读取后游标前移失败不前移() {
        let db = Db::in_memory().expect("建库");
        advance(&db, "acc", "builtin", "g1", Some("2026-12-10T00:00:00Z"), "2026-12-12T00:00:00Z")
            .expect("前移");
        let row = get(&db, "g1").expect("查询").expect("存在");
        assert_eq!(row.cursor_utc.as_deref(), Some("2026-12-12T00:00:00Z"));
        mark_error(&db, "g1", ErrCode::WxDbLocked).expect("记录失败");
        let row = get(&db, "g1").expect("查询").expect("存在");
        assert_eq!(row.cursor_utc.as_deref(), Some("2026-12-12T00:00:00Z"));
        assert_eq!(row.last_error_code.as_deref(), Some("WX_DB_LOCKED"));
    }

    #[test]
    fn 缺口记录后可读回() {
        let db = Db::in_memory().expect("建库");
        advance(&db, "acc", "builtin", "g1", None, "2026-12-12T00:00:00Z").expect("前移");
        add_gap(&db, "g1", "2026-12-11T00:00:00Z", "2026-12-11T06:00:00Z", "snapshot_miss")
            .expect("记录缺口");
        let gaps = gaps_of(&db, "g1").expect("读取缺口");
        assert_eq!(gaps.len(), 1);
        assert_eq!(gap_total(&db).expect("总数"), 1);
    }
}
