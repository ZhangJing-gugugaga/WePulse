use super::super::tests::sample;
use super::*;
use std::io::{BufRead, BufReader};

fn insert(s: &AppState, n: i64) {
    s.db.with(|db|{
        db.execute("WITH RECURSIVE rows(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM rows WHERE x<?1)
            INSERT INTO msg(account_id,group_id,source,dedupe_key,server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
            SELECT 'acct','a@chatroom','builtin','row'||x,cast(9007199254740992+x AS TEXT),
            '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','user',1,'合成消息'||x,'' FROM rows",[n])?;
        Ok(())
    }).unwrap();
}
fn sql(s: &AppState, statement: &str) {
    s.db.with(|db| Ok(db.execute_batch(statement)?)).unwrap()
}

#[test]
fn muted_group_rejects_direct_subscriptions_and_skips_events_until_reconnect() {
    let (s, mut service) = sample();
    service.push = true;
    let api = Arc::new(service);
    *s.integration.lock().unwrap() = Some(api.clone());
    let args = json!({"accountId":"acct"});
    let direct = json!({"accountId":"acct","sessionId":"a@chatroom"});
    let old = Subscription::open(&api, &s, &args).unwrap();
    sql(&s,"INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at,notice_flag)
        VALUES('acct','','a@chatroom','甲','群聊','','','','','',1)");
    let set = |exceptions: Vec<&str>| {
        let key = format!("message.alert.{}", crate::ipc::cmd_preferences::token("acct"));
        let settings = json!({"enabled":false,"only":false,"groups":[],
            "mute":{"groupValue":true,"pushExceptions":exceptions}});
        settings_repo::set(&s.db, &key, &settings.to_string()).unwrap();
        crate::ipc::cmd_integration::refresh_push_scope(&s, "acct");
    };
    set(vec![]);
    assert_eq!(old.check(), Err((409, "push.filter_changed")));
    assert_eq!(Subscription::open(&api, &s, &direct).err(), Some(FILTERED));
    let sub = Subscription::open(&api, &s, &args).unwrap();
    insert(&s, 1);
    assert_eq!(sub.payload(&sub.batch().unwrap()[0]), Ok(None));
    set(vec!["a@chatroom"]);
    assert!(sub.check().is_err());
    assert!(Subscription::open(&api, &s, &direct).is_ok());
}

#[test]
fn legacy_alias_observes_committed_changes_only() {
    let (s, api) = sample();
    let args = json!({"account_id":"acct","session_id":"a@chatroom"});
    let sub = Subscription::open(&api, &s, &args).unwrap();
    sql(
        &s,
        "BEGIN; UPDATE msg SET withdraw_at='2026-01-01T00:00:00Z' WHERE id=1; ROLLBACK;",
    );
    assert!(sub.batch().unwrap().is_empty());
    insert(&s, 1);
    let changes = sub.batch().unwrap();
    let item = sub.payload(&changes[0]).unwrap().unwrap();
    assert!(sub.legacy);
    assert!(item.get("event").is_none());
    assert_eq!(item["text"], "合成消息1");
    assert_eq!(item["conversation_id"], "a@chatroom");
}

#[test]
fn independent_readers_drain_501_backdated_revokes_without_replay_or_text() {
    let (s, mut api) = sample();
    api.push = true;
    insert(&s, 501);
    let args = json!({"accountId":"acct"});
    let mut first = Subscription::open(&api, &s, &args).unwrap();
    let mut second = Subscription::open(&api, &s, &args).unwrap();
    assert!(first.batch().unwrap().is_empty());
    sql(
        &s,
        "UPDATE msg SET withdraw_at='2026-01-02T00:00:00Z' WHERE id>6;
            UPDATE msg SET withdraw_at='2026-01-03T00:00:00Z' WHERE id>6;",
    );
    let reconnect = Subscription::open(&api, &s, &args).unwrap();
    assert_eq!(status(&api)["available"], 5);
    assert!(reconnect.batch().unwrap().is_empty());
    for sub in [&mut first, &mut second] {
        let mut ids = std::collections::HashSet::new();
        for count in [500, 1, 0] {
            let changes = sub.batch().unwrap();
            assert_eq!(changes.len(), count);
            for change in changes {
                let value = sub.payload(&change).unwrap().unwrap();
                assert_eq!(value["event"], "message.revoke");
                assert!(ids.insert(value["rawid"].as_str().unwrap().to_owned()));
                assert_eq!(value["content"], "");
                assert!(!value.to_string().contains("合成消息"));
                sub.cursor = change.seq;
            }
        }
        assert_eq!(ids.len(), 501);
    }
    drop((first, second));
    sql(
        &s,
        "UPDATE msg SET withdraw_at='2026-01-02T00:00:00Z' WHERE id=1;",
    );
    assert_eq!(reconnect.batch().unwrap().len(), 1);
    drop(reconnect);
    assert_eq!(status(&api)["available"], 8);
    let objects =
        s.db.with(|db| {
            Ok(db.query_row(
                "SELECT count(*) FROM sqlite_temp_master WHERE name LIKE 'wp_%'",
                [],
                |r| r.get::<_, i64>(0),
            )?)
        })
        .unwrap();
    assert_eq!(objects, 0);
}

#[test]
fn delayed_send_rechecks_session_account_lock_and_withdrawal() {
    let (s, api) = sample();
    let args = json!({"accountId":"acct","sessionId":"a@chatroom"});
    let sub = Subscription::open(&api, &s, &args).unwrap();
    insert(&s, 2);
    sql(
        &s,
        "UPDATE chat_group SET selected=1 WHERE id='b';
        UPDATE msg SET group_id='b' WHERE id=8;
        UPDATE msg SET withdraw_at='2026-01-02T00:00:00Z' WHERE id=4;",
    );
    let changes = sub.batch().unwrap();
    let send = |i: usize| sub.payload(&changes[i]);
    let value = send(0).unwrap().unwrap();
    assert_eq!(value["sourceName"], "user");
    assert_eq!(value["groupName"], "甲");
    assert_eq!(value["content"], "合成消息1");
    assert_eq!(value["sessionType"], "group");
    assert_eq!(value["timestamp"], 1767225600);
    assert_eq!(value["rawid"], "9007199254740993");
    assert_eq!(send(1), Ok(None));
    assert_eq!(send(2), Ok(None));
    sql(&s, "UPDATE chat_group SET paused=1 WHERE account_id='acct'");
    assert_eq!(send(0), Ok(None));
    sql(
        &s,
        "UPDATE chat_group SET paused=0 WHERE account_id='acct';
        UPDATE msg SET withdraw_at='2026-01-02T00:00:00Z' WHERE id=7;",
    );
    assert_eq!(send(0), Ok(None));
    s.locked.store(true, Ordering::Release);
    assert_eq!(send(0), Err(PAUSED));
    s.locked.store(false, Ordering::Release);
    s.set_account("other");
    assert_eq!(send(0), Err(DENIED));
}

#[test]
fn bounded_journal_requires_resync_and_rejects_ambiguous_scope() {
    let (s, api) = sample();
    let args = json!({"accountId":"acct"});
    for (bad, error) in [
        (json!({"accountId":"acct","sessionId":"b"}), FILTERED),
        (
            json!({"accountId":"acct","sessionId":"a@chatroom","username":"b"}),
            INVALID,
        ),
        (json!({"accountId":"acct","account":"other"}), INVALID),
        (json!({"accountId":"other"}), DENIED),
        (
            json!({"accountId":"acct","filterSessions":[]}),
            (400, "HTTP_API_PUSH_FILTER_RESERVED"),
        ),
    ] {
        assert_eq!(Subscription::open(&api, &s, &bad).err(), Some(error));
    }
    let readers: Vec<_> = (0..LIMIT)
        .map(|_| Subscription::open(&api, &s, &args).unwrap())
        .collect();
    assert_eq!(
        Subscription::open(&api, &s, &args).err(),
        Some((429, "push.subscriber_limit"))
    );
    insert(&s, CAPACITY + 1);
    let count =
        s.db.with(|db| {
            Ok(
                db.query_row("SELECT count(*) FROM temp.wp_changes", [], |r| {
                    r.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(count, CAPACITY);
    assert_eq!(
        readers[0].batch().err(),
        Some((409, "push.resync_required"))
    );
}

fn event(reader: &mut BufReader<TcpStream>, expected: &str) -> Value {
    let mut name = String::new();
    let mut data = String::new();
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).unwrap() > 0);
        if let Some(v) = line.strip_prefix("event: ") {
            name = v.trim().to_owned()
        }
        if let Some(v) = line.strip_prefix("data: ") {
            data = v.trim().to_owned()
        }
        if line.trim().is_empty() && !data.is_empty() {
            break;
        }
    }
    assert_eq!(name, expected);
    serde_json::from_str(&data).unwrap()
}

#[test]
fn authenticated_post_stream_delivers_private_events_and_closes_on_lock() {
    let (s, mut api) = sample();
    api.push = true;
    sql(&s, "UPDATE chat_group SET selected=1 WHERE id='b'");
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    api.port = listener.local_addr().unwrap().port();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(6)))
        .unwrap();
    let (mut server, _) = listener.accept().unwrap();
    let args = json!({"accountId":"acct","sessionId":"b"}).to_string();
    write!(client,"POST /api/v1/push/messages HTTP/1.1\r\nHost: localhost:{}\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\n\r\n{args}",api.port,api.token.lock().unwrap(),args.len()).unwrap();
    let mut reader = BufReader::new(client);
    std::thread::scope(|scope| {
        let handle = scope.spawn(|| api.serve(&mut server, &s));
        assert_eq!(event(&mut reader, "stream.ready")["sessionId"], "b");
        sql(&s,"INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,type_code,text,inserted_at)
            VALUES ('acct','a@chatroom','builtin','skip','','2026-01-01T00:00:00Z',1,'略',''),
                   ('acct','b','builtin','ok','','2026-01-01T00:00:00Z',1,'收到了','');");
        let item = event(&mut reader, "message.new");
        assert_eq!(item["content"], "收到了");
        assert_eq!(item["sessionType"], "private");
        assert_eq!(item["sourceName"], "乙");
        sql(
            &s,
            "UPDATE msg SET withdraw_at='2026-01-01T00:00:01Z' WHERE dedupe_key='ok';",
        );
        let withdrawn = event(&mut reader, "message.revoke");
        assert_eq!(withdrawn["rawid"], item["rawid"]);
        assert!(!withdrawn.to_string().contains("收到了"));
        s.locked.store(true, Ordering::Release);
        assert_eq!(event(&mut reader, "stream.error")["code"], PAUSED.1);
        handle.join().unwrap().unwrap();
    });
    assert_eq!(status(&api)["subscribers"], 0);
}

#[test]
fn saved_filter_is_per_account_cannot_expand_scope_and_invalidates_live_readers() {
    let (s, mut api) = sample();
    api.push = true;
    let args = json!({"accountId":"acct"});
    let current = crate::ipc::cmd_preferences::token("acct");
    let active = Subscription::open(&api, &s, &args).unwrap();
    let mut only = Filter::Only(Default::default());
    let mut excluded = Filter::Except(["a@chatroom".to_owned()].into());
    let mut unknown = Filter::Only(["b".to_owned()].into());
    assert!(unknown.save(&s, Some(&current), Some(&api)).is_err());
    assert!(only.save(&s, Some("stale"), Some(&api)).is_err());
    assert!(active.check().is_ok());
    only.save(&s, Some(&current), Some(&api)).unwrap();
    assert_eq!(active.check(), Err((409, "push.filter_changed")));
    let empty = Subscription::open(&api, &s, &args).unwrap();
    insert(&s, 1);
    let changes = empty.batch().unwrap();
    assert_eq!(empty.payload(&changes[0]), Ok(None));
    let one = json!({"accountId":"acct","sessionId":"a@chatroom"});
    assert_eq!(Subscription::open(&api, &s, &one).err(), Some(FILTERED));
    only.save(&s, Some(&current), Some(&api)).unwrap();
    assert_eq!(empty.check(), Ok(()));
    excluded.save(&s, Some(&current), Some(&api)).unwrap();
    assert_eq!(Subscription::open(&api, &s, &one).err(), Some(FILTERED));
    assert_eq!(Filter::load(&s, "acct").unwrap(), excluded);
    assert_eq!(Filter::load(&s, "other").unwrap(), Filter::All);
    let mut selected = Filter::Only(["a@chatroom".to_owned()].into());
    selected.save(&s, Some(&current), Some(&api)).unwrap();
    let group = Subscription::open(&api, &s, &one).unwrap();
    assert!(group.batch().unwrap().is_empty());
    sql(
        &s,
        "UPDATE msg SET withdraw_at='2026-01-01T00:00:01Z' WHERE id=1;",
    );
    let next = group.batch().unwrap();
    assert_eq!(group.payload(&next[0]).unwrap().unwrap()["groupName"], "甲");
    assert_eq!(Filter::load(&s, "acct").unwrap(), selected);
}
