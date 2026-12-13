//! 单群授权由 WeFlow 管理。网络等待不持锁，断开或暂停时作废在途结果。
use crate::{
    datasource::{chat_file::{digest, invalid}, weflow::{Reader, Scope}},
    domain::{model::Todo, timeparse}, error::AppResult,
    ipc::{cmd_todo::local_todo, emit_todos_changed},
    platform::win32::{dpapi_protect, dpapi_unprotect},
    state::AppState, store::{settings_repo, todo_repo},
    util::{compose_local, now_local, now_utc, truncate_chars},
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
    pending: Option<(String, Scope, u16, Vec<u8>)>,
}

#[derive(Serialize, Deserialize)]
struct Binding {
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
    View { alias: Some(b.alias), checked: b.checked, added: b.added, recovered: b.review.recovered, busy: rt.busy,
        paused: b.paused, last_count: b.last_count, problem: rt.problem.clone(),
        through: DateTime::from_timestamp_millis(b.through).map(|v| v.with_timezone(&Local)
            .format("%m-%d %H:%M:%S").to_string()), ..preview(&b.scope) }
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

fn fetch(state: &AppState, b: &Binding, reader: &Reader<'_>, window: Window) -> AppResult<(Vec<Todo>,usize)> {
    let settings = state.analyze_settings();
    let mut todos = Vec::new();
    let mut count = 0;
    reader.messages(&b.scope, window.from, window.to, |msg| {
        count += 1;
        if !msg.inbound_text() { return Ok(()); }
        let Some(body) = task(&msg.text, &b.alias) else { return Ok(()) };
        let msg_time = msg.timestamp()?;
        let sent = DateTime::from_timestamp_millis(msg_time)
            .ok_or_else(|| invalid("消息时间不正确，已停止本次读取。"))?.with_timezone(&Local);
        let sentence = truncate_chars(body, 500);
        let due = timeparse::parse(&sentence, sent.date_naive(), &settings.clock);
        let local = due.as_ref().and_then(|d| compose_local(d.date, d.time));
        let note = format!("WeFlow · {} · {}", b.scope.name, sent.format("%Y-%m-%d %H:%M"));
        let mut todo = local_todo(&sentence, local.as_deref(), due.map(|d| d.has_clock),
            Some(note), settings.remind_lead_minutes)?;
        let identity = serde_json::to_vec(&(&b.scope.account, &b.scope.room, msg.id))?;
        todo.id = format!("flow-{}", digest(&identity));
        todo.dedupe_hash = todo.id.clone();
        if Utc::now().timestamp_millis() - msg_time < 5 * 60_000
            && ["紧急", "尽快", "马上", "立即"].iter().any(|word| body.contains(word)) {
            todo.urgency = crate::domain::model::Urgency::High;
        }
        todos.push(todo);
        Ok(())
    })?;
    Ok((todos, count))
}

fn sync_window(state: &AppState, b: &mut Binding, reader: &Reader<'_>,
    generation: u64, window: Window, reviewing: bool) -> AppResult<()> {
    let (todos, count) = fetch(state, b, reader, window)?;
    let rt = lock(state)?;
    if rt.generation != generation || state.sched.is_stopped() { return Err(invalid(EXPIRED)); }
    let added = state.db.transaction(|tx| {
        let mut added = 0;
        for todo in todos {
            if todo_repo::get(tx, &todo.id)?.is_some() { continue; }
            todo_repo::insert(tx, &todo)?;
            todo_repo::add_event(tx, &todo.id, "created", &serde_json::json!({"by":"weflow"}))?;
            added += 1;
        }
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
        Ok(added)
    })?;
    drop(rt);
    if added > 0 { emit_todos_changed(state, "createManual"); }
    Ok(())
}

fn sync(state: &AppState, b: &mut Binding, generation: u64) -> AppResult<()> {
    let now = Utc::now().timestamp_millis();
    if now < b.through { return Err(invalid("系统时间早于上次检查。请核对电脑时间。")); }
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

fn check(state: &AppState) -> AppResult<View> {
    let (mut b, generation) = {
        let mut rt = lock(state)?;
        let Some(b) = load(state)? else { return Ok(View::default()) };
        if rt.busy || b.paused { return Ok(view(&rt, Some(b))); }
        rt.busy = true;
        (b, rt.generation)
    };
    let result = sync(state, &mut b, generation);
    let mut rt = lock(state)?;
    if rt.generation != generation { return Ok(view(&rt, load(state)?)); }
    rt.busy = false;
    rt.problem = result.as_ref().err().map(|e| e.user_message.clone());
    Ok(view(&rt, load(state)?))
}

pub fn run(state: &AppState, op: &str, port: Option<u16>, token: Option<&str>,
    alias: Option<&str>, ticket: Option<&str>) -> AppResult<View> {
    if op == "check" { return check(state); }
    let mut rt = lock(state)?;
    let generation = rt.generation + 1;
    if op == "stop" {
        settings_repo::set(&state.db, KEY, "")?;
        *rt = Runtime { generation, ..Runtime::default() };
        return Ok(View::default());
    }
    let binding = load(state)?;
    match op {
        "status" => Ok(view(&rt, binding)),
        "pause" | "resume" => {
            let mut b = binding.ok_or_else(|| invalid(EXPIRED))?;
            b.paused = op == "pause";
            settings_repo::set(&state.db, KEY, &serde_json::to_string(&b)?)?;
            *rt = Runtime { generation, ..Runtime::default() };
            Ok(view(&rt, Some(b)))
        }
        "discover" if binding.is_none() => {
            *rt = Runtime { generation, ..Runtime::default() };
            drop(rt);
            let port = port.unwrap_or(17870);
            let token = token.unwrap_or("").trim();
            let live = || lock(state).is_ok_and(|rt| rt.generation == generation);
            let scope = Reader::open(port, token, &live)?.discover()?;
            let protected = dpapi_protect(token.as_bytes()).map_err(|_| invalid("Windows 无法保存应用凭据。"))?;
            let mut rt = lock(state)?;
            if rt.generation != generation { return Err(invalid(EXPIRED)); }
            let id = uuid::Uuid::new_v4().to_string();
            let status = View { ticket: Some(id.clone()), ..preview(&scope) };
            rt.pending = Some((id, scope, port, protected));
            Ok(status)
        }
        "enable" if binding.is_none() => {
            let alias = alias.unwrap_or("").trim().trim_start_matches(['@','＠']).trim();
            if alias.is_empty() || alias.chars().count() > 48 || alias.contains(['@','＠','\n','\r'])
                || ["所有人","全体成员","all"].contains(&alias) { return Err(invalid("请填写你在该群的昵称。")); }
            let (_,scope,port,protected) = rt.pending.as_ref()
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
            let b = Binding { scope, alias: alias.into(), port, protected, since, through: since,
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
            if check(&state).is_err() { tracing::warn!("本机群同步未完成"); }
            std::thread::sleep(Duration::from_secs(30));
        }
    });
}
