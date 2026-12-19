//! 两种单群来源共用的本机指派与改期规则。上下文只活在同一次查询中。
use crate::{
    domain::{
        model::{SourceRole, Todo, TodoSource, TodoStatus, Urgency},
        timeparse,
    },
    error::AppResult,
    ipc::cmd_todo::local_todo,
    pipeline::analyze::AnalyzeSettings,
    store::todo_repo,
    util::{compose_local, truncate_chars},
};
use chrono::{DateTime, Local, Utc};
use rusqlite::Transaction;
use std::sync::LazyLock;

pub struct Input<'a> {
    pub id: String,
    pub sender: &'a str,
    pub sent: DateTime<Local>,
    pub text: &'a str,
    pub action: Option<&'a str>,
}

struct Entry {
    todo: Todo,
    source: Option<TodoSource>,
    revision: Option<(Todo, TodoSource)>,
}

#[derive(Default)]
pub struct Batch {
    entries: Vec<Entry>,
    previous: Option<(String, DateTime<Local>)>,
}

fn source(msg: &Input, role: SourceRole) -> TodoSource {
    TodoSource {
        msg_dedupe_key: msg.id.clone(),
        role,
        quote_text: Some(truncate_chars(msg.text, 500)),
        sent_at_utc: Some(
            msg.sent
                .to_utc()
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        ),
    }
}

fn title(body: &str) -> &str {
    // 只删除能明确分开的前置时限，保留完整原句供核对。
    static PREFIX: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
        r"^(?:请|麻烦)?(?:今天|明天|后天)?(?:上午|下午|晚上|中午)?(?:[一二两三四五六七八九十零0-9]{1,3}点(?:半)?|[0-9]{1,2}[:：][0-9]{2})前[，, ]*"
    ).unwrap()
    });
    let rest = PREFIX.replace(body, "");
    if rest.is_empty() {
        body
    } else {
        &body[body.len() - rest.len()..]
    }
}

impl Batch {
    pub fn interrupt(&mut self) {
        self.previous = None;
    }

    pub fn push(
        &mut self,
        msg: Input,
        settings: &AnalyzeSettings,
        group: &str,
        keep: bool,
    ) -> AppResult<()> {
        let prev = self.previous.take();
        if let Some(body) = msg.action {
            let sentence = truncate_chars(body, 500);
            let due = timeparse::parse(&sentence, msg.sent.date_naive(), &settings.clock);
            let local = due.as_ref().and_then(|d| compose_local(d.date, d.time));
            let mut todo = local_todo(
                if keep { title(&sentence) } else { &sentence },
                local.as_deref(),
                due.map(|d| d.has_clock),
                Some(format!("{group} · {}", msg.sent.format("%Y-%m-%d %H:%M"))),
                settings.remind_lead_minutes,
            )?;
            todo.id = msg.id.clone();
            todo.dedupe_hash = msg.id.clone();
            let age = Utc::now().timestamp_millis() - msg.sent.timestamp_millis();
            if (0..300_000).contains(&age)
                && ["紧急", "尽快", "马上", "立即"]
                    .iter()
                    .any(|v| body.contains(v))
            {
                todo.urgency = Urgency::High;
            }
            if keep
                && !msg.sender.trim().is_empty()
                && !body.contains(['@', '＠', '；', ';', '\n'])
                && todo.due_has_clock
            {
                self.previous = Some((msg.sender.into(), msg.sent));
            }
            self.entries.push(Entry {
                todo,
                source: keep.then(|| source(&msg, SourceRole::Primary)),
                revision: None,
            });
            return Ok(());
        }
        // 不跨群、跨发言人或越过其他消息猜测“改中午”指的是哪一件。
        let Some((sender, at)) = prev else {
            return Ok(());
        };
        if sender != msg.sender || !(1..=600_000).contains(&(msg.sent - at).num_milliseconds()) {
            return Ok(());
        }
        static REVISION: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(
            r"^(?:可以)?(?:延到|推迟到|改到|改成|改为|改)(中午|(?:上午|下午|晚上)?(?:[一二两三四五六七八九十零0-9]{1,3}点(?:半)?|[0-9]{1,2}[:：][0-9]{2}))(?:再交|再发|交|发)?[。！!]?$"
        ).unwrap()
        });
        let Some(hit) = REVISION.captures(msg.text.trim()) else {
            return Ok(());
        };
        let Some(entry) = self.entries.last_mut() else {
            return Ok(());
        };
        let Some(day) = entry
            .todo
            .due_at_local
            .as_deref()
            .and_then(crate::util::local_date_of)
        else {
            return Ok(());
        };
        let Some(due) = timeparse::parse(&hit[1], day, &settings.clock).filter(|d| d.has_clock)
        else {
            return Ok(());
        };
        let Some(local) = compose_local(due.date, due.time) else {
            return Ok(());
        };
        let next = local_todo(
            &entry.todo.title,
            Some(&local),
            Some(true),
            None,
            settings.remind_lead_minutes,
        )?;
        entry.revision = Some((next, source(&msg, SourceRole::Reschedule)));
        Ok(())
    }

    /// 与读取进度共用事务。数量只计新任务，改期也要刷新已打开的详情。
    pub fn save(self, tx: &Transaction, by: &str) -> AppResult<(usize, bool)> {
        let mut added = 0;
        let mut changed = false;
        for entry in self.entries {
            let id = &entry.todo.id;
            let current = todo_repo::get(tx, id)?;
            if current.is_none() {
                todo_repo::insert(tx, &entry.todo)?;
                if let Some(ref original) = entry.source {
                    todo_repo::add_source(tx, id, original, None)?;
                }
                todo_repo::add_event(tx, id, "created", &serde_json::json!({"by":by}))?;
                added += 1;
            }
            let Some((new, revision)) = entry.revision else {
                continue;
            };
            if let Some(ref old) = current {
                if old.status != TodoStatus::Open
                    || old.sources.len() != 1
                    || old.sources[0].role != SourceRole::Primary
                    || old.sources[0].msg_dedupe_key != *id
                    || old.sources[0].quote_text.is_none()
                    || old.sources[0].quote_text
                        != entry.source.as_ref().and_then(|s| s.quote_text.clone())
                    || old.due_at_utc != entry.todo.due_at_utc
                    || todo_repo::events_of(tx, id)?
                        .iter()
                        .any(|(_, _, v)| v["by"] == "user" && v["due"] == true)
                {
                    continue;
                }
            }
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM todo_source WHERE msg_dedupe_key=?1)",
                [&revision.msg_dedupe_key],
                |r| r.get::<_, bool>(0),
            )? {
                continue;
            }
            todo_repo::apply_patch(
                tx,
                id,
                todo_repo::Patch {
                    due_at_local: Some(new.due_at_local.as_deref()),
                    due_at_utc: Some(new.due_at_utc.as_deref()),
                    due_has_clock: Some(true),
                    remind_at_utc: Some(new.remind_at_utc.as_deref()),
                    sort_key: current
                        .as_ref()
                        .is_none_or(|t| t.sort_key >= 0.0)
                        .then_some(new.sort_key),
                    ..Default::default()
                },
            )?;
            todo_repo::add_source(tx, id, &revision, None)?;
            todo_repo::add_event(tx, id, "reschedule", &serde_json::json!({"by":by}))?;
            changed = true;
        }
        Ok((added, changed || added > 0))
    }
}
