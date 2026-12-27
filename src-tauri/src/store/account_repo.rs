//! 帐号仓储（`account` 表）。

use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::store::db::Db;
use crate::util::now_utc;

/// 帐号视图。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRow {
    pub id: String,
    pub display_name: String,
    pub wx_version: Option<String>,
    pub storage_root: Option<String>,
    pub detected_at: String,
    pub last_ok_read_at: Option<String>,
}

fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AccountRow> {
    Ok(AccountRow {
        id: row.get(0)?,
        display_name: row.get(1)?,
        wx_version: row.get(2)?,
        storage_root: row.get(3)?,
        detected_at: row.get(4)?,
        last_ok_read_at: row.get(5)?,
    })
}

/// 写入/更新帐号（探测结果）。
pub fn upsert(db: &Db, id: &str, display_name: &str, wx_version: Option<&str>, storage_root: Option<&str>) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO account(id, display_name, wx_version, storage_root, detected_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name,
               wx_version = excluded.wx_version, storage_root = excluded.storage_root,
               detected_at = excluded.detected_at",
            rusqlite::params![id, display_name, wx_version, storage_root, now_utc()],
        )?;
        Ok(())
    })
}

/// 列出在本机登记过的帐号。路径仅留在后端。
pub fn list(db:&Db)->AppResult<Vec<AccountRow>>{
    db.with(|c|{
        let mut stmt=c.prepare("SELECT id,display_name,wx_version,storage_root,detected_at,last_ok_read_at FROM account ORDER BY detected_at DESC,id")?;
        let rows=stmt.query_map([],map_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}

/// 优先恢复用户上次选择，兼容只记录最近探测时间的旧版。

pub fn current(db: &Db) -> AppResult<Option<AccountRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, display_name, wx_version, storage_root, detected_at, last_ok_read_at
             FROM account ORDER BY CASE WHEN id=(SELECT value FROM setting WHERE key='account.current') THEN 0 ELSE 1 END,
             detected_at DESC,id LIMIT 1",
        )?;
        let mut rows = stmt.query([])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_row(row)?)),
            None => Ok(None),
        }
    })
}

/// 记录一次成功读取时间。
pub fn mark_read_ok(db: &Db, account_id: &str) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "UPDATE account SET last_ok_read_at = ?2 WHERE id = ?1",
            rusqlite::params![account_id, now_utc()],
        )?;
        Ok(())
    })
}

/// 是否有任何帐号（首次引导用）。
pub fn any(db: &Db) -> AppResult<bool> {
    db.with(|conn| {
        Ok(conn.query_row("SELECT COUNT(*) FROM account", [], |row| row.get::<_, i64>(0))? > 0)
    })
}

/// 帐号 id 脱敏：只留前 3 位与后 2 位。
pub fn mask_id(id: &str) -> String {
    let chars: Vec<char> = id.chars().collect();
    if chars.len() <= 5 {
        return "wxid_***".to_string();
    }
    let head: String = chars.iter().take(3).collect();
    let tail: String = chars.iter().skip(chars.len() - 2).collect();
    format!("{head}***{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 帐号可写入并保留最近读取时间() {
        let db = Db::in_memory().expect("建库");
        upsert(&db, "wxid_abc12345", "小寇", Some("4.2.0.53"), Some("D:/wx")).expect("写入");
        let row = current(&db).expect("查询").expect("存在");
        assert_eq!(row.display_name, "小寇");
        mark_read_ok(&db, "wxid_abc12345").expect("记录时间");
        let row = current(&db).expect("查询").expect("存在");
        assert!(row.last_ok_read_at.is_some());
    }

    #[test]
    fn 帐号脱敏不泄露全量() {
        assert_eq!(mask_id("wxid_abcdefg"), "wxi***fg");
        assert_eq!(mask_id("abc"), "wxid_***");
    }
}
