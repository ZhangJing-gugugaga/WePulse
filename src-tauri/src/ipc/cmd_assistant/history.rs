use super::*;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

// scope 是规范化会话 ID 列表、日期及关键词。只保存问答和本机行号，不另存原话。
fn init(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_thread(
      account_id TEXT NOT NULL, scope TEXT NOT NULL, revision TEXT NOT NULL, history TEXT NOT NULL,
      PRIMARY KEY(account_id,scope))",
    )?;
    Ok(())
}

pub(crate) fn purge(conn: &Connection, account: &str, group: Option<&str>) -> AppResult<()> {
    init(conn)?;
    conn.execute(
        "DELETE FROM assistant_thread WHERE account_id=?1 AND
        (?2 IS NULL OR EXISTS(SELECT 1 FROM json_each(scope,'$.groupIds') WHERE value=?2))",
        params![account, group],
    )?;
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct History {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub go_session: Option<String>,
    pub turns: Vec<Turn>,
    // 任何送入模型的上下文被撤回，都不能继续使用可能包含该内容的派生记忆。
    pub evidence: Vec<i64>,
}

pub(super) struct Ticket {
    pub protocol: model_client::Protocol,
    pub id: String,
    pub model: String,
    pub endpoint: String,
}

pub(super) struct Snapshot {
    pub ticket: Ticket,
    pub authorized: bool,
    pub history: History,
}

const ACTIVE: &str = "SELECT COUNT(*) FROM chat_group g WHERE g.account_id=?1 AND g.selected=1
    AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')
    AND g.id IN (SELECT value FROM json_each(?2,'$.groupIds'))";

pub(super) fn recent(conn: &Connection, account: &str) -> AppResult<Vec<AssistantScope>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT scope FROM assistant_thread WHERE account_id=?1
        AND ({})=json_array_length(scope,'$.groupIds') ORDER BY rowid DESC",
        ACTIVE.replace("?2", "assistant_thread.scope")
    ))?;
    let rows = stmt.query_map([account], |r| r.get::<_, String>(0))?;
    rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
}

// 服务变更和测试结论遵守设置页的锁顺序，网络请求期间不持锁。
fn guarded<T>(
    state: &AppState,
    account: &str,
    scope: &AssistantScope,
    f: impl FnOnce(&Connection, &str, Ticket, bool) -> AppResult<T>,
) -> AppResult<T> {
    ensure_unlocked(state)?;
    if account.is_empty() || account != state.account() {
        return Err(changed());
    }
    context::range(scope)?;
    let key = serde_json::to_string(scope)?;
    let generation = state.key_test_generation.lock().map_err(|_| changed())?;
    let model = state.model_name();
    let endpoint = state.base_url();
    let protocol = model_client::Protocol::from_db(&state.db)?;
    state.db.transaction(|conn| {
        init(conn)?;
        let n: usize = conn.query_row(ACTIVE, [account, &key], |r| r.get(0))?;
        if n != scope.group_ids.len() {
            return Err(changed());
        }
        let authorized: bool = conn.query_row(
            "SELECT COUNT(*)=2 FROM setting WHERE key IN (?1,?2)
            AND lower(value) IN ('1','true')",
            [keys::NOTICE_WX, keys::NOTICE_MODEL],
            |r| r.get(0),
        )?;
        let revision: Option<String> = conn
            .query_row(
                "SELECT revision FROM assistant_thread WHERE account_id=?1 AND scope=?2",
                [account, &key],
                |r| r.get(0),
            )
            .optional()?;
        let stamp = serde_json::to_vec(&(
            account,
            &key,
            &model,
            &endpoint,
            protocol,
            *generation,
            authorized,
            revision,
        ))?;
        let ticket = Ticket {
            protocol,
            id: format!("{:x}", Sha256::digest(stamp)),
            model,
            endpoint,
        };
        let answer = f(conn, &key, ticket, authorized)?;
        ensure_unlocked(state)?;
        if account != state.account() {
            return Err(changed());
        }
        Ok(answer)
    })
}

pub(super) fn load(state: &AppState, account: &str, scope: &AssistantScope) -> AppResult<Snapshot> {
    guarded(
        state,
        account,
        scope,
        |conn, key, mut ticket, authorized| {
            let mut history = History::default();
            if authorized {
                let raw: Option<String> = conn
                    .query_row(
                        "SELECT history FROM assistant_thread WHERE account_id=?1 AND scope=?2",
                        [account, key],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(raw) = raw {
                    history = serde_json::from_str(&raw)?;
                    if !context::visible(conn, account, scope, &history.evidence)? {
                        conn.execute(
                            "DELETE FROM assistant_thread WHERE account_id=?1 AND scope=?2",
                            [account, key],
                        )?;
                        ticket.id.clear();
                        history = History::default();
                    }
                }
            }
            Ok(Snapshot {
                ticket,
                authorized,
                history,
            })
        },
    )
    .and_then(|snapshot| {
        if snapshot.ticket.id.is_empty() {
            guarded(state, account, scope, |_, _, ticket, authorized| {
                Ok(Snapshot {
                    ticket,
                    authorized,
                    history: History::default(),
                })
            })
        } else {
            Ok(snapshot)
        }
    })
}

pub(super) fn check(
    state: &AppState,
    account: &str,
    scope: &AssistantScope,
    expected: &Ticket,
    evidence: &[i64],
    sending: bool,
) -> AppResult<()> {
    guarded(state, account, scope, |conn, _, ticket, authorized| {
        if ticket.id != expected.id
            || (sending && !authorized)
            || !context::visible(conn, account, scope, evidence)?
        {
            return Err(changed());
        }
        Ok(())
    })
}

pub(super) fn save(
    state: &AppState,
    account: &str,
    scope: &AssistantScope,
    expected: &Ticket,
    mut history: History,
) -> AppResult<()> {
    guarded(state, account, scope, |conn, key, ticket, authorized| {
        if !authorized
            || expected.id != ticket.id
            || !context::visible(conn, account, scope, &history.evidence)?
        {
            return Err(changed());
        }
        history
            .turns
            .drain(..history.turns.len().saturating_sub(12));
        conn.execute("INSERT OR REPLACE INTO assistant_thread(account_id,scope,revision,history) VALUES(?1,?2,?3,?4)",
            params![account, key, uuid::Uuid::new_v4().to_string(), serde_json::to_string(&history)?])?;
        conn.execute("DELETE FROM assistant_thread WHERE rowid IN
            (SELECT rowid FROM assistant_thread WHERE account_id=?1 ORDER BY rowid DESC LIMIT -1 OFFSET 20)", [account])?;
        Ok(())
    })
}

pub(super) fn forget(state: &AppState, account: &str, request: &AssistantForget) -> AppResult<()> {
    guarded(state, account, &request.scope, |conn, key, ticket, _| {
        if request.ticket != ticket.id {
            return Err(changed());
        }
        if request.all {
            purge(conn, account, None)
        } else {
            conn.execute(
                "DELETE FROM assistant_thread WHERE account_id=?1 AND scope=?2",
                [account, key],
            )?;
            Ok(())
        }
    })
}
