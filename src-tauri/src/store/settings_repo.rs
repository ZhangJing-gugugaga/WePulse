//! 键值设置仓储（含 JSON 结构项）。

use crate::config::{self, Defaults};
use crate::error::AppResult;
use crate::store::db::Db;
use crate::util::now_utc;

/// 读取字符串设置，缺省返回 `None`。
pub fn get(db: &Db, key: &str) -> AppResult<Option<String>> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT value FROM setting WHERE key = ?1")?;
        let mut rows = stmt.query([key])?;
        match rows.next()? {
            Some(row) => Ok(Some(row.get::<_, String>(0)?)),
            None => Ok(None),
        }
    })
}

/// 写入字符串设置。
pub fn set(db: &Db, key: &str, value: &str) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO setting(key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            rusqlite::params![key, value, now_utc()],
        )?;
        Ok(())
    })
}

/// 读字符串并给默认值。
pub fn get_or(db: &Db, key: &str, default: &str) -> AppResult<String> {
    Ok(get(db, key)?.unwrap_or_else(|| default.to_string()))
}

/// 读整数。
pub fn get_i64_or(db: &Db, key: &str, default: i64) -> AppResult<i64> {
    Ok(get(db, key)?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(default))
}

/// 写整数。
pub fn set_i64(db: &Db, key: &str, value: i64) -> AppResult<()> {
    set(db, key, &value.to_string())
}

/// 读布尔（存 `"1"` / `"0"`）。
pub fn get_bool_or(db: &Db, key: &str, default: bool) -> AppResult<bool> {
    Ok(get(db, key)?
        .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
        .unwrap_or(default))
}

/// 写布尔。
pub fn set_bool(db: &Db, key: &str, value: bool) -> AppResult<()> {
    set(db, key, if value { "1" } else { "0" })
}

/// 读 JSON 数组（字符串列表）。
pub fn get_string_list(db: &Db, key: &str) -> AppResult<Vec<String>> {
    let raw = get(db, key)?;
    match raw {
        Some(text) => Ok(serde_json::from_str::<Vec<String>>(&text).unwrap_or_default()),
        None => Ok(Vec::new()),
    }
}

/// 写 JSON 数组。
pub fn set_string_list(db: &Db, key: &str, values: &[String]) -> AppResult<()> {
    let text = serde_json::to_string(values)?;
    set(db, key, &text)
}

/// 读 JSON 值（结构型设置）。
pub fn get_json(db: &Db, key: &str) -> AppResult<Option<serde_json::Value>> {
    match get(db, key)? {
        Some(text) => Ok(serde_json::from_str(&text).ok()),
        None => Ok(None),
    }
}

/// 写 JSON 值。
pub fn set_json(db: &Db, key: &str, value: &serde_json::Value) -> AppResult<()> {
    set(db, key, &serde_json::to_string(value)?)
}

/// 一次性写入多个字符串设置（同事务）。
pub fn set_many(db: &Db, items: &[(&str, String)]) -> AppResult<()> {
    db.transaction(|tx| {
        for (key, value) in items {
            tx.execute(
                "INSERT INTO setting(key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![key, value, now_utc()],
            )?;
        }
        Ok(())
    })
}

/// 读取全部设置（诊断与 `cfg_get` 用）。
pub fn all(db: &Db) -> AppResult<std::collections::BTreeMap<String, String>> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT key, value FROM setting ORDER BY key")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut map = std::collections::BTreeMap::new();
        for item in rows {
            let (key, value) = item?;
            map.insert(key, value);
        }
        Ok(map)
    })
}

/// 读灵动岛的「锚点 / 偏移 / 是否减少动效」（多处复用，单一事实源）。
///
/// `island_layout` 命令、托盘唤起、启动摆放都从这里取，避免各自兜底口径不一致。
pub fn island_layout(db: &Db) -> AppResult<(String, f64, bool)> {
    let anchor = get_or(db, config::keys::ISLAND_ANCHOR, Defaults::ISLAND_ANCHOR)?;
    let offset = get_i64_or(db, config::keys::ISLAND_OFFSET, Defaults::ISLAND_OFFSET)? as f64;
    let reduce_motion = get_bool_or(db, config::keys::REDUCE_MOTION, false)?;
    Ok((anchor, offset, reduce_motion))
}

/// 首次运行判定：`meta.firstRunAt` 不存在则视为首次。
pub fn is_first_run(db: &Db) -> AppResult<bool> {
    let exists = db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM meta WHERE key = 'firstRunAt'",
            [],
            |row| row.get::<_, i64>(0),
        )? > 0)
    })?;
    if !exists {
        db.with(|conn| {
            conn.execute(
                "INSERT INTO meta(key, value) VALUES ('firstRunAt', ?1)
                 ON CONFLICT(key) DO NOTHING",
                [now_utc()],
            )?;
            Ok(())
        })?;
        return Ok(true);
    }
    Ok(false)
}

/// 引导步骤（0..5）。
pub fn onboard_step(db: &Db) -> AppResult<i64> {
    Ok(get_i64_or(db, config::keys::ONBOARD_STEP, Defaults::ONBOARD_STEP)?
        .clamp(0, 5))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 键值读写与默认值() {
        let db = Db::in_memory().expect("建库");
        assert_eq!(get_or(&db, "missing", "fallback").expect("读"), "fallback");
        set(&db, "k", "v").expect("写");
        assert_eq!(get(&db, "k").expect("读"), Some("v".to_string()));
        set_bool(&db, "b", true).expect("写布尔");
        assert!(get_bool_or(&db, "b", false).expect("读布尔"));
        set_string_list(&db, "list", &["a".to_string(), "b".to_string()]).expect("写列表");
        assert_eq!(get_string_list(&db, "list").expect("读列表"), vec!["a", "b"]);
    }

    #[test]
    fn 首次运行只判定一次() {
        let db = Db::in_memory().expect("建库");
        assert!(is_first_run(&db).expect("第一次"));
        assert!(!is_first_run(&db).expect("第二次"));
    }
}
