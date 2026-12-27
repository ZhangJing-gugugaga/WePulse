//! 按用户选定的单群文件检查更新。只保留绑定、基线指纹和待办，不保存消息库。
use crate::{datasource::chat_file::{self, Batch, invalid}, runtime::assignment,
    error::AppResult, ipc::emit_todos_changed,
    state::AppState, store::settings_repo, util::{now_local, now_utc}};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::PathBuf, time::Duration};
use tauri::Manager;

const KEY:&str="local.fileWatch.v1";

#[derive(Serialize, Deserialize)]
struct Binding {
    path: PathBuf,
    group: String,
    scope: String,
    alias: String,
    #[serde(default)]
    keep_sources: bool,
    baseline: HashSet<String>,
    hash: String,
    changed: String,
    added: usize,
}

#[derive(Default)]
pub(crate) struct Runtime {
    pub pending: Option<(String, PathBuf, String)>,
    checked: Option<String>,
    problem: Option<String>,
}

#[derive(Default,Serialize)]
pub struct Status {
    group: Option<String>,
    alias: Option<String>,
    changed: Option<String>,
    checked: Option<String>,
    problem: Option<String>,
    added: usize,
}

fn load(state:&AppState)->AppResult<Option<Binding>> {
    Ok(settings_repo::get(&state.db,KEY)?.filter(|v| !v.is_empty())
        .map(|s|serde_json::from_str(&s)).transpose()?)
}

fn status(rt:&Runtime, binding:Option<Binding>)->Status {
    let Some(b)=binding else {return Status::default()};
    Status { group:Some(b.group),alias:Some(b.alias),checked:rt.checked.clone(),
        problem:rt.problem.clone(),added:b.added,changed:Some(b.changed) }
}

pub(super) fn action<'a>(text:&'a str, alias:&str)->Option<&'a str> {
    let rest=text.trim_start().strip_prefix(['@','＠'])?.strip_prefix(alias)?;
    let delimiter=|c:char| c.is_whitespace() || "，,:：、".contains(c);
    if !rest.starts_with(delimiter) {return None;}
    instruction(rest.trim_start_matches(delimiter))
}

pub(super) fn instruction(title: &str) -> Option<&str> {
    if title.is_empty() || ["不用","无需","取消","不必","先别","已完成","已提交","不需要","不要","已处理","撤回了一条消息","@","＠"]
        .iter().any(|s|title.contains(s)) {return None;}
    ["请","麻烦","务必","记得","提交","核对","跟进","整理","发一下","发给","发新版","确认","反馈","交付","准备","处理","回复","报名","参加","上传","更新","开会","填写","汇总","检查","修改","完成"]
        .iter().any(|s|title.contains(s)).then_some(title)
}

fn sync(state:&AppState, b:&mut Binding)->AppResult<bool> {
    let Some(batch)=chat_file::changed(&b.path,Some(&b.hash))? else {return Ok(false)};
    if batch.scope.as_ref()!=Some(&b.scope) {
        return Err(invalid("账号或群标识已变化，已跳过。请恢复原文件或重新选择。"));
    }
    let prefs=state.analyze_settings();
    let mut todos=assignment::Batch::default();
    let group=format!("群记录 · {}",b.group);
    for m in batch.messages {
        if b.baseline.contains(&m.id) {todos.interrupt(); continue;}
        let sent=chrono::DateTime::from_timestamp_millis(m.sent_ms)
            .ok_or_else(||invalid("记录发言时间无效。"))?.with_timezone(&chrono::Local);
        todos.push(assignment::Input {
            id:format!("chat-{}",m.id),sender:&m.sender_key,sent,text:&m.text,action:action(&m.text,&b.alias)
        },&prefs,&group,b.keep_sources)?;
    }
    b.hash=batch.hash;
    b.changed=now_local();
    state.db.transaction(|tx| {
        let (added,changed)=todos.save(tx,"localFile")?;
        b.added+=added;
        tx.execute("UPDATE setting SET value=?1,updated_at=?2 WHERE key=?3",
            rusqlite::params![serde_json::to_string(&b)?,now_utc(),KEY])?;
        Ok(changed)
    })
}

fn lock(state:&AppState)->AppResult<std::sync::MutexGuard<'_,Runtime>> {
    state.chat_watch.lock().map_err(|_|invalid("暂时无法检查文件，请重新打开 WePulse。"))
}

pub fn preview(state:&AppState,path:PathBuf)->AppResult<(Batch,Option<String>)> {
    let batch=chat_file::read(&path)?;
    let token=batch.scope.as_ref().map(|_|uuid::Uuid::new_v4().to_string());
    lock(state)?.pending=token.as_ref().map(|t|(t.clone(),path,batch.hash.clone()));
    Ok((batch,token))
}

pub fn run(state:&AppState,op:&str,token:Option<&str>,alias:Option<&str>)->AppResult<Status> {
    let mut rt=lock(state)?;
    if op=="stop" {
        settings_repo::set(&state.db,KEY,"")?;
        *rt=Runtime::default();
        return Ok(Status::default());
    }
    let mut binding=load(state)?;
    match op {
        "enable"|"enableWithSources"=>{
            let nickname=alias.unwrap_or("").trim().trim_start_matches(['@','＠']).trim();
            if nickname.is_empty() || nickname.chars().count()>48 || nickname.contains(['\r','\n','@','＠']) ||
                ["所有人","全体成员","all"].contains(&nickname) {return Err(invalid("请填写你自己的群昵称。"));}
            let expired=||invalid("文件已变化，请重新选择并核对。");
            let (_,path,hash)=rt.pending.as_ref().filter(|(id,_,_)|Some(id.as_str())==token).ok_or_else(expired)?;
            let batch=chat_file::read(path)?;
            if batch.hash!=*hash {return Err(expired());}
            let b=Binding {keep_sources:op=="enableWithSources",path:path.clone(),group:batch.group,scope:batch.scope.ok_or_else(expired)?,
                alias:nickname.into(),baseline:batch.messages.into_iter().map(|m|m.id).collect(),
                hash:batch.hash,changed:now_local(),added:0};
            settings_repo::set(&state.db,KEY,&serde_json::to_string(&b)?)?;
            binding=Some(b);
            *rt=Runtime{checked:Some(now_local()),..Runtime::default()};
        }
        "check"=>{
            if let Some(b)=binding.as_mut() {
                match sync(state,b) {
                    Ok(changed)=>{
                        rt.checked=Some(now_local());
                        rt.problem=None;
                        if changed {emit_todos_changed(state,"createManual");}
                    }
                    Err(e)=>{
                        rt.problem=Some(e.user_message);
                        binding=load(state)?;
                    }
                }
            }
        }
        "status"=>{},
        _=>return Err(invalid("请重新打开群消息整理。")),
    }
    Ok(status(&rt,binding))
}

pub fn start(app:&tauri::AppHandle) {
    let app=app.clone();
    std::thread::spawn(move||{
        let state=app.state::<AppState>();
        while !state.sched.is_stopped() {
            if !crate::ipc::cmd_lock::is_locked(&state) && run(&state,"check",None,None).is_err() {tracing::warn!("本机文件检查失败");}
            std::thread::sleep(Duration::from_secs(30));
        }
    });
}
