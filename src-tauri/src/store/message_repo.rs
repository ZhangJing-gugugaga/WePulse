//! 消息仓储（`msg` 表）：按 `dedupe_key` 幂等写入。

use crate::domain::model::RawMessage;
use crate::error::{AppError, AppResult, ErrCode};
use crate::store::db::{Db, QueryDb};
use crate::util::{now_utc, to_local_string};

/// 消息行（对外视图）。
#[derive(Debug, Clone)]
pub struct MsgRow {
    pub id: i64,
    pub group_id: String,
    pub dedupe_key: String,
    pub sent_at: String,
    pub sent_at_utc: String,
    pub sender_id: Option<String>,
    pub sender_name: Option<String>,
    pub type_code: i64,
    pub type_full: Option<i64>,
    pub is_system: bool,
    pub is_pat: bool,
    pub text: String,
    pub text_decoded: bool,
    pub quote_key: Option<String>,
    pub withdraw_at: Option<String>,
    pub source: String,
}

macro_rules! message_columns {
    ($body:expr) => {
        concat!("id, group_id, dedupe_key, sent_at, sent_at_utc, sender_id, sender_name, ",
                "type_code, is_system, is_pat, ", $body, ", text_decoded, quote_msg_key, ",
                "withdraw_at, source, type_full")
    };
}

const COLUMNS: &str = message_columns!("text");
// 解码器在引用回复后附有旧原话。历史与核对只显示当前正文，引用另按来源和撤回状态读取。
pub(crate) const HISTORY_COLUMNS: &str = message_columns!(
    "CASE WHEN (type_code=49 OR quote_msg_key IS NOT NULL) AND instr(text,char(10)||'[引用] ')>0
          THEN substr(text,1,instr(text,char(10)||'[引用] ')-1) ELSE text END AS body"
);

pub(crate) fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MsgRow> {
    Ok(MsgRow {
        id: row.get(0)?,
        group_id: row.get(1)?,
        dedupe_key: row.get(2)?,
        sent_at: row.get(3)?,
        sent_at_utc: row.get(4)?,
        sender_id: row.get(5)?,
        sender_name: row.get(6)?,
        type_code: row.get(7)?,
        is_system: row.get::<_, i64>(8)? == 1,
        is_pat: row.get::<_, i64>(9)? == 1,
        text: row.get(10)?,
        text_decoded: row.get::<_, i64>(11)? == 1,
        quote_key: row.get(12)?,
        withdraw_at: row.get(13)?,
        source: row.get(14)?,
        type_full: row.get(15)?,
    })
}

// 由宿主在首次落库时指定。重扫或重试不得改变最初的静默策略。
const SILENT_IMPORT: &str = r#"{"silentImport":true}"#;

pub(crate) fn silent_import(db: &impl QueryDb, account: &str, key: &str) -> AppResult<bool> {
    db.with(|conn| Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM msg WHERE account_id=?1 AND dedupe_key=?2 AND raw_meta=?3)",
        [account, key, SILENT_IMPORT], |r| r.get(0))?))
}

/// 批量幂等写入，返回 `(inserted, skipped)`。
pub fn insert_batch(db: &Db, account_id: &str, messages: &[RawMessage]) -> AppResult<(usize, usize)> {
    insert_checked(db, account_id, messages, false, &Default::default(), |_| Ok(())).map(|(i, s, _)| (i, s))
}

/// 快照返回时可能已撤销授权，校验与消息写入必须共用同一事务。
pub(crate) fn insert_checked(
    db: &Db, account_id: &str, messages: &[RawMessage],
    silent: bool,
    digests: &std::collections::HashMap<String, String>,
    check: impl FnOnce(&rusqlite::Connection) -> AppResult<()>,
) -> AppResult<(usize, usize, usize)> {
    db.transaction(|tx| {
        check(tx)?;
        let now = now_utc();
        let mut inserted = 0usize;
        let mut skipped = 0usize;
        let mut articles = 0;
        for message in messages {
            let withdrawn = crate::domain::merge::is_withdrawn(message.withdraw_at.as_deref());
            let changed = tx.execute(
                "INSERT INTO msg(account_id, group_id, source, dedupe_key, server_id, local_key,
                                 sent_at, sent_at_utc, sender_id, sender_name, type_code, type_full,
                                 is_system, is_pat, text, text_decoded, quote_msg_key, withdraw_at,
                                 inserted_at, raw_meta)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
                 ON CONFLICT(account_id, dedupe_key) DO NOTHING",
                rusqlite::params![
                    account_id,
                    message.group_id,
                    message.source.as_str(),
                    message.dedupe_key,
                    message.server_id,
                    message.local_key,
                    message.sent_at,
                    message.sent_at_utc,
                    message.sender_id.as_deref().map(|id| {
                        if id == crate::datasource::wechat::extract::SELF_MARKER {
                            account_id
                        } else {
                            id
                        }
                    }),
                    message.sender_name,
                    message.type_code,
                    message.type_full,
                    i64::from(message.is_system),
                    i64::from(message.is_pat),
                    if withdrawn { "" } else { message.text.as_str() },
                    i64::from(message.text_decoded),
                    message.quote_key,
                    message.withdraw_at,
                    now,
                    silent.then_some(SILENT_IMPORT),
                ],
            )?;
            if changed == 0 {
                let id = id_in_scope(tx, account_id, &message.group_id, message.source.as_str(), &message.dedupe_key)?
                    .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("同一消息键出现不同群或来源"))?;
                if withdrawn {
                    withdraw(tx, id, message.withdraw_at.as_deref().unwrap_or_default(), &now)?;
                }
                skipped += 1;
            } else {
                inserted += 1;
                let msg_id = tx.last_insert_rowid();
                if !withdrawn && !message.is_system && message.text.contains("mp.weixin.qq.com")
                    && tx.query_row("SELECT withdraw_at IS NULL FROM msg WHERE id=?1", [msg_id], |r| r.get::<_,bool>(0))? {
                    let (title, official) = message
                        .text
                        .strip_prefix("[文章] ")
                        .and_then(|s| s.split_once(" — "))
                        .map(|(t, rest)| (t, rest.split("https://").next().unwrap_or("").trim()))
                        .unwrap_or_default();
                    for url in crate::datasource::wechat::text::links(&message.text) {
                        articles += usize::from(super::article_repo::upsert_discovered(
                            tx,
                            account_id,
                            &message.group_id,
                            msg_id,
                            &url,
                            title,
                            official,
                            digests.get(&message.dedupe_key).map_or("", String::as_str),
                        )?);
                    }
                }
                // 跨批撤回系统消息：is_system + withdraw_at + quote_key 指向被撤回原消息的 dedupe_key。
                if message.is_system && withdrawn {
                    if let Some(target_key) = message.quote_key.as_deref() {
                        if let Some(target_id) = id_in_scope(
                            tx,
                            account_id,
                            &message.group_id,
                            message.source.as_str(),
                            target_key,
                        )? {
                            withdraw(tx, target_id, message.withdraw_at.as_deref().unwrap_or_default(), &now)?;
                        }
                    }
                }
            }
        }
        Ok((inserted, skipped, articles))
    })
}

/// 只接受源适配器给出的撤回标识，不从聊天命令猜测。历史完成状态不重开。
fn withdraw(tx: &rusqlite::Transaction<'_>, id: i64, stamp: &str, now: &str) -> AppResult<()> {
    let previous: Option<String> = tx.query_row("SELECT withdraw_at FROM msg WHERE id=?1",[id], |r| r.get(0))?;
    if crate::domain::merge::is_withdrawn(previous.as_deref()) { return Ok(()); }
    tx.execute("UPDATE todo SET
         action_text=CASE WHEN action_text=(SELECT text FROM msg WHERE id=?1) THEN NULL ELSE action_text END,
         title=CASE WHEN model_confirmed=0 AND title IN (substr((SELECT text FROM msg WHERE id=?1),1,40),substr((SELECT text FROM msg WHERE id=?1),1,40)||'…')
             THEN '原话已撤回，请核对' ELSE title END,
         updated_at=?2
         WHERE id IN (SELECT todo_id FROM todo_source WHERE msg_id=?1)", rusqlite::params![id,now])?;
    tx.execute("UPDATE todo SET status='confirmPending',bucket='confirm',urgency='normal',remind_at_utc=NULL
        WHERE status IN ('open','suspectDone','suspectTransferred')
          AND id IN (SELECT todo_id FROM todo_source WHERE msg_id=?1)
          AND NOT EXISTS (SELECT 1 FROM todo_event e WHERE e.todo_id=todo.id
            AND e.kind IN ('updated','reopen','undo','acceptTransfer','rejectTransfer'))",[id])?;
    tx.execute("UPDATE todo_source SET role='withdraw',quote_text=NULL WHERE msg_id=?1 AND id IN
        (SELECT MIN(id) FROM todo_source WHERE msg_id=?1 GROUP BY todo_id)",[id])?;
    tx.execute("UPDATE todo_source SET quote_text=NULL WHERE msg_id=?1",[id])?;
    tx.execute("UPDATE msg SET withdraw_at=?2,text='' WHERE id=?1",rusqlite::params![id,stamp])?;
    tx.execute("UPDATE candidate SET stage='filtered',error_code=NULL,updated_at=?2 WHERE msg_id=?1",rusqlite::params![id,now])?;
    Ok(())
}

/// 按群 + 时间区间查询（时间字符串用 UTC 形式比较）。
pub fn list_by_group(
    db: &Db,
    group_id: &str,
    from_utc: Option<&str>,
    to_utc: Option<&str>,
    limit: i64,
) -> AppResult<Vec<MsgRow>> {
    db.with(|conn| {
        let sql = format!(
            "SELECT {COLUMNS} FROM msg
             WHERE group_id = ?1
               AND (?2 IS NULL OR sent_at_utc >= ?2)
               AND (?3 IS NULL OR sent_at_utc <= ?3)
             ORDER BY sent_at_utc ASC LIMIT ?4"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params![group_id, from_utc, to_utc, limit], map_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

// 帐号来自宿主，不能由前端指定。搜索、计数、详情和补建共用同一范围。
pub(crate) const HISTORY_SCOPE: &str = "msg.account_id = ?1 AND ?1 <> ''
    AND EXISTS (SELECT 1 FROM chat_group g
                WHERE g.id = msg.group_id AND g.account_id = msg.account_id
                  AND g.selected = 1 AND g.paused = 0
                  AND g.policy NOT IN ('paused', 'intelOnly'))";

/// 已分析的引用原话限定在同帐号、同群、同来源。无引用键时只取五分钟内的一句前文。
pub(crate) fn reference_for(db: &Db, account: &str, message: &RawMessage) -> AppResult<Option<RawMessage>> {
    use rusqlite::OptionalExtension;
    let Some(end) = crate::util::parse_iso_utc(&message.sent_at_utc) else { return Ok(None); };
    let span = if message.quote_key.is_some() { chrono::Duration::days(7) } else { chrono::Duration::minutes(5) };
    let start = (end - span).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    db.with(|conn| {
        let query = format!("SELECT {COLUMNS} FROM msg WHERE {HISTORY_SCOPE}
             AND group_id=?2 AND source=?3 AND sent_at_utc >= ?4 AND sent_at_utc < ?5
             AND (?6 IS NULL OR dedupe_key=?6) AND withdraw_at IS NULL AND text_decoded=1
             AND is_system=0 AND is_pat=0 AND text!=''
             AND EXISTS (SELECT 1 FROM candidate c WHERE c.msg_id=msg.id AND c.stage='analyzed')
             ORDER BY sent_at_utc DESC,id DESC LIMIT 1");
        let row = conn.query_row(&query, rusqlite::params![account, message.group_id, message.source.as_str(),
            start, message.sent_at_utc, message.quote_key], map_row).optional()?;
        Ok(row.as_ref().map(to_raw))
    })
}

/// 搜索本帐号启用群的原话。分页前先限定范围，避免总数或页边界透露其他群的信息。
pub fn search(
    db: &Db,
    account: &str,
    group_id: Option<&str>,
    from_utc: Option<&str>,
    to_utc: Option<&str>,
    keyword: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<(Vec<MsgRow>, i64)> {
    let keyword = keyword.map(str::trim).filter(|v| !v.is_empty());
    let filter = format!(
        "FROM (SELECT {HISTORY_COLUMNS}, account_id FROM msg) msg WHERE {HISTORY_SCOPE}
         AND (?2 IS NULL OR group_id = ?2)
         AND (?3 IS NULL OR sent_at_utc >= ?3)
         AND (?4 IS NULL OR sent_at_utc <= ?4)
         AND (?5 IS NULL OR (withdraw_at IS NULL AND instr(lower(body), lower(?5)) > 0))"
    );
    db.with(|conn| {
        let sql = format!(
            "SELECT * {filter}
             ORDER BY sent_at_utc DESC, id DESC LIMIT ?6 OFFSET ?7"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::params![account, group_id, from_utc, to_utc, keyword, limit, offset],
            map_row,
        )?;
        let out = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let total = conn.query_row(
            &format!("SELECT COUNT(*) {filter}"),
            rusqlite::params![account, group_id, from_utc, to_utc, keyword],
            |row| row.get(0),
        )?;
        Ok((out, total))
    })
}

pub struct ReplyQuery {
    pub group_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub keyword: Option<String>,
    pub limit: i64,
    pub offset: i64,
}

/// 只核对本机已授权的近期文字。先按时间倒序检查后文，再做关键词与分页过滤。
pub fn reply_candidates(
    db: &Db,
    account: &str,
    groups: &[crate::domain::model::GroupRule],
    args: &ReplyQuery,
    direction: crate::domain::reply::ReplyDirection,
) -> AppResult<(Vec<MsgRow>, i64)> {
    let keyword = args.keyword.as_deref().unwrap_or_default().trim().to_lowercase();
    db.with(|conn| {
        let keep = args.offset.saturating_add(args.limit).max(0) as usize;
        let mut items = Vec::new();
        let mut total = 0i64;
        for group in groups.iter().filter(|g| g.selected && !g.paused
            && args.group_id.as_ref().is_none_or(|id| id == &g.group_id)) {
            let mut added = 0;
            visit_replies(conn, account, &group.group_id, &group.my_aliases, args.from.as_deref(),
                args.to.as_deref(), |m, side| {
                    if side != direction || (!keyword.is_empty() && !m.text.to_lowercase().contains(&keyword)) {
                        return;
                    }
                    if added < keep {
                        added += 1;
                        items.push(m);
                    }
                    total += 1;
                })?;
            items.sort_unstable_by(|a, b| (&b.sent_at_utc, b.id).cmp(&(&a.sent_at_utc, a.id)));
            items.truncate(keep);
        }
        let items = items.into_iter().skip(args.offset.max(0) as usize).collect();
        Ok((items, total))
    })
}

/// 清单和联络足迹共用同一次判定。按会话倒序核对，较早的问题可以被后来的回答排除。
pub(crate) fn visit_replies(
    conn: &rusqlite::Connection,
    account: &str,
    group: &str,
    names: &[String],
    from: Option<&str>,
    to: Option<&str>,
    mut visit: impl FnMut(MsgRow, crate::domain::reply::ReplyDirection),
) -> AppResult<()> {
    let sql = format!(
            "SELECT {HISTORY_COLUMNS}, reply_ignored, EXISTS(
                SELECT 1 FROM todo_source s JOIN todo t ON t.id=s.todo_id
                WHERE s.msg_dedupe_key=msg.dedupe_key AND t.account_id=msg.account_id)
             FROM msg WHERE {HISTORY_SCOPE} AND group_id=?2
             AND (?3 IS NULL OR sent_at_utc>=?3) AND (?4 IS NULL OR sent_at_utc<=?4)
             AND is_system=0 AND is_pat=0 AND withdraw_at IS NULL AND text_decoded=1
             AND (type_code=1 OR quote_msg_key IS NOT NULL OR (type_code=49 AND type_full >> 32 = 57))
             AND sender_id IS NOT NULL AND sender_id<>'' AND length(text) BETWEEN 1 AND 4000
             ORDER BY sent_at_utc DESC,id DESC LIMIT 2000");
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(rusqlite::params![account, group, from, to],
        |r| Ok((map_row(r)?, r.get::<_, bool>(16)? || r.get::<_, bool>(17)?)))?;
    let private = crate::domain::model::conversation_type(group) == "private";
    let mut answered = std::collections::HashSet::new();
    let mut later_private = [false; 2];
    for row in rows {
        let (m, handled) = row?;
        let sender = m.sender_id.as_deref().unwrap_or_default();
        let me = crate::domain::attribution::is_account_sender(account, sender);
        let text = m.text.trim();
        if !matches!(text.trim_end_matches(['。', '！', '!', '.']), "" | "收到" | "好的" | "好" | "嗯" | "OK" | "ok") {
            if let Some(key) = &m.quote_key {
                answered.insert((m.source.clone(), key.clone(), me));
            }
            if private {
                later_private[me as usize] = true;
            }
        }
        if handled || later_private[(!me) as usize] {
            continue;
        }
        if let Some(side) = crate::domain::reply::infer(text, me, private, names) {
            if !answered.contains(&(m.source.clone(), m.dedupe_key.clone(), !me)) {
                visit(m, side);
            }
        }
    }
    Ok(())
}

pub fn ignore_reply(db: &Db, account: &str, id: i64) -> AppResult<()> {
    db.with(|conn| {
        let sql = format!("UPDATE msg SET reply_ignored=1 WHERE {HISTORY_SCOPE} AND id=?2 AND withdraw_at IS NULL");
        if conn.execute(&sql, rusqlite::params![account, id])? == 0 {
            return Err(AppError::new(ErrCode::NotFound));
        }
        Ok(())
    })
}

/// 不允许通过已知消息 ID 绕过历史范围。
pub fn get(db: &Db, account: &str, id: i64) -> AppResult<Option<MsgRow>> {
    use rusqlite::OptionalExtension;
    db.with(|conn| {
        let sql = format!("SELECT {HISTORY_COLUMNS} FROM msg WHERE {HISTORY_SCOPE} AND id = ?2");
        Ok(conn.query_row(&sql, rusqlite::params![account, id], map_row).optional()?)
    })
}

/// 消息键只在帐号范围内唯一，不能把别人的记录当成本轮的分析依据。
pub fn id_in_scope(db: &impl QueryDb, account: &str, group: &str, source: &str, key: &str) -> AppResult<Option<i64>> {
    use rusqlite::OptionalExtension;
    db.with(|conn| Ok(conn.query_row("SELECT id FROM msg WHERE account_id=?1 AND group_id=?2 AND source=?3 AND dedupe_key=?4",
        [account, group, source, key], |row| row.get(0)).optional()?))
}

/// 按 dedupe_key 取 id。
pub fn id_of_key(db: &Db, dedupe_key: &str) -> AppResult<Option<i64>> {
    db.with(|conn| {
        let mut stmt = conn.prepare("SELECT id FROM msg WHERE dedupe_key = ?1 LIMIT 1")?;
        let mut rows = stmt.query([dedupe_key])?;
        match rows.next()? {
            Some(row) => Ok(Some(row.get(0)?)),
            None => Ok(None),
        }
    })
}

/// 该群最近一条消息的 UTC 时间（覆盖游标起点参考）。
pub fn latest_utc(db: &Db, group_id: &str) -> AppResult<Option<String>> {
    db.with(|conn| {
        let mut stmt = conn
            .prepare("SELECT sent_at_utc FROM msg WHERE group_id = ?1 ORDER BY sent_at_utc DESC LIMIT 1")?;
        let mut rows = stmt.query([group_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(row.get(0)?)),
            None => Ok(None),
        }
    })
}

/// 群内消息条数（S16 影响范围预览）。
pub fn count_by_group(db: &Db, group_id: &str) -> AppResult<i64> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM msg WHERE group_id = ?1",
            [group_id],
            |row| row.get(0),
        )?)
    })
}

/// 删除群内消息（S16 `purge=derived|all`）。
pub fn delete_by_group(db: &Db, group_id: &str) -> AppResult<i64> {
    db.with(|conn| Ok(conn.execute("DELETE FROM msg WHERE group_id = ?1", [group_id])? as i64))
}

/// 待分析消息（`candidate` 已入队且未分析）的原文，供分析批使用。
pub fn by_ids(db: &Db, account: &str, ids: &[i64]) -> AppResult<Vec<MsgRow>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    db.with(|conn| {
        let placeholders = ids
            .iter()
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("SELECT {HISTORY_COLUMNS} FROM msg WHERE {HISTORY_SCOPE} AND id IN ({placeholders}) ORDER BY sent_at_utc ASC, id ASC");
        let mut stmt = conn.prepare(&sql)?;
        let mut params: Vec<&dyn rusqlite::ToSql> = vec![&account];
        params.extend(ids.iter().map(|id| id as &dyn rusqlite::ToSql));
        let rows = stmt.query_map(params.as_slice(), map_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 把存储行转换回 `RawMessage`（分析上下文需要）。
pub fn to_raw(row: &MsgRow) -> RawMessage {
    RawMessage {
        server_id: None,
        group_id: row.group_id.clone(),
        group_name: String::new(),
        sent_at: to_local_string(&row.sent_at),
        sent_at_utc: row.sent_at_utc.clone(),
        sender_id: row.sender_id.clone(),
        sender_name: row.sender_name.clone(),
        type_code: row.type_code,
        type_full: row.type_full,
        is_system: row.is_system,
        is_pat: row.is_pat,
        text: row.text.clone(),
        text_decoded: row.text_decoded,
        quote_key: row.quote_key.clone(),
        withdraw_at: row.withdraw_at.clone(),
        dedupe_key: row.dedupe_key.clone(),
        source: crate::domain::model::SourceKind::from_str(&row.source),
        local_key: None,
    }
}

/// 取消息不存在时的统一错误。
pub fn require(db: &Db, account: &str, id: i64) -> AppResult<MsgRow> {
    get(db, account, id)?.ok_or_else(|| AppError::new(ErrCode::NotFound).detail(format!("msg#{id}")))
}

/// 按消息时间恢复未完成的批次，已经过滤、完成或移除的消息不再发给模型。
pub fn awaiting_analysis(
    db: &Db,
    account: &str,
    group: &str,
    name: &str,
    source: &str,
) -> AppResult<Vec<RawMessage>> {
    Ok(pending_page(db, account, group, name, source, ("", 0), None, None)?.0)
}

pub(crate) fn pending_page(
    db: &Db,
    account: &str,
    group: &str,
    name: &str,
    source: &str,
    after: (&str, i64),
    from: Option<&str>,
    to: Option<&str>,
) -> AppResult<(Vec<RawMessage>, (String, i64))> {
    db.with(|conn|{
 let mut stmt=conn.prepare(&format!("SELECT {COLUMNS} FROM msg WHERE account_id=?1 AND group_id=?2 AND source=?3
 AND (sent_at_utc,id)>(?4,?5)
 AND (?6 IS NULL OR julianday(sent_at_utc)>=julianday(?6)) AND (?7 IS NULL OR julianday(sent_at_utc)<=julianday(?7))
 AND NOT EXISTS (SELECT 1 FROM candidate c WHERE c.msg_id=msg.id AND c.stage NOT IN ('queued','failed'))
 ORDER BY sent_at_utc,id LIMIT 500"))?;
 let rows=stmt.query_map(rusqlite::params![account,group,source,after.0,after.1,from,to],map_row)?;
 let mut result=Vec::new();
 let mut cursor=Default::default();
 for row in rows{
 let row=row?;
 let mut msg=to_raw(&row);
 msg.group_name=name.into();
 cursor=(row.sent_at_utc,row.id);
 result.push(msg);
 }
 Ok((result,cursor))
 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::SourceKind;
    use crate::store::db::Db;

    fn sample(key: &str, text: &str) -> RawMessage {
        RawMessage {
            server_id: Some(key.to_string()),
            group_id: "g1".to_string(),
            group_name: "项目群".to_string(),
            sent_at: "2026-12-12T10:00:00+08:00".to_string(),
            sent_at_utc: "2026-12-12T02:00:00Z".to_string(),
            sender_id: Some("u1".to_string()),
            sender_name: Some("张三".to_string()),
            type_code: 1,
            type_full: None,
            is_system: false,
            is_pat: false,
            text: text.to_string(),
            text_decoded: true,
            quote_key: None,
            withdraw_at: None,
            dedupe_key: format!("s:{key}"),
            source: SourceKind::Builtin,
            local_key: None,
        }
    }

    #[test]
    fn 重复写入只保留一条() {
        let db = Db::in_memory().expect("建库");
        let batch = vec![sample("101", "明天上午十点交周报"), sample("102", "下午三点开会")];
        let (inserted, skipped) = insert_batch(&db, "acc", &batch).expect("首次写入");
        assert_eq!((inserted, skipped), (2, 0));
        let (inserted, skipped) = insert_batch(&db, "acc", &batch).expect("重复写入");
        assert_eq!((inserted, skipped), (0, 2));
    }

    #[test]
    fn 关键词搜索命中原文() {
        let db = Db::in_memory().expect("建库");
        insert_batch(&db, "acc", &[sample("101", "明天上午十点交周报")]).expect("写入");
        crate::store::group_repo::upsert_discovered(
            &db, "acc", &[("g1".into(), "项目群".into(), None)],
        ).unwrap();
        crate::store::group_repo::apply_selection(&db, "acc", "g1", Some(true), None, None, None).unwrap();
        let (items, total) = search(&db, "acc", Some("g1"), None, None, Some("周报"), 10, 0).expect("搜索");
        assert_eq!(total, 1);
        assert_eq!(items.len(), 1);
    }

    #[test]
    fn 先读到撤回时不保留晚到的原文和文章() {
        let db = Db::in_memory().unwrap();
        let mut revoke = sample("102", "撤回提示");
        revoke.is_system = true;
        revoke.quote_key = Some("s:101".into());
        revoke.withdraw_at = Some("2026-12-12T02:05:00Z".into());
        insert_batch(&db, "acc", &[revoke]).unwrap();
        insert_batch(&db, "acc", &[sample("101", "https://mp.weixin.qq.com/s/late")]).unwrap();
        let rows = list_by_group(&db, "g1", None, None, 10).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|m| m.text.is_empty() && m.withdraw_at.is_some()));
        assert!(crate::store::article_repo::pending_for_account(&db, "acc", 8).unwrap().is_empty());
    }

    #[test]
    fn 跨批撤回系统消息标记原消息撤回() {
        let db = Db::in_memory().expect("建库");
        insert_batch(&db, "acc", &[sample("101", "明天交新版报价")]).expect("首轮写入");
        let mut revoke = sample("102", "撤回提示");
        revoke.is_system = true;
        revoke.quote_key = Some("s:101".to_string());
        revoke.withdraw_at = Some("2026-12-12T02:05:00Z".to_string());
        insert_batch(&db, "acc", &[revoke]).expect("撤回批次");
        let orig = list_by_group(&db, "g1", None, None, 10)
            .unwrap()
            .into_iter()
            .find(|m| m.dedupe_key == "s:101")
            .unwrap();
        assert_eq!(orig.withdraw_at.as_deref(), Some("2026-12-12T02:05:00Z"));
        assert!(orig.text.is_empty(), "被撤回原消息正文应清空");
    }
}
