//! 群仓储（`chat_group` 表）。

use crate::error::AppResult;
use crate::store::db::Db;
use crate::util::now_utc;

/// 群一行。
#[derive(Debug, Clone)]
pub struct GroupRow {
    pub id: String,
    pub name: String,
    pub member_count: Option<i64>,
    pub selected: bool,
    pub paused: bool,
    pub policy: String,
    pub my_aliases: Vec<String>,
}

/// 批量写入探测到的群（保留用户已设的 selected/paused/policy/aliases）。
pub fn upsert_discovered(
    db: &Db,
    account_id: &str,
    groups: &[(String, String, Option<i64>)],
) -> AppResult<usize> {
    db.transaction(|tx| {
        let now = now_utc();
        let mut count = 0;
        for (id, name, member_count) in groups {
            let changed = tx.execute(
                "INSERT INTO chat_group(id, account_id, name, member_count, selected, paused, policy,
                                        my_aliases, first_seen_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 0, 0, 'all', '[]', ?5, ?5)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name,
                   member_count = COALESCE(excluded.member_count, chat_group.member_count),
                   updated_at = excluded.updated_at WHERE chat_group.account_id=excluded.account_id",
                rusqlite::params![id, account_id, name, member_count, now],
            )?;
            if changed == 0 {
                return Err(crate::error::AppError::new(crate::error::ErrCode::InvalidArg)
                    .detail("另一帐号已登记同一群，请先核对帐号"));
            }
            count += 1;
        }
        Ok(count)
    })
}

fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GroupRow> {
    let aliases: String = row.get(6)?;
    Ok(GroupRow {
        id: row.get(0)?,
        name: row.get(1)?,
        member_count: row.get(2)?,
        selected: row.get::<_, i64>(3)? == 1,
        paused: row.get::<_, i64>(4)? == 1,
        policy: row.get(5)?,
        my_aliases: serde_json::from_str(&aliases).unwrap_or_default(),
    })
}

/// 列出全部群。
pub fn list(db: &Db) -> AppResult<Vec<GroupRow>> {
    scoped_list(db, None)
}

pub fn list_for(db: &Db, account: &str) -> AppResult<Vec<GroupRow>> {
    scoped_list(db, Some(account))
}

pub fn selected_for(db: &Db, account: &str) -> AppResult<Vec<GroupRow>> {
    Ok(list_for(db, account)?.into_iter()
        .filter(|group| group.selected && !group.paused && !matches!(group.policy.as_str(), "paused" | "intelOnly"))
        .collect())
}

fn scoped_list(db: &Db, account: Option<&str>) -> AppResult<Vec<GroupRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, member_count, selected, paused, policy, my_aliases
             FROM chat_group WHERE (?1 IS NULL OR account_id=?1) ORDER BY name",
        )?;
        let rows = stmt.query_map([account], map_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 已选群（读取范围）。
pub fn selected(db: &Db) -> AppResult<Vec<GroupRow>> {
    Ok(list(db)?
        .into_iter()
        .filter(|group| group.selected && !group.paused && !matches!(group.policy.as_str(), "paused" | "intelOnly"))
        .collect())
}

/// 单个群。
pub fn get(db: &Db, group_id: &str) -> AppResult<Option<GroupRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, member_count, selected, paused, policy, my_aliases
             FROM chat_group WHERE id = ?1",
        )?;
        let mut rows = stmt.query([group_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_row(row)?)),
            None => Ok(None),
        }
    })
}

/// 应用选群变更。
pub fn apply_selection(
    db: &Db,
    group_id: &str,
    selected: Option<bool>,
    paused: Option<bool>,
    policy: Option<&str>,
    my_aliases: Option<&[String]>,
) -> AppResult<()> {
    db.with(|conn| {
        if let Some(selected) = selected {
            conn.execute(
                "UPDATE chat_group SET selected = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![group_id, i64::from(selected), now_utc()],
            )?;
        }
        if let Some(paused) = paused {
            conn.execute(
                "UPDATE chat_group SET paused = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![group_id, i64::from(paused), now_utc()],
            )?;
        }
        if let Some(policy) = policy {
            conn.execute(
                "UPDATE chat_group SET policy = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![group_id, policy, now_utc()],
            )?;
        }
        if let Some(aliases) = my_aliases {
            let text = serde_json::to_string(aliases).unwrap_or_else(|_| "[]".to_string());
            conn.execute(
                "UPDATE chat_group SET my_aliases = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![group_id, text, now_utc()],
            )?;
        }
        Ok(())
    })
}

/// 群名（缺省回退到 id）。
pub fn name_of(db: &Db, group_id: &str) -> AppResult<String> {
    Ok(get(db, group_id)?
        .map(|group| group.name)
        .unwrap_or_else(|| group_id.to_string()))
}

/// 删除群记录（S16 移除群）。
pub fn delete(db: &Db, group_id: &str) -> AppResult<()> {
    db.with(|conn| {
        conn.execute("DELETE FROM chat_group WHERE id = ?1", [group_id])?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    #[test]
    fn 重新探测不覆盖用户选群与别名() {
        let db = Db::in_memory().expect("建库");
        let groups = vec![("g1".to_string(), "项目群".to_string(), Some(12))];
        upsert_discovered(&db, "acc", &groups).expect("首次写入");
        apply_selection(&db, "g1", Some(true), None, Some("taskOnly"), Some(&["小寇".to_string()]))
            .expect("应用选群");
        upsert_discovered(&db, "acc", &groups).expect("再次写入");
        let group = get(&db, "g1").expect("查询").expect("存在");
        assert!(group.selected);
        assert_eq!(group.policy, "taskOnly");
        assert_eq!(group.my_aliases, vec!["小寇"]);
        assert_eq!(selected(&db).expect("已选").len(), 1);
    }
}
