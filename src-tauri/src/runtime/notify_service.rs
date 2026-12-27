//! 提醒服务：到点提醒、免打扰、去重（`notify_log`）、岛内卡片与系统 Toast 分流。

use serde::{Deserialize, Serialize};

use crate::domain::model::{Todo, Urgency};
use crate::domain::notify_rules::{self, Channel, ReminderConfig};
use crate::error::AppResult;
use crate::config::{keys, Defaults};
use crate::store::{settings_repo, todo_repo, Db};
use crate::util::{now_utc, parse_iso_utc};

/// 一条待派发的提醒。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingNotice {
    pub todo_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_text: Option<String>,
    pub urgency: Urgency,
    pub channel: String,
    pub dedupe_key: String,
}

/// 静默期、设置读取异常或群授权失效时不发送。手记独立于群授权。
pub(crate) fn plan_current(
    db: &Db,
    account: &str,
    only: Option<&str>,
    island_visible: bool,
) -> AppResult<Vec<PendingNotice>> {
    if !settings_repo::get_bool_or(db, keys::REMIND_ENABLED, Defaults::REMIND_ENABLED)?
        || is_paused(settings_repo::get(db, keys::NOTIFY_PAUSED_UNTIL)?.as_deref()) {
        return Ok(Vec::new());
    }
    let config = ReminderConfig {
        lead_minutes: settings_repo::get_i64_or(db, keys::REMIND_LEAD, Defaults::REMIND_LEAD_MINUTES)?,
        high_urgency_card: settings_repo::get_bool_or(db, keys::REMIND_CARD, Defaults::HIGH_URGENCY_CARD)?,
        dnd_from: settings_repo::get(db, keys::DND_FROM)?,
        dnd_to: settings_repo::get(db, keys::DND_TO)?,
        ..Default::default()
    };
    let hhmm = chrono::Local::now().format("%H:%M").to_string();
    if notify_rules::in_dnd(&config, &hhmm) {
        return Ok(Vec::new());
    }
    let todos = todo_repo::reminder_candidates(db, account, only)?;
    plan_notices(db, &todos, &config, &hhmm, false, island_visible)
}

/// 扫描到点待办，返回尚未派发过的提醒。
fn plan_notices(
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
            if paused || !config.enabled || !matches!((parse_iso_utc(until), parse_iso_utc(&now)),
                (Some(target), Some(now)) if target <= now) { continue; }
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
            group_id: todo.group_id.clone(),
            title: todo.title.clone(),
            due_text: todo.due_at_local.clone().filter(|_| todo.due_has_clock),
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
    fn 没有明确钟点的急事卡不能显示午夜() {
        let db = Db::in_memory().unwrap();
        let mut task = todo("urgent", "2026-12-13T16:00:00Z", Urgency::High);
        task.due_has_clock = false;
        let config = ReminderConfig { high_urgency_card: true, ..Default::default() };
        let notices = plan_notices(&db, &[task], &config, "10:00", false, true).unwrap();
        assert_eq!(notices[0].channel, "island");
        assert!(notices[0].due_text.is_none());
    }

    #[test]
    fn 未选暂停撤权换号均停止群提醒但不影响本机手记() {
        use crate::store::group_repo;
        let db = Db::in_memory().unwrap();
        let due = (chrono::Utc::now() + chrono::Duration::minutes(15)).to_rfc3339();
        let mut group = todo("group", &due, Urgency::High);
        group.pinned_note = true;
        todo_repo::insert(&db, &group).unwrap();
        let mut local = todo("manual", &due, Urgency::Normal);
        local.group_id = None;
        local.origin = Origin::Manual;
        local.account_id = "local:manual".into();
        local.pinned_note = true;
        todo_repo::insert(&db, &local).unwrap();
        let scan = |account: &str| plan_current(&db, account, None, true).unwrap();
        let check = || plan_current(&db, "acc", Some("group"), true).unwrap();
        let consent = |accepted| settings_repo::set_bool(&db, keys::NOTICE_WX, accepted).unwrap();
        let change = |selected, paused, policy| group_repo::apply_selection(
            &db, "acc", "g1", Some(selected), Some(paused), Some(policy), None).unwrap();
        settings_repo::set_bool(&db, keys::REMIND_CARD, true).unwrap();
        consent(true);
        assert!(check().is_empty());
        group_repo::upsert_discovered(&db, "acc", &[("g1".into(), "合成".into(), None)]).unwrap();
        for (selected, paused, policy) in [(false,false,"all"), (true,true,"all"),
            (true,false,"paused"), (true,false,"intelOnly"), (true,false,"unknown")] {
            change(selected, paused, policy);
            let batch = scan("acc");
            assert_eq!(batch.len(), 1);
            assert_eq!(batch[0].todo_id, "manual");
            assert!(check().is_empty());
        }
        change(true, false, "taskOnly");
        assert_eq!(scan("acc").len(), 2);
        assert_eq!(check()[0].channel, "island");
        assert_eq!(scan("other").len(), 1);
        assert_eq!(scan("").len(), 1);
        assert_eq!(todo_repo::pinned_ids(&db, "other").unwrap(), vec!["manual"]);
        assert_eq!(todo_repo::pinned_ids(&db, "acc").unwrap().len(), 2);
        consent(false);
        assert!(check().is_empty());
        assert_eq!(scan("acc").len(), 1);
        consent(true);
        let pending = check().remove(0);
        change(true, true, "all");
        assert!(check().is_empty());
        assert!(!already_fired(&db, &pending.dedupe_key).unwrap());
        change(true, false, "all");
        assert_eq!(check()[0].dedupe_key, pending.dedupe_key);
        mark_fired(&db, "group", "remind", &pending.dedupe_key).unwrap();
        assert!(check().is_empty());
        assert_eq!(todo_repo::list_for(&db, Some("acc"), None, false, -1, 0).unwrap().1, 2);
    }

    #[test]
    fn 提交前核对修改推迟暂停和完成() {
        let db = Db::in_memory().unwrap();
        let due = (chrono::Utc::now() + chrono::Duration::minutes(15)).to_rfc3339();
        let mut local = todo("local", &due, Urgency::Normal);
        local.group_id = None;
        local.origin = Origin::Manual;
        local.account_id = "local:manual".into();
        local.pinned_note = true;
        todo_repo::insert(&db, &local).unwrap();
        let scan = || plan_current(&db, "", Some("local"), true).unwrap();
        let pending = scan().remove(0);
        settings_repo::set(&db, keys::NOTIFY_PAUSED_UNTIL, &pause_until(Some(5))).unwrap();
        assert!(scan().is_empty());
        settings_repo::set(&db, keys::NOTIFY_PAUSED_UNTIL, "").unwrap();
        settings_repo::set_bool(&db, keys::REMIND_ENABLED, false).unwrap();
        assert!(scan().is_empty());
        settings_repo::set_bool(&db, keys::REMIND_ENABLED, true).unwrap();
        for until in [Some("invalid"), Some(due.as_str()), None] {
            todo_repo::apply_patch(&db, "local", todo_repo::Patch {
                title: Some("新标题"), postpone_until_utc: Some(until), ..Default::default()
            }).unwrap();
            assert_eq!(scan().is_empty(), until.is_some());
        }
        assert_eq!(scan()[0].title, "新标题");
        todo_repo::set_status(&db, "local", TodoStatus::Done, Some("user")).unwrap();
        assert!(scan().is_empty());
        assert!(todo_repo::pinned_ids(&db, "").unwrap().is_empty());
        assert!(!already_fired(&db, &pending.dedupe_key).unwrap());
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
