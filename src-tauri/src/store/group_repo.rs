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
            tx.execute(
                "INSERT INTO chat_group(id, account_id, name, member_count, selected, paused, policy,
                                        my_aliases, first_seen_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 0, 0, 'all', '[]', ?5, ?5)
                 ON CONFLICT(account_id, id) DO UPDATE SET name = excluded.name,
                   member_count = COALESCE(excluded.member_count, chat_group.member_count),
                   updated_at = excluded.updated_at",
                rusqlite::params![id, account_id, name, member_count, now],
            )?;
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

pub fn selected_for(db: &Db, account: &str) -> AppResult<Vec<GroupRow>> {
    Ok(list_for(db, account)?.into_iter()
        .filter(|group| group.selected && !group.paused && !matches!(group.policy.as_str(), "paused" | "intelOnly"))
        .collect())
}

pub fn list_for(db: &Db, account: &str) -> AppResult<Vec<GroupRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, member_count, selected, paused, policy, my_aliases
             FROM chat_group WHERE account_id=?1 ORDER BY name",
        )?;
        let rows = stmt.query_map([account], map_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 单个群。
pub fn get(db: &Db, account: &str, group_id: &str) -> AppResult<Option<GroupRow>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, member_count, selected, paused, policy, my_aliases
             FROM chat_group WHERE account_id = ?1 AND id = ?2",
        )?;
        let mut rows = stmt.query([account, group_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_row(row)?)),
            None => Ok(None),
        }
    })
}

/// 应用选群变更。
pub fn apply_selection(
    db: &Db,
    account: &str,
    group_id: &str,
    selected: Option<bool>,
    paused: Option<bool>,
    policy: Option<&str>,
    my_aliases: Option<&[String]>,
) -> AppResult<()> {
    let aliases = my_aliases.map(serde_json::to_string).transpose()?;
    db.with(|conn| {
        let changed = conn.execute(
            "UPDATE chat_group SET selected=coalesce(?3,selected), paused=coalesce(?4,paused),
             policy=coalesce(?5,policy), my_aliases=coalesce(?6,my_aliases), updated_at=?7
             WHERE id=?1 AND account_id=?2",
            rusqlite::params![group_id, account, selected, paused, policy, aliases, now_utc()],
        )?;
        if changed != 1 {
            return Err(crate::error::AppError::new(crate::error::ErrCode::NotFound));
        }
        Ok(())
    })
}

/// 群名（缺省回退到 id）。
pub fn name_of(db: &Db, account: &str, group_id: &str) -> AppResult<String> {
    Ok(get(db, account, group_id)?
        .map(|group| group.name)
        .unwrap_or_else(|| group_id.to_string()))
}

/// 删除群记录（S16 移除群）。
pub fn delete(db: &Db, account: &str, group_id: &str) -> AppResult<()> {
    db.with(|conn| {
        conn.execute("DELETE FROM chat_group WHERE account_id=?1 AND id=?2", [account, group_id])?;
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
        apply_selection(&db, "acc", "g1", Some(true), None, Some("taskOnly"), Some(&["小寇".to_string()]))
            .expect("应用选群");
        upsert_discovered(&db, "acc", &groups).expect("再次写入");
        let group = get(&db, "acc", "g1").expect("查询").expect("存在");
        assert!(group.selected);
        assert_eq!(group.policy, "taskOnly");
        assert_eq!(group.my_aliases, vec!["小寇"]);
        assert_eq!(selected_for(&db, "acc").expect("已选").len(), 1);
    }
}
