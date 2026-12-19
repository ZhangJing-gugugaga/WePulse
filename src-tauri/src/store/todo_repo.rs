//! 待办仓储（`todo` / `todo_source` / `todo_event`）。

use crate::domain::model::{
    Bucket, Origin, OwnerKind, SourceRole, Todo, TodoSource, TodoStatus, Urgency,
};
use crate::error::{AppError, AppResult, ErrCode};
use crate::store::db::{Db, QueryDb};
use crate::util::{now_utc, to_local_string};

const COLUMNS: &str = "id, account_id, group_id, title, action_text, origin, owner_kind, owner_name,
 status, bucket, due_at_utc, due_at_local, due_has_clock, due_raw, remind_at_utc,
 postpone_until_utc, urgency, priority, must_read, model_confirmed, confidence, merge_key,
 dedupe_hash, pinned_note, sort_key, created_at, updated_at, done_at, done_by, last_action_at,
 archive_before, merged_into, closed_reason";

fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Todo> {
    Ok(Todo {
        id: row.get(0)?,
        account_id: row.get(1)?,
        group_id: row.get(2)?,
        title: row.get(3)?,
        action_text: row.get(4)?,
        origin: Origin::from_str(&row.get::<_, String>(5)?),
        owner_kind: OwnerKind::from_str(&row.get::<_, String>(6)?),
        owner_name: row.get(7)?,
        status: TodoStatus::from_str(&row.get::<_, String>(8)?),
        bucket: Bucket::from_str(&row.get::<_, String>(9)?).unwrap_or(Bucket::Mine),
        due_at_utc: row.get(10)?,
        due_at_local: row.get(11)?,
        due_has_clock: row.get::<_, i64>(12)? == 1,
        due_raw: row.get(13)?,
        remind_at_utc: row.get(14)?,
        postpone_until_utc: row.get(15)?,
        urgency: Urgency::from_str(&row.get::<_, String>(16)?),
        priority: row.get(17)?,
        must_read: row.get::<_, i64>(18)? == 1,
        model_confirmed: row.get::<_, i64>(19)? == 1,
        confidence: row.get(20)?,
        merge_key: row.get(21)?,
        dedupe_hash: row.get(22)?,
        pinned_note: row.get::<_, i64>(23)? == 1,
        sort_key: row.get(24)?,
        created_at: row.get(25)?,
        updated_at: row.get(26)?,
        done_at: row.get(27)?,
        done_by: row.get(28)?,
        last_action_at: row.get(29)?,
        archive_before: row.get(30)?,
        merged_into: row.get(31)?,
        closed_reason: row.get(32)?,
        sources: Vec::new(),
    })
}

/// 插入待办（同一 `dedupe_hash` 活跃态唯一）。
pub fn insert(db: &impl QueryDb, todo: &Todo) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            &format!(
                "INSERT INTO todo({COLUMNS})
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                         ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30,
                         ?31, ?32, ?33)"
            ),
            rusqlite::params![
                todo.id,
                todo.account_id,
                todo.group_id,
                todo.title,
                todo.action_text,
                todo.origin.as_str(),
                todo.owner_kind.as_str(),
                todo.owner_name,
                todo.status.as_str(),
                todo.bucket.as_str(),
                todo.due_at_utc,
                todo.due_at_local,
                i64::from(todo.due_has_clock),
                todo.due_raw,
                todo.remind_at_utc,
                todo.postpone_until_utc,
                todo.urgency.as_str(),
                todo.priority,
                i64::from(todo.must_read),
                i64::from(todo.model_confirmed),
                todo.confidence,
                todo.merge_key,
                todo.dedupe_hash,
                i64::from(todo.pinned_note),
                todo.sort_key,
                todo.created_at,
                todo.updated_at,
                todo.done_at,
                todo.done_by,
                todo.last_action_at,
                todo.archive_before,
                todo.merged_into,
                todo.closed_reason,
            ],
        )?;
        Ok(())
    })
}

/// 读取单个待办（含来源）。
pub fn get(db: &impl QueryDb, id: &str) -> AppResult<Option<Todo>> {
    let todo = db.with(|conn| {
        let sql = format!("SELECT {COLUMNS} FROM todo WHERE id = ?1");
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query([id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_row(row)?)),
            None => Ok(None),
        }
    })?;
    match todo {
        Some(mut todo) => {
            todo.sources = sources_of(db, id)?;
            Ok(Some(todo))
        }
        None => Ok(None),
    }
}

/// 必须存在，否则 `NOT_FOUND`。
pub fn require(db: &impl QueryDb, id: &str) -> AppResult<Todo> {
    get(db, id)?.ok_or_else(|| AppError::new(ErrCode::NotFound).detail(format!("todo:{id}")))
}

/// 待办来源列表。
pub fn sources_of(db: &impl QueryDb, todo_id: &str) -> AppResult<Vec<TodoSource>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT msg_dedupe_key, role, quote_text, sent_at_utc FROM todo_source
             WHERE todo_id = ?1 ORDER BY COALESCE(sent_at_utc,added_at), id",
        )?;
        let rows = stmt.query_map([todo_id], |row| {
            Ok(TodoSource {
                msg_dedupe_key: row.get(0)?,
                role: SourceRole::from_str(&row.get::<_, String>(1)?),
                quote_text: row.get(2)?,
                sent_at_utc: row.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 追加来源（`(todo_id, dedupe_key, role)` 唯一，重复忽略）。
pub fn add_source(db: &impl QueryDb, todo_id: &str, source: &TodoSource, msg_id: Option<i64>) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO todo_source(todo_id, msg_id, msg_dedupe_key, role, quote_text, sent_at_utc, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(todo_id, msg_dedupe_key, role) DO NOTHING",
            rusqlite::params![
                todo_id,
                msg_id,
                source.msg_dedupe_key,
                source.role.as_str(),
                source.quote_text,
                source.sent_at_utc,
                now_utc(),
            ],
        )?;
        Ok(())
    })
}

/// 记录待办事件。
pub fn add_event(db: &impl QueryDb, todo_id: &str, kind: &str, payload: &serde_json::Value) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO todo_event(todo_id, kind, payload, at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![todo_id, kind, payload.to_string(), now_utc()],
        )?;
        Ok(())
    })
}

/// 事件列表。
pub fn events_of(db: &impl QueryDb, todo_id: &str) -> AppResult<Vec<(String, String, serde_json::Value)>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT kind, at, payload FROM todo_event WHERE todo_id = ?1 ORDER BY at ASC, id ASC",
        )?;
        let rows = stmt.query_map([todo_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (kind, at, payload) = row?;
            let value = serde_json::from_str(&payload).unwrap_or(serde_json::Value::Null);
            out.push((kind, at, value));
        }
        Ok(out)
    })
}

/// 列表查询。
pub fn list(
    db: &Db,
    bucket: Option<Bucket>,
    include_done: bool,
    limit: i64,
    offset: i64,
) -> AppResult<(Vec<Todo>, i64)> {
    list_for(db, None, bucket, include_done, limit, offset)
}

pub fn require_for(db: &Db, account: &str, id: &str) -> AppResult<Todo> {
    let todo = require(db, id)?;
    if todo.account_id != "local:manual" && (account.is_empty() || todo.account_id != account) {
        return Err(AppError::new(ErrCode::NotFound));
    }
    Ok(todo)
}

pub fn list_for(db: &Db, account: Option<&str>, bucket: Option<Bucket>, include_done: bool,
    limit: i64, offset: i64) -> AppResult<(Vec<Todo>, i64)> {
    let bucket_text = bucket.map(|value| value.as_str().to_string());
    let rows = db.with(|conn| {
        let sql = format!(
            "SELECT {COLUMNS} FROM todo
             WHERE (?3 IS NULL OR account_id = ?3 OR account_id='local:manual') AND (?1 IS NULL OR bucket = ?1) AND (?1 IS NULL OR status != 'rejected')
               AND (?2 = 1 OR status NOT IN ('done','closed','rejected','archived'))
             ORDER BY CASE WHEN ((due_has_clock=1 AND julianday(due_at_utc)<julianday('now'))
                OR (due_has_clock=0 AND date(due_at_utc,'localtime')<date('now','localtime')))
                AND status NOT IN ('done','closed','archived') THEN 0 ELSE 1 END,
                CASE WHEN due_has_clock=0 AND sort_key=0 THEN 2 ELSE sort_key END ASC, COALESCE(due_at_utc, '9999') ASC, created_at ASC, id ASC
             LIMIT ?4 OFFSET ?5"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mapped = stmt.query_map(
            rusqlite::params![bucket_text, i64::from(include_done), account, limit, offset],
            map_row,
        )?;
        let mut out = Vec::new();
        for row in mapped {
            out.push(row?);
        }
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM todo
             WHERE (?3 IS NULL OR account_id = ?3 OR account_id='local:manual') AND (?1 IS NULL OR bucket = ?1) AND (?1 IS NULL OR status != 'rejected')
               AND (?2 = 1 OR status NOT IN ('done','closed','rejected','archived'))",
            rusqlite::params![bucket_text, i64::from(include_done), account],
            |row| row.get(0),
        )?;
        Ok((out, total))
    })?;

    let (mut items, total) = rows;
    for item in &mut items {
        item.sources = sources_of(db, &item.id)?;
    }
    Ok((items, total))
}

/// 便签启动只需要窗口标识，标题和详情由便签在显示时按账号读取。
pub(crate) fn pinned_ids(db: &Db, account: &str) -> AppResult<Vec<String>> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT id FROM todo
            WHERE pinned_note=1 AND (account_id='local:manual' OR (?1<>'' AND account_id=?1))
            AND status IN ('open','confirmPending','suspectDone','suspectTransferred')
            ORDER BY sort_key, COALESCE(due_at_utc,'9999'), created_at, id")?;
        let rows = stmt.query_map([account], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}

/// 提醒只查当前仍有权处理的候选，不装载来源链。派发前用同一条件按 ID 复查。
pub(crate) fn reminder_candidates(db: &Db, account: &str, id: Option<&str>) -> AppResult<Vec<Todo>> {
    db.with(|conn| {
        let target = if id.is_some() { "id = ?3 AND" } else { "" };
        let sql = format!("SELECT {COLUMNS} FROM todo
            WHERE {target} status IN ('open','confirmPending','suspectDone','suspectTransferred')
            AND (postpone_until_utc IS NOT NULL OR urgency='high'
                OR (due_has_clock=1 AND due_at_utc IS NOT NULL))
            AND ((account_id='local:manual' AND group_id IS NULL AND origin='manual')
                OR (?1<>'' AND account_id=?1 AND group_id IS NOT NULL
                    AND EXISTS (SELECT 1 FROM setting WHERE key=?2 AND lower(value) IN ('1','true'))
                    AND EXISTS (SELECT 1 FROM chat_group g WHERE g.id=todo.group_id
                        AND g.account_id=todo.account_id AND g.selected=1 AND g.paused=0
                        AND g.policy IN ('all','taskOnly'))))
            ORDER BY sort_key, COALESCE(due_at_utc,'9999'), created_at, id");
        let mut stmt = conn.prepare_cached(&sql)?;
        let key = crate::config::keys::NOTICE_WX;
        let rows = match id {
            Some(id) => stmt.query_map([account, key, id], map_row)?,
            None => stmt.query_map([account, key], map_row)?,
        };
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}

/// 各桶计数与过期数。
pub fn counts(db: &Db) -> AppResult<(std::collections::BTreeMap<String, i64>, i64)> {
    counts_for(db, None)
}

pub fn counts_for(db: &Db, account: Option<&str>) -> AppResult<(std::collections::BTreeMap<String, i64>, i64)> {
    db.with(|conn| {
        let mut map = std::collections::BTreeMap::new();
        for bucket in Bucket::ALL {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM todo WHERE bucket = ?1 AND status != 'rejected' AND (?2 IS NULL OR account_id=?2 OR account_id='local:manual')
                 AND (?1 = 'archived' OR status NOT IN ('done','closed','archived'))",
                rusqlite::params![bucket.as_str(),account],
                |row| row.get(0),
            )?;
            map.insert(bucket.as_str().to_string(), count);
        }
        let now = now_utc();
        let overdue: i64 = conn.query_row(
            "SELECT COUNT(*) FROM todo
             WHERE status IN ('open','confirmPending','suspectDone','suspectTransferred')
               AND (?2 IS NULL OR account_id=?2 OR account_id='local:manual') AND due_at_utc IS NOT NULL
               AND ((due_has_clock=1 AND julianday(due_at_utc)<julianday(?1))
                 OR (due_has_clock=0 AND date(due_at_utc,'localtime')<date(?1,'localtime')))",
            rusqlite::params![now,account],
            |row| row.get(0),
        )?;
        Ok((map, overdue))
    })
}

/// 更新状态（并记录动作时间）。
pub fn set_status(db: &impl QueryDb, id: &str, status: TodoStatus, done_by: Option<&str>) -> AppResult<()> {
    let now = now_utc();
    db.with(|conn| {
        conn.execute(
            "UPDATE todo SET status = ?2, bucket = CASE WHEN ?2 = 'open' AND owner_kind = 'other'
                             THEN 'followUp' ELSE ?3 END, updated_at = ?4, last_action_at = ?4,
                             done_at = CASE WHEN ?2 IN ('done','closed','rejected','archived')
                                            THEN COALESCE(done_at, ?4) ELSE NULL END,
                             done_by = ?5
             WHERE id = ?1",
            rusqlite::params![id, status.as_str(), bucket_of_status(status).as_str(), now, done_by],
        )?;
        Ok(())
    })
}

/// 由状态派生的桶（不做冗余存储）。
pub fn bucket_of_status(status: TodoStatus) -> Bucket {
    match status {
        TodoStatus::Open => Bucket::Mine,
        TodoStatus::ConfirmPending => Bucket::Confirm,
        TodoStatus::SuspectDone | TodoStatus::SuspectTransferred => Bucket::Mine,
        TodoStatus::Done | TodoStatus::Closed | TodoStatus::Rejected | TodoStatus::Archived => {
            Bucket::Archived
        }
    }
}

/// 通用字段更新（用 SQL 片段，调用方只传白名单字段）。
pub struct Patch<'a> {
    pub title: Option<&'a str>,
    pub due_at_utc: Option<Option<&'a str>>,
    pub due_at_local: Option<Option<&'a str>>,
    pub due_has_clock: Option<bool>,
    pub due_raw: Option<Option<&'a str>>,
    pub owner_kind: Option<OwnerKind>,
    pub owner_name: Option<Option<&'a str>>,
    pub bucket: Option<Bucket>,
    pub urgency: Option<Urgency>,
    pub must_read: Option<bool>,
    pub model_confirmed: Option<bool>,
    pub pinned_note: Option<bool>,
    pub sort_key: Option<f64>,
    pub remind_at_utc: Option<Option<&'a str>>,
    pub postpone_until_utc: Option<Option<&'a str>>,
    pub action_text: Option<Option<&'a str>>,
    pub merge_key: Option<Option<&'a str>>,
    pub closed_reason: Option<Option<&'a str>>,
    pub merged_into: Option<Option<&'a str>>,
    pub touch_action: bool,
}

impl<'a> Default for Patch<'a> {
    fn default() -> Self {
        Self {
            title: None,
            due_at_utc: None,
            due_at_local: None,
            due_has_clock: None,
            due_raw: None,
            owner_kind: None,
            owner_name: None,
            bucket: None,
            urgency: None,
            must_read: None,
            model_confirmed: None,
            pinned_note: None,
            sort_key: None,
            remind_at_utc: None,
            postpone_until_utc: None,
            action_text: None,
            merge_key: None,
            closed_reason: None,
            merged_into: None,
            touch_action: true,
        }
    }
}

/// 应用字段补丁。
pub fn apply_patch(db: &impl QueryDb, id: &str, patch: Patch<'_>) -> AppResult<()> {
    let now = now_utc();
    db.with(|conn| {
        let mut sets: Vec<String> = Vec::new();
        let mut values: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        macro_rules! push_str {
            ($field:expr, $column:expr) => {
                if let Some(value) = $field {
                    sets.push(format!("{column} = ?", column = $column));
                    values.push(Box::new(value.map(|inner| inner.to_string())));
                }
            };
        }

        if let Some(title) = patch.title {
            sets.push("title = ?".to_string());
            values.push(Box::new(title.to_string()));
        }
        push_str!(patch.due_at_utc, "due_at_utc");
        push_str!(patch.due_at_local, "due_at_local");
        if let Some(has_clock) = patch.due_has_clock {
            sets.push("due_has_clock = ?".to_string());
            values.push(Box::new(i64::from(has_clock)));
        }
        push_str!(patch.due_raw, "due_raw");
        if let Some(owner_kind) = patch.owner_kind {
            sets.push("owner_kind = ?".to_string());
            values.push(Box::new(owner_kind.as_str().to_string()));
        }
        push_str!(patch.owner_name, "owner_name");
        if let Some(bucket) = patch.bucket {
            sets.push("bucket = ?".to_string());
            values.push(Box::new(bucket.as_str().to_string()));
        }
        if let Some(urgency) = patch.urgency {
            sets.push("urgency = ?".to_string());
            values.push(Box::new(urgency.as_str().to_string()));
        }
        if let Some(must_read) = patch.must_read {
            sets.push("must_read = ?".to_string());
            values.push(Box::new(i64::from(must_read)));
        }
        if let Some(model_confirmed) = patch.model_confirmed {
            sets.push("model_confirmed = ?".to_string());
            values.push(Box::new(i64::from(model_confirmed)));
        }
        if let Some(pinned) = patch.pinned_note {
            sets.push("pinned_note = ?".to_string());
            values.push(Box::new(i64::from(pinned)));
        }
        if let Some(sort_key) = patch.sort_key {
            sets.push("sort_key = ?".to_string());
            values.push(Box::new(sort_key));
        }
        push_str!(patch.remind_at_utc, "remind_at_utc");
        push_str!(patch.postpone_until_utc, "postpone_until_utc");
        push_str!(patch.action_text, "action_text");
        push_str!(patch.merge_key, "merge_key");
        push_str!(patch.closed_reason, "closed_reason");
        push_str!(patch.merged_into, "merged_into");

        sets.push("updated_at = ?".to_string());
        values.push(Box::new(now.clone()));
        if patch.touch_action {
            sets.push("last_action_at = ?".to_string());
            values.push(Box::new(now.clone()));
        }

        let sql = format!("UPDATE todo SET {} WHERE id = ?", sets.join(", "));
        values.push(Box::new(id.to_string()));
        let refs: Vec<&dyn rusqlite::ToSql> = values.iter().map(|value| value.as_ref()).collect();
        conn.execute(&sql, refs.as_slice())?;
        Ok(())
    })
}

/// 按活跃态查找同 `dedupe_hash` 的待办（合并用）。
pub fn find_active_by_hash(db: &impl QueryDb, account_id: &str, dedupe_hash: &str) -> AppResult<Option<String>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM todo WHERE account_id = ?1 AND (dedupe_hash = ?2 OR merge_key = ?2)
             AND status NOT IN ('done','closed','rejected','archived') LIMIT 1",
        )?;
        let mut rows = stmt.query(rusqlite::params![account_id, dedupe_hash])?;
        match rows.next()? {
            Some(row) => Ok(Some(row.get(0)?)),
            None => Ok(None),
        }
    })
}

/// 跨群合并要求稳定的发送者 ID，昵称或标题相同不构成身份依据。
pub fn find_cross_group_candidate(
    db: &impl QueryDb,
    account: &str,
    message: &crate::domain::model::RawMessage,
    owner: OwnerKind,
    owner_name: Option<&str>,
    title: &str,
) -> AppResult<Option<String>> {
    let Some(sender) = message.sender_id.as_deref().filter(|v| !v.trim().is_empty()) else {
        return Ok(None);
    };
    if owner == OwnerKind::Unknown || (owner == OwnerKind::Other && owner_name.unwrap_or("").is_empty()) {
        return Ok(None);
    }
    let Some(sent) = crate::util::parse_iso_utc(&message.sent_at_utc) else { return Ok(None); };
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT t.id, t.title, m.sent_at_utc FROM todo t
             JOIN todo_source s ON s.todo_id=t.id AND s.role='primary'
             JOIN msg m ON m.id=s.msg_id AND m.account_id=t.account_id AND m.group_id=t.group_id
             JOIN chat_group g ON g.id=t.group_id AND g.account_id=t.account_id
             WHERE t.account_id=?1 AND t.group_id<>?2 AND m.source=?3
               AND m.sender_id=?4 AND m.text=?5 AND m.withdraw_at IS NULL
               AND t.owner_kind=?6 AND (?6='me' OR t.owner_name=?7)
               AND t.status NOT IN ('done','closed','rejected','archived')
               AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')
             ORDER BY m.sent_at_utc DESC, t.id",
        )?;
        let mut rows = stmt.query(rusqlite::params![account,message.group_id,message.source.as_str(),
            sender,message.text,owner.as_str(),owner_name])?;
        let normalized = crate::util::normalize_title(title);
        while let Some(row) = rows.next()? {
            if crate::util::normalize_title(&row.get::<_, String>(1)?) != normalized { continue; }
            if let Some(other) = crate::util::parse_iso_utc(&row.get::<_, String>(2)?) {
                if (sent - other).abs() <= chrono::Duration::minutes(30) { return Ok(Some(row.get(0)?)); }
            }
        }
        Ok(None)
    })
}

/// 排序：按给定 id 顺序写 `sort_key`。
pub fn reorder(db: &Db, ids: &[String]) -> AppResult<()> {
    db.transaction(|tx| {
        for (index, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE todo SET sort_key = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![id, index as f64, now_utc()],
            )?;
        }
        Ok(())
    })
}

/// 仅归档指定时间之前已完成的事项。
pub fn archive_before(db: &Db, before_utc: &str) -> AppResult<i64> {
    let now = now_utc();
    db.with(|conn| {
        Ok(conn.execute(
            "UPDATE todo SET status = 'archived', bucket = 'archived', archive_before = ?2,
                             updated_at = ?3, last_action_at = ?3
             WHERE status = 'done' AND done_at IS NOT NULL AND done_at < ?1",
            rusqlite::params![before_utc, before_utc, now],
        )? as i64)
    })
}

/// 7 天无动作且无截止时间 → 沉底到 `earlier`。
pub fn sink_earlier(db: &Db, before_utc: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.execute(
            "UPDATE todo SET bucket = 'earlier', sort_key = 4.0, updated_at = ?2
             WHERE bucket = 'mine' AND due_at_utc IS NULL
               AND status IN ('open','suspectDone','suspectTransferred')
               AND last_action_at < ?1",
            rusqlite::params![before_utc, now_utc()],
        )? as i64)
    })
}

/// 群内待办条数（S16 预览）。
pub fn count_by_group(db: &Db, group_id: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM todo WHERE group_id = ?1",
            [group_id],
            |row| row.get(0),
        )?)
    })
}

/// 删除群内待办及其来源与事件（S16 `purge=all`）。
pub fn delete_by_group(db: &Db, group_id: &str) -> AppResult<i64> {
    delete_by_group_filtered(db, group_id, true)
}

/// 删除群内**机器生成**的待办（保留 `origin='manual'`，S16 `purge=derived`）。
///
/// 契约：「清衍生数据、保留手工待办」。手工建的待办（`origin='manual'`）是用户自己
/// 记的东西，不该因为移除了一个群就被连带删掉。
pub fn delete_by_group_keeping_manual(db: &Db, group_id: &str) -> AppResult<i64> {
    delete_by_group_filtered(db, group_id, false)
}

/// `include_manual = true` 删全部；`false` 只删机器生成的（保留手工）。
fn delete_by_group_filtered(db: &Db, group_id: &str, include_manual: bool) -> AppResult<i64> {
    db.transaction(|tx| {
        let sql = if include_manual {
            "SELECT id FROM todo WHERE group_id = ?1"
        } else {
            "SELECT id FROM todo WHERE group_id = ?1 AND origin <> 'manual'"
        };
        let ids: Vec<String> = {
            let mut stmt = tx.prepare(sql)?;
            let rows = stmt.query_map([group_id], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        for id in &ids {
            tx.execute("DELETE FROM todo_source WHERE todo_id = ?1", [id])?;
            tx.execute("DELETE FROM todo_event WHERE todo_id = ?1", [id])?;
            tx.execute("DELETE FROM todo WHERE id = ?1", [id])?;
        }
        Ok(ids.len() as i64)
    })
}

/// 该消息关联的待办（消息详情用）。
pub fn todos_of_message(db: &Db, account: &str, msg_dedupe_key: &str) -> AppResult<Vec<(String, String)>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT t.id, t.title FROM todo t
             JOIN todo_source s ON s.todo_id = t.id
             WHERE t.account_id = ?1 AND s.msg_dedupe_key = ?2 ORDER BY t.created_at DESC",
        )?;
        let rows = stmt.query_map([account, msg_dedupe_key], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 待办的来源消息 id 列表（详情消息链）。
pub fn source_msg_ids(db: &Db, todo_id: &str) -> AppResult<Vec<i64>> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT msg_id FROM todo_source WHERE todo_id = ?1 AND msg_id IS NOT NULL ORDER BY COALESCE(sent_at_utc,added_at), id",
        )?;
        let rows = stmt.query_map([todo_id], |row| row.get::<_, i64>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 截止时间的本地展示串（缺省回退 UTC）。
pub fn due_local_of(todo: &Todo) -> Option<String> {
    todo.due_at_local
        .as_deref()
        .map(to_local_string)
        .or_else(|| todo.due_at_utc.as_deref().map(to_local_string))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::db::Db;

    fn sample(id: &str, bucket: Bucket, status: TodoStatus, hash: &str) -> Todo {
        let now = now_utc();
        Todo {
            id: id.to_string(),
            account_id: "acc".to_string(),
            group_id: Some("g1".to_string()),
            title: format!("待办{id}"),
            action_text: None,
            origin: Origin::Assigned,
            owner_kind: OwnerKind::Me,
            owner_name: None,
            status,
            bucket,
            due_at_utc: None,
            due_at_local: None,
            due_has_clock: false,
            due_raw: None,
            remind_at_utc: None,
            postpone_until_utc: None,
            urgency: Urgency::Normal,
            priority: 0,
            must_read: false,
            model_confirmed: true,
            confidence: Some(0.9),
            merge_key: None,
            dedupe_hash: hash.to_string(),
            pinned_note: false,
            sort_key: 2.0,
            created_at: now.clone(),
            updated_at: now.clone(),
            done_at: None,
            done_by: None,
            last_action_at: now,
            archive_before: None,
            merged_into: None,
            closed_reason: None,
            sources: Vec::new(),
        }
    }

    #[test]
    fn 胶囊计数与清单按本地日期判断过期() {
        let db=Db::in_memory().unwrap();
        let today=chrono::Local::now().date_naive();
        for (id,day) in [("today",today),("previous",today.pred_opt().unwrap())] {
            let mut task=sample(id,Bucket::Mine,TodoStatus::Open,id);
            task.due_at_utc=Some(crate::util::to_utc_string(&crate::util::compose_local(day,None).unwrap()));
            insert(&db,&task).unwrap();
        }
        assert_eq!(counts(&db).unwrap().1,1);
        assert_eq!(list(&db,None,false,10,0).unwrap().0[0].id,"previous");
    }

    #[test]
    fn 时间归档不能误处理未完成事项() {
        let db = Db::in_memory().unwrap();
        let mut open = sample("open",Bucket::Mine,TodoStatus::Open,"a");
        open.created_at = "2026-12-10T00:00:00Z".into();
        open.due_at_utc = Some(open.created_at.clone());
        insert(&db,&open).unwrap();
        let mut done = sample("done",Bucket::Mine,TodoStatus::Done,"b");
        done.done_at = Some(open.created_at.clone());
        insert(&db,&done).unwrap();
        assert_eq!(archive_before(&db,"2026-12-12T00:00:00Z").unwrap(),1);
        assert_eq!(require(&db,"open").unwrap().status,TodoStatus::Open);
        assert_eq!(require(&db,"done").unwrap().status,TodoStatus::Archived);
    }

    #[test]
    fn 待办可插入查询并统计() {
        let db = Db::in_memory().expect("建库");
        insert(&db, &sample("t1", Bucket::Mine, TodoStatus::Open, "h1")).expect("插入");
        insert(&db, &sample("t2", Bucket::Mine, TodoStatus::Done, "h2")).expect("插入");
        let (items, total) = list(&db, Some(Bucket::Mine), false, 10, 0).expect("列表");
        assert_eq!(total, 1);
        assert_eq!(items.len(), 1);
        let (counts, overdue) = counts(&db).expect("计数");
        assert_eq!(counts.get("mine"), Some(&1));
        assert_eq!(overdue, 0);
    }

    #[test]
    fn 活跃态去重索引生效且完成后可复用() {
        let db = Db::in_memory().expect("建库");
        insert(&db, &sample("t1", Bucket::Mine, TodoStatus::Open, "same")).expect("插入");
        let duplicate = insert(&db, &sample("t2", Bucket::Mine, TodoStatus::Open, "same"));
        assert!(duplicate.is_err(), "同一 dedupe_hash 的活跃待办应唯一");
        set_status(&db, "t1", TodoStatus::Done, Some("user")).expect("完成");
        insert(&db, &sample("t2", Bucket::Mine, TodoStatus::Open, "same")).expect("完成后可再建");
    }

    #[test]
    fn 来源与事件可追加去重() {
        let db = Db::in_memory().expect("建库");
        insert(&db, &sample("t1", Bucket::Mine, TodoStatus::Open, "h1")).expect("插入");
        let source = TodoSource {
            msg_dedupe_key: "s:1".to_string(),
            role: SourceRole::Primary,
            quote_text: Some("明天上午十点交周报".to_string()),
            sent_at_utc: Some("2026-12-12T02:00:00Z".to_string()),
        };
        add_source(&db, "t1", &source, Some(1)).expect("来源");
        add_source(&db, "t1", &source, Some(1)).expect("来源重复");
        assert_eq!(sources_of(&db, "t1").expect("读取").len(), 1);
        add_event(&db, "t1", "created", &serde_json::json!({"by":"model"})).expect("事件");
        assert_eq!(events_of(&db, "t1").expect("读取").len(), 1);
    }
}
