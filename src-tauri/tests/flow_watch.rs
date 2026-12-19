//! 本机 HTTP 合成回放。用临时端口验证分页、撤权、断线和跨启动恢复。
use serde_json::{json, Value};
use std::{io::{BufRead, BufReader, Read, Write}, net::TcpListener,
    sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering::SeqCst}}, thread, time::Duration};
use wepulse_lib::{config::Preset, domain::model::TodoStatus, runtime::flow_watch,
    state::AppState, store::{Db, settings_repo, todo_repo}};

struct Server {
    port: u16,
    mode: Arc<AtomicUsize>,
    calls: Arc<AtomicUsize>,
    windows: Arc<Mutex<Vec<(i64,i64)>>>,
    delayed: Arc<Mutex<Option<i64>>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.mode.store(99, SeqCst);
        let _ = std::net::TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn server() -> Server {
    let tcp = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = tcp.local_addr().unwrap().port();
    let mode = Arc::new(AtomicUsize::new(0));
    let calls = Arc::new(AtomicUsize::new(0));
    let windows = Arc::new(Mutex::new(Vec::new()));
    let delayed = Arc::new(Mutex::new(None));
    let server = Server { port, mode: mode.clone(), calls: calls.clone(),
        windows: windows.clone(), delayed: delayed.clone() };
    thread::spawn(move || {
        for stream in tcp.incoming() {
            let mut stream = stream.unwrap();
            let flag = mode.load(SeqCst);
            if flag == 99 { break; }
            calls.fetch_add(1, SeqCst);
            let mut r = BufReader::new(&stream);
            let mut line = String::new();
            r.read_line(&mut line).unwrap();
            let challenge = line.starts_with("GET /v1/capabilities ");
            assert!(challenge || line.starts_with("POST /v1/query "));
            let mut size = 0;
            let mut auth = false;
            loop {
                line.clear();
                if r.read_line(&mut line).unwrap() == 0 || line == "\r\n" {break;}
                if let Some(len) = line.to_lowercase().strip_prefix("content-length: ") {
                    size = len.trim().parse::<usize>().unwrap();
                }
                if line.to_lowercase().starts_with("authorization: bearer wfi_") {auth = true;}
            }
            assert_eq!(auth, !challenge);
            if challenge || flag == 3 {
                let realm = if flag == 7 { "other" } else { "WeFlow-Lite integrations" };
                write!(stream, "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer realm=\"{realm}\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                continue;
            }
            let mut bytes = vec![0; size];
            r.read_exact(&mut bytes).unwrap();
            let v:Value = serde_json::from_slice(&bytes).unwrap();
            let op = v["operation"].as_str().unwrap();
            let q = &v["input"];
            let data = match op {
                "accounts.list" => json!({"items":[{"id":if flag==1 {"switched"} else {"qa-account"}, "ready":true}]}),
                "conversations.list" => json!({"items":[{"id":"qa-room","kind":if flag==4 {1} else {2},"displayName":"合成群"}],"nextCursor":""}),
                "messages.list" => {
                    assert_eq!(q["conversationId"], "qa-room");
                    let second = q["cursor"] == "next";
                    let start = q["startTimeUnixMs"].as_i64().unwrap();
                    let end = q["endTimeUnixMs"].as_i64().unwrap();
                    windows.lock().unwrap().push((start, end));
                    if second && flag == 2 {continue;}
                    if flag == 8 { thread::sleep(Duration::from_millis(300)); }
                    let row = |id:&str, text:&str| json!({"id":id, "direction":1, "kind":if id=="1" {json!(1)} else {json!("text")},
                        "conversationId":if flag==5 {"other"} else {"qa-room"},
                        "text":text, "sentAtUnixMs":q["endTimeUnixMs"].to_string()});
                    if let Some(sent) = *delayed.lock().unwrap() {
                        if (start..=end).contains(&sent) {
                            if flag == 9 { continue; }
                            let mut late = row("late", "@甲 紧急 请补交材料");
                            late["sentAtUnixMs"] = json!(sent.to_string());
                            json!({"items":[late], "nextCursor":""})
                        } else {
                            json!({"items":[], "nextCursor":""})
                        }
                    } else if q["startTimeUnixMs"] == q["endTimeUnixMs"] {
                        json!({"items":[],"nextCursor":""})
                    } else if matches!(flag,10|11|12) {
                        let mut message=if second {row("deadline","可以延到中午")} else {row("assignment","@甲，明天上午十点前发新版报价")};
                        message["senderId"]=json!(if second && flag==12 {"different"} else {"qa-sender"});
                        message["sentAtUnixMs"]=json!((start+i64::from(second)).to_string());
                        json!({"items":[message],"nextCursor":if second || flag==10 {""} else {"next"}})
                    } else if second {
                        json!({"items":[row("1","@甲 请提交"),row("2","请大家明天十点前填写报表"),
                            row("3","@乙 请填写"), row("4","@甲 不用提交了")],"nextCursor":if flag==6 {"next"} else {""}})
                    } else {
                        json!({"items":[row("1","@甲 请提交")],"nextCursor":"next"})
                    }
                }
                _ => panic!("不应查询其他操作"),
            };
            let body=json!({"schema":"weflow-lite.integration.result.v1","operation":op,"data":data}).to_string();
            let _=write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
        }
    });
    server
}

fn state(db: Db) -> AppState {
    AppState::new(db, Preset::load().unwrap(), std::env::temp_dir())
}
fn call(s:&AppState, op:&str)->Value {
    serde_json::to_value(flow_watch::run(s,op,None,None,None,None).unwrap()).unwrap()
}
fn pair(s:&AppState, server:&Server) {
    let token=format!("wfi_{}", "A".repeat(43));
    let v=flow_watch::run(s,"discover",Some(server.port),Some(&token),None,None).unwrap();
    let preview=serde_json::to_value(v).unwrap();
    assert!(!preview.to_string().contains(&token));
    assert!(flow_watch::run(s,"enable",None,None,Some("甲"),Some("wrong")).is_err());
    flow_watch::run(s,"enable",None,None,Some("甲"),preview["ticket"].as_str()).unwrap();
    assert!(!settings_repo::get(&s.db,"local.flowWatch.v1").unwrap().unwrap().contains(&token));
    thread::sleep(Duration::from_millis(10));
}

#[test]
fn rejects_wrong_service_and_private_chat() {
    let server=server();
    let s=state(Db::in_memory().unwrap());
    for flag in [7,4] {
        server.mode.store(flag,SeqCst);
        assert!(flow_watch::run(&s,"discover",Some(server.port),Some(&format!("wfi_{}", "A".repeat(43))),None,None).is_err());
        if flag==7 { assert_eq!(server.calls.load(SeqCst),1); }
        assert!(call(&s,"status")["name"].is_null());
    }
}

#[test]
fn atomic_pages_restart_and_correction() {
    let server=server();
    let db=Db::in_memory().unwrap();
    let s=state(db.clone());
    pair(&s,&server);
    let previous=settings_repo::get(&db,"local.flowWatch.v1").unwrap();
    for flag in [1,2,3,5,6] {
        server.mode.store(flag,SeqCst);
        assert!(call(&s,"check")["problem"].is_string());
        assert_eq!(settings_repo::get(&db,"local.flowWatch.v1").unwrap(),previous);
        assert_eq!(todo_repo::list(&db,None,false,10,0).unwrap().1,0);
    }
    server.mode.store(0,SeqCst);
    db.with(|c|{c.execute_batch("CREATE TRIGGER fail_event BEFORE INSERT ON todo_event BEGIN SELECT RAISE(ABORT,'test'); END;")?;Ok(())}).unwrap();
    assert!(call(&s,"check")["problem"].is_string());
    assert_eq!(settings_repo::get(&db,"local.flowWatch.v1").unwrap(),previous);
    db.with(|c|{c.execute_batch("DROP TRIGGER fail_event")?;Ok(())}).unwrap();
    assert_eq!(call(&s,"check")["added"],2);
    let (rows,total)=todo_repo::list(&db,None,false,10,0).unwrap();
    assert_eq!(total,2);
    assert!(rows.iter().any(|v|v.due_at_local.as_deref().is_some_and(|t|t.contains("T10:00"))));
    todo_repo::set_status(&db,&rows[0].id,TodoStatus::Done,Some("user")).unwrap();
    call(&s,"pause");
    drop(s);
    let s=state(db.clone());
    let before=server.calls.load(SeqCst);
    assert_eq!(call(&s,"check")["paused"],true);
    assert_eq!(server.calls.load(SeqCst),before);
    call(&s,"resume");
    assert_eq!(call(&s,"check")["added"],2);
    assert_eq!(todo_repo::list(&db,None,false,10,0).unwrap().1,1);
    call(&s,"stop");
    assert!(call(&s,"check")["name"].is_null());
}

#[test]
fn disconnect_during_read_discards_pending_data() {
    let server=server();
    let s=state(Db::in_memory().unwrap());
    pair(&s,&server);
    server.mode.store(8,SeqCst);
    let start=server.calls.load(SeqCst);
    thread::scope(|scope| {
        let read=scope.spawn(|| call(&s,"check"));
        for _ in 0..200 {
            if server.calls.load(SeqCst)>=start+3 {break;}
            thread::sleep(Duration::from_millis(5));
        }
        assert!(server.calls.load(SeqCst)>=start+3);
        call(&s,"stop");
        assert!(read.join().unwrap()["name"].is_null());
    });
    assert_eq!(todo_repo::list(&s.db,None,false,10,0).unwrap().1,0);
}

#[test]
fn delayed_message_survives_empty_live_response_and_failed_history_page() {
    let server = server();
    let db = Db::in_memory().unwrap();
    let s = state(db.clone());
    pair(&s, &server);
    let key = "local.flowWatch.v1";
    let mut binding: Value = serde_json::from_str(&settings_repo::get(&db,key).unwrap().unwrap()).unwrap();
    let now = binding["through"].as_i64().unwrap();
    let since = now - 90 * 60_000;
    binding["since"] = json!(since);
    // 模拟旧版绑定。最近一次成功查询时，上游尚无这条 70 分钟前发送的消息。
    settings_repo::set(&db,key,&binding.to_string()).unwrap();
    *server.delayed.lock().unwrap() = Some(now - 70 * 60_000);
    server.mode.store(9,SeqCst);
    let failed = call(&s,"check");
    assert!(failed["problem"].is_string());
    assert_eq!(failed["added"],0);
    assert_eq!(todo_repo::list(&db,None,false,10,0).unwrap().1,0);
    drop(s);
    server.mode.store(0,SeqCst);
    let s = state(db.clone());
    let success = call(&s,"check");
    assert!(success["problem"].is_null());
    assert_eq!(success["added"],1);
    assert_eq!(success["recovered"],1);
    let (rows,n) = todo_repo::list(&db,None,false,10,0).unwrap();
    assert_eq!(n,1);
    assert_eq!(rows[0].urgency.as_str(),"normal");
    todo_repo::set_status(&db,&rows[0].id,TodoStatus::Done,Some("user")).unwrap();
    assert_eq!(call(&s,"check")["added"],1);
    assert_eq!(todo_repo::list(&db,None,false,10,0).unwrap().1,0);
    let windows = server.windows.lock().unwrap();
    assert!(windows.iter().all(|&(from,to)| from >= since && from <= to));
    assert!(windows.iter().any(|&(from,_)| from == since));
}

#[test]
fn older_windows_resume_adjacent_after_restart_and_have_separate_progress() {
    let server = server();
    let db = Db::in_memory().unwrap();
    let s = state(db.clone());
    pair(&s, &server);
    let key = "local.flowWatch.v1";
    let get = || serde_json::from_str::<Value>(&settings_repo::get(&db,key).unwrap().unwrap()).unwrap();
    let mut binding = get();
    let now = binding["through"].as_i64().unwrap();
    binding["since"] = json!(now - 3 * 86_400_000);
    binding.as_object_mut().unwrap().remove("review");
    settings_repo::set(&db,key,&binding.to_string()).unwrap();
    *server.delayed.lock().unwrap() = Some(now - 3 * 3_600_000);
    assert_eq!(call(&s,"check")["recovered"],0);
    let first_start = server.windows.lock().unwrap().last().unwrap().0;
    let before = server.windows.lock().unwrap().len();
    assert_eq!(call(&s,"check")["recovered"],0);
    assert_eq!(server.windows.lock().unwrap().len(),before+1);
    let mut pending = get();
    pending["review"]["due"] = json!(0);
    settings_repo::set(&db,key,&pending.to_string()).unwrap();
    drop(s);
    let s = state(db.clone());
    assert_eq!(call(&s,"check")["recovered"],1);
    assert_eq!(server.windows.lock().unwrap().last().unwrap().1,first_start-1);
    assert!(get()["through"].as_i64().unwrap() >= now);
    assert!(server.windows.lock().unwrap().iter().all(|&(start,_)|start >= now-86_400_000));
}

#[test]
fn adjacent_revision_across_pages_is_atomic_and_respects_user_due() {
    let server = server();
    for manual in [false, true] {
        server.mode.store(10,SeqCst);
        let db = Db::in_memory().unwrap();
        let s = state(db.clone());
        let token = format!("wfi_{}", "A".repeat(43));
        let discover = || serde_json::to_value(flow_watch::run(&s,"discover",Some(server.port),Some(&token),None,None).unwrap()).unwrap();
        let old = discover();
        call(&s,"cancel");
        let enable = |v:&Value| flow_watch::run(&s,"enableWithSources",None,None,Some("甲"),v["ticket"].as_str());
        assert!(enable(&old).is_err());
        let binding=serde_json::to_value(enable(&discover()).unwrap()).unwrap();
        assert_eq!(binding["managed"],false);
        assert_eq!(binding["keepSources"],true);
        thread::sleep(Duration::from_millis(15));
        assert_eq!(call(&s,"check")["added"],1);
        let id = todo_repo::list(&db,None,false,10,0).unwrap().0.remove(0).id;
        server.mode.store(12,SeqCst);
        call(&s,"check");
        let first=todo_repo::require(&db,&id).unwrap();
        assert_eq!(first.sources.len(),1);
        assert!(first.due_at_local.unwrap().contains("T10:00"));
        if manual {
            todo_repo::apply_patch(&db,&id,todo_repo::Patch{
                due_at_utc:Some(None),due_at_local:Some(None),due_has_clock:Some(false),..Default::default()
            }).unwrap();
            todo_repo::add_event(&db,&id,"updated",&json!({"by":"user","due":true})).unwrap();
        }
        drop(s);
        let s=state(db.clone());
        server.mode.store(11,SeqCst);
        for _ in 0..2 { assert_eq!(call(&s,"check")["added"],1); }
        let current=todo_repo::require(&db,&id).unwrap();
        if manual {
            assert!(current.due_at_local.is_none());
            assert_eq!(current.sources.len(),1);
        } else {
            assert_eq!(current.sources.len(),2);
            assert!(current.due_at_local.unwrap().contains("T12:00"));
            assert_eq!(current.sources[1].quote_text.as_deref(),Some("可以延到中午"));
        }
        assert_eq!(todo_repo::list(&db,None,false,10,0).unwrap().1,1);
        assert!(call(&s,"stop")["alias"].is_null());
    }
}
