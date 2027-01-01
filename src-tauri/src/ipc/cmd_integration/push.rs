//! 订阅期间仅在 WePulse 自己的连接上记录行号，消息正文在发送时按当前权限读取。
use super::*;
use crate::{
    domain::{attribution::is_account_sender, model::conversation_type},
    ipc::cmd_export,
    store::message_repo::{self, HISTORY_COLUMNS, HISTORY_SCOPE},
    util::parse_iso_utc,
};
use rusqlite::OptionalExtension;

mod filter;
pub use filter::Filter;
#[cfg(test)]
mod tests;

pub(super) const LIMIT: usize = 8;
const CAPACITY: i64 = 32768;
const BATCH: usize = 500;
const FILTERED: Error = (403, "push.session_filtered");
const UNAVAILABLE: Error = (503, "push.unavailable");

pub(super) fn status(api: &Service) -> Value {
    let used = api.subscribers.load(Ordering::Acquire);
    json!({"enabled":api.push,"subscribers":used,"maxSubscribers":LIMIT,
        "available":if api.push {LIMIT.saturating_sub(used)} else {0}})
}

struct Subscription<'a> {
    api: &'a Service,
    state: &'a AppState,
    filter: Arc<Filter>,
    muted: std::collections::HashSet<String>,
    reader: i64,
    cursor: i64,
    session: Option<&'a str>,
    legacy: bool,
}

struct Change {
    seq: i64,
    id: i64,
    revoked: bool,
}

impl<'a> Subscription<'a> {
    fn open(api: &'a Service, state: &'a AppState, args: &'a Value) -> ResultApi<Self> {
        api.check(state)?;
        if args.get("filterMode").is_some() || args.get("filterSessions").is_some() {
            return Err((400, "HTTP_API_PUSH_FILTER_RESERVED"));
        }
        if query::param(args, &["accountId", "account_id", "account"])?
            .ok_or((400, "HTTP_API_PUSH_ACCOUNT_REQUIRED"))?
            != api.account
        {
            return Err(DENIED);
        }
        let legacy = match query::param(args, &["events"])? {
            Some("legacy") => true,
            Some("v1") => false,
            None => args.get("account_id").is_some(),
            _ => return Err(INVALID),
        };
        let session = query::group(args)?;
        let filter = api.filter.lock().map_err(|_| UNAVAILABLE)?.clone();
        let muted = crate::ipc::cmd_preferences::muted_for_push(state, &api.account)
            .map_err(|_| UNAVAILABLE)?;
        if let Some(id) = session {
            if !filter.allows(id) || muted.contains(id)
                || !group_repo::selected_for(&state.db, &api.account)
                    .map_err(|_| UNAVAILABLE)?
                    .iter()
                    .any(|g| g.id == id)
            {
                return Err(FILTERED);
            }
        }
        if api.subscribers.fetch_add(1, Ordering::AcqRel) >= LIMIT {
            api.subscribers.fetch_sub(1, Ordering::Release);
            return Err((429, "push.subscriber_limit"));
        }
        // 连接可跨服务重启短暂共存。登记和清理都由同一个数据库事务串行化。
        let started = state.db.transaction(|db|{
            db.execute_batch(&format!("
                CREATE TEMP TABLE IF NOT EXISTS wp_readers(id INTEGER PRIMARY KEY);
                CREATE TEMP TABLE IF NOT EXISTS wp_changes(seq INTEGER PRIMARY KEY, mid INTEGER NOT NULL, revoked INTEGER NOT NULL);
                CREATE TEMP TRIGGER IF NOT EXISTS wp_arrival AFTER INSERT ON main.msg BEGIN
                    INSERT INTO wp_changes(mid,revoked) VALUES(NEW.id,NEW.withdraw_at IS NOT NULL);
                    DELETE FROM wp_changes WHERE seq=last_insert_rowid()-{CAPACITY};
                END;
                CREATE TEMP TRIGGER IF NOT EXISTS wp_revoke AFTER UPDATE OF withdraw_at ON main.msg
                WHEN OLD.withdraw_at IS NULL AND NEW.withdraw_at IS NOT NULL BEGIN
                    INSERT INTO wp_changes(mid,revoked) VALUES(NEW.id,1);
                    DELETE FROM wp_changes WHERE seq=last_insert_rowid()-{CAPACITY};
                END;
                INSERT INTO wp_readers DEFAULT VALUES;"))?;
            let reader = db.last_insert_rowid();
            let cursor = db.query_row("SELECT coalesce(max(seq),0) FROM temp.wp_changes",[],|r|r.get(0))?;
            Ok((reader,cursor))
        });
        match started {
            Ok((reader, cursor)) => Ok(Self {
                api,
                state,
                filter,
                muted,
                reader,
                cursor,
                session,
                legacy,
            }),
            Err(_) => {
                api.subscribers.fetch_sub(1, Ordering::Release);
                Err(UNAVAILABLE)
            }
        }
    }

    fn check(&self) -> ResultApi<()> {
        self.api.check(self.state)?;
        if !Arc::ptr_eq(
            &self.filter,
            &*self.api.filter.lock().map_err(|_| UNAVAILABLE)?,
        ) {
            return Err((409, "push.filter_changed"));
        }
        Ok(())
    }

    fn batch(&self) -> ResultApi<Vec<Change>> {
        let changes = self
            .state
            .db
            .with(|db| {
                let mut st=db.prepare_cached(
                "SELECT seq,mid,revoked FROM temp.wp_changes WHERE seq>?1 ORDER BY seq LIMIT ?2")?;
                let rows = st.query_map((self.cursor, BATCH as i64), |r| {
                    Ok(Change {
                        seq: r.get(0)?,
                        id: r.get(1)?,
                        revoked: r.get(2)?,
                    })
                })?;
                Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .map_err(|_| UNAVAILABLE)?;
        if changes.first().is_some_and(|c| c.seq != self.cursor + 1) {
            return Err((409, "push.resync_required"));
        }
        Ok(changes)
    }

    fn payload(&self, change: &Change) -> ResultApi<Option<Value>> {
        let api = self.api;
        self.check()?;
        self.state
            .db
            .with(|db| {
                // 插入到投递之间可能已撤回。跳过失效的新消息，只发一次撤回。
                let sql = format!(
                    "SELECT {HISTORY_COLUMNS},server_id,
                (SELECT name FROM chat_group WHERE account_id=msg.account_id AND id=msg.group_id)
                FROM msg WHERE {HISTORY_SCOPE} AND id=?2 AND (?3 IS NULL OR group_id=?3)
                AND (withdraw_at IS NOT NULL)=?4"
                );
                let row = db
                    .prepare_cached(&sql)?
                    .query_row(
                        (&api.account, change.id, self.session, change.revoked),
                        |r| {
                            Ok((
                                message_repo::map_row(r)?,
                                r.get::<_, Option<String>>(16)?,
                                r.get::<_, String>(17)?,
                            ))
                        },
                    )
                    .optional()?;
                let Some((m, server, name)) = row else {
                    return Ok(None);
                };
                if !self.filter.allows(&m.group_id) || self.muted.contains(&m.group_id) {
                    return Ok(None);
                }
                let mine = is_account_sender(&api.account, m.sender_id.as_deref().unwrap_or(""));
                let mut item = if change.revoked {
                    json!({"id":m.id.to_string(),"conversation_id":m.group_id})
                } else {
                    query::message_item(&m, server.as_deref(), mine, true)
                };
                if self.legacy {
                    return Ok(Some(item));
                }
                let event = if change.revoked {
                    "message.revoke"
                } else {
                    "message.new"
                };
                let kind = if m.group_id.starts_with("gh_") {
                    "official"
                } else {
                    conversation_type(&m.group_id)
                };
                let raw = server
                    .filter(|s| !s.is_empty() && s != "0")
                    .unwrap_or_else(|| m.id.to_string());
                let stamp = m
                    .withdraw_at
                    .as_deref()
                    .and_then(parse_iso_utc)
                    .or_else(|| parse_iso_utc(&m.sent_at_utc));
                item["event"] = json!(event);
                item["eventId"] = json!(format!("{event}:{}", m.id));
                item["accountId"] = json!(api.account);
                item["sessionId"] = json!(m.group_id);
                item["sessionType"] = json!(kind);
                item["rawid"] = json!(raw);
                item["timestamp"] = json!(stamp.map(|t| t.timestamp()));
                item["content"] = json!(item["text"].as_str().unwrap_or(""));
                item["avatarUrl"] = Value::Null;
                item["sourceName"] = if kind == "group" {
                    item["groupName"] = json!(name);
                    json!(m.sender_id.as_deref().unwrap_or(""))
                } else {
                    json!(name)
                };
                if api.chat_media && !change.revoked {
                    if let Some(user) = if mine {
                        Some(api.account.as_str())
                    } else {
                        m.sender_id.as_deref()
                    } {
                        if let Some(handle) = cmd_export::archive::avatar::handle(
                            db,
                            &api.account,
                            &m.group_id,
                            user,
                        )? {
                            item["avatarUrl"] = json!(archive::avatar_url(api, &handle));
                        }
                    }
                }
                Ok(Some(item))
            })
            .map_err(|_| UNAVAILABLE)
    }
}

impl Drop for Subscription<'_> {
    fn drop(&mut self) {
        self.api.subscribers.fetch_sub(1, Ordering::Release);
        let _ = self.state.db.transaction(|db| {
            db.execute("DELETE FROM temp.wp_readers WHERE id=?1", [self.reader])?;
            if !db.query_row("SELECT EXISTS(SELECT 1 FROM temp.wp_readers)", [], |r| {
                r.get::<_, bool>(0)
            })? {
                db.execute_batch(
                    "DROP TRIGGER temp.wp_arrival; DROP TRIGGER temp.wp_revoke;
                    DROP TABLE temp.wp_changes; DROP TABLE temp.wp_readers;",
                )?;
            }
            Ok(())
        });
    }
}

pub(super) fn subscribe(
    api: &Service,
    state: &AppState,
    stream: &mut impl Write,
    args: Value,
) -> ResultApi<()> {
    let mut sub = Subscription::open(api, state, &args)?;
    let ready = json!({"event":"stream.ready","accountId":api.account,"sessionId":sub.session});
    // 响应头发出后，任何错误都不能再追加第二个 HTTP 响应。
    if write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").is_err()
        || write!(stream,"event: stream.ready\ndata: {ready}\n\n").is_err() {
        return Ok(());
    }
    let mut beat = Instant::now();
    let result = (|| -> ResultApi<()> {
        loop {
            sub.check()?;
            let changes = sub.batch()?;
            let full = changes.len() == BATCH;
            for change in changes {
                sub.cursor = change.seq;
                let Some(value) = sub.payload(&change)? else {
                    continue;
                };
                let event = match (sub.legacy, change.revoked) {
                    (true, true) => "revoke",
                    (true, false) => "message",
                    (false, true) => "message.revoke",
                    (false, false) => "message.new",
                };
                sub.check()?;
                if write!(stream, "event: {event}\ndata: {value}\n\n").is_err() {
                    return Ok(());
                }
            }
            if beat.elapsed() > Duration::from_secs(10) {
                if write!(stream, ": alive\n\n").is_err() {
                    return Ok(());
                }
                beat = Instant::now();
            }
            if !full {
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    })();
    if let Err((_, code)) = result {
        let error = json!({"event":"stream.error","code":code});
        let _ = write!(stream, "event: stream.error\ndata: {error}\n\n");
    }
    Ok(())
}
