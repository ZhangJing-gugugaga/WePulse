#![allow(non_snake_case)]
use std::{fs, path::PathBuf, io::{Cursor,Write}};
use wepulse_lib::{config::Preset,datasource::chat_file,domain::model::TodoStatus,
    runtime::chat_watch, state::AppState,store::{Db,todo_repo}};
use serde_json::{json,Value};

struct Fixture(PathBuf);
impl Fixture {
    fn file(extension:&str)->Self {
        Self(std::env::temp_dir().join(format!("wepulse-{}.{}",uuid::Uuid::new_v4(),extension)))
    }
    fn write(&self, text:&str) {fs::write(&self.0,text).unwrap();}
    fn parse(&self)->chat_file::Batch {chat_file::read(&self.0).unwrap()}
}
impl Drop for Fixture {fn drop(&mut self){let _=fs::remove_file(&self.0);}}

fn state(db:Db)->AppState {
    AppState::new(db,Preset::load().unwrap(),std::env::temp_dir())
}
fn group(owner:&str,g:&str,messages:Vec<Value>)->String{
    json!({"chatlab":{"version":"0.0.2"},"meta":{"type":"group","platform":"wechat","name":"合成组","ownerId":owner,"groupId":g},"messages":messages}).to_string()
}
fn message(id:&str,text:&str)->Value{
    json!({"type":0,"timestamp":1797076800,"sender":"a","platformMessageId":id,"content":text})
}
fn call(s:&AppState,op:&str)->Value {
    serde_json::to_value(chat_watch::run(s,op,None,None).unwrap()).unwrap()
}
fn bind(s:&AppState,f:&Fixture){
    let (_,token)=chat_watch::preview(s,f.0.clone()).unwrap();
    chat_watch::run(s,"enable",token.as_deref(),Some("甲")).unwrap();
}

#[test]
fn 解析微信分享和不带日期的文本(){
    let f=Fixture::file("txt");
    f.write("\u{feff}·甲\r\n2026年9月5日 08:05\r\n你好\r\n第二行\r\n·乙\r\n2026年9月5日 08:05\r\n你好\r\n第二行\n·乙\n2026年9月5日 08:06\nimages/p.png");
    let b=f.parse();
    assert_eq!((b.messages.len(),b.skipped),(2,1));
    assert_eq!(b.messages[0].text,"你好\n第二行");
    assert!(b.scope.is_none());
    f.write("请整理资料");
    assert_eq!(f.parse().plain.unwrap(),"请整理资料");
    f.write("·甲\n2026年2月30日 08:05\n异常");
    assert!(chat_file::read(&f.0).is_err());
}

#[test]
fn 分享包仅接收单份原生记录且不展开附件(){
    let f=Fixture::file("zip");
    for names in [vec!["聊天记录.txt","images/p.png"],vec!["a/聊天记录.txt","聊天记录.txt"],vec!["../聊天记录.txt"],vec!["unrelated.txt"]] {
        let mut z=zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in &names{
            z.start_file(*name,zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).unwrap();
            z.write_all("·甲\n2026年9月5日 08:05\n请核对".as_bytes()).unwrap();
        }
        fs::write(&f.0,z.finish().unwrap().into_inner()).unwrap();
        assert_eq!(chat_file::read(&f.0).is_ok(), names[0]=="聊天记录.txt");
    }
}

#[test]
fn 群迹和逐行格式可用且不允许私聊与混群(){
    let f=Fixture::file("json");
    f.write(r#"{"metadata":{"groupName":"测试","groupId":"g","accountId":"a"},"messages":[{"localKey":"1","sentAt":"2026-12-01T12:00:00+08:00","text":"请反馈"}]}"#);
    assert_eq!(f.parse().messages.len(),1);
    let f=Fixture::file("jsonl");
    let header=r#"{"_type":"header","chatlab":{"version":"0.0.2"},"meta":{"name":"测试","type":"group","platform":"wechat"}}"#;
    let msg=r#"{"_type":"message","type":0,"timestamp":1797076800,"sender":"a","content":"请检查"}"#;
    f.write(&format!("{header}\n{msg}"));
    assert_eq!(f.parse().messages.len(),1);
    assert!(f.parse().scope.is_none());
    for text in [format!("{header}\n{msg}\n{header}"),format!("{}\n{msg}",header.replace("group","private")),format!("{header}\n{msg}\n{{")] {
        f.write(&text); assert!(chat_file::read(&f.0).is_err());
    }
}

#[test]
fn chatlab_private_is_manual_only_and_scoped_to_two_members() {
    let meta = json!({"name":"合成对话","type":"private","platform":"wechat","ownerId":"me"});
    let members = json!([{"platformId":"me","accountName":"我"},{"platformId":"peer","accountName":"同事"}]);
    let msg = json!({"sender":"peer","type":0,"platformMessageId":"m1","content":"能回复一下排期吗？","timestamp":1797076800});
    let mut data = json!({"chatlab":{"version":"0.0.2"},"meta":meta,"members":members,
        "messages":[msg,msg,{"type":1,"sender":"peer","content":"图片"}]});
    let f = Fixture::file("json");
    f.write(&data.to_string());
    let parsed = f.parse();
    assert_eq!(parsed.messages.len(), 1);
    assert_eq!(parsed.messages[0].sender, "同事");
    assert_eq!(parsed.skipped, 2);
    assert!(parsed.scope.is_none());
    let s = state(Db::in_memory().unwrap());
    assert!(chat_watch::preview(&s, f.0.clone()).unwrap().1.is_none());
    data["messages"][0]["sender"] = json!("stranger");
    f.write(&data.to_string());
    assert!(chat_file::read(&f.0).is_err());
    let f = Fixture::file("jsonl");
    let header = json!({"_type":"header","chatlab":{"version":"0.0.2"},"meta":meta});
    let mut lines = vec![header.to_string()];
    for mut member in members.as_array().unwrap().iter().cloned() {
        member["_type"] = json!("member");
        lines.push(member.to_string());
    }
    let mut row = msg;
    row["_type"] = json!("message");
    lines.push(row.to_string());
    f.write(&lines.join("\n"));
    let parsed = f.parse();
    assert!(parsed.scope.is_none());
    assert_eq!(parsed.messages[0].text, "能回复一下排期吗？");
    assert_eq!(parsed.messages[0].sender, "同事");
    lines.insert(
        1,
        json!({"_type":"member","platformId":"other","accountName":"额外成员"}).to_string(),
    );
    f.write(&lines.join("\n"));
    assert!(chat_file::read(&f.0).is_err());
}

#[test]
fn 开启前换文件及伪造令牌失败(){
    let s=state(Db::in_memory().unwrap());
    let f=Fixture::file("json");
    f.write(&group("a","g",vec![]));
    let (_,token)=chat_watch::preview(&s,f.0.clone()).unwrap();
    assert!(chat_watch::run(&s,"enable",Some("wrong"),Some("甲")).is_err());
    f.write(&group("b","g",vec![]));
    assert!(chat_watch::run(&s,"enable",token.as_deref(),Some("甲")).is_err());
    assert!(call(&s,"status")["group"].is_null());
}

#[test]
fn 基线隔离与失败重试及重启完成后不复活(){
    let db=Fixture::file("db");
    let f=Fixture::file("json");
    let old=message("1","@甲 请整理旧版");
    let new=message("2","@甲\u{2005}明天十点前提交新版");
    let s=state(Db::open(&db.0).unwrap());
    f.write(&group("a","g",vec![old.clone()]));
    bind(&s,&f);
    for text in [group("b","g",vec![new.clone()]),group("a","other",vec![new.clone()]),"partial".to_string()] {
        f.write(&text);
        assert!(call(&s,"check")["problem"].is_string());
    }
    let full=group("a","g",vec![old,new.clone(),new.clone(),message("3","@甲方 请提交"),
        message("4","@甲 不用提交了"),message("5","请提交")]);
    f.write(&full);
    s.db.with(|c|{c.execute_batch("CREATE TRIGGER fail_watch BEFORE INSERT ON todo_event BEGIN SELECT RAISE(ABORT,'test'); END;")?;Ok(())}).unwrap();
    assert!(call(&s,"check")["problem"].is_string());
    assert_eq!(todo_repo::list(&s.db,None,false,10,0).unwrap().1,0);
    s.db.with(|c|{c.execute_batch("DROP TRIGGER fail_watch")?;Ok(())}).unwrap();
    let result=call(&s,"check");
    assert_eq!(result["added"],1);
    assert!(result["problem"].is_null());
    let (rows,total)=todo_repo::list(&s.db,None,false,10,0).unwrap();
    assert_eq!(total,1);
    assert!(rows[0].due_at_local.as_ref().unwrap().contains("T10:00"));
    todo_repo::set_status(&s.db,&rows[0].id,TodoStatus::Done,Some("user")).unwrap();
    drop(s);
    let s=state(Db::open(&db.0).unwrap());
    f.write(&group("a","g",vec![new,message("6","@甲 请跟进回执")]));
    assert_eq!(call(&s,"check")["added"],2);
    assert_eq!(todo_repo::list(&s.db,None,false,10,0).unwrap().1,1);
    call(&s,"stop");
    f.write(&group("a","g",vec![message("7","@甲 请检查")]));
    assert!(call(&s,"check")["group"].is_null());
    assert_eq!(todo_repo::list(&s.db,None,false,10,0).unwrap().1,1);
}

#[test]
fn 报价跨轮改期保留来源和手工修改() {
    let db = Fixture::file("db");
    let f = Fixture::file("json");
    let s = state(Db::open(&db.0).unwrap());
    f.write(&group("a","g",vec![]));
    let (_,token) = chat_watch::preview(&s,f.0.clone()).unwrap();
    chat_watch::run(&s,"enableWithSources",token.as_deref(),Some("甲")).unwrap();
    let first = message("quote","@甲，明天上午十点前发新版报价");
    let mut next = message("rev","可以延到中午");
    next["timestamp"] = json!(1797076850);
    let write = |v| f.write(&group("a","g",v));
    write(vec![first.clone()]);
    assert_eq!(call(&s,"check")["added"],1);
    let todo = todo_repo::list(&s.db,None,false,10,0).unwrap().0.remove(0);
    assert_eq!(todo.title,"发新版报价");
    let day = &todo.due_at_local.as_ref().unwrap()[..10];
    let id=&todo.id;
    todo_repo::apply_patch(&s.db,id,todo_repo::Patch {
        title:Some("发送最终报价"),postpone_until_utc:Some(Some("2030-01-01T02:00:00Z")),..Default::default()
    }).unwrap();
    drop(s);
    let s = state(Db::open(&db.0).unwrap());
    let mut other=next.clone();
    other["sender"]=json!("b");
    write(vec![first.clone(),other]);
    call(&s,"check");
    assert_eq!(todo_repo::require(&s.db,id).unwrap().sources.len(),1);
    write(vec![next.clone(),first.clone()]);
    s.db.with(|c|{c.execute_batch("CREATE TRIGGER revision_failure BEFORE INSERT ON todo_source BEGIN SELECT RAISE(ABORT,'test'); END;")?;Ok(())}).unwrap();
    assert!(call(&s,"check")["problem"].is_string());
    assert!(todo_repo::require(&s.db,id).unwrap().due_at_local.unwrap().contains("T10:00"));
    s.db.with(|c|{c.execute_batch("DROP TRIGGER revision_failure")?;Ok(())}).unwrap();
    assert_eq!(call(&s,"check")["added"],1);
    let revised=todo_repo::require(&s.db,id).unwrap();
    assert_eq!(revised.title,"发送最终报价");
    assert_eq!(revised.postpone_until_utc.unwrap(),"2030-01-01T02:00:00Z");
    assert!(revised.due_at_local.unwrap().starts_with(&format!("{day}T12:00")));
    assert_eq!(revised.sources.len(),2);
    assert_eq!(revised.sources[1].quote_text.as_deref(),Some("可以延到中午"));
    todo_repo::set_status(&s.db,id,TodoStatus::Done,Some("user")).unwrap();
    write(vec![first,next,message("x","无关内容")]);
    assert_eq!(call(&s,"check")["added"],1);
    assert_eq!(todo_repo::require(&s.db,id).unwrap().status,TodoStatus::Done);
    assert_eq!(todo_repo::events_of(&s.db,id).unwrap().iter().filter(|e|e.0=="reschedule").count(),1);
}

#[test]
fn 不得将无群证据或账号不一致的外部记录开启跟踪() {
    let f=Fixture::file("json");
    let s=state(Db::in_memory().unwrap());
    let mut row=json!({"talker":"person","time":"2026-12-12T10:00:00+08:00","sender":"a","type":1,"content":"@甲 请提交"});
    f.write(&json!([row]).to_string());
    assert!(chat_watch::preview(&s,f.0.clone()).is_err());
    row["talker"]=json!("qa@chatroom");
    f.write(&json!([row]).to_string());
    assert!(chat_watch::preview(&s,f.0.clone()).unwrap().1.is_none());
    row["accountId"]=json!("b");
    f.write(&json!({"accountId":"a","messages":[row]}).to_string());
    assert!(chat_watch::preview(&s,f.0.clone()).is_err());
}
