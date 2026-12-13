//! 规则仓储（`reject_rule`）：非我任务 / 忽略此类 / 转出。

use crate::domain::model::RejectRule;
use crate::error::AppResult;
use crate::store::db::Db;
use crate::util::now_utc;

/// 规则种类常量。
pub mod kind {
    pub const NOT_MINE_MSG: &str = "not_mine_msg";
    pub const NOT_MINE_PATTERN: &str = "not_mine_pattern";
    pub const IGNORE_KIND: &str = "ignore_kind";
    pub const TRANSFER_OUT: &str = "transfer_out";
}

/// 新增规则。
pub fn insert(
    db: &Db,
    id: &str,
    account_id: &str,
    group_id: Option<&str>,
    rule_kind: &str,
    pattern: Option<&str>,
    scope: &str,
) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO reject_rule(id, account_id, group_id, kind, pattern, scope, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET revoked_at = NULL",
            rusqlite::params![id, account_id, group_id, rule_kind, pattern, scope, now_utc()],
        )?;
        Ok(())
    })
}

/// 撤销规则。
pub fn revoke(db: &Db, rule_id: &str) -> AppResult<bool> {
    db.with(|conn| {
        let changed = conn.execute(
            "UPDATE reject_rule SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL",
            rusqlite::params![rule_id, now_utc()],
        )?;
        Ok(changed > 0)
    })
}

/// 当前帐号的单条规则。不可用其他帐号的 ID 修改撤销状态。
pub fn revoke_for(db: &Db, account: &str, id: &str) -> AppResult<bool> {
    db.with(|conn| Ok(conn.execute(
        "UPDATE reject_rule SET revoked_at=?3 WHERE account_id=?1 AND id=?2 AND revoked_at IS NULL",
        rusqlite::params![account, id, now_utc()],
    )? > 0))
}

pub fn active_for(db: &Db, account: &str) -> AppResult<Vec<RejectRule>> {
    scoped_rules(db, Some(account), true)
}

pub fn list_for(db: &Db, account: &str) -> AppResult<Vec<RejectRule>> {
    scoped_rules(db, Some(account), false)
}

pub fn active(db: &Db) -> AppResult<Vec<RejectRule>> {
    scoped_rules(db, None, true)
}

fn scoped_rules(db: &Db, account: Option<&str>, active_only: bool) -> AppResult<Vec<RejectRule>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, kind, group_id, pattern, scope, created_at, revoked_at
             FROM reject_rule WHERE (?1 IS NULL OR account_id=?1) AND (?2=0 OR revoked_at IS NULL) ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map(rusqlite::params![account,active_only], |row| {
            Ok(RejectRule {
                id: row.get(0)?,
                kind: row.get(1)?,
                group_id: row.get(2)?,
                pattern: row.get(3)?,
                scope: row.get(4)?,
                created_at: row.get(5)?,
                revoked_at: row.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 命中判断：给定的群 + 原文是否被「忽略此类」规则覆盖。
pub fn is_ignored(db: &Db, group_id: &str, text: &str) -> AppResult<bool> {
    let rules = active(db)?;
    for rule in rules {
        if rule.kind != kind::IGNORE_KIND && rule.kind != kind::NOT_MINE_PATTERN {
            continue;
        }
        match rule.scope.as_str() {
            "group" => {
                if rule.group_id.as_deref() != Some(group_id) {
                    continue;
                }
            }
            "account" => {}
            _ => continue,
        }
        match rule.pattern.as_deref() {
            Some(pattern) if !pattern.trim().is_empty() => {
                if text.contains(pattern.trim()) {
                    return Ok(true);
                }
            }
            _ => {}
        }
    }
    Ok(false)
}

/// 估计「忽略此类」会影响多少现有待办（设计文档 5.1：先给影响范围）。
pub fn count_matching_todos(db: &Db, pattern: &str, group_id: Option<&str>) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM todo
             WHERE status NOT IN ('done','closed','rejected','archived')
               AND (?1 IS NULL OR group_id = ?1)
               AND title LIKE ?2",
            rusqlite::params![group_id, format!("%{}%", pattern.trim())],
            |row| row.get(0),
        )?)
    })
}

pub fn list_all(db: &Db) -> AppResult<Vec<RejectRule>> {
    scoped_rules(db, None, false)
}

pub fn count_matching_for(db: &Db, account: &str, pattern: &str, group_id: Option<&str>) -> AppResult<i64> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT title FROM todo WHERE account_id = ?1
            AND (?2 IS NULL OR group_id = ?2)
            AND status NOT IN ('done','closed','rejected','archived')")?;
        let rows = stmt.query_map(rusqlite::params![account, group_id], |row| row.get::<_,String>(0))?;
        let expected = crate::util::normalize_title(pattern);
        let mut count = 0;
        for row in rows {
            if crate::util::normalize_title(&row?) == expected { count += 1; }
        }
        Ok(count)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 规则可撤销且按作用域命中() {
        let db = Db::in_memory().expect("建库");
        insert(&db, "r1", "acc", Some("g1"), kind::IGNORE_KIND, Some("拼单"), "group").expect("写入");
        assert!(is_ignored(&db, "g1", "群里有拼单消息").expect("判断"));
        assert!(!is_ignored(&db, "g2", "群里有拼单消息").expect("判断"));
        assert!(revoke(&db, "r1").expect("撤销"));
        assert!(!is_ignored(&db, "g1", "群里有拼单消息").expect("判断"));
        assert!(active(&db).expect("活跃").is_empty());
    }
}
