//! 合成 WCDB 夹具，不读取真实微信、不访问网络。
use md5::Digest;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use wepulse_lib::{
    config::{keys, Preset},
    datasource::{
        self,
        wechat::{extract, probe::WeChatProbe},
        MessageSource,
    },
    domain::model::*,
    error::{AppError, AppResult, ErrCode},
    pipeline::{ModelClient, ModelResult},
    runtime::read_service::{self, ReadRunRequest},
    state::AppState,
    store::{group_repo, settings_repo, Db},
};

struct Replay(std::path::PathBuf);
impl Drop for Replay {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
impl MessageSource for Replay {
    fn kind(&self) -> SourceKind {
        SourceKind::Builtin
    }
    fn detect(&self) -> SourceStatus {
        datasource::playback_status()
    }
    fn read(&self, _: &ReadRequest) -> AppResult<SourceBatch> {
        extract::extract_database(&self.0, &WeChatProbe::default())
    }
}

fn fixture() -> Replay {
    let replay = Replay(std::env::temp_dir().join(format!("wp-{}.db", uuid::Uuid::new_v4())));
    let mut db = rusqlite::Connection::open(&replay.0).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute_batch("CREATE TABLE contact(username TEXT,nick_name TEXT,local_type INTEGER)")
        .unwrap();
    for g in 0..6 {
        let id = if g == 5 {
            "peer".into()
        } else {
            format!("g{g}@chatroom")
        };
        tx.execute("INSERT INTO contact VALUES(?1,?1,1)", [&id]).unwrap();
        let table = format!("Msg_{:x}", md5::Md5::digest(id.as_bytes()));
        tx.execute_batch(&format!("CREATE TABLE {table}(local_id INTEGER PRIMARY KEY,server_id INTEGER,create_time INTEGER,local_type INTEGER,message_content TEXT,is_sender INTEGER)")).unwrap();
        let mut stmt = tx
            .prepare(&format!("INSERT INTO {table} VALUES(?1,?2,?3,?4,?5,0)"))
            .unwrap();
        for i in 1..=600 {
            let n = g * 1000 + i;
            let (kind,body):(i64,String)=match i%15{
 _ if i==599=>(10002,format!("<revokemsg><newmsgid>{}</newmsgid></revokemsg>",g*1000+1)),
 0=>(1,if g==5{"明天发我报告".into()}else{format!("@我 明天发我第{g}组报告")}),
 1=>(1,"今天讨论方案".into()),2=>(1,"收到".into()),
 3=>((57<<32)|49,format!("<appmsg><title>好</title><refermsg><svrid>{}</svrid><content>前文</content></refermsg></appmsg>",n-2)),
 4=>((5<<32)|49,format!("<appmsg><title>文章</title><des>摘要</des><url>https://mp.weixin.qq.com/s/test{g}?scene=2</url></appmsg>")),
 5=>((6<<32)|49,"<title>方案.pdf</title>".into()),
 6=>((19<<32)|49,"<recorditem><datadesc>安排</datadesc></recorditem>".into()),
 7=>(34,"<voice/>".into()),8=>(3,"<img/>".into()),9=>(47,"<emoji/>".into()),
 10=>((2000<<32)|49,"<appmsg/>".into()),
 11=>(1,format!("参考 https://mp.weixin.qq.com/s/test{g}")),
 _=>(1,"进展同步".into())
 };
            stmt.execute(rusqlite::params![i, n, 1700000000 + i, kind, body])
                .unwrap();
        }
    }
    tx.commit().unwrap();
    replay
}

fn model_output(action: &str, primary_key: &str) -> ModelOutput {
    ModelOutput {
        items: vec![ModelItem {
            action: action.to_string(),
            owner_kind: "me".to_string(),
            owner_name: None,
            attribution: "assigned".to_string(),
            due_raw: Some("明天上午十点前".to_string()),
            due_date: None,
            due_time: None,
            due_confidence: Some(0.9),
            urgency: "normal".to_string(),
            must_read: true,
            primary_msg_dedupe_key: primary_key.to_string(),
            evidence_msg_dedupe_keys: vec![],
            merge_target_todo_id: None,
            merge_hint: "new".to_string(),
            confidence: 0.9,
        }],
        completions: vec![],
        notes: None,
    }
}

#[derive(Default)]
struct Faults {
    calls: Mutex<HashMap<String, usize>>,
    permanent: bool,
}
impl ModelClient for Faults {
    fn model_name(&self) -> String {
        "synthetic".into()
    }
    fn analyze(&self, c: &Context) -> AppResult<ModelResult> {
        assert!(c.messages.len() <= 40);
        assert!(wepulse_lib::pipeline::context::render_user_payload(c).chars().count() <= 12000);
        let mut calls = self.calls.lock().unwrap();
        let key = c.messages[0].dedupe_key.clone();
        let n = calls.len() + 1;
        let count = calls.entry(key).or_default();
        *count += 1;
        if self.permanent && c.group_id == "g1@chatroom" && c.messages[0].sent_at_utc == "2023-11-14T22:13:23Z" {
            return Err(AppError::new(ErrCode::ModelTimeout));
        }
        if *count == 1 && n == 3 {
            return Err(AppError::new(ErrCode::ModelTimeout));
        }
        if *count == 1 && n == 7 {
            return Ok(ModelResult::new(model_output("", &c.messages[0].dedupe_key), 1, 1));
        }
        let output = c
            .messages
            .iter()
            .find(|m| m.text.contains("发我"))
            .map(|m| model_output(&m.text, &m.dedupe_key))
            .unwrap_or_default();
        Ok(ModelResult::new(output, 1, 1))
    }
}
fn run(permanent: bool) {
    let source = fixture();
    let state = AppState::new(Db::in_memory().unwrap(), Preset::load().unwrap(), std::env::temp_dir());
    let model = Arc::new(Faults {
        permanent,
        ..Default::default()
    });
    *state.model.lock().unwrap() = model.clone();
    state.set_account("acc");
    for key in [keys::NOTICE_MODEL, keys::NOTICE_WX] {
        settings_repo::set(&state.db, key, "true").unwrap();
    }
    let groups = source
        .read(&ReadRequest::new(vec![]))
        .unwrap()
        .per_group
        .into_iter()
        .map(|g| (g.group_id, g.group_name, None))
        .collect::<Vec<_>>();
    assert_eq!(groups.len(), 6);
    group_repo::upsert_discovered(&state.db, "acc", &groups).unwrap();
    assert!(group_repo::selected_for(&state.db, "acc").unwrap().is_empty());
    for (id, _, _) in groups {
        group_repo::apply_selection(&state.db, "acc", &id, Some(true), None, None, Some(&["我".into()])).unwrap();
    }
    let request = ReadRunRequest {
        run_id: "stress".into(),
        trigger: "backfill".into(),
        group_ids: vec![],
        from_utc: Some("2023-11-14T00:00:00Z".into()),
        to_utc: Some("2023-11-14T23:59:59Z".into()),
    };
    let (added, gaps, progress) = read_service::replay_in_memory(&state, &source, &request).unwrap();
    assert_eq!(added, 3600);
    assert_eq!(gaps, i64::from(permanent));
    assert!(progress.iter().all(|p| p.phase == "done"
        && p.total_messages == 600
        && p.current_batch == p.total_batches
        && p.articles_found == 1));
    let count = |sql: &str| {
        state
            .db
            .with(|c| Ok(c.query_row(sql, [], |r| r.get::<_, i64>(0))?))
            .unwrap()
    };
    assert_eq!(
        count("SELECT count(*) FROM msg WHERE is_system=0 AND withdraw_at IS NOT NULL"),
        6
    );
    assert_eq!(count("SELECT count(*) FROM article_summary"), 6);
    assert!(count("SELECT count(*) FROM analysis_batch") > 7);
    assert_eq!(count("SELECT count(*) FROM analysis_batch WHERE attempt=2"), 2);
    if permanent {
        assert_eq!(
            count("SELECT count(*) FROM analysis_batch WHERE status='failed' AND attempt=3"),
            1
        );
        assert_eq!(count("SELECT count(*) FROM coverage_gap WHERE group_id='g1@chatroom' AND resolved_at IS NULL AND (julianday(to_utc)-julianday(from_utc))*86400<120"),1);
        assert_eq!(
            count("SELECT count(*) FROM scan_coverage WHERE covered_to IS NOT NULL"),
            6
        );
    }
    assert_eq!(
        count("SELECT count(DISTINCT group_id) FROM todo WHERE group_id LIKE '%@chatroom'"),
        5
    );
    assert!(count("SELECT count(*) FROM todo WHERE group_id='peer' AND title LIKE '%明天发我报告%'") > 0);
    assert_eq!(read_service::replay_in_memory(&state, &source, &request).unwrap().0, 0);
    assert_eq!(count("SELECT count(*) FROM msg"), 3600);
    assert_eq!(
        state
            .db
            .with(|c| Ok(c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))?))
            .unwrap(),
        "ok"
    );
}
#[test]
fn massive_mixed_replay() {
    run(false);
}
#[test]
fn failed_chunk_does_not_stop_later_conversations() {
    run(true);
}
