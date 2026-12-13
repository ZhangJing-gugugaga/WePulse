//! 首读归档只接受已展示、未变化、当前帐号且仍在授权群内的旧事项。
use crate::{domain::model::RawMessage, error::{AppError, AppResult, ErrCode}, store::Db, util::now_utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

pub fn watermark(db: &Db) -> AppResult<i64> {
    db.with(|c| Ok(c.query_row("SELECT coalesce(max(rowid),0) FROM todo", [], |r| r.get(0))?))
}

pub fn record(db: &Db, account: &str, group: &str, run: &str, start: i64, messages: &[RawMessage]) -> AppResult<()> {
    let keys = serde_json::to_string(&messages.iter().map(|m| &m.dedupe_key).collect::<Vec<_>>())?;
    db.with(|c| {
        c.execute(
            "INSERT INTO todo_event(todo_id,kind,payload,at)
             SELECT t.id,'initial',json_object('run',?1,'sent',MAX(s.sent_at_utc),
                'day',date(MAX(s.sent_at_utc),'localtime'),'today',date('now','localtime'),
                'offset',?6),?7
             FROM todo t JOIN todo_source s ON s.todo_id=t.id
             WHERE t.account_id=?2 AND t.group_id=?3 AND t.rowid>?4
               AND t.origin NOT IN ('manual','rebuilt')
               AND s.msg_dedupe_key IN (SELECT value FROM json_each(?5))
               AND NOT EXISTS (SELECT 1 FROM todo_event e WHERE e.todo_id=t.id AND e.kind='initial')
             GROUP BY t.id HAVING MAX(s.sent_at_utc) IS NOT NULL",
            params![run,account,group,start,keys,chrono::Local::now().offset().local_minus_utc(),now_utc()])?;
        Ok(())
    })
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Candidate {
    pub id: String,
    pub title: String,
    pub day: String,
    pub run_id: String,
    pub revision: i64,
    pub updated_at: String,
}

fn candidates(c: &Connection, account: &str, run: Option<&str>) -> AppResult<Vec<Candidate>> {
    let mut stmt = c.prepare(
        "SELECT t.id,t.title,json_extract(e.payload,'$.day'),json_extract(e.payload,'$.run'),
                (SELECT max(id) FROM todo_event WHERE todo_id=t.id),t.updated_at
         FROM todo_event e JOIN todo t ON t.id=e.todo_id
         JOIN chat_group g ON g.id=t.group_id AND g.account_id=t.account_id
         WHERE e.kind='initial' AND t.account_id=?1 AND g.selected=1 AND g.paused=0
           AND g.policy IN ('all','taskOnly') AND t.status='open' AND t.bucket='mine'
           AND t.origin IN ('assigned','myPromise') AND t.pinned_note=0
           AND t.due_at_utc IS NULL AND t.due_at_local IS NULL AND coalesce(t.due_raw,'')=''
           AND t.postpone_until_utc IS NULL AND t.urgency!='high' AND t.model_confirmed=1
           AND json_extract(e.payload,'$.day') < json_extract(e.payload,'$.today')
           AND (?2 IS NULL OR json_extract(e.payload,'$.run')=?2)
           AND NOT EXISTS (SELECT 1 FROM todo_event x WHERE x.todo_id=t.id AND
               (x.id>e.id OR x.kind IN ('updated','pinNote','done','undo','postpone','reopen')))
         ORDER BY 3 DESC,t.id")?;
    let rows = stmt.query_map(params![account,run], |r| Ok(Candidate {
        id:r.get(0)?, title:r.get(1)?, day:r.get(2)?, run_id:r.get(3)?, revision:r.get(4)?, updated_at:r.get(5)?,
    }))?;
    Ok(rows.collect::<Result<Vec<_>,_>>()?)
}

pub fn review(db:&Db, account:&str, run:Option<&str>, selection:Option<&[Candidate]>) -> AppResult<Vec<Candidate>> {
    db.transaction(|tx| {
        let current = candidates(tx,account,run)?;
        if let Some(selected) = selection {
            let mut ids = std::collections::HashSet::new();
            if selected.is_empty() || selected.iter().any(|s| !ids.insert(&s.id) || !current.contains(s)) {
                let mut error = AppError::new(ErrCode::InvalidArg);
                error.user_message = "清单已变化，没有归档任何事项。请重新核对。".into();
                return Err(error);
            }
            let now = now_utc();
            for row in selected {
                tx.execute("UPDATE todo SET status='archived',bucket='archived',updated_at=?2,
                 last_action_at=?2 WHERE id=?1 AND account_id=?3", params![row.id,now,account])?;
                tx.execute("INSERT INTO todo_event(todo_id,kind,payload,at) VALUES(?1,'archived','{}',?2)",
                    params![row.id,now])?;
            }
            return candidates(tx,account,run);
        }
        Ok(current)
    })
}
