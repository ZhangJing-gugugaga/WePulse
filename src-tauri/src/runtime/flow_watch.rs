//! WeFlow 和本机副本共用单群绑定与调度。网络等待不持锁，断开或暂停时作废在途结果。
use crate::{
    datasource::{chat_file::{digest, invalid}, weflow::{Reader, Scope}},
    runtime::assignment,
    datasource::wechat::copy_source::CopySource,
    ipc::cmd_wechat::selected_directory, error::AppResult,
    ipc::emit_todos_changed,
    platform::win32::{dpapi_protect, dpapi_unprotect},
    runtime::weflow_host,
    state::AppState, store::settings_repo,
    util::{now_local, now_utc},
};
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::{sync::MutexGuard, time::Duration};
use tauri::Manager;

const KEY: &str = "local.flowWatch.v1";
const OVERLAP: i64 = 10 * 60_000;
const DAY: i64 = 86_400_000;
const REVIEW_SLICE: i64 = 2 * 60 * 60_000;
const REVIEW_INTERVAL: i64 = 2 * 60_000;
const EXPIRED: &str = "授权信息有变化，请重新核对群聊。";

#[derive(Default)]
pub(crate) struct Runtime {
    generation: u64,
    busy: bool,
    problem: Option<String>,
    copies: Vec<(String, Scope, CopySource)>,
    pending: Option<(String, Scope, u16, Vec<u8>, bool)>,
}

#[derive(Serialize, Deserialize)]
struct Binding {
    #[serde(default,skip_serializing_if="Option::is_none")]
    copy: Option<CopySource>,
    #[serde(default)]
    keep_sources: bool,
    #[serde(default = "default_managed")]
    managed: bool,
    port: u16,
    protected: Vec<u8>,
    scope: Scope,
    alias: String,
    since: i64,
    through: i64,
    checked: Option<String>,
    last_count: usize,
    added: usize,
    paused: bool,
    #[serde(default)]
    review: Review,
}

/// 从新到旧复查已查过的时间段。服务返回空页不保证微信已同步到此时。
#[derive(Default, Serialize, Deserialize)]
struct Review {
    next_end: Option<i64>,
    due: i64,
    recovered: usize,
}

#[derive(Clone, Copy)]
struct Window {
    from: i64,
    to: i64,
}

fn default_managed() -> bool { true }

impl Binding {
    fn review_window(&self, now: i64, live_start: i64) -> Option<Window> {
        let oldest = self.since.max(now - DAY);
        if self.review.due > now || live_start <= oldest { return None; }
        let to = self.review.next_end.filter(|&t| t >= oldest && t < live_start)
            .unwrap_or(live_start - 1);
        Some(Window { from: oldest.max(to - REVIEW_SLICE + 1), to })
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all="camelCase")]
pub struct View {
    copy:bool,
    groups:Vec<GroupOption>,
    managed: bool,
    keep_sources: bool,
    host: Option<&'static str>,
    name: Option<String>,
    suffix: Option<String>,
    ticket: Option<String>,
    alias: Option<String>,
    checked: Option<String>,
    through: Option<String>,
    last_count: usize,
    added: usize,
    recovered: usize,
    paused: bool,
    busy: bool,
    problem: Option<String>,
}

#[derive(Serialize)]
struct GroupOption { ticket:String, name:String, suffix:String }

fn preview(scope: &Scope) -> View {
    let short = |s: &str| s.chars().skip(s.chars().count().saturating_sub(5)).collect::<String>();
    View { name: Some(scope.name.clone()), suffix: Some(format!("账号 …{} · 群 …{}",
        short(&scope.account), short(scope.room.trim_end_matches("@chatroom")))), ..View::default() }
}

fn load(state: &AppState) -> AppResult<Option<Binding>> {
    Ok(settings_repo::get(&state.db, KEY)?.filter(|v| !v.is_empty())
        .map(|s| serde_json::from_str(&s)).transpose()?)
}

fn view(rt: &Runtime, b: Option<Binding>) -> View {
    let Some(b) = b else { return View::default() };
    let mut info = preview(&b.scope);
    if let Some(copy) = &b.copy {
        info.suffix = Some(copy.suffix(&b.scope.room));
    }
    View { copy:b.copy.is_some(), managed:b.managed,keep_sources:b.keep_sources,alias: Some(b.alias), checked: b.checked, added: b.added, recovered: b.review.recovered, busy: rt.busy,
        paused: b.paused, last_count: b.last_count, problem: rt.problem.clone(),
        through: DateTime::from_timestamp_millis(b.through).map(|v| v.with_timezone(&Local)
            .format("%m-%d %H:%M:%S").to_string()), ..info }
}

fn lock(state: &AppState) -> AppResult<MutexGuard<'_, Runtime>> {
    state.flow_watch.lock().map_err(|_| invalid("请重启 WePulse 再连接。"))
}

fn unlock(protected: &[u8]) -> AppResult<String> {
    dpapi_unprotect(protected).ok().and_then(|v| String::from_utf8(v).ok())
        .ok_or_else(|| invalid("Windows 无法解锁应用凭据，请断开后重新连接。"))
}

fn task<'a>(text: &'a str, alias: &str) -> Option<&'a str> {
    let text = text.trim();
    if ["转发", "引用", "已取消", "不用再", "无需", "不再", "已改为", "已收到", "谢谢"]
        .iter().any(|word| text.contains(word)) { return None; }
    if let Some(title) = super::chat_watch::action(text, alias) { return Some(title); }
    // 只接受明确要求全体成员执行的指令，避免把其他人的任务归给自己。
    let body = ["@所有人", "＠所有人", "请全体成员", "请每人", "请大家", "所有人请", "每人都要"]
        .iter().find_map(|p| text.strip_prefix(p))?.trim_start_matches([' ', '，', '：', ',', ':', ' ']);
    if body.contains(['@','＠','?','？']) || !["提交","填写","上报","参加","上传","报名","反馈","确认","核对"]
        .iter().any(|v| body.contains(v)) { return None; }
    super::chat_watch::instruction(body).map(|_| text)
}

fn fetch(state: &AppState, b: &Binding, reader: &Reader<'_>, window: Window) -> AppResult<(assignment::Batch,usize)> {
    let settings = state.analyze_settings();
    let mut todos = assignment::Batch::default();
    let group=format!("WeFlow · {}",b.scope.name);
    let mut count = 0;
    reader.messages(&b.scope, window.from, window.to, |msg| {
        count += 1;
        if !msg.inbound_text() { todos.interrupt(); return Ok(()); }
        let msg_time = msg.timestamp()?;
        let sent = DateTime::from_timestamp_millis(msg_time)
            .ok_or_else(|| invalid("消息时间不正确，已停止本次读取。"))?.with_timezone(&Local);
        let identity = serde_json::to_vec(&(&b.scope.account, &b.scope.room, msg.id))?;
        todos.push(assignment::Input {
            id:format!("flow-{}",digest(&identity)),sender:&msg.sender_id,sent,text:&msg.text,
            action:task(&msg.text,&b.alias)
        },&settings,&group,b.keep_sources)?;
        Ok(())
    })?;
    Ok((todos, count))
}

fn sync_window(state: &AppState, b: &mut Binding, reader: &Reader<'_>,
    generation: u64, window: Window, reviewing: bool) -> AppResult<()> {
    let batch = fetch(state, b, reader, window)?;
    commit(state,b,generation,window,reviewing,batch)
}

fn commit(state:&AppState,b:&mut Binding,generation:u64,window:Window,reviewing:bool,
    (todos,count):(assignment::Batch,usize))->AppResult<()> {
    let rt = lock(state)?;
    if rt.generation != generation || state.sched.is_stopped() { return Err(invalid(EXPIRED)); }
    let changed = state.db.transaction(|tx| {
        let (added,changed)=todos.save(tx,if b.copy.is_some() {"copy"} else {"weflow"})?;
        if reviewing {
            b.review.next_end = Some(window.from - 1);
            b.review.due = Utc::now().timestamp_millis() + REVIEW_INTERVAL;
            b.review.recovered += added;
        } else {
            b.through = window.to;
            b.checked = Some(now_local());
            b.last_count = count;
        }
        b.added += added;
        if tx.execute("UPDATE setting SET value=?1,updated_at=?2 WHERE key=?3",
            rusqlite::params![serde_json::to_string(&b)?, now_utc(), KEY])? != 1 {
            return Err(invalid(EXPIRED));
        }
        Ok(changed)
    })?;
    drop(rt);
    if changed { emit_todos_changed(state, "createManual"); }
    Ok(())
}

fn sync(state: &AppState, b: &mut Binding, generation: u64, force:bool) -> AppResult<()> {
    let now = Utc::now().timestamp_millis();
    if now < b.through { return Err(invalid("系统时间早于上次检查。请核对电脑时间。")); }
    if let Some(copy)=b.copy.as_mut() {
        let window=Window{from:b.since.max(b.through-DAY),to:now};
        selected_directory(state,&b.scope.account)?;
        if !force && now-b.through < 10*60_000 && copy.unchanged()? {return Ok(());}
        let opened=copy.open(&state.work_dir)?;
        let messages=opened.read(&b.scope,window.from,window.to)?;
        let mut batch=assignment::Batch::default();
        let settings=state.analyze_settings();
        let label=format!("本机副本 · {}",b.scope.name);
        let mut seen=std::collections::HashSet::new();
        for msg in &messages {
            if !seen.insert(&msg.dedupe_key) {continue;}
            if msg.is_system || msg.type_code!=1 || msg.withdraw_at.is_some() {batch.interrupt(); continue;}
            let sent=crate::util::parse_iso_utc(&msg.sent_at_utc)
                .ok_or_else(||invalid("副本的发言时间无效。"))?.with_timezone(&Local);
            let identity=serde_json::to_vec(&(&b.scope.account,&b.scope.room,&msg.dedupe_key))?;
            batch.push(assignment::Input {
                id:format!("copy-{}",digest(&identity)),sender:msg.sender_id.as_deref().unwrap_or(""),
                sent,text:&msg.text,action:task(&msg.text,&b.alias)
            },&settings,&label,true)?;
        }
        copy.stamp=Some(opened.stamp.clone());
        return commit(state,b,generation,window,false,(batch,messages.len()));
    }
    let token = unlock(&b.protected)?;
    let live = || lock(state).is_ok_and(|rt| rt.generation == generation) && !state.sched.is_stopped();
    let reader = Reader::open(b.port, &token, &live)?;
    let recent = Window { from: (b.through - OVERLAP).max(b.since), to: now.min(b.through + DAY) };
    // 两个窗口各自原子提交，旧页暂时不可用时也能接收新指派。
    sync_window(state, b, &reader, generation, recent, false)?;
    if let Some(older) = b.review_window(now, recent.from) {
        sync_window(state, b, &reader, generation, older, true)
            .map_err(|e| invalid(&format!("新消息检查成功，较早时段补查未完成。{}", e.user_message)))?;
    }
    Ok(())
}

fn check(state: &AppState, force:bool) -> AppResult<View> {
    let (mut b, generation) = {
        let mut rt = lock(state)?;
        let Some(b) = load(state)? else { return Ok(View::default()) };
        if rt.busy || b.paused { return Ok(view(&rt, Some(b))); }
        if b.managed && weflow_host::available(state) {
            if let Err(error)=weflow_host::ensure_running(state) {
                rt.problem=Some(error.user_message);
                return Ok(view(&rt,Some(b)));
            }
            // The 45 s HTTP readiness check is independent of the native cold start.
            // Leave the cursor unchanged and let the scheduler recheck on its next tick.
            if weflow_host::status(state) == Some("starting") {
                rt.problem = None;
                return Ok(View { host: Some("starting"), ..view(&rt, Some(b)) });
            }
        }
        rt.busy = true;
        (b, rt.generation)
    };
    let result = sync(state, &mut b, generation,force);
    let mut rt = lock(state)?;
    if rt.generation != generation { return Ok(view(&rt, load(state)?)); }
    rt.busy = false;
    rt.problem = result.as_ref().err().map(|e| e.user_message.clone());
    Ok(view(&rt, load(state)?))
}

pub(crate) fn change_location(state:&AppState,write:impl FnOnce()->AppResult<()>)->AppResult<()> {
    let mut rt=lock(state)?;
    if load(state)?.is_some_and(|b|b.copy.is_some()) {
        return Err(invalid("请先断开副本跟踪，再更换账号目录。"));
    }
    write()?;
    if !rt.copies.is_empty() {rt.copies.clear();rt.generation+=1;}
    Ok(())
}

pub fn discover_copy(state:&AppState,choice:&str,path:std::path::PathBuf)->AppResult<View>{
    let mut rt=lock(state)?;
    if load(state)?.is_some(){return Err(invalid("请先断开当前单群连接。"));}
    let generation=rt.generation+1;
    *rt=Runtime{generation,..Runtime::default()};
    drop(rt);
    let account=selected_directory(state,choice)?;
    let copy=CopySource::new(&account,choice,path)?;
    let opened=copy.open(&state.work_dir)?;
    let mut rt=lock(state)?;
    if generation!=rt.generation || state.sched.is_stopped(){return Err(invalid(EXPIRED));}
    selected_directory(state,choice)?;
    let mut groups=Vec::new();
    for scope in &opened.groups {
        let ticket=uuid::Uuid::new_v4().to_string();
        let room=scope.room.trim_end_matches("@chatroom");
        groups.push(GroupOption{ticket:ticket.clone(),name:scope.name.clone(),
            suffix:room.chars().skip(room.chars().count().saturating_sub(5)).collect()});
        rt.copies.push((ticket,scope.clone(),copy.clone()));
    }
    Ok(View{copy:true,groups,..View::default()})
}

pub fn run(state: &AppState, op: &str, port: Option<u16>, token: Option<&str>,
    alias: Option<&str>, ticket: Option<&str>) -> AppResult<View> {
    if op == "check" { return check(state,true); }
    if op == "open" {
        weflow_host::open_ui(state)?;
        return run(state,"status",None,None,None,None);
    }
    let mut rt = lock(state)?;
    let generation = rt.generation + 1;
    if op == "stop" {
        let managed=load(state)?.is_some_and(|b|b.managed);
        settings_repo::set(&state.db, KEY, "")?;
        if managed { weflow_host::stop(state); }
        *rt = Runtime { generation, ..Runtime::default() };
        return Ok(View::default());
    }
    let binding = load(state)?;
    match op {
        "status" => {
            let mut v=view(&rt,binding);
            drop(rt);
            if v.managed || v.alias.is_none() { v.host=weflow_host::status(state); }
            Ok(v)
        }
        "cancel" if binding.is_none() => {
            *rt=Runtime { generation, ..Runtime::default() };
            Ok(View::default())
        }
        "pause" | "resume" => {
            let mut b = binding.ok_or_else(|| invalid(EXPIRED))?;
            b.paused = op == "pause";
            settings_repo::set(&state.db, KEY, &serde_json::to_string(&b)?)?;
            *rt = Runtime { generation, ..Runtime::default() };
            if !b.paused && b.copy.is_some() {
                drop(rt);
                return check(state,true);
            }
            Ok(view(&rt, Some(b)))
        }
        "discover" | "discoverManaged" if binding.is_none() => {
            let managed=op=="discoverManaged";
            if managed && weflow_host::status(state) == Some("starting") {
                return Err(invalid("内置 WeFlow 正在启动，服务就绪后再核对群聊。"));
            }
            *rt = Runtime { generation, ..Runtime::default() };
            drop(rt);
            let port = port.unwrap_or(weflow_host::DEFAULT_PORT);
            let token = token.unwrap_or("").trim();
            let live = || lock(state).is_ok_and(|rt| rt.generation == generation);
            let scope = Reader::open(port, token, &live)?.discover()?;
            let protected = dpapi_protect(token.as_bytes()).map_err(|_| invalid("Windows 无法保存应用凭据。"))?;
            let mut rt = lock(state)?;
            if rt.generation != generation { return Err(invalid(EXPIRED)); }
            let id = uuid::Uuid::new_v4().to_string();
            let status = View { ticket: Some(id.clone()), ..preview(&scope) };
            rt.pending = Some((id, scope, port, protected, managed));
            Ok(status)
        }
        "enable" | "enableWithSources" | "enableCopy" | "enableCopyHistory" if binding.is_none() => {
            let alias = alias.unwrap_or("").trim().trim_start_matches(['@','＠']).trim();
            if alias.is_empty() || alias.chars().count() > 48 || alias.contains(['@','＠','\n','\r'])
                || ["所有人","全体成员","all"].contains(&alias) { return Err(invalid("请填写你在该群的昵称。")); }
            if op=="enableCopy" || op=="enableCopyHistory" {
                let (_,scope,copy)=rt.copies.iter().find(|(id,_,_)| Some(id.as_str())==ticket)
                    .cloned().ok_or_else(||invalid(EXPIRED))?;
                drop(rt);
                selected_directory(state,&scope.account)?;
                let opened=copy.open(&state.work_dir)?;
                let now=Utc::now().timestamp_millis();
                opened.read(&scope,now,now)?;
                let since=if op=="enableCopyHistory"{now-3*DAY}else{now};
                let b=Binding{copy:Some(copy),keep_sources:true,managed:false,scope,alias:alias.into(),
                    port:0,protected:vec![],since,through:since,checked:None,last_count:0,added:0,paused:false,
                    review:Review::default()};
                let mut rt=lock(state)?;
                if rt.generation+1!=generation || state.sched.is_stopped(){return Err(invalid(EXPIRED));}
                settings_repo::set(&state.db,KEY,&serde_json::to_string(&b)?)?;
                *rt=Runtime {generation,..Runtime::default()};
                drop(rt);
                return check(state,true);
            }
            let (_,scope,port,protected,managed) = rt.pending.as_ref()
                .filter(|(id, ..)| Some(id.as_str()) == ticket).cloned().ok_or_else(|| invalid(EXPIRED))?;
            drop(rt);
            let token = unlock(&protected)?;
            let live = || lock(state).is_ok_and(|rt| rt.generation + 1 == generation);
            let reader = Reader::open(port, &token, &live)?;
            if reader.discover()? != scope { return Err(invalid(EXPIRED)); }
            let since = Utc::now().timestamp_millis();
            reader.messages(&scope, since, since, |_| Ok(()))?;
            let mut rt = lock(state)?;
            if rt.generation + 1 != generation { return Err(invalid(EXPIRED)); }
            let b = Binding { copy:None,keep_sources:op=="enableWithSources", managed, scope, alias: alias.into(), port, protected, since, through: since,
                checked: None, last_count: 0, added: 0, paused: false, review: Review::default() };
            settings_repo::set(&state.db, KEY, &serde_json::to_string(&b)?)?;
            *rt = Runtime { generation, ..Runtime::default() };
            Ok(view(&rt, Some(b)))
        }
        _ => Err(invalid(EXPIRED)),
    }
}

pub fn start(app: &tauri::AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        while !state.sched.is_stopped() {
            if check(&state,false).is_err() { tracing::warn!("本机群同步未完成"); }
            std::thread::sleep(Duration::from_secs(30));
        }
    });
}
