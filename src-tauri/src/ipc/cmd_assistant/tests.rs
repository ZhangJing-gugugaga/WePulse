use super::*;
use crate::{
    config::Preset,
    store::{settings_repo, Db},
};
use std::io::{Read, Write};
use std::sync::Arc;

static REQUEST_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn fixture() -> Arc<AppState> {
    let db = Db::in_memory().unwrap();
    db.with(|c| {
        c.execute_batch("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at)
            VALUES('work@chatroom','acct','演示群',1,'',''),('peer','acct','演示私聊',1,'',''),
            ('work@chatroom','other','另一账号',1,'','');
            INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at)
            SELECT 'acct','work@chatroom','builtin','hidden-key-'||value,'2026-03-02T12:00:00Z','2026-03-02T12:00:00Z','internal-sender','成员',1,'排期'||value,''
            FROM json_each('[1,2,3,4,5,6,7,8,9,10,11,12]');
            UPDATE msg SET group_id='peer' WHERE id=2;
            UPDATE msg SET account_id='other' WHERE id=3;
            UPDATE msg SET type_code=49, quote_msg_key='hidden-key-5', text='确认'||char(10)||'[引用] 已撤回的内容' WHERE id=4;
            UPDATE msg SET withdraw_at='now' WHERE id=5;
            UPDATE msg SET source='import' WHERE id=6;
            UPDATE msg SET source='playback' WHERE id=7;
            UPDATE msg SET raw_meta=json_object('silentImport',1) WHERE id=8;
            UPDATE msg SET is_system=1 WHERE id=9;
            UPDATE msg SET is_pat=1 WHERE id=10;
            UPDATE msg SET sent_at_utc='2025-01-01T00:00:00Z' WHERE id=11;
            UPDATE msg SET text_decoded=0 WHERE id=12;")?;
        Ok(())
    }).unwrap();
    for key in [keys::NOTICE_WX, keys::NOTICE_MODEL] {
        settings_repo::set_bool(&db, key, true).unwrap();
    }
    let mut preset = Preset::load().unwrap();
    preset.timeout_ms = 2000;
    let state = Arc::new(AppState::new(db, preset, std::env::temp_dir()));
    state.set_account("acct");
    state
}

fn scope() -> AssistantScope {
    AssistantScope {
        group_ids: vec!["work@chatroom".into()],
        from: "2026-03-01".into(),
        to: "2026-03-03".into(),
        keyword: String::new(),
    }
}

fn request(state: &AppState) -> AssistantRequest {
    AssistantRequest {
        scope: scope(),
        ticket: open(state, "acct", &scope()).unwrap().ticket,
        question: "排期有变吗？".into(),
        mode: Mode::Question,
        remember: true,
        consent: true,
    }
}

#[test]
fn only_authorized_original_text_and_numbered_citations() {
    let state = fixture();
    let mut req = request(&state);
    req.scope.group_ids.push("peer".into());
    let batch = state
        .db
        .with(|c| context::prepare(c, "acct", &req, &[], &state.preset))
        .unwrap();
    assert_eq!(batch.ids, [1, 2, 4]);
    assert!(batch.payload.contains("确认"));
    for internal in [
        "已撤回的内容",
        "work@chatroom",
        "internal-sender",
        "hidden-key",
        "acct",
    ] {
        assert!(!batch.payload.contains(internal));
    }
    req.scope.keyword = "撤回".into();
    assert_eq!(
        state
            .db
            .with(|c| context::count(c, "acct", &req.scope))
            .unwrap(),
        0
    );
    let points = context::points(
        r#"{"points":[{"text":"核对","sources":[3,1,1]}]}"#,
        &batch.ids,
    )
    .unwrap();
    assert_eq!(points[0].ids, [4, 1]);
    for raw in [
        r#"{"points":[{"text":"引用","sources":[4]}]}"#,
        r#"{"points":[{"text":"引用","sources":[0]}]}"#,
        r#"{"points":[{"text":"引用","sources":[]}]}"#,
        r#"{"points":[],"tool":"unexpected"}"#,
    ] {
        assert!(context::points(raw, &batch.ids).is_err());
    }
}

#[test]
fn authorization_and_budget_block_sends_without_network() {
    let _guard = REQUEST_TEST.lock().unwrap();
    let state = fixture();
    let mut req = request(&state);
    assert!(matches!(ask(&state,&req),Err(e) if e.code==ErrCode::ModelNoKey));
    req.consent = false;
    assert!(ask(&state, &req).is_err());
    req.consent = true;
    settings_repo::set_i64(&state.db, keys::CAP_DAILY, 1).unwrap();
    usage::record_call(&state.db, 1, 1, 0, 0).unwrap();
    assert!(matches!(ask(&state,&req),Err(e) if e.code==ErrCode::QuotaLocalCap));
    settings_repo::set_bool(&state.db, keys::NOTICE_MODEL, false).unwrap();
    assert_eq!(
        open(&state, "acct", &scope()).unwrap().blocked,
        Some("privacy")
    );
    assert!(ask(&state, &req).is_err());
    state
        .locked
        .store(true, std::sync::atomic::Ordering::Release);
    assert!(open(&state, "acct", &scope()).is_err());
}

#[test]
fn history_is_bound_to_account_scope_consent_and_all_context() {
    let state = fixture();
    let ticket = load(&state, "acct", &scope()).unwrap().ticket;
    let save = || history::History {
        go_session: None,
        turns: vec![Turn {
            question: "示例问题".into(),
            points: vec![Point {
                text: "确认".into(),
                ids: vec![4],
            }],
            at: util::now_local(),
            used: 2,
            total: 2,
            tokens: 10,
            attempts: 1,
            compressed: false,
            model: "示例".into(),
        }],
        evidence: vec![1, 4],
    };
    history::save(&state, "acct", &scope(), &ticket, save()).unwrap();
    let saved = open(&state, "acct", &scope()).unwrap();
    assert_eq!(saved.turns.len(), 1);
    assert_eq!(saved.recent.len(), 1);
    state.set_account("other");
    assert!(open(&state, "acct", &scope()).is_err());
    assert!(open(&state, "other", &scope()).unwrap().turns.is_empty());
    state.set_account("acct");
    for rule in [
        "selected=0",
        "paused=1",
        "policy='intelOnly'",
        "policy='paused'",
    ] {
        state
            .db
            .with(|c| {
                c.execute(
                    &format!("UPDATE chat_group SET {rule} WHERE id='work@chatroom'"),
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        assert!(open(&state, "acct", &scope()).is_err());
        state
            .db
            .with(|c| {
                c.execute("UPDATE chat_group SET selected=1,paused=0,policy='all'", [])?;
                Ok(())
            })
            .unwrap();
    }
    state
        .db
        .with(|c| {
            c.execute("UPDATE msg SET withdraw_at='now' WHERE id=1", [])?;
            Ok(())
        })
        .unwrap();
    assert!(open(&state, "acct", &scope()).unwrap().turns.is_empty());
    assert!(history::save(&state, "acct", &scope(), &ticket, save()).is_err());
    let mut keep = save();
    keep.evidence = vec![4];
    history::save(&state, "acct", &scope(), &ticket, keep).unwrap();
    state
        .db
        .transaction(|tx| purge(tx, "acct", Some("work@chatroom")))
        .unwrap();
    assert!(open(&state, "acct", &scope()).unwrap().recent.is_empty());
}

#[test]
fn summary_spans_dates_and_query_prefers_matches() {
    let state = fixture();
    let mut req = request(&state);
    let mut preset = state.preset.clone();
    preset.batch_max_messages = 1;
    let batch = state
        .db
        .with(|c| context::prepare(c, "acct", &req, &[], &preset))
        .unwrap();
    assert_eq!(batch.ids, [1]);
    assert!(batch.compressed);
    req.mode = Mode::Summary;
    preset.batch_max_messages = 2;
    state
        .db
        .with(|c| {
            c.execute("UPDATE msg SET is_pat=0 WHERE id=10", [])?;
            Ok(())
        })
        .unwrap();
    let batch = state
        .db
        .with(|c| context::prepare(c, "acct", &req, &[], &preset))
        .unwrap();
    assert_eq!(batch.ids, [1, 10]);
}

#[test]
fn loopback_retry_usage_and_forget() {
    let _guard = REQUEST_TEST.lock().unwrap();
    let state = fixture();
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    settings_repo::set(
        &state.db,
        keys::BASE_URL,
        &format!("http://{}", socket.local_addr().unwrap()),
    )
    .unwrap();
    *state.credential.lock().unwrap() = model_client::Credential::new(
        uuid::Uuid::new_v4().to_string(),
        model_client::KeySource::Env,
    );
    let server = std::thread::spawn(move || {
        for status in ["503 Service Unavailable", "200 OK"] {
            let (mut stream, _) = socket.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            let mut input = [0u8; 8192];
            let _ = stream.read(&mut input).unwrap();
            let body = serde_json::json!({"choices":[{"finish_reason":"stop","message":{"content":r#"{"points":[{"text":"确认","sources":[2]}]}"#}}]}).to_string();
            write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    let answer = ask(&state, &request(&state)).unwrap();
    server.join().unwrap();
    assert_eq!(answer.turns[0].points[0].ids, [4]);
    assert_eq!(answer.today_calls, 2);
    assert_eq!(answer.turns[0].attempts, 2);
    let forget = AssistantForget {
        scope: scope(),
        ticket: answer.ticket,
        all: false,
    };
    history::forget(&state, "acct", &forget).unwrap();
    assert!(open(&state, "acct", &scope()).unwrap().turns.is_empty());
}
