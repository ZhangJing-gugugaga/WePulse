//! 用户手动启动的本机只读接口。仅绑定回环，令牌按进程生成，不写入日志或 URL。
//! 账号/选群变化后终止旧服务。锁定立即断开流连接，并拒绝后续资料请求。
use crate::{
    config::keys,
    datasource::chat_file::invalid,
    error::AppResult,
    state::AppState,
    store::{group_repo, settings_repo},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_clipboard_manager::ClipboardExt;
use uuid::Uuid;

mod archive;
mod directory;
mod mcp;
mod push;
mod query;
mod remote;
#[cfg(test)]
mod tests;

type Error = (u16, &'static str);
type ResultApi<T> = Result<T, Error>;
const INVALID: Error = (400, "INVALID_ARGUMENT");
const DENIED: Error = (403, "SCOPE_UNAVAILABLE");
const PAUSED: Error = (423, "HTTP_API_OPERATION_BLOCKED");
const NOT_FOUND: Error = (404, "HTTP_API_ROUTE_NOT_FOUND");
const METHOD: Error = (405, "HTTP_API_METHOD_INVALID");
const AUTH: Error = (401, "HTTP_API_UNAUTHORIZED");
const LARGE: Error = (413, "HTTP_API_BODY_TOO_LARGE");

pub(crate) struct Service {
    account: String,
    port: u16,
    push: bool,
    archives: bool,
    directory: bool,
    chat_media: bool,
    remote: remote::Remote,
    token: Mutex<String>,
    active: AtomicBool,
    serial: AtomicU64,
    subscribers: std::sync::atomic::AtomicUsize,
    filter: Mutex<Arc<push::Filter>>,
    clients: Mutex<HashMap<u64, TcpStream>>,
}
fn secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}
impl Service {
    fn new(account: String, port: u16, push: bool) -> Self {
        Self {
            account,
            port,
            push,
            archives: false,
            directory: false,
            chat_media: false,
            remote: remote::Remote::default(),
            token: Mutex::new(secret()),
            active: AtomicBool::new(true),
            serial: AtomicU64::new(0),
            subscribers: Default::default(),
            filter: Default::default(),
            clients: Mutex::default(),
        }
    }
    fn check(&self, state: &AppState) -> ResultApi<()> {
        if !self.active.load(Ordering::Acquire)
            || state.account() != self.account
            || self.account.is_empty()
        {
            return Err(DENIED);
        }
        if super::cmd_lock::is_locked(state) {
            return Err(PAUSED);
        }
        if !settings_repo::get_bool_or(&state.db, keys::NOTICE_WX, false).unwrap_or(false) {
            return Err(DENIED);
        }
        Ok(())
    }
    fn disconnect(&self) {
        self.remote.clear();
        if let Ok(mut clients) = self.clients.lock() {
            for stream in clients.values() {
                let _ = stream.shutdown(Shutdown::Both);
            }
            clients.clear();
        }
    }
    fn close(&self) {
        self.active.store(false, Ordering::Release);
        self.disconnect();
    }
    fn accept(self: Arc<Self>, listener: TcpListener, app: tauri::AppHandle) {
        while self.active.load(Ordering::Acquire) {
            let (mut stream, addr) = match listener.accept() {
                Ok(pair) => pair,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(45));
                    continue;
                }
                Err(_) => break,
            };
            // Windows 接受的连接会继承监听端的非阻塞模式。工作线程需要等到分段请求到齐。
            if !addr.ip().is_loopback()
                || stream.set_nonblocking(false).is_err()
                || stream
                    .set_read_timeout(Some(Duration::from_secs(4)))
                    .is_err()
                || stream
                    .set_write_timeout(Some(Duration::from_secs(8)))
                    .is_err()
            {
                continue;
            }
            let id = self.serial.fetch_add(1, Ordering::Relaxed);
            let Ok(copy) = stream.try_clone() else {
                continue;
            };
            {
                let Ok(mut clients) = self.clients.lock() else {
                    break;
                };
                // 即使订阅已满，仍可查状态或补拉消息。
                if clients.len() >= 8 + push::LIMIT {
                    continue;
                }
                clients.insert(id, copy);
            }
            let api = self.clone();
            let app = app.clone();
            if std::thread::Builder::new()
                .name("local-query".into())
                .spawn(move || {
                    let state = app.state::<AppState>();
                    if let Err((status, code)) = api.serve(&mut stream, &state) {
                        let _ = reply(&mut stream, status, &json!({"code":code}));
                    }
                    if let Ok(mut clients) = api.clients.lock() {
                        clients.remove(&id);
                    }
                })
                .is_err()
            {
                if let Ok(mut clients) = self.clients.lock() {
                    clients.remove(&id);
                }
            }
        }
        self.close();
    }
    fn serve(&self, stream: &mut TcpStream, state: &AppState) -> ResultApi<()> {
        let req = read_request(stream, self)?;
        if req.path == "/health" || req.path == "/api/v1/health" {
            return reply(stream, 200, &json!({"ok":true,"app":"WePulse"}));
        }
        self.check(state)?;
        if req.path == "/api/v1/push/messages" {
            if !self.push {
                return Err((409, "HTTP_API_PUSH_DISABLED"));
            }
            return push::subscribe(self, state, stream, req.args);
        }
        if req.path.starts_with("/api/v1/media/") || req.path == "/api/v1/sns/export" {
            return archive::download(state, self, stream, req);
        }
        let response = match req.path.as_str() {
            "/mcp" if req.method == "POST" => mcp::dispatch(state, self, req.args)?,
            "/mcp" => return Err(METHOD),
            _ => query::dispatch(state, self, &req.path, &req.method, &req.args)?,
        };
        self.check(state)?;
        reply(
            stream,
            if response.is_null() { 202 } else { 200 },
            &response,
        )
    }
}

fn reply(stream: &mut TcpStream, status: u16, value: &Value) -> ResultApi<()> {
    let body = if status == 202 {
        Vec::new()
    } else {
        serde_json::to_vec(value).map_err(|_| INVALID)?
    };
    if body.len() > 32 * 1024 * 1024 {
        return Err((413, "RESULT_TOO_LARGE"));
    }
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        415 => "Unsupported Media Type",
        429 => "Too Many Requests",
        502 => "Bad Gateway",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Content Too Large",
        423 => "Locked",
        _ => "Request Failed",
    };
    write!(stream,"HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",body.len()).and_then(|_|stream.write_all(&body)).map_err(|_|INVALID)
}
struct Request {
    method: String,
    path: String,
    args: Value,
}
fn read_request(stream: &mut TcpStream, api: &Service) -> ResultApi<Request> {
    let mut data = Vec::with_capacity(4096);
    let start = Instant::now();
    let mut chunk = [0u8; 4096];
    let (head, method, target, content_length) = loop {
        if data.len() >= 16384 || start.elapsed() > Duration::from_secs(6) {
            return Err(LARGE);
        }
        let n = stream.read(&mut chunk).map_err(|_| INVALID)?;
        if n == 0 {
            return Err(INVALID);
        }
        data.extend_from_slice(&chunk[..n]);
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut req = httparse::Request::new(&mut headers);
        let httparse::Status::Complete(head) = req.parse(&data).map_err(|_| INVALID)? else {
            continue;
        };
        if head > 16384 {
            return Err(LARGE);
        }
        let method = req.method.ok_or(INVALID)?.to_owned();
        if !matches!(method.as_str(), "GET" | "POST") {
            return Err(METHOD);
        }
        let target = req.path.ok_or(INVALID)?.to_owned();
        if !target.starts_with('/') || target.starts_with("//") || target.contains('#') {
            return Err(INVALID);
        }
        let mut host = None;
        let mut auth = None;
        let mut length = None;
        for header in req.headers {
            match header.name.to_ascii_lowercase().as_str() {
                "host" if host.is_none() => {
                    host = Some(std::str::from_utf8(header.value).map_err(|_| INVALID)?)
                }
                "origin" => return Err((403, "HTTP_API_ORIGIN_DENIED")),
                "authorization" if auth.is_none() => auth = Some(header.value),
                "content-length" if length.is_none() => {
                    length = Some(
                        std::str::from_utf8(header.value)
                            .ok()
                            .and_then(|v| v.parse::<usize>().ok())
                            .ok_or(INVALID)?,
                    )
                }
                "authorization" | "host" | "transfer-encoding" | "content-length" => {
                    return Err(INVALID)
                }
                _ => {}
            }
        }
        if !["127.0.0.1", "localhost"]
            .iter()
            .any(|h| host.is_some_and(|v| v.eq_ignore_ascii_case(&format!("{h}:{}", api.port))))
        {
            return Err((403, "HTTP_API_HOST_DENIED"));
        }
        if !matches!(target.as_str(), "/health" | "/api/v1/health") {
            let key = auth.and_then(|v| v.strip_prefix(b"Bearer ")).ok_or(AUTH)?;
            let secret = api.token.lock().map_err(|_| AUTH)?;
            if !bool::from(key.ct_eq(secret.as_bytes())) {
                return Err(AUTH);
            }
        }
        break (head, method, target, length.unwrap_or_default());
    };
    if content_length > 1024 * 1024 {
        return Err(LARGE);
    }
    if method == "GET" && content_length != 0 {
        return Err(INVALID);
    }
    while data.len() < head + content_length {
        if start.elapsed() > Duration::from_secs(8) {
            return Err(INVALID);
        }
        let n = stream.read(&mut chunk).map_err(|_| INVALID)?;
        if n == 0 {
            return Err(INVALID);
        }
        data.extend_from_slice(&chunk[..n]);
    }
    if data.len() != head + content_length {
        return Err(INVALID);
    }
    let mut args: Value = if content_length == 0 {
        json!({})
    } else {
        serde_json::from_slice(&data[head..]).map_err(|_| INVALID)?
    };
    let params = args.as_object_mut().ok_or(INVALID)?;
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        if k == "access_token"
            || params
                .insert(k.into_owned(), Value::String(v.into_owned()))
                .is_some()
        {
            return Err(INVALID);
        }
    }
    Ok(Request {
        method,
        path: path.to_owned(),
        args,
    })
}

pub fn disconnect(state: &AppState) {
    if let Ok(slot) = state.integration.lock() {
        if let Some(api) = slot.as_ref() {
            api.disconnect();
        }
    }
}
// 订阅按连接固定范围。通讯录或免打扰设置变更时沿用范围调整的重连规则。
pub(super) fn refresh_push_scope(state: &AppState, account: &str) {
    if let Ok(slot) = state.integration.lock() {
        if let Some(api) = slot.as_ref().filter(|s| s.push && s.account == account) {
            if let Ok(mut filter) = api.filter.lock() {
                *filter = Arc::new((**filter).clone());
            }
        }
    }
}

pub fn stop(state: &AppState) {
    if let Ok(mut slot) = state.integration.lock() {
        if let Some(api) = slot.take() {
            api.close();
        }
    }
}

#[tauri::command(async)]
pub fn library_integration(
    window: WebviewWindow,
    state: State<'_, AppState>,
    action: String,
    port: Option<u16>,
    push: Option<bool>,
    archives: Option<bool>,
    directory: Option<bool>,
    chat_media: Option<bool>,
    media_hosts: Option<Vec<String>>,
    filter: Option<push::Filter>,
    current: Option<String>,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请从主窗口管理本机接口"));
    }
    super::cmd_library::ensure_unlocked(&state)?;
    let mut slot = state
        .integration
        .lock()
        .map_err(|_| invalid("本机接口暂时不可用"))?;
    if slot
        .as_ref()
        .is_some_and(|a| !a.active.load(Ordering::Acquire))
    {
        *slot = None;
    }
    let account = state.account();
    let profile = super::cmd_preferences::token(&account);
    match action.as_str() {
        "status" => {}
        "filter" => {
            filter.ok_or_else(|| invalid("请选择订阅范围"))?.save(
                &state,
                current.as_deref(),
                slot.as_deref(),
            )?;
        }
        "copyPush" => {
            let api = slot
                .as_ref()
                .filter(|a| a.push)
                .ok_or_else(|| invalid("请先启用事件订阅"))?;
            api.check(&state)
                .map_err(|_| invalid("当前会话无法使用接口"))?;
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("accountId", &api.account)
                .finish();
            window
                .app_handle()
                .clipboard()
                .write_text(format!(
                    "http://127.0.0.1:{}/api/v1/push/messages?{query}",
                    api.port
                ))
                .map_err(|_| invalid("无法写入剪贴板"))?;
        }
        "stop" => {
            if let Some(api) = slot.take() {
                api.close();
            }
        }
        "start" if slot.is_none() => {
            let port = port.unwrap_or(5031);
            if port < 1024 {
                return Err(invalid("端口应在 1024 到 65535 之间"));
            }
            let mut service = Service::new(state.account(), port, push.unwrap_or(false));
            if service.push {
                if current.as_deref() != Some(profile.as_str()) || service.account != account {
                    return Err(invalid("请重新打开接口设置并核对当前账号的订阅范围"));
                }
                service.filter = Mutex::new(Arc::new(push::Filter::load(&state, &account)?));
            }
            service.archives = archives.unwrap_or(false);
            service.directory = directory.unwrap_or(false);
            service.chat_media = chat_media.unwrap_or(false);
            if let Some(hosts) = media_hosts {
                if current.as_deref() != Some(profile.as_str()) || service.account != account {
                    return Err(invalid("请重新打开接口设置并核对当前账号的联网权限"));
                }
                service.remote = remote::Remote::new(hosts)?;
            }
            let api = Arc::new(service);
            if api.check(&state).is_err()
                || group_repo::selected_for(&state.db, &api.account)?.is_empty()
            {
                return Err(invalid("请先选择已授权的微信会话"));
            }
            let listener = TcpListener::bind(("127.0.0.1", port))
                .map_err(|_| invalid("端口已被占用或不可用，请更换端口"))?;
            listener.set_nonblocking(true)?;
            let worker = api.clone();
            let app = window.app_handle().clone();
            std::thread::Builder::new()
                .name("local-library".into())
                .spawn(move || worker.accept(listener, app))?;
            *slot = Some(api);
        }
        "copy" | "rotate" => {
            let api = slot.as_ref().ok_or_else(|| invalid("请先启动服务"))?;
            api.check(&state)
                .map_err(|_| invalid("当前会话无法使用接口"))?;
            let mut value = api.token.lock().map_err(|_| invalid("服务状态不可用"))?;
            if action == "rotate" {
                api.disconnect();
                *value = secret();
            } else {
                window
                    .app_handle()
                    .clipboard()
                    .write_text(value.as_str())
                    .map_err(|_| invalid("无法写入剪贴板"))?;
            }
        }
        _ => return Err(invalid("请先停止正在运行的服务")),
    }
    let mut result = if let Some(a) = slot.as_ref() {
        json!({"running":true,"port":a.port,"push":a.push,"archives":a.archives,"directory":a.directory,
            "chatMedia":a.chat_media,"mediaHosts":a.remote.hosts,"connections":a.clients.lock().map(|m|m.len()).unwrap_or(0)})
    } else {
        json!({"running":false,"port":5031,"push":false,"archives":false,"directory":false,"chatMedia":false,"mediaHosts":[],"connections":0})
    };
    result["filter"] = json!(push::Filter::load(&state, &account)?);
    result["mutedCount"] = json!(super::cmd_preferences::muted_for_push(&state, &account)?.len());
    result["current"] = json!(profile);
    super::cmd_library::ensure_unlocked(&state)?;
    if account != state.account() {
        return Err(invalid("账号已变化，请重新打开接口设置"));
    }
    Ok(result)
}
