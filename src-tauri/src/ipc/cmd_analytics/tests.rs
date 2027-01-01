use super::*;
use crate::store::Db;

fn query(scope: Scope) -> AnalyticsQuery {
    AnalyticsQuery {
        scope,
        from: None,
        to: None,
        group_id: None,
        excluded: vec![],
        year_review: false,
        replies_only: false,
    }
}

fn sample() -> Db {
    let db = Db::in_memory().unwrap();
    db.with(|conn| {
        conn.execute_batch("INSERT INTO chat_group (id,account_id,name,selected,paused,policy,my_aliases,first_seen_at,updated_at)
            VALUES ('ava','me','小南',1,0,'all','[]','',''), ('bo','me','小北',1,0,'all','[]','',''),
            ('owl@chatroom','me','设计组',1,0,'taskOnly','[\"阿远\"]','',''),
            ('silent','me','暂停',1,1,'all','[]','',''),('other','me','未勾选',0,0,'all','[]','',''),
            ('intel','me','资讯',1,0,'intelOnly','[]','',''), ('foreign','them','别的账号',1,0,'all','[]','','');")?;
        for (i,(group,who,second,body)) in [
            ("ava","ava",0,"你好"),
            ("bo","me",30,"请确认"),
            ("ava","ava",90,"你好"),
            ("ava","me",390,"好"),
            ("ava","ava",691,"还有吗"),
            ("owl@chatroom","zhou",350,"@阿远 上午有空吗？"),
            ("owl@chatroom","zhou",359,"@阿远同学 你在吗"),
            ("owl@chatroom","wei",370,"@所有人 早"),
            ("owl@chatroom","wei",371,"回复\n[引用] @阿远"),
            ("silent","unknown",700,"secret"),
            ("other","unknown",701,"secret"),
            ("intel","unknown",702,"secret"),
            ("foreign","unknown",703,"secret"),
            ("ava","me",704,"secret"),
            ("bo","unknown",705,"secret"),
            ("ava","unknown",706,"secret"),
        ].iter().enumerate() {
            let at = chrono::DateTime::from_timestamp(1_700_000_000 + second,0).unwrap()
                .to_rfc3339_opts(chrono::SecondsFormat::Secs,true);
            let account = if *group == "foreign" || i == 15 {"them"} else {"me"};
            conn.execute("INSERT INTO msg(id,account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at,withdraw_at,is_system)
                    VALUES (?1,?2,?3,'builtin',?4,?5,?5,?6,?6,?7,?8,'',?9,?10)",
                rusqlite::params![i+1,account,group,format!("key{i}"),at,who,if i==8 {49} else {1},body,(i==13).then_some("2026"),i==14])?;
        }
        Ok(())
    }).unwrap();
    db
}

fn report(db: &Db, q: AnalyticsQuery) -> AnalyticsReport {
    db.with(|conn| aggregate(conn, "me", &q, &[])).unwrap()
}

#[test]
fn footprint_replies_obey_scope_and_later_answers_change_export_signature() {
    let db = sample();
    let mut q = query(Scope::Footprint);
    assert!(report(&db, q.clone()).replies.is_none());
    q.replies_only = true;
    let first = report(&db, q.clone());
    assert!(first.people.is_empty() && first.timeline.is_empty());
    let result = first.replies.unwrap();
    assert_eq!(result.mine.items.iter().map(|r| r.id).collect::<Vec<_>>(), [5, 6]);
    assert_eq!(result.follow_up.items[0].id, 2);
    q.excluded.push("owl@chatroom".into());
    assert_eq!(report(&db, q.clone()).replies.unwrap().mine.total, 1);
    q.group_id = Some("bo".into());
    q.to = Some("2023-11-16".into());
    let before = report(&db, q.clone());
    assert_eq!(before.replies.unwrap().follow_up.total, 1);
    db.with(|conn| {
        conn.execute_batch("INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
            VALUES('me','bo','builtin','later','2023-11-20T00:00:00Z','2023-11-20T00:00:00Z','bo',1,'已确定周五','');")?;
        Ok(())
    }).unwrap();
    let after = report(&db, q.clone());
    assert_ne!(before.signature, after.signature);
    assert_eq!(after.replies.unwrap().follow_up.total, 0);
    let mut overview = q.clone();
    overview.replies_only = false;
    assert_eq!(report(&db, overview).received, 0);
    q.group_id = None;
    crate::store::message_repo::ignore_reply(&db, "me", 5).unwrap();
    assert_eq!(report(&db, q.clone()).replies.unwrap().mine.total, 0);
    q.scope = Scope::Private;
    assert!(db.with(|conn| aggregate(conn, "me", &q, &[])).is_err());
}

#[test]
fn reply_review_limits_each_direction_and_preserves_same_second_order() {
    let db = sample();
    db.with(|conn| {
        conn.execute_batch("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2100)
            INSERT INTO msg(id,account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
            SELECT i+100,'me','owl@chatroom','builtin','burst'||i,'2024-04-08T10:00:00Z','2024-04-08T10:00:00Z',
            CASE WHEN i%2=0 THEN 'me' ELSE 'zhou' END,1,
            CASE WHEN i%2=0 THEN '@小周 请确认' ELSE '@阿远 请确认' END,'' FROM n;")?;
        Ok(())
    }).unwrap();
    let mut q = query(Scope::Footprint);
    q.replies_only = true;
    q.group_id = Some("owl@chatroom".into());
    let first = report(&db, q.clone());
    let second = report(&db, q.clone());
    assert_eq!(first.signature, second.signature);
    let replies = first.replies.unwrap();
    for (list, newest) in [(replies.mine, 2199), (replies.follow_up, 2200)] {
        assert_eq!(list.total, 1000);
        assert_eq!(list.items.len(), 500);
        assert_eq!(list.items[0].id, newest);
        assert_eq!(list.items[499].id, newest - 998);
    }
    q.from = Some("2024-04-10".into());
    assert_eq!(report(&db, q).replies.unwrap().mine.total, 0);
}

#[test]
fn year_review_uses_visible_private_chats_and_only_their_identified_posts() {
    let db = sample();
    db.with(|conn| {
        for (owner, id, user, name, ts) in [
            ("me", "p1", "ava", "小南", 1_700_000_000),
            ("me", "p2", "bo", "小北", 1_700_000_000),
            ("me", "p3", "ava", "ava", 1_700_000_000),
            ("me", "p4", "ava", "小南", 1_600_000_000),
            ("them", "p5", "ava", "小南", 1_700_000_000),
            ("me", "p6", "silent", "暂停", 1_700_000_000),
            ("me", "p7", "owl@chatroom", "设计组", 1_700_000_000),
        ] {
            conn.execute(r#"INSERT INTO library_archive
                (account_id,section,entry_id,username,author,stamp,search,record)
                VALUES(?1,'moments',?2,?3,?4,?5,'','{"likes":["甲","乙"],"comments":["隐私"]}')"#,
                rusqlite::params![owner, id, user, name, ts])?;
        }
        Ok(())
    }).unwrap();
    let mut q = query(Scope::Footprint);
    q.from = Some("2023-01-01".into());
    q.to = Some("2023-12-31".into());
    assert!(report(&db, q.clone()).annual.is_none());
    q.year_review = true;
    let first = report(&db, q.clone());
    let summary = serde_json::to_value(first.annual).unwrap();
    assert_eq!(summary["months"][0], serde_json::json!({
        "month":11,"name":"小南","messages":4,"firstId":1
    }));
    assert_eq!(summary["posts"], 2);
    assert_eq!(summary["likes"], 4);
    assert_eq!(summary["comments"], 2);
    assert!(!summary.to_string().contains("隐私"));
    assert_eq!(first.signature, report(&db, q.clone()).signature);
    q.excluded.push("ava".into());
    let second = serde_json::to_value(report(&db, q.clone()).annual).unwrap();
    assert_eq!(second["months"][0]["name"], "小北");
    assert_eq!(second["posts"], 1);
    q.group_id = Some("ava".into());
    assert_eq!(serde_json::to_value(report(&db, q.clone()).annual).unwrap()["posts"], 0);
    q.to = Some("2023-11-30".into());
    assert!(db.with(|conn| aggregate(conn, "me", &q, &[])).is_err());
}

#[test]
fn single_chat_dates_point_to_visible_rows_even_with_unknown_sender_and_ties() {
    let db = sample();
    db.with(|c| {
        c.execute(
            "UPDATE msg SET sent_at_utc='2026-08-04T00:01:00Z' WHERE id IN (1,3,4,5,14,16)",
            [],
        )?;
        c.execute("UPDATE msg SET sender_id='' WHERE id=1", [])?;
        Ok(())
    })
    .unwrap();
    let mut q = query(Scope::Private);
    assert!(report(&db, q.clone()).day_anchors.is_empty());
    q.group_id = Some("ava".into());
    let single = report(&db, q.clone());
    assert_eq!(
        single.day_anchors.values().copied().collect::<Vec<_>>(),
        vec![[1, 5]]
    );
    assert_eq!(single.unknown, 1);
    q.excluded.push("ava".into());
    assert!(report(&db, q).day_anchors.is_empty());
}

#[test]
fn five_minute_sessions_are_per_person_and_boundaries_are_inclusive() {
    let db = sample();
    let r = report(&db, query(Scope::Private));
    assert_eq!(
        (r.sent, r.received, r.opened_mine, r.opened_peer),
        (2, 3, 1, 2)
    );
    assert_eq!(r.timeline.len(), 3);
    assert_eq!(
        r.timeline.iter().map(|v| v.id).collect::<Vec<_>>(),
        [5, 2, 1]
    );
    assert_eq!(r.timeline[2].my_wait, Some(390));
    assert_eq!(r.timeline[2].received, 2);
    assert_eq!(r.my_wait.count, 1);
    assert_eq!(r.my_wait.seconds, 390);
    assert_eq!(r.people.len(), 2);
    assert_eq!((r.people[0].sent, r.people[0].received), (1, 3));
    assert_eq!((r.people[1].sent, r.people[1].received), (1, 0));
    assert_eq!(r.hours.iter().sum::<u64>(), 5);
    assert_eq!(r.days.values().sum::<u64>(), 5);
    assert_eq!(r.weekdays.iter().sum::<u64>(), 5);
    assert!(!serde_json::to_string(&r).unwrap().contains("secret"));
}

#[test]
fn mentions_ignore_quotes_and_names_with_shared_prefix() {
    let db = sample();
    let r = report(&db, query(Scope::Footprint));
    assert_eq!((r.mentions, r.mention_all), (1, 1));
    assert_eq!(r.timeline.len(), 5);
    assert_eq!(r.timeline[1].id, 8);
    assert_eq!(r.timeline[2].id, 6);
    let g = report(&db, query(Scope::Group));
    assert_eq!((g.sent, g.received), (0, 4));
    assert_eq!(g.members.len(), 2);
    assert!(g.timeline.iter().all(|v| v.kind != "session"));
    assert_eq!(g.people.len(), 1);
    db.with(|c| {
        c.execute("UPDATE msg SET text='@所有人事同事 早' WHERE id=8", [])?;
        Ok(())
    })
    .unwrap();
    assert_eq!(report(&db, query(Scope::Group)).mention_all, 0);
}

#[test]
fn date_filters_exclusions_and_account_changes_do_not_reuse_results() {
    let db = sample();
    let mut q = query(Scope::Private);
    q.excluded.push("ava".into());
    let r = report(&db, q.clone());
    assert_eq!(r.timeline.len(), 1);
    assert_eq!(r.timeline[0].id, 2);
    q.group_id = Some("bo".into());
    assert_eq!(report(&db, q.clone()).timeline[0].id, 2);
    q.group_id = Some("foreign".into());
    assert!(report(&db, q.clone()).timeline.is_empty());
    q.group_id = None;
    q.from = Some("2025-01-01".into());
    assert!(report(&db, q.clone()).timeline.is_empty());
    q.to = Some("2024-02-30".into());
    assert!(db.with(|conn| aggregate(conn, "me", &q, &[])).is_err());
    q.to = Some("2024-01-01".into());
    assert!(db.with(|conn| aggregate(conn, "me", &q, &[])).is_err());
    let before = report(&db, query(Scope::Private));
    db.with(|c| {
        c.execute("UPDATE chat_group SET paused=1 WHERE id='ava'", [])?;
        Ok(())
    })
    .unwrap();
    assert_ne!(
        before.signature,
        report(&db, query(Scope::Private)).signature
    );
    assert_eq!(
        r.timeline.len(),
        report(&db, query(Scope::Private)).timeline.len()
    );
}

#[test]
fn timeline_limits_detail_only() {
    let db = sample();
    db.with(|conn| {
        conn.execute_batch("WITH RECURSIVE counter(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counter WHERE n<2111)
            INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
            SELECT 'me','ava','builtin','added'||n,'',strftime('%Y-%m-%dT%H:%M:%SZ',1800000000+301*n,'unixepoch'),'ava',1,'重复的短语','' FROM counter;")?;
        Ok(())
    }).unwrap();
    let r = report(&db, query(Scope::Private));
    assert_eq!(r.received, 2114);
    assert_eq!(r.opened_peer, 2113);
    assert_eq!(r.timeline.len(), 2000);
    assert_eq!(r.phrases[0].count, 2111);
    assert!(r.timeline[0].at > r.timeline[1999].at);
}

#[test]
fn validated_exports_do_not_accept_executable_content_or_mismatched_extensions() {
    for kind in ["csv", "json", "png", "webm", "exe"] {
        assert!(validate_export(kind, b"MZfake").is_err());
    }
    assert!(validate_export("csv", "\u{feff}\"时间\"".as_bytes()).is_ok());
    assert!(validate_export("json", br#"{"days": []}"#).is_ok());
}

#[test]
fn work_uses_authorized_contacts_and_the_creation_window() {
    let db = sample();
    db.with(|c| {
        for (i,(account,group,status,bucket)) in [
            ("me","ava","done","done"),("me","ava","active","followUp"),
            ("me","ava","rejected","confirm"),("me","bo","active","assigned"),
            ("me","intel","active","assigned"),("me","silent","active","assigned"),
            ("someone","ava","done","done")
        ].iter().enumerate() {
            c.execute("INSERT INTO todo(id,account_id,group_id,status,bucket,title,origin,owner_kind,dedupe_hash,created_at,updated_at,last_action_at)
                VALUES (?1,?2,?3,?4,?5,'fixture','manual','me',?1,'2026-04-12T00:00:00Z','','')",
                rusqlite::params![i.to_string(),account,group,status,bucket])?;
        }
        Ok(())
    }).unwrap();
    let mut work = query(Scope::Work);
    let all = report(&db, work.clone()).tasks;
    assert_eq!((all.done, all.active, all.follow_up), (1, 2, 1));
    work.excluded.push("bo".into());
    let filtered = report(&db, work.clone()).tasks;
    assert_eq!(
        (filtered.done, filtered.active, filtered.follow_up),
        (1, 1, 1)
    );
    work.to = Some("2026-01-01".into());
    assert_eq!(report(&db, work).tasks.done, 0);
}

#[test]
fn withdrawal_and_disabled_policy_invalidate_the_export_even_when_ids_stay_the_same() {
    let db = sample();
    let q = query(Scope::Footprint);
    let before = report(&db, q.clone());
    assert_eq!(before.signature, report(&db, q.clone()).signature);
    db.with(|c| {
        c.execute("UPDATE msg SET withdraw_at='2025' WHERE id=6", [])?;
        c.execute("UPDATE chat_group SET policy='paused' WHERE id='bo'", [])?;
        Ok(())
    })
    .unwrap();
    let after = report(&db, q);
    assert_ne!(after.signature, before.signature);
    assert!(!after.timeline.iter().any(|r| r.id == 6 || r.id == 2));
    assert!(!serde_json::to_string(&after)
        .unwrap()
        .contains("上午有空吗"));
    assert_eq!(message_kind(49, Some((6_i64 << 32) + 49)), "文件");
    assert_eq!(message_kind(49, Some((57_i64 << 32) + 49)), "引用");
}
