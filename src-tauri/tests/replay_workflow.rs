//! Windows 上独立运行的合成回放。只使用隔离临时库，所有识别结果由固定脚本产生。
use wepulse_lib::config::Preset;
use wepulse_lib::datasource::{playback::PlaybackSource, MessageSource};
use wepulse_lib::domain::model::{Bucket, Context, GroupRule, ModelItem, ModelOutput, RawMessage, ReadRequest, TodoStatus};
use wepulse_lib::error::ErrCode;
use wepulse_lib::pipeline::{analyze::{analyze_group, AnalyzeSettings}, MockModel};
use wepulse_lib::runtime::read_service::{run_once, ReadRunRequest};
use wepulse_lib::state::AppState;
use wepulse_lib::store::{coverage_repo, group_repo, message_repo, queue_repo, todo_repo, Db};

fn source() -> RawMessage {
    PlaybackSource::new().read(&ReadRequest::new(vec!["demo-s01".into()])).unwrap().messages.remove(0)
}

fn item(key: &str, title: &str) -> ModelItem {
    serde_json::from_value(serde_json::json!({
        "action": title, "ownerKind":"me", "attribution":"assigned",
        "primaryMsgDedupeKey":key, "dueRaw":"明天上午十点前", "confidence":0.96
    })).unwrap()
}

fn rule(msg: &RawMessage) -> GroupRule {
    GroupRule { group_id: msg.group_id.clone(), selected:true, paused:false, policy:"all".into(),my_aliases:vec!["小寇".into()] }
}

fn run(db: &Db, account: &str, msg: &RawMessage, model: &MockModel) {
    message_repo::insert_batch(db, account, std::slice::from_ref(msg)).unwrap();
    analyze_group(db, account, model, std::slice::from_ref(msg), &rule(msg), &[], &AnalyzeSettings::default()).unwrap();
}

fn model(items: Vec<ModelItem>) -> MockModel {
    MockModel::new(vec![ModelOutput { items, ..Default::default() }])
}

#[test]
fn 时间边界只投放当时的消息且空窗口有检查结果() {
    let mut request = ReadRequest::new(vec!["demo-s01".into()]);
    request.to_utc = Some("2026-12-11T10:03:00Z".into());
    assert_eq!(PlaybackSource::new().read(&request).unwrap().messages.len(),1);
    request.from_utc = Some("2026-12-11T10:02:12Z".into());
    let empty = PlaybackSource::new().read(&request).unwrap();
    assert!(empty.messages.is_empty());
    assert_eq!(empty.per_group.len(),1);
    assert!(empty.per_group[0].read_to.is_none());
    request.from_utc = Some("2026-12-11T10:04:00Z".into());
    assert!(PlaybackSource::new().read(&request).is_err());
}

#[test]
fn 报价改期及部分失败后重读重启不重复() {
    let _guard = ENV_LOCK.lock().unwrap();
    let dir = std::env::temp_dir().join(format!("wepulse-replay-{}",uuid::Uuid::new_v4()));
    std::env::set_var("APPDATA", &dir);
    std::env::remove_var("WEPULSE_API_KEY");
    std::env::set_var("WEPULSE_PLAYBACK","1");
    let open = || {
        let state=AppState::new(Db::open(&dir.join("playback.db")).unwrap(),Preset::load().unwrap(),dir.clone());
        state.set_account("playback");
        state
    };
    let read = |state:&AppState, groups: &[&str], end:&str| {
        run_once(state,ReadRunRequest{
            run_id:String::new(),trigger:"backfill".into(),
            group_ids: groups.iter().map(|id|id.to_string()).collect(),
            from_utc:Some("2026-12-11T09:00:00Z".into()),to_utc:Some(end.into())
        })
    };
    const QUOTE: &str="demo-quote";
    let state=open();
    for id in [QUOTE,"demo-missing","demo-s03"] {
        group_repo::upsert_discovered(&state.db,"playback",&[(id.into(),format!("{id}（回放）"),None)]).unwrap();
        group_repo::apply_selection(&state.db,"playback",id,Some(true),None,None,Some(&["小寇".into()])).unwrap();
    }
    let first=read(&state,&[QUOTE,"demo-missing"],"2026-12-11T14:00:00Z").unwrap();
    assert!(!first.ok);
    assert_eq!(first.inserted,1);
    assert_eq!(first.per_group.iter().filter(|g|g.phase=="failed").count(),1);
    let first_todo=todo_repo::list(&state.db,Some(Bucket::Mine),false,10,0).unwrap().0.remove(0);
    assert_eq!(first_todo.title,"发新版报价");
    assert!(first_todo.due_at_local.unwrap().starts_with("2026-12-12T10:00"));
    let id = first_todo.id;
    for _ in 0..2 {
        let next=read(&state,&[QUOTE],"2026-12-12T01:00:00Z").unwrap();
        assert!(next.ok);
        let task=todo_repo::require(&state.db,&id).unwrap();
        assert_eq!(task.sources.len(),2);
        assert!(task.due_at_local.unwrap().starts_with("2026-12-12T12:00"));
    }
    todo_repo::set_status(&state.db,&id,TodoStatus::Done,Some("user")).unwrap();
    assert_eq!(read(&state,&[QUOTE],"2026-12-12T01:00:00Z").unwrap().inserted,0);
    assert_eq!(todo_repo::require(&state.db,&id).unwrap().status,TodoStatus::Done);
    todo_repo::set_status(&state.db,&id,TodoStatus::Open,None).unwrap();
    todo_repo::apply_patch(&state.db,&id,todo_repo::Patch{title:Some("我的标题"),postpone_until_utc:Some(Some("2026-12-12T04:30:00Z")),..Default::default()}).unwrap();
    drop(state);
    let state=open();
    for _ in 0..2 {
        assert_eq!(read(&state,&[QUOTE],"2026-12-12T01:00:00Z").unwrap().inserted,0);
        let (todos,count)=todo_repo::list(&state.db,None,true,10,0).unwrap();
        assert_eq!(count,1);
        assert_eq!(todos[0].id,id);
        assert_eq!(todo_repo::events_of(&state.db,&id).unwrap().iter().filter(|e|e.0=="silentImport").count(),1);
        assert_eq!(todos[0].title,"我的标题");
        assert_eq!(todos[0].postpone_until_utc.as_deref(),Some("2026-12-12T04:30:00Z"));
        assert_eq!(todos[0].sources.len(),2);
        assert_eq!(todos[0].status,TodoStatus::Open);
    }
    assert_eq!(message_repo::count_by_group(&state.db,"demo-s03").unwrap(),0);
    assert!(coverage_repo::list(&state.db, "playback").unwrap().is_empty());
    group_repo::apply_selection(&state.db,"playback",QUOTE,None,Some(true),None,None).unwrap();
    assert!(read(&state,&[QUOTE],"2026-12-12T01:00:00Z").is_err());
    drop(state);
    std::fs::remove_file(dir.join("playback.db")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn 同键异帐号不串队列和来源() {
    let db=Db::in_memory().unwrap();
    let msg=source();
    message_repo::insert_batch(&db,"other",std::slice::from_ref(&msg)).unwrap();
    run(&db,"mine",&msg,&model(vec![item("s:1001","发周报")]));
    let rows=message_repo::awaiting_analysis(&db,"mine","demo-s01","测试","playback").unwrap();
    assert!(rows.is_empty());
    let rows=message_repo::awaiting_analysis(&db,"other","demo-s01","测试","playback").unwrap();
    assert_eq!(rows.len(),1);
}

#[test]
fn 降级恢复替换标题时间与归属而保留推迟() {
    let db=Db::in_memory().unwrap();
    let mut msg=source();
    msg.text="@小寇 明天上午十点前问问小王，下午三点前给你".into();
    run(&db,"mine",&msg,&MockModel::with_failure(ErrCode::ModelTimeout));
    let provisional=todo_repo::list(&db,None,true,10,0).unwrap().0.remove(0);
    assert!(!provisional.model_confirmed);
    todo_repo::apply_patch(&db,&provisional.id,todo_repo::Patch{postpone_until_utc:Some(Some("2026-12-12T04:30:00Z")),..Default::default()}).unwrap();
    let mut recovered=item("s:1001","等小王交付");
    recovered.attribution="followUp".into();
    recovered.owner_kind="other".into();
    recovered.owner_name=Some("小王".into());
    recovered.due_raw=Some("明天下午三点".into());
    run(&db,"mine",&msg,&model(vec![recovered]));
    let todo=todo_repo::require(&db,&provisional.id).unwrap();
    assert_eq!(todo.title,"等小王交付");
    assert_eq!(todo.bucket,Bucket::FollowUp);
    assert_eq!(todo.owner_name.as_deref(),Some("小王"));
    assert!(todo.due_at_local.unwrap().starts_with("2026-12-12T15:00"));
    assert_eq!(todo.postpone_until_utc.as_deref(),Some("2026-12-12T04:30:00Z"));
    assert!(todo.model_confirmed);
    assert_eq!(queue_repo::pending_count(&db).unwrap(),0);
}

#[test]
fn 跨群转发按相同发送人原文与发送时间判定() {
    let db=Db::in_memory().unwrap();
    let mut msg=source();
    msg.sender_id=Some("sender-1".into());
    for (group,key,sender) in [("a","s:1","sender-1"),("b","s:2","sender-1"),("c","s:3","sender-2")] {
        msg.group_id=group.into();
        msg.dedupe_key=key.into();
        msg.sender_id=Some(sender.into());
        group_repo::upsert_discovered(&db,"mine",&[(group.into(),"回放".into(),None)]).unwrap();
        group_repo::apply_selection(&db,"mine",group,Some(true),None,None,None).unwrap();
        run(&db,"mine",&msg,&model(vec![item(key,"发周报")]));
    }
    let (rows,count)=todo_repo::list(&db,None,true,10,0).unwrap();
    assert_eq!(count,2);
    assert_eq!(rows.iter().map(|t|t.sources.len()).max(),Some(2));
}

#[test]
fn 长消息后半段的派活不可消失() {
    let mut msg=source();
    msg.text=format!("{}明天交报价","附录".repeat(925));
    let context=Context {group_id:msg.group_id.clone(),group_name:"回放".into(),my_aliases:vec![],messages:vec![msg],references:vec![],candidate_todos:vec![]};
    let payload=wepulse_lib::pipeline::context::render_user_payload(&context);
    assert!(payload.contains("明天交报价"));
}

#[test]
fn 长消息中部的点名不混用其他段落的时间() {
    let mut msg = source();
    msg.text = format!("今天九点开会。{}\n@小寇 明天上午十点前交报价。\n{}后天交预算。",
        "附件📎".repeat(1200), "说明".repeat(1500));
    let ctx = Context {
        group_id: msg.group_id.clone(), group_name: "回放".into(), my_aliases: rule(&msg).my_aliases,
        messages: vec![msg.clone()], references: vec![], candidate_todos: vec![],
    };
    let payload = wepulse_lib::pipeline::context::render_user_payload(&ctx);
    let json: serde_json::Value = serde_json::from_str(&payload).unwrap();
    let text = json["messages"][0]["text"].as_str().unwrap();
    assert!(
        text.chars().count() <= wepulse_lib::pipeline::prefilter::LONG_TEXT_LIMIT
            && text.contains("已省略")
    );
    assert!(text.starts_with("今天九点") && text.ends_with("后天交预算。"));
    assert!(text.contains("@小寇 明天上午十点前交报价"));

    let db = Db::in_memory().unwrap();
    run(&db, "mine", &msg, &MockModel::with_failure(ErrCode::ModelTimeout));
    let (todos, count) = todo_repo::list(&db, None, true, 10, 0).unwrap();
    assert_eq!(count, 1);
    assert!(todos[0].title.contains("交报价"));
    assert!(todos[0].due_at_local.as_deref().unwrap().starts_with("2026-12-12T10:00"));
    assert_eq!(queue_repo::pending_count(&db).unwrap(), 1);
    run(&db, "mine", &msg, &model(vec![item("s:1001", "交报价")]));
    assert_eq!(todo_repo::list(&db, None, true, 10, 0).unwrap().1, 1);
    assert_eq!(queue_repo::pending_count(&db).unwrap(), 0);
}

static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[test]
fn 同句拆出的无期限事项不继承前一项的截止时间() {
    let db = Db::in_memory().unwrap();
    let mut msg = source();
    msg.text = "明天上午十点前交报价，另整理名单，时间待定".into();
    let mut second = item("s:1001", "整理名单");
    second.due_raw = None;
    run(&db, "mine", &msg, &model(vec![item("s:1001", "交报价"), second]));
    let (todos, count) = todo_repo::list(&db, None, true, 10, 0).unwrap();
    assert_eq!(count, 2);
    let quote = todos.iter().find(|t| t.title == "交报价").unwrap();
    let names = todos.iter().find(|t| t.title == "整理名单").unwrap();
    assert!(quote.due_has_clock);
    assert!(names.due_at_utc.is_none() && names.remind_at_utc.is_none() && names.due_raw.is_none());
}

/// 可选输出只交给隔离的 Tauri 验收程序。即使无输出参数，也要实际执行全部回放断言。
#[test]
fn desktop_replay_seed() {
    use wepulse_lib::{config::keys,store::{account_repo,settings_repo,first_read}};
    let _guard = ENV_LOCK.lock().unwrap();
    let dest = std::env::var_os("WEPULSE_REPLAY_DIR").map(std::path::PathBuf::from);
    if let Some(output) = &dest {
        assert!(output.is_absolute() && output.is_dir() && output.read_dir().unwrap().next().is_none(),"仅允许明确指定的空目录");
        let resolved = output.canonicalize().unwrap();
        assert!(!resolved.components().any(|part| part.as_os_str().to_string_lossy().eq_ignore_ascii_case("com.wepulse.desktop")));
    }
    let dir = std::env::temp_dir().join(format!("wepulse-replay-{}", uuid::Uuid::new_v4()));
    std::env::set_var("APPDATA", &dir);
    std::env::remove_var("WEPULSE_API_KEY");
    std::env::set_var("WEPULSE_PLAYBACK","1");
    let path = dir.join("playback.db");
    let state = AppState::new(Db::open(&path).unwrap(), Preset::load().unwrap(),dir.clone());
    account_repo::upsert(&state.db,"playback","合成回放",None,None).unwrap();
    state.set_account("playback");
    settings_repo::set_bool(&state.db, keys::ONBOARD_DONE, true).unwrap();
    settings_repo::set(&state.db,keys::READ_MODE,"manual").unwrap();
    for (id,name) in [("demo-quote","报价项目（回放）"), ("demo-archive","旧事项（回放）")] {
        group_repo::upsert_discovered(&state.db,"playback",&[(id.into(),name.into(),None)]).unwrap();
        group_repo::apply_selection(&state.db,"playback",id,Some(true),None,None,Some(&["小寇".into()])).unwrap();
    }
    for (trigger, end) in [("initial","2026-12-11T14:00:00Z"),("manual","2026-12-12T01:00:00Z")] {
        let report=run_once(&state,ReadRunRequest {
            run_id:format!("replay-{trigger}"),trigger:trigger.into(),group_ids:vec![],
            from_utc:Some("2026-12-11T09:00:00Z".into()),to_utc:Some(end.into())
        }).unwrap();
        assert!(report.ok);
    }
    // 标题始终标出来源。只改本测试库，不伪造用户操作或已授权状态。
    state.db.with(|c| {
        c.execute("UPDATE todo SET title='【回放】'||title WHERE account_id='playback'",[])?;
        Ok(())
    }).unwrap();
    let (todos,count)=todo_repo::list(&state.db,None,true,10,0).unwrap();
    assert_eq!(count,2);
    assert_eq!(todos.iter().find(|t| t.title.contains("报价")).unwrap().sources.len(),2);
    for todo in &todos {
        assert!(todo_repo::events_of(&state.db,&todo.id).unwrap().iter().any(|e|e.0=="silentImport"));
    }
    assert_eq!(first_read::review(&state.db,"playback",None,None).unwrap().len(),1);
    assert!(coverage_repo::list(&state.db, "playback").unwrap().is_empty());
    drop(state);
    if let Some(output)=dest {
        let mut input=std::fs::File::open(&path).unwrap();
        let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(output.join("wepulse.db")).unwrap();
        std::io::copy(&mut input,&mut file).unwrap();
        file.sync_all().unwrap();
    }
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn 插入第二条失败时第一条与队列一起回滚且可重试() {
    let db = Db::in_memory().unwrap();
    let msg = source();
    message_repo::insert_batch(&db,"mine",std::slice::from_ref(&msg)).unwrap();
    db.with(|c| {
        c.execute_batch("CREATE TRIGGER fail_second BEFORE INSERT ON todo
        WHEN NEW.title='交预算' BEGIN SELECT RAISE(ABORT, 'fixture'); END;")?;
        Ok(())
    }).unwrap();
    let outputs = || model(vec![item("s:1001","交周报"),item("s:1001","交预算")]);
    let result = analyze_group(&db, "mine", &outputs(), std::slice::from_ref(&msg),
        &rule(&msg), &[], &AnalyzeSettings::default());
    assert!(result.is_err());
    assert_eq!(todo_repo::list(&db,None,true,10,0).unwrap().1,0);
    assert_eq!(queue_repo::pending_count(&db).unwrap(),1);
    db.with(|c| { c.execute_batch("DROP TRIGGER fail_second")?; Ok(()) }).unwrap();
    for _ in 0..2 {
        run(&db,"mine",&msg,&outputs());
        assert_eq!(todo_repo::list(&db,None,true,10,0).unwrap().1,2);
        assert_eq!(queue_repo::pending_count(&db).unwrap(),0);
    }
}

#[test]
fn 已处理和人工标题在服务恢复后仍保持() {
    for done in [false,true] {
        let db=Db::in_memory().unwrap();
        let mut msg=source();
        msg.text="@小寇 明天上班前发报价".into();
        run(&db,"mine",&msg,&MockModel::with_failure(ErrCode::ModelNoKey));
        let draft=todo_repo::list(&db,None,true,10,0).unwrap().0.remove(0);
        todo_repo::apply_patch(&db,&draft.id,todo_repo::Patch{title:Some("核对报价后再发"),..Default::default()}).unwrap();
        todo_repo::add_event(&db,&draft.id,"updated",&serde_json::json!({
            "by":"user","title":true,"due":false,"owner":false
        })).unwrap();
        if done { todo_repo::set_status(&db,&draft.id,TodoStatus::Done,Some("user")).unwrap(); }
        run(&db,"mine",&msg,&model(vec![item("s:1001","发新版报价")]));
        let current=todo_repo::require(&db,&draft.id).unwrap();
        assert_eq!(current.title,"核对报价后再发");
        assert_eq!(current.status, if done {TodoStatus::Done} else {TodoStatus::Open});
        if !done {
            assert!(current.due_at_local.unwrap().starts_with("2026-12-12T10:00"));
            assert!(current.model_confirmed);
        }
        assert_eq!(todo_repo::list(&db,None,true,10,0).unwrap().1,1);
    }
}

#[test]
fn 撤回清空副本并保留完成状态() {
    for done in [false,true] {
        let db=Db::in_memory().unwrap();
        let mut msg=source();
        run(&db,"mine",&msg,&model(vec![item("s:1001","发周报")]));
        let id=todo_repo::list(&db,None,true,10,0).unwrap().0.remove(0).id;
        if done { todo_repo::set_status(&db,&id,TodoStatus::Done,Some("user")).unwrap(); }
        msg.withdraw_at=Some("2026-12-11T10:10:00Z".into());
        for _ in 0..2 {
            message_repo::insert_batch(&db,"mine",std::slice::from_ref(&msg)).unwrap();
            let todo=todo_repo::require(&db,&id).unwrap();
            assert_eq!(todo.status, if done {TodoStatus::Done} else {TodoStatus::ConfirmPending});
            assert!(todo.action_text.is_none());
            assert!(todo.sources[0].quote_text.is_none());
            assert_eq!(todo.sources[0].role.as_str(),"withdraw");
            assert!(message_repo::list_by_group(&db,"demo-s01",None,None,5).unwrap()[0].text.is_empty());
        }
    }
}

#[test]
fn 已有同名群不许换号改名或串规则() {
    use wepulse_lib::store::rule_repo;
    let db=Db::in_memory().unwrap();
    group_repo::upsert_discovered(&db,"a",&[("g".into(),"原群".into(),None)]).unwrap();
    group_repo::upsert_discovered(&db,"b",&[("g".into(),"新群".into(),None)]).unwrap();
    assert_eq!(group_repo::list_for(&db,"a").unwrap()[0].name,"原群");
    assert_eq!(group_repo::list_for(&db,"b").unwrap()[0].name,"新群");
    assert!(group_repo::selected_for(&db,"b").unwrap().is_empty());
    rule_repo::insert(&db,"r","a",None,"ignore_kind",Some("接龙"),"account").unwrap();
    assert!(!rule_repo::revoke_for(&db,"b","r").unwrap());
    assert!(rule_repo::active_for(&db,"b").unwrap().is_empty());
    assert_eq!(rule_repo::list_for(&db,"a").unwrap().len(),1);
}

#[test]
fn 疑似转派和完成需要证据且不自动消项() {
    for (hint,status) in [("transfer_out",TodoStatus::SuspectTransferred),("complete",TodoStatus::SuspectDone)] {
        let db=Db::in_memory().unwrap();
        let mut msg=source();
        run(&db,"mine",&msg,&model(vec![item("s:1001","交周报")]));
        let task=todo_repo::list(&db,None,true,10,0).unwrap().0.remove(0);
        msg.dedupe_key="s:answer".into();
        msg.text="收到".into();
        run(&db,"mine",&msg,&model(vec![item("s:answer","交周报")]));
        assert_eq!(todo_repo::require(&db,&task.id).unwrap().status,TodoStatus::Open);
        msg.dedupe_key="s:reply".into();
        msg.text=if hint=="complete" { "周报已经发了" } else { "改由小王负责" }.into();
        let mut suggestion=item("s:reply","交周报");
        suggestion.merge_target_todo_id=Some(task.id.clone());
        suggestion.merge_hint=hint.into();
        run(&db,"mine",&msg,&model(vec![suggestion]));
        let current=todo_repo::require(&db,&task.id).unwrap();
        assert_eq!(current.status,status);
        assert!(current.status.is_active());
        assert_eq!(current.sources.len(),2);
        assert_eq!(current.sources.last().unwrap().quote_text.as_deref(),Some(msg.text.as_str()));
    }
}

#[test]
fn 同一快照按群限定时间() {
    let mut request=ReadRequest::new(vec!["demo-s01".into(),"demo-s03".into()]);
    request.group_from_utc.insert("demo-s01".into(),"2026-12-11T10:04:00Z".into());
    request.group_from_utc.insert("demo-s03".into(),"2026-12-11T01:00:00Z".into());
    let batch=PlaybackSource::new().read(&request).unwrap();
    assert_eq!(batch.messages.iter().filter(|m|m.group_id=="demo-s01").count(),1);
    assert_eq!(batch.messages.iter().filter(|m|m.group_id=="demo-s03").count(),2);
}

#[test]
fn 识别服务拒绝未经确认的跳转与非服务响应() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use wepulse_lib::pipeline::{OpenAiCompatClient, ModelClient, Credential, KeySource};
    // 仅用进程内回环地址和合成请求，不访问微信、云服务或本机密钥。
    let redirect_target=TcpListener::bind(("127.0.0.1",0)).unwrap();
    redirect_target.set_nonblocking(true).unwrap();
    for code in [307,308,200] {
        let listener=TcpListener::bind(("127.0.0.1",0)).unwrap();
        let url=format!("http://{}/v1",listener.local_addr().unwrap());
        let target=redirect_target.local_addr().unwrap();
        let server=std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let start=std::time::Instant::now();
            let mut stream=loop {
                if let Ok((stream,_))=listener.accept() { break stream; }
                assert!(start.elapsed() < std::time::Duration::from_secs(5));
                std::thread::sleep(std::time::Duration::from_millis(10));
            };
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
            let mut request=[0;16384];
            assert!(stream.read(&mut request).unwrap()>0);
            let response = format!("HTTP/1.1 {code} Test\r\nLocation: http://{target}/moved\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
            stream.write_all(response.as_bytes()).unwrap();
        });
        let client=OpenAiCompatClient::new(url,"synthetic",2500,Credential::new("synthetic-only",KeySource::Env));
        let result=client.test();
        server.join().unwrap();
        assert!(!result.ok);
        if code!=200 { assert!(result.message.contains("其他地址"),"{result:?}"); }
        assert!(redirect_target.accept().is_err());
    }
}

#[test]
fn 只退回一句话里的其中一件() {
    use wepulse_lib::store::rule_repo;
    let db = Db::in_memory().unwrap();
    let mut msg = source();
    msg.text = "明天交周报、算预算和准备评审".into();
    let outputs = || model(["交周报","算预算","准备评审"].map(|s| item("s:1001",s)).to_vec());
    run(&db,"mine",&msg,&outputs());
    let (todos,total) = todo_repo::list(&db,None,true,20,0).unwrap();
    assert_eq!(total,3);
    let task = todos.iter().find(|t|t.title=="算预算").unwrap();
    todo_repo::set_status(&db,&task.id,TodoStatus::Rejected,Some("user")).unwrap();
    rule_repo::insert(&db,"r","mine",Some(&msg.group_id),rule_repo::kind::NOT_MINE_MSG,
        Some("s:1001"),"single").unwrap();
    for _ in 0..2 {
        let outcome = analyze_group(&db,"mine",&outputs(),std::slice::from_ref(&msg),&rule(&msg),
            &rule_repo::active_for(&db,"mine").unwrap(),&AnalyzeSettings::default()).unwrap();
        assert_eq!(outcome.kept,1);
        assert_eq!(todo_repo::list(&db,None,true,20,0).unwrap().1,3);
        assert_eq!(todo_repo::list(&db,Some(Bucket::Mine),false,20,0).unwrap().1,2);
        assert_eq!(todo_repo::require(&db,&task.id).unwrap().status,TodoStatus::Rejected);
    }
}

#[test]
fn 补扫晚到的旧改期不覆盖后来时间且时段无虚构钟点() {
    let db = Db::in_memory().unwrap();
    let mut msg = source();
    let mut initial = item("s:1001","发周报");
    initial.due_raw=Some("明早".into());
    initial.due_time=Some("08:00".into());
    run(&db,"mine",&msg,&model(vec![initial]));
    let first=todo_repo::list(&db,None,true,10,0).unwrap().0.remove(0);
    assert!(!first.due_has_clock);
    assert!(first.remind_at_utc.is_none());
    for (key,stamp,due) in [("s:later","2026-12-11T12:00:00Z","明天下午三点三十五分"),
        ("s:older","2026-12-11T11:00:00Z","明天中午")] {
        msg.dedupe_key=key.into();
        msg.sent_at_utc=stamp.into();
        msg.text=format!("改到{due}");
        let mut update=item(key,"发周报");
        update.merge_hint="reschedule".into();
        update.merge_target_todo_id=Some(first.id.clone());
        update.due_raw=Some(due.into());
        run(&db,"mine",&msg,&model(vec![update]));
        let current=todo_repo::require(&db,&first.id).unwrap();
        assert!(current.due_at_local.unwrap().starts_with("2026-12-12T15:35"));
    }
    assert_eq!(todo_repo::require(&db,&first.id).unwrap().sources.len(),3);
}

struct Inspect {
    check: fn(&Context),
    cancelled: bool,
    allow_references: bool,
}
impl wepulse_lib::pipeline::ModelClient for Inspect {
    fn model_name(&self)->String { "fixture".into() }
    fn allow_references(&self)->bool { self.allow_references }
    fn analyze(&self, ctx: &Context) -> wepulse_lib::error::AppResult<wepulse_lib::pipeline::ModelResult> {
        (self.check)(ctx);
        Ok(wepulse_lib::pipeline::ModelResult::new(ModelOutput{
            items:vec![item("s:1001","伪造的旧任务")],..Default::default()
        },0,0))
    }
    fn check_commit(&self, _: &rusqlite::Connection, _: &Context, _: bool) -> wepulse_lib::error::AppResult<()> {
        if self.cancelled { Err(wepulse_lib::error::AppError::new(ErrCode::Cancelled)) } else { Ok(()) }
    }
}

#[test]
fn 跨批前文只用于指代且显式回溯不能越界() {
    let db=Db::in_memory().unwrap();
    let original=source();
    let group=&original.group_id;
    group_repo::upsert_discovered(&db,"mine",&[(group.clone(),"回放".into(),None)]).unwrap();
    group_repo::apply_selection(&db,"mine",group,Some(true),None,None,None).unwrap();
    run(&db,"mine",&original,&model(vec![]));
    let mut msg=original.clone();
    msg.sent_at_utc="2026-12-11T10:05:00Z".into();
    msg.text="这件事改到明天".into();
    for (i,(key,allow,expected)) in [(Some("s:1001"),true,true),(Some("s:1001"),false,false),
        (Some("s:不存在"),true,false),(None,true,true)].into_iter().enumerate() {
        msg.dedupe_key=format!("s:next-{i}");
        msg.quote_key=key.map(str::to_string);
        message_repo::insert_batch(&db,"mine",std::slice::from_ref(&msg)).unwrap();
        let client=Inspect { cancelled:false,allow_references:allow,check:if expected {
            |ctx| {
                assert_eq!(ctx.references.len(),1);
                assert_eq!(ctx.references[0].dedupe_key,"s:1001");
                let payload=wepulse_lib::pipeline::context::render_user_payload(ctx);
                assert!(payload.contains("s:1001"));
            }
        } else { |ctx| assert!(ctx.references.is_empty()) }};
        analyze_group(&db,"mine",&client,std::slice::from_ref(&msg),&rule(&msg),&[],&AnalyzeSettings::default()).unwrap();
        assert_eq!(todo_repo::list(&db,None,true,10,0).unwrap().1,0);
    }
}

#[test]
fn 识别回复抵达时已撤销不落库且待分析错误按授权群隔离() {
    let db=Db::in_memory().unwrap();
    let msg=source();
    group_repo::upsert_discovered(&db,"mine",&[(msg.group_id.clone(),"回放".into(),None)]).unwrap();
    group_repo::apply_selection(&db,"mine",&msg.group_id,Some(true),None,None,None).unwrap();
    message_repo::insert_batch(&db,"mine",std::slice::from_ref(&msg)).unwrap();
    let client=Inspect { cancelled:true,allow_references:false,check:|_|{} };
    let err=analyze_group(&db,"mine",&client,std::slice::from_ref(&msg),&rule(&msg),&[],&AnalyzeSettings::default()).unwrap_err();
    assert_eq!(err.code,ErrCode::Cancelled);
    assert_eq!(todo_repo::list(&db,None,true,20,0).unwrap().1,0);
    assert_eq!(queue_repo::pending_count(&db).unwrap(),1);
    run(&db,"mine",&msg,&MockModel::with_failure(ErrCode::ModelTimeout));
    let pending=|account:&str|queue_repo::pending_error_for(&db,account,&msg.group_id).unwrap();
    assert_eq!(pending("other"),None);
    assert_eq!(pending("mine"),Some(ErrCode::ModelTimeout));
    group_repo::apply_selection(&db,"mine",&msg.group_id,None,Some(true),None,None).unwrap();
    assert_eq!(pending("mine"),None);
    group_repo::apply_selection(&db,"mine",&msg.group_id,None,Some(false),None,None).unwrap();
    run(&db,"mine",&msg,&model(vec![item("s:1001","发周报")]));
    assert_eq!(pending("mine"),None);
}

#[test]
fn 发言身份不靠同名且他人专属事项不进我的清单() {
    for (identity, expected) in [(Some("me"),Bucket::Mine),(Some("other"),Bucket::Confirm),(None,Bucket::Confirm)] {
        let db=Db::in_memory().unwrap();
        let mut msg=source();
        msg.sender_id=identity.map(str::to_string);
        msg.sender_name=Some("小寇".into());
        msg.text="我明天上班前发，另请小王录单".into();
        let mut promise=item("s:1001","发周报");
        promise.attribution="myPromise".into();
        promise.due_raw=Some("明天上班前".into());
        let mut other=item("s:1001","录单");
        other.owner_kind="other".into();
        other.owner_name=Some("小王".into());
        run(&db,"me",&msg,&model(vec![promise,other]));
        let (tasks,total)=todo_repo::list(&db,None,true,10,0).unwrap();
        assert_eq!(total,1);
        assert_eq!(tasks[0].title,"发周报");
        assert_eq!(tasks[0].bucket,expected);
    }
}

#[test]
fn 正确群内候选不会被其他群较新的二十五条挤掉() {
    let db=Db::in_memory().unwrap();
    let mut msg=source();
    run(&db,"mine",&msg,&model(vec![item("s:1001","原有候选")]));
    for i in 0..25 {
        let mut unrelated=source();
        unrelated.group_id="another".into();
        unrelated.dedupe_key=format!("s:other-{i}");
        run(&db,"mine",&unrelated,&model(vec![item(&unrelated.dedupe_key,&format!("其他群事项{i}"))]));
    }
    msg.dedupe_key="s:new".into();
    message_repo::insert_batch(&db,"mine",std::slice::from_ref(&msg)).unwrap();
    let client=Inspect { cancelled:false,allow_references:false,check:|context| {
        assert_eq!(context.candidate_todos.len(),1);
        assert_eq!(context.candidate_todos[0].1,"原有候选");
    }};
    analyze_group(&db,"mine",&client,std::slice::from_ref(&msg),&rule(&msg),&[],&AnalyzeSettings::default()).unwrap();
}

#[test]
fn 八类识别失败留队且重试不复制任务() {
    for code in [ErrCode::ModelTimeout,ErrCode::ModelNoKey,ErrCode::ModelAuth,ErrCode::ModelBalance,
        ErrCode::ModelRateLimit,ErrCode::ModelBadOutput,ErrCode::QuotaLocalCap,ErrCode::Unknown] {
        let db=Db::in_memory().unwrap();
        let mut msg=source();
        msg.text="@小寇 明天上午十点前交周报".into();
        group_repo::upsert_discovered(&db,"mine",&[(msg.group_id.clone(),"回放".into(),None)]).unwrap();
        group_repo::apply_selection(&db,"mine",&msg.group_id,Some(true),None,None,None).unwrap();
        for _ in 0..2 {
            run(&db,"mine",&msg,&MockModel::with_failure(code));
            assert_eq!(queue_repo::pending_count_for(&db,"mine").unwrap(),1);
            assert_eq!(queue_repo::pending_error_for(&db,"mine",&msg.group_id).unwrap(),Some(code));
            assert_eq!(todo_repo::list(&db,None,true,20,0).unwrap().1,1);
        }
        for _ in 0..2 {
            run(&db,"mine",&msg,&model(vec![item("s:1001","发周报")]));
            assert_eq!(queue_repo::pending_count_for(&db,"mine").unwrap(),0);
            let (tasks,count)=todo_repo::list(&db,None,true,20,0).unwrap();
            assert_eq!(count,1);
            assert!(tasks[0].model_confirmed);
        }
    }
}

fn loopback(respond: impl FnOnce(String) -> (&'static str, String) + Send + 'static)
    -> (wepulse_lib::pipeline::OpenAiCompatClient, std::thread::JoinHandle<()>) {
    use std::io::{BufRead,BufReader,Read,Write};
    use std::net::TcpListener;
    use wepulse_lib::pipeline::{OpenAiCompatClient, Credential, KeySource};
    let listener=TcpListener::bind(("127.0.0.1",0)).unwrap();
    let url=format!("http://{}/v1",listener.local_addr().unwrap());
    let server=std::thread::spawn(move || {
        listener.set_nonblocking(true).unwrap();
        let start=std::time::Instant::now();
        let mut stream=loop {
            if let Ok((stream,_))=listener.accept() { break stream; }
            assert!(start.elapsed()<std::time::Duration::from_secs(5));
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
        let mut reader=BufReader::new(&mut stream);
        let mut length=0;
        loop {
            let mut line=String::new();
            assert!(reader.read_line(&mut line).unwrap()>0);
            if line.trim().is_empty() { break; }
            if let Some(s)=line.to_ascii_lowercase().strip_prefix("content-length:") {
                length=s.trim().parse::<usize>().unwrap();
            }
        }
        assert!(length>0 && length<65536);
        let mut body=vec![0u8;length];
        reader.read_exact(&mut body).unwrap();
        let body=String::from_utf8(body).unwrap();
        let (kind, reply) = respond(body);
        write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",reply.len(),reply).unwrap();
    });
    (OpenAiCompatClient::new(url,"synthetic",3000,Credential::new("synthetic-only",KeySource::Env)), server)
}

#[test]
fn 本机回环实查识别请求仅发批内编号并复原回复() {
    use wepulse_lib::pipeline::ModelClient;
    let (client, server) = loopback(|body| {
        for forbidden in ["private-sender","private-group","private-local","private-task","synthetic-only"] {
            assert!(!body.contains(forbidden));
        }
        let envelope:serde_json::Value=serde_json::from_str(&body).unwrap();
        assert_eq!(envelope["max_tokens"], 8192, "思考模型的输出预算不能只有 1200");
        let payload:serde_json::Value=serde_json::from_str(envelope["messages"][1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(payload["messages"][0]["dedupeKey"],"m1");
        assert_eq!(payload["candidateTodos"][0]["todoId"],"t1");
        let mut result=item("m1","发周报");
        result.merge_target_todo_id=Some("t1".into());
        result.evidence_msg_dedupe_keys=vec!["m1".into()];
        let content=serde_json::json!({"items":[result],"completions":[]}).to_string();
        let reply=serde_json::json!({"choices":[{"message":{"content":content}}]}).to_string();
        ("application/json", reply)
    });
    let mut msg=source();
    msg.sender_id=Some("private-sender".into());
    msg.group_id="private-group".into();
    msg.dedupe_key="l:builtin:private-group:private-local".into();
    let key=msg.dedupe_key.clone();
    let ctx=Context { group_id:msg.group_id.clone(),group_name:"回放".into(),my_aliases:vec![],messages:vec![msg],
        references:vec![],candidate_todos:vec![("private-task".into(),"发周报".into())] };
    let response=client.analyze(&ctx);
    server.join().unwrap();
    let result=response.unwrap().output.items.remove(0);
    assert_eq!(result.primary_msg_dedupe_key,key);
    assert_eq!(result.evidence_msg_dedupe_keys,vec![key]);
    assert_eq!(result.merge_target_todo_id.as_deref(),Some("private-task"));
}

#[test]
fn 思考内容不进入业务json且正文完整返回() {
    use wepulse_lib::pipeline::ModelClient;
    let (client, server) = loopback(|_| {
        let think1 = serde_json::json!({"choices":[{"delta":{"reasoning_content":"先分析，"},"finish_reason":null}]});
        let think2 = serde_json::json!({"choices":[{"delta":{"reasoning_content":"{\"items\":[]}"},"finish_reason":null}]});
        let content = serde_json::json!({"items":[],"completions":[],"notes":null}).to_string();
        let answer = serde_json::json!({"choices":[{"delta":{"content":content},"finish_reason":null}]});
        let stop = serde_json::json!({"choices":[{"delta":{},"finish_reason":"stop"}]});
        (
            "text/event-stream",
            format!("data: {think1}\n\ndata: {think2}\n\ndata: {answer}\n\ndata: {stop}\n\ndata: [DONE]\n\n"),
        )
    });
    let mut msg = source();
    msg.sender_id = None;
    let ctx = Context { group_id: "g1".into(), group_name: "回放".into(), my_aliases: vec![], messages: vec![msg], references: vec![], candidate_todos: vec![] };
    let result = client.analyze(&ctx).expect("只返回推理字段的中间事件不能当成最终答案");
    assert!(result.output.items.is_empty());
    server.join().unwrap();
}

#[test]
fn 流中断或截短时不清队列且完整重试只写一次() {
    use serde_json::json;
    let db = Db::in_memory().unwrap();
    let mut msg = source();
    msg.text = "请明天交周报".into();
    let rows = std::slice::from_ref(&msg);
    message_repo::insert_batch(&db, "mine", rows).unwrap();
    let content = json!({"items":[item("m1", "交周报")],"completions":[]}).to_string();
    let chunk = json!({"choices":[{"delta":{"content":content}}]});
    let first = format!(": comment\r\n\r\ndata: {chunk}\r\n\r\n");
    let done = "data: [DONE]\n\n";
    let stop = "data: {\"choices\":[{\"finish_reason\":\"stop\",\"delta\":{}}]}\n\n";
    let short = json!({"choices":[{"finish_reason":"length","message":{"content":content}}]});
    for (kind, reply, ok) in [
        ("text/event-stream", first.clone(), false),
        ("text/event-stream", format!("{first}data: broken\n\n{done}"), false),
        ("text/event-stream", format!("{first}{}{done}", stop.replace("stop", "length")), false),
        ("text/event-stream", format!("{first}data: {{\"error\":{{}}}}\n\n{done}"), false),
        ("application/json", short.to_string(), false),
        ("text/event-stream", format!("{first}{stop}"), true),
        ("text/event-stream", format!("{first}{stop}{done}"), true),
        ("text/event-stream", format!("{first}{done}"), true),
    ] {
        let (client, server) = loopback(move |_| (kind, reply));
        let outcome = analyze_group(&db, "mine", &client, rows, &rule(&msg), &[], &AnalyzeSettings::default()).unwrap();
        server.join().unwrap();
        assert_eq!(outcome.degraded, !ok);
        assert_eq!(queue_repo::pending_count(&db).unwrap(), i64::from(!ok));
        assert_eq!(todo_repo::list(&db, None, true, 10, 0).unwrap().1, i64::from(ok));
    }
}
