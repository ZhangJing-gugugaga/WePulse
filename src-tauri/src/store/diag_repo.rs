//! 诊断快照仓储（`diag_snapshot`）。
//!
//! 纪律（设计文档 9.4）：快照内容只放结构化计数与错误码，
//! **禁止**写入群名、聊天原文、密钥；生成逻辑在 `runtime/diagnostics.rs` 统一收口。

use crate::error::AppResult;
use crate::store::db::Db;
use crate::util::now_utc;

/// 保存一份诊断快照，返回 id。
pub fn save(db: &Db, id: &str, payload: &serde_json::Value) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO diag_snapshot(id, created_at, payload) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET payload = excluded.payload",
            rusqlite::params![id, now_utc(), payload.to_string()],
        )?;
        Ok(())
    })
}

/// 最近 N 条快照的创建时间。
pub fn recent(db: &Db, limit: i64) -> AppResult<Vec<String>> {
    db.with(|conn| {
        let mut stmt =
            conn.prepare("SELECT created_at FROM diag_snapshot ORDER BY created_at DESC LIMIT ?1")?;
        let rows = stmt.query_map([limit], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 清理旧快照（只保留最近 20 条）。
pub fn prune(db: &Db) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "DELETE FROM diag_snapshot WHERE id NOT IN
               (SELECT id FROM diag_snapshot ORDER BY created_at DESC LIMIT 20)",
            [],
        )?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 快照可保存与读取() {
        let db = Db::in_memory().expect("建库");
        save(&db, "d1", &serde_json::json!({"tables": 17})).expect("保存");
        assert_eq!(recent(&db, 5).expect("读取").len(), 1);
    }
}
