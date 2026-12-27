//! 覆盖与缺口仓储（`scan_coverage` / `coverage_gap` / `scan_run`）。

use crate::error::{AppError, AppResult, ErrCode};
use crate::store::db::Db;
use crate::util::{now_utc, to_local_string};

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

/// 读取指定账号的全部覆盖。
pub fn list(db: &Db, account: &str) -> AppResult<Vec<CoverageRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT group_id, account_id, source, covered_from, covered_to, last_ok_at,
                    last_error_code, last_error_at, cursor_utc, gap_count
             FROM scan_coverage WHERE account_id=?1 ORDER BY group_id",
        )?;
        let rows = stmt.query_map([account], map_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 单个群的覆盖。
pub fn get(db: &Db, account: &str, group_id: &str) -> AppResult<Option<CoverageRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT group_id, account_id, source, covered_from, covered_to, last_ok_at,
                    last_error_code, last_error_at, cursor_utc, gap_count
             FROM scan_coverage WHERE account_id=?1 AND group_id=?2",
        )?;
        let mut rows = stmt.query([account, group_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_row(row)?)),
            None => Ok(None),
        }
    })
}

/// 所有输入与微信秒级时间戳统一为 UTC，禁止用不同偏移量的字符串排序。
fn utc(input: &str) -> AppResult<String> {
    crate::util::parse_iso_utc(input)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("读取区间时间无效"))
}

// 同一账号同一群只能使用一种读取来源。不同账号即便共享同一群，也各自保留游标与缺口。
fn check_scope(tx: &rusqlite::Transaction<'_>, account: &str, source: &str, group: &str) -> AppResult<()> {
    if account.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("读取记录缺少账号"));
    }
    let conflict: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM scan_coverage WHERE group_id=?1 AND account_id=?3 AND source<>?2)",
        rusqlite::params![group, source, account], |row| row.get(0),
    )?;
    if conflict {
        return Err(AppError::new(ErrCode::InvalidArg).detail("该群已有其他来源的检查记录"));
    }
    Ok(())
}

fn insert_gap(tx: &rusqlite::Transaction<'_>, account: &str, group: &str, from: &str, to: &str, reason: &str) -> AppResult<()> {
    tx.execute(
        "INSERT INTO coverage_gap(group_id, from_utc, to_utc, reason, detected_at, account_id)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (
             SELECT 1 FROM coverage_gap WHERE group_id=?1 AND from_utc=?2 AND to_utc=?3
             AND resolved_at IS NULL AND reason=?4 AND account_id=?6)",
        rusqlite::params![group, from, to, reason, now_utc(), account],
    )?;
    Ok(())
}

fn recount(tx: &rusqlite::Transaction<'_>, account: &str, group: &str) -> AppResult<()> {
    tx.execute(
        "UPDATE scan_coverage SET gap_count = (SELECT COUNT(*) FROM coverage_gap
         WHERE group_id=?1 AND account_id=?2 AND resolved_at IS NULL)
         WHERE group_id=?1 AND account_id=?2", [group, account],
    )?;
    Ok(())
}

/// 从每个现有缺口减去新验证的区间。中间补扫会留下两段，整段重读不会重复产生缺口。
fn subtract_checked(tx: &rusqlite::Transaction<'_>, account: &str, group: &str, from: &str, to: &str) -> AppResult<()> {
    if from >= to { return Ok(()); }
    let mut stmt = tx.prepare(
        "SELECT id, from_utc, to_utc, reason FROM coverage_gap
         WHERE group_id=?1 AND account_id=?4 AND resolved_at IS NULL AND from_utc < ?3 AND to_utc > ?2",
    )?;
    let rows = stmt.query_map(rusqlite::params![group, from, to, account], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?,
            row.get::<_, String>(2)?, row.get::<_, String>(3)?))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, left, right, reason) in rows {
        tx.execute("UPDATE coverage_gap SET resolved_at=?2 WHERE id=?1 AND account_id=?3", rusqlite::params![id, now_utc(), account])?;
        if left.as_str() < from { insert_gap(tx, account, group, &left, from, &reason)?; }
        if right.as_str() > to { insert_gap(tx, account, group, to, &right, &reason)?; }
    }
    Ok(())
}

pub fn advance(
    db: &Db, account_id: &str, source: &str, group_id: &str,
    read_from_utc: Option<&str>, read_to_utc: &str,
) -> AppResult<()> {
    record_check(db, account_id, source, group_id, read_from_utc, read_to_utc, Some(read_to_utc))
}

/// 仅记录本机读取证据。游标是最后消息时间，检查上界是发起查询时锁定的结束时间。
/// 空批只更新检查时间，既不证明同步完整，也不自动消除历史缺口。
pub fn record_check(
    db: &Db, account_id: &str, source: &str, group_id: &str,
    read_from_utc: Option<&str>, read_to_utc: &str, last_message: Option<&str>,
) -> AppResult<()> {
    record_check_with_gaps(db, account_id, source, group_id, read_from_utc, read_to_utc,
        last_message, &[], |_| Ok(()))
}

/// 成功记录、游标与来源声明的缺口必须一并提交，授权复核也在事务内完成。
#[allow(clippy::too_many_arguments)]
pub(crate) fn record_check_with_gaps(
    db: &Db, account_id: &str, source: &str, group_id: &str,
    read_from_utc: Option<&str>, read_to_utc: &str, last_message: Option<&str>,
    gaps: &[crate::domain::model::Gap], check: impl FnOnce(&rusqlite::Connection) -> AppResult<()>,
) -> AppResult<()> {
    let to = utc(read_to_utc)?;
    let from = utc(read_from_utc.unwrap_or(read_to_utc))?;
    let last = last_message.map(utc).transpose()?;
    if from > to || last.as_ref().is_some_and(|stamp| stamp < &from || stamp > &to) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("消息与读取区间不一致"));
    }
    db.transaction(|tx| {
        check(tx)?;
        check_scope(tx, account_id, source, group_id)?;
        let record_gaps = || {
            for gap in gaps.iter().filter(|gap| gap.group_id == group_id) {
                let start = utc(&gap.from_utc)?;
                let end = utc(&gap.to_utc)?;
                if start >= end { return Err(AppError::new(ErrCode::InvalidArg)); }
                insert_gap(tx, account_id, group_id, &start, &end, &gap.reason)?;
            }
            recount(tx, account_id, group_id)
        };
        tx.execute(
            "INSERT INTO scan_coverage(group_id, account_id, source, last_ok_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(account_id, group_id) DO UPDATE SET
               last_ok_at=excluded.last_ok_at, last_error_code=NULL, last_error_at=NULL",
            rusqlite::params![group_id, account_id, source, now_utc()],
        )?;
        let Some(last) = last else { return record_gaps() };
        let (old_from, old_to): (Option<String>, Option<String>) = tx.query_row(
            "SELECT covered_from, covered_to FROM scan_coverage WHERE group_id=?1 AND account_id=?2",
            [group_id, account_id], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if let Some(end) = old_to {
            let start = old_from.unwrap_or_else(|| end.clone());
            if end < from {
                insert_gap(tx, account_id, group_id, &end, &from, "未核实这段时间")?;
            } else if to < start {
                insert_gap(tx, account_id, group_id, &to, &start, "未核实这段时间")?;
            }
        }
        subtract_checked(tx, account_id, group_id, &from, &to)?;
        tx.execute(
            "UPDATE scan_coverage SET covered_from=MIN(COALESCE(covered_from, covered_to, ?2), ?2),
             covered_to=MAX(COALESCE(covered_to, ?3), ?3),
             cursor_utc=MAX(COALESCE(cursor_utc, ?4), ?4) WHERE group_id=?1 AND account_id=?5",
            rusqlite::params![group_id, from, to, last, account_id],
        )?;
        record_gaps()
    })
}

pub fn mark_read_error(db: &Db, account: &str, group: &str, code: ErrCode) -> AppResult<()> {
    db.transaction(|tx| {
        check_scope(tx, account, "builtin", group)?;
        tx.execute(
            "INSERT INTO scan_coverage(group_id, account_id, source, last_error_code, last_error_at)
             VALUES (?1, ?2, 'builtin', ?3, ?4)
             ON CONFLICT(account_id, group_id) DO UPDATE SET
             last_error_code=excluded.last_error_code, last_error_at=excluded.last_error_at",
            rusqlite::params![group, account, code.as_text(), now_utc()],
        )?;
        Ok(())
    })
}

/// 记录一个缺口。
pub fn add_gap(db: &Db, account: &str, group_id: &str, from_utc: &str, to_utc: &str, reason: &str) -> AppResult<()> {
    if account.is_empty() { return Err(AppError::new(ErrCode::InvalidArg)); }
    let from = utc(from_utc)?;
    let to = utc(to_utc)?;
    if from >= to { return Err(AppError::new(ErrCode::InvalidArg)); }
    db.transaction(|tx| {
        insert_gap(tx, account, group_id, &from, &to, reason)?;
        recount(tx, account, group_id)
    })
}

/// 缺口列表（本地 ISO 输出）。
pub fn gaps_of(db: &Db, account: &str, group_id: &str) -> AppResult<Vec<(String, String, String)>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT from_utc, to_utc, reason FROM coverage_gap
             WHERE group_id=?1 AND account_id=?2 AND resolved_at IS NULL ORDER BY from_utc",
        )?;
        let rows = stmt.query_map([group_id, account], |row| {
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
pub fn gap_total(db: &Db, account: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM coverage_gap WHERE resolved_at IS NULL AND account_id=?1 AND ?1<>''",
            [account],
            |row| row.get(0),
        )?)
    })
}

/// 某个群的未解决缺口数（移除群前的预览要按群统计，别把别的群算进来）。
pub fn gap_total_of_group(db: &Db, account: &str, group_id: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM coverage_gap WHERE resolved_at IS NULL AND group_id=?1 AND account_id=?2",
            [group_id, account],
            |row| row.get::<_, i64>(0),
        )?)
    })
}

/// 删除群覆盖与缺口（S16）。
pub fn delete_by_group(db: &Db, account: &str, group_id: &str) -> AppResult<i64> {
    db.transaction(|tx| {
        let gaps = tx.execute("DELETE FROM coverage_gap WHERE group_id=?1 AND account_id=?2", [group_id, account])? as i64;
        tx.execute("DELETE FROM scan_coverage WHERE group_id=?1 AND account_id=?2", [group_id, account])?;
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
pub fn run_count_for_groups(db: &Db, account: &str, group_ids: &[String]) -> AppResult<i64> {
    let ids = serde_json::to_string(group_ids)?;
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM scan_run WHERE account_id=?1 AND EXISTS (
                 SELECT 1 FROM json_each(scan_run.group_ids) AS g
                 JOIN json_each(?2) AS requested ON requested.value=g.value
             )",
            [account, &ids],
            |row| row.get(0),
        )?)
    })
}

/// 最近一次成功读取时间（`WxDetect.lastOkReadAt`）。
pub fn latest_ok_at(db: &Db, account: &str) -> AppResult<Option<String>> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT MAX(last_ok_at) FROM scan_coverage WHERE account_id=?1")?;
        let mut rows = stmt.query([account])?;
        match rows.next()? {
            Some(row) => Ok(row.get::<_, Option<String>>(0)?),
            None => Ok(None),
        }
    })
}

/// 缺口两端对应两次查询已覆盖的边界，只有内部尚未核实。
pub fn covers(db: &Db, account: &str, group_id: &str, instant_utc: &str) -> AppResult<bool> {
    let instant = utc(instant_utc)?;
    db.with(|conn| Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM scan_coverage WHERE group_id=?1 AND account_id=?3
         AND ?2 BETWEEN covered_from AND covered_to
         AND NOT EXISTS (SELECT 1 FROM coverage_gap WHERE group_id=?1 AND account_id=?3
             AND resolved_at IS NULL AND from_utc < ?2 AND to_utc > ?2))",
        rusqlite::params![group_id, instant, account], |row| row.get(0),
    )?))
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
        let row = get(&db, "acc", "g1").expect("查询").expect("存在");
        assert_eq!(row.cursor_utc.as_deref(), Some("2026-12-12T00:00:00Z"));
        mark_read_error(&db, "acc", "g1", ErrCode::WxDbLocked).expect("记录失败");
        let row = get(&db, "acc", "g1").expect("查询").expect("存在");
        assert_eq!(row.cursor_utc.as_deref(), Some("2026-12-12T00:00:00Z"));
        assert_eq!(row.last_error_code.as_deref(), Some("WX_DB_LOCKED"));
    }

    const START: &str = "2026-12-10T00:00:00Z";
    const END: &str = "2026-12-10T01:00:00Z";
    const NEXT: &str = "2026-12-12T00:00:00Z";
    const LAST: &str = "2026-12-12T01:00:00Z";
    const MID: &str = "2026-12-11T00:00:00Z";

    #[test]
    fn 间隔四十七小时不能拼接为连续覆盖且可部分补齐() {
        for reverse in [false, true] {
            let db = Db::in_memory().unwrap();
            let mut segments = [(START, END), (NEXT, LAST)];
            if reverse { segments.reverse(); }
            for (start, end) in segments {
                advance(&db, "a", "builtin", "g", Some(start), end).unwrap();
            }
            let gaps = gaps_of(&db, "a", "g").unwrap();
            assert_eq!(gaps.len(), 1);
            assert_eq!(gaps[0].0, to_local_string(END));
            assert_eq!(gaps[0].1, to_local_string(NEXT));
            assert!(!covers(&db, "a", "g", MID).unwrap());
            assert!(!covers(&db, "a", "g", "2026-12-09T20:00:00Z").unwrap());
            assert!(covers(&db, "a", "g", END).unwrap());
            assert!(covers(&db, "a", "g", NEXT).unwrap());
            for _ in 0..2 {
                advance(&db, "a", "builtin", "g", Some(END), MID).unwrap();
                let gaps = gaps_of(&db, "a", "g").unwrap();
                assert_eq!(gaps.len(), 1);
                assert_eq!(gaps[0].0, to_local_string(MID));
                assert_eq!(get(&db, "a", "g").unwrap().unwrap().gap_count, 1);
            }
            advance(&db, "a", "builtin", "g", Some(MID), NEXT).unwrap();
            assert_eq!(gap_total(&db, "a").unwrap(), 0);
            let row = get(&db, "a", "g").unwrap().unwrap();
            assert_eq!(row.gap_count, 0);
            assert_eq!(row.cursor_utc.as_deref(), Some(LAST));
        }
    }

    #[test]
    fn 空批不消缺口且只补中间时保留两端() {
        let db = Db::in_memory().unwrap();
        record_check(&db, "a", "builtin", "g", Some(START), END, None).unwrap();
        let empty = get(&db, "a", "g").unwrap().unwrap();
        assert!(empty.cursor_utc.is_none() && empty.covered_to.is_none());
        assert!(empty.last_ok_at.is_some());
        advance(&db, "a", "builtin", "g", Some(START), END).unwrap();
        record_check(&db, "a", "builtin", "g", Some(NEXT), LAST, Some(NEXT)).unwrap();
        record_check(&db, "a", "builtin", "g", Some(START), LAST, None).unwrap();
        assert_eq!(gap_total(&db, "a").unwrap(), 1);
        let row = get(&db, "a", "g").unwrap().unwrap();
        assert_eq!(row.cursor_utc.as_deref(), Some(NEXT));
        assert_eq!(row.covered_to.as_deref(), Some(LAST));
        advance(&db, "a", "builtin", "g", Some("2026-12-11T07:00:00+08:00"), MID).unwrap();
        assert_eq!(gap_total(&db, "a").unwrap(), 2);
        assert!(covers(&db, "a", "g", "2026-12-10T23:30:00Z").unwrap());
        advance(&db, "a", "builtin", "g", Some(START), LAST).unwrap();
        assert_eq!(gap_total(&db, "a").unwrap(), 0);
    }

    #[test]
    fn 来源帐号和非法时间不能改写已有证据() {
        let db = Db::in_memory().unwrap();
        advance(&db, "a", "builtin", "g", Some(START), END).unwrap();
        advance(&db, "a", "builtin", "g", Some(NEXT), LAST).unwrap();
        assert!(advance(&db, "a", "playback", "g", Some(START), LAST).is_err());
        advance(&db, "b", "builtin", "g", Some(START), LAST).unwrap();
        mark_read_error(&db, "b", "g", ErrCode::WxDbLocked).unwrap();
        assert!(get(&db, "b", "g").unwrap().unwrap().last_error_code.is_some());
        assert_eq!(gap_total(&db, "b").unwrap(), 0);
        assert!(advance(&db, "a", "builtin", "g", Some(LAST), END).is_err());
        assert!(advance(&db, "a", "builtin", "g", Some("bad"), LAST).is_err());
        assert!(get(&db, "a", "g").unwrap().unwrap().last_error_code.is_none());
        assert_eq!(gap_total(&db, "a").unwrap(), 1);
    }

    #[test]
    fn 来源缺口无效或授权撤销不能前移游标() {
        let db = Db::in_memory().unwrap();
        advance(&db, "a", "builtin", "g", Some(START), END).unwrap();
        let invalid = crate::domain::model::Gap {
            group_id: "g".into(), from_utc: LAST.into(), to_utc: NEXT.into(), reason: "fixture".into()
        };
        assert!(record_check_with_gaps(&db, "a", "builtin", "g", Some(NEXT), LAST, Some(NEXT),
            &[invalid], |_| Ok(())).is_err());
        assert!(record_check_with_gaps(&db, "a", "builtin", "g", Some(NEXT), LAST, Some(NEXT),
            &[], |_| Err(AppError::new(ErrCode::Cancelled))).is_err());
        assert_eq!(get(&db, "a", "g").unwrap().unwrap().cursor_utc.as_deref(), Some(END));
        assert_eq!(gap_total(&db, "a").unwrap(), 0);
    }

    #[test]
    fn 缺口记录后可读回() {
        let db = Db::in_memory().expect("建库");
        advance(&db, "acc", "builtin", "g1", None, "2026-12-12T00:00:00Z").expect("前移");
        add_gap(&db, "acc", "g1", "2026-12-11T00:00:00Z", "2026-12-11T06:00:00Z", "snapshot_miss")
            .expect("记录缺口");
        let gaps = gaps_of(&db, "acc", "g1").expect("读取缺口");
        assert_eq!(gaps.len(), 1);
        assert_eq!(gap_total(&db, "acc").expect("总数"), 1);
    }
}
