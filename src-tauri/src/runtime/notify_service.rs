//! 提醒服务：到点提醒、免打扰、去重（`notify_log`）、岛内卡片与系统 Toast 分流。

use serde::{Deserialize, Serialize};

use crate::domain::model::{Todo, Urgency};
use crate::domain::notify_rules::{self, Channel, ReminderConfig};
use crate::error::AppResult;
use crate::store::Db;
use crate::util::{now_utc, parse_iso_utc};

/// 一条待派发的提醒。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingNotice {
    pub todo_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_text: Option<String>,
    pub urgency: Urgency,
    pub channel: String,
    pub dedupe_key: String,
}

/// 扫描到点待办，返回尚未派发过的提醒。
pub fn plan_notices(
    db: &Db,
    todos: &[Todo],
    config: &ReminderConfig,
    now_local_hhmm: &str,
    paused: bool,
    island_visible: bool,
) -> AppResult<Vec<PendingNotice>> {
    let now = now_utc();
    let mut out = Vec::new();
    let mut card_planned = false;

    if notify_rules::in_dnd(config, now_local_hhmm) {
        return Ok(out);
    }

    for todo in todos {
        if !todo.status.is_active() {
            continue;
        }
        let mut config = config.clone();
        let snooze = todo.postpone_until_utc.as_deref();
        if snooze.is_none() && todo.owner_kind == crate::domain::model::OwnerKind::Other {
            config.lead_minutes = 0;
        }
        // 首读和回溯导入的旧急事只参与正常到期提醒。
        if todo.urgency == Urgency::High && db.with(|c| Ok(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM todo_event WHERE todo_id=?1 AND kind='silentImport')",
            [&todo.id], |r| r.get::<_, bool>(0))?))? {
            config.high_urgency_card = false;
        }
        let due = todo.due_at_utc.as_deref().filter(|_| todo.due_has_clock);
        let minutes = due.and_then(parse_iso_utc).and_then(|date| parse_iso_utc(&now).map(|now| ((date - now).num_milliseconds() as f64 / 60000.0).ceil() as i64));
        let plan = if let Some(until) = snooze {
            if paused || !config.enabled || parse_iso_utc(until) > parse_iso_utc(&now) { continue; }
            notify_rules::NotifyPlan { channel: Channel::System, dedupe_key: format!("todo:{}:later:{until}", todo.id) }
        } else {
            let Some(mut plan) = notify_rules::plan(&todo.id, minutes, todo.urgency.as_str(), &config, paused, island_visible)
                else { continue };
            if let Some(date) = due { plan.dedupe_key.push_str(date); }
            plan
        };
        if already_fired(db, &plan.dedupe_key)? {
            continue;
        }

        // 岛内只有一个卡位。其余事项留到下一轮，重新判断是否仍需提醒。
        if plan.channel == Channel::IslandCard {
            if card_planned {
                continue;
            }
            card_planned = true;
        }

        out.push(PendingNotice {
            todo_id: todo.id.clone(),
            title: todo.title.clone(),
            due_text: todo.due_at_local.clone(),
            urgency: todo.urgency,
            channel: match plan.channel {
                Channel::System => "system".to_string(),
                Channel::IslandCard => "island".to_string(),
            },
            dedupe_key: plan.dedupe_key,
        });
    }
    Ok(out)
}

/// 是否已派发过（唯一约束兜底）。
pub fn already_fired(db: &Db, dedupe_key: &str) -> AppResult<bool> {
    db.with(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM notify_log WHERE dedupe_key = ?1",
            [dedupe_key],
            |row| row.get::<_, i64>(0),
        )? > 0)
    })
}

/// 记录已派发。
pub fn mark_fired(db: &Db, todo_id: &str, event: &str, dedupe_key: &str) -> AppResult<()> {
    db.with(|conn| {
        conn.execute(
            "INSERT INTO notify_log(todo_id, event, dedupe_key, fired_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(dedupe_key) DO NOTHING",
            rusqlite::params![todo_id, event, dedupe_key, now_utc()],
        )?;
        Ok(())
    })
}

/// 暂停到期时间（`notify_pause`）。
pub fn pause_until(minutes: Option<i64>) -> String {
    let minutes = minutes.unwrap_or(60).clamp(1, 24 * 60);
    (chrono::Utc::now() + chrono::Duration::minutes(minutes))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// 是否处于暂停期。
pub fn is_paused(until: Option<&str>) -> bool {
    let (Some(until), Some(now)) = (until.and_then(parse_iso_utc), parse_iso_utc(&now_utc())) else {
        return false;
    };
    until > now
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::{Bucket, Origin, OwnerKind, TodoStatus};
    use crate::store::Db;

    fn todo(id: &str, due_utc: &str, urgency: Urgency) -> Todo {
        let now = now_utc();
        Todo {
            id: id.to_string(),
            account_id: "acc".to_string(),
            group_id: Some("g1".to_string()),
            title: "交周报".to_string(),
            action_text: None,
            origin: Origin::Assigned,
            owner_kind: OwnerKind::Me,
            owner_name: None,
            status: TodoStatus::Open,
            bucket: Bucket::Mine,
            due_at_utc: Some(due_utc.to_string()),
            due_at_local: Some(crate::util::to_local_string(due_utc)),
            due_has_clock: true,
            due_raw: Some("十点前".to_string()),
            remind_at_utc: None,
            postpone_until_utc: None,
            urgency,
            priority: 0,
            must_read: false,
            model_confirmed: true,
            confidence: Some(0.9),
            merge_key: None,
            dedupe_hash: format!("h-{id}"),
            pinned_note: false,
            sort_key: 1.0,
            created_at: now.clone(),
            updated_at: now.clone(),
            done_at: None,
            done_by: None,
            last_action_at: now,
            archive_before: None,
            merged_into: None,
            closed_reason: None,
            sources: vec![],
        }
    }

    #[test]
    fn 静音解除后补发且改期重新计时() {
        let db = Db::in_memory().unwrap();
        let due = |minutes| (chrono::Utc::now() + chrono::Duration::minutes(minutes))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let cfg = ReminderConfig { dnd_from: Some("21:00".into()), dnd_to: Some("08:00".into()), ..Default::default() };
        let scan = |when: &str, at: &str| plan_notices(&db, &[todo("wake", at, Urgency::Normal)], &cfg, when, false, true).unwrap();
        let first = due(8);
        assert!(scan("07:59", &first).is_empty());
        let notice = scan("08:00", &first).remove(0);
        mark_fired(&db,"wake","due",&notice.dedupe_key).unwrap();
        assert!(scan("08:01", &first).is_empty());
        assert_eq!(scan("08:01", &due(24)).len(),1);
        assert!(scan("08:01", &due(-3)).is_empty());
    }

    #[test]
    fn 历史急事不弹卡但保留到期提醒() {
        let db = Db::in_memory().unwrap();
        db.with(|c| {
            c.execute("INSERT INTO todo_event(todo_id,kind,at) VALUES('old','silentImport','now')", [])?;
            Ok(())
        }).unwrap();
        for minutes in [90, 10] {
            let due = (chrono::Utc::now() + chrono::Duration::minutes(minutes)).to_rfc3339();
            let notices = plan_notices(&db, &[todo("old",&due,Urgency::High)], &ReminderConfig::default(),"12:00",false,true).unwrap();
            if minutes == 90 { assert!(notices.is_empty()); }
            else { assert_eq!(notices[0].channel, "system"); }
        }
    }

    #[test]
    fn 到点提醒只派发一次() {
        let db = Db::in_memory().expect("建库");
        let due = (chrono::Utc::now() + chrono::Duration::minutes(30))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let todos = vec![todo("t1", &due, Urgency::Normal)];
        let config = ReminderConfig::default();

        let first = plan_notices(&db, &todos, &config, "12:00", false, true).expect("计划");
        assert_eq!(first.len(), 1);
        mark_fired(&db, "t1", "due", &first[0].dedupe_key).expect("记录");
        let second = plan_notices(&db, &todos, &config, "12:00", false, true).expect("计划");
        assert!(second.is_empty(), "同一提醒不得重复派发");
    }

    #[test]
    fn 同时到达的急事分轮派发且失败不跳过() {
        let db = Db::in_memory().unwrap();
        let due = (chrono::Utc::now() + chrono::Duration::minutes(30))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let todos = [
            todo("first", &due, Urgency::High),
            todo("second", &due, Urgency::High),
            todo("due", &due, Urgency::Normal),
        ];
        let scan = || plan_notices(&db, &todos, &ReminderConfig::default(), "12:00", false, true).unwrap();
        let batch = scan();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0].todo_id, "first");
        assert_eq!(batch[1].channel, "system");
        assert_eq!(scan()[0].todo_id, "first");
        for notice in batch {
            mark_fired(&db, &notice.todo_id, "remind", &notice.dedupe_key).unwrap();
        }
        let next = scan();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].todo_id, "second");
    }

    #[test]
    fn 暂停期间不派发() {
        let db = Db::in_memory().expect("建库");
        let due = (chrono::Utc::now() + chrono::Duration::minutes(30))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let todos = vec![todo("t1", &due, Urgency::High)];
        let config = ReminderConfig::default();
        let notices = plan_notices(&db, &todos, &config, "12:00", true, true).expect("计划");
        assert!(notices.is_empty());
    }

    #[test]
    fn 暂停到期时间在未来() {
        let until = pause_until(Some(30));
        assert!(is_paused(Some(&until)));
        assert!(!is_paused(None));
        assert!(!is_paused(Some("2000-01-01T00:00:00Z")));
    }

    #[test]
    fn 跟进不提前且推迟覆盖原提醒() {
        let db = Db::in_memory().unwrap();
        let stamp = |seconds| (chrono::Utc::now()+chrono::Duration::seconds(seconds))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs,true);
        let mut t = todo("follow",&stamp(35),Urgency::Normal);
        t.owner_kind = OwnerKind::Other;
        let scan = |t:&Todo| plan_notices(&db,std::slice::from_ref(t),&ReminderConfig::default(),"12:00",false,true).unwrap();
        assert!(scan(&t).is_empty());
        t.due_at_utc = Some(stamp(-5));
        assert_eq!(scan(&t).len(),1);
        t.postpone_until_utc = Some(stamp(60));
        assert!(scan(&t).is_empty());
        t.postpone_until_utc = Some(stamp(-5));
        let first = scan(&t);
        assert_eq!(first.len(),1);
        mark_fired(&db, &t.id, "later", &first[0].dedupe_key).unwrap();
        assert!(scan(&t).is_empty());
    }
}
