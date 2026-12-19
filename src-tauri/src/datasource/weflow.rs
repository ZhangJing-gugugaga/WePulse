//! WeFlow Lite 1.5.0 本机应用接口。仅查询，禁止代理、跳转、任意地址和未选中的会话。
use crate::{datasource::chat_file::invalid, error::{AppError, AppResult, ErrCode}};
use reqwest::{blocking::Client, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, io::Read, thread, time::{Duration, Instant}};

const OFFLINE: &str = "未连上本机 WeFlow。请打开它，确认已开启 HTTP 接入且端口一致，再重试。";
const FORMAT: &str = "本机服务的返回格式不匹配。请核对 WeFlow 版本和端口。";
const LARGE: &str = "本次数据较多，进度未推进。请稍后重试。";
const LIMIT: u64 = 1024 * 1024 + 4096;
const READY_TIMEOUT: Duration = Duration::from_secs(45);
const READY_POLL: Duration = Duration::from_millis(500);

#[derive(Deserialize, Serialize, Clone, PartialEq)]
pub struct Scope {
    pub account: String,
    pub room: String,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    conversation_id: String,
    sent_at_unix_ms: String,
    #[serde(default)]
    pub sender_id: String,
    pub direction: u8,
    kind: Value,
    pub text: String,
}
impl Message {
    pub fn inbound_text(&self) -> bool {
        // 1.5.0 的引擎协议用字符串，集成测试夹具用数字 1。
        self.direction == 1 && (self.kind == "text" || self.kind == "1" || self.kind == 1)
    }

    pub fn timestamp(&self) -> AppResult<i64> {
        self.sent_at_unix_ms.parse().map_err(|_| invalid(FORMAT))
    }
}

pub struct Reader<'a> {
    client: Client,
    endpoint: String,
    token: &'a str,
    deadline: Instant,
    live: &'a dyn Fn() -> bool,
}

impl<'a> Reader<'a> {
    pub fn open(port: u16, token: &'a str, live: &'a dyn Fn() -> bool) -> AppResult<Self> {
        if port < 1024 || token.len() != 47 || !token.starts_with("wfi_")
            || !token.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c,b'-'|b'_')) {
            return Err(invalid("请输入 WeFlow 的本机应用凭据和端口。请勿输入微信密码。"));
        }
        let client = Client::builder().no_proxy().redirect(Policy::none())
            .timeout(Duration::from_secs(4)).build().map_err(|_| invalid(OFFLINE))?;
        let base = format!("http://127.0.0.1:{port}");
        // 原生引擎由 Electron 异步启动。首次打开授权窗口时，HTTP 端口
        // 可能已经被主进程占用，但 capabilities 还没有 ready challenge。
        // 只对连接失败重试；收到非 WeFlow 的响应立即失败，避免把凭据发给
        // 本机其他服务。等待期间不持有应用或数据库锁。
        wait_until_ready(&client, &base, live)?;
        Ok(Self { client, endpoint: format!("{base}/v1/query"), token,
            deadline: Instant::now() + Duration::from_secs(16), live })
    }

    fn query(&self, operation: &str, input: Value) -> AppResult<Value> {
        if !(self.live)() { return Err(invalid("已停止读取。")); }
        if Instant::now() >= self.deadline { return Err(invalid(LARGE)); }
        let response = self.client.post(&self.endpoint).bearer_auth(self.token)
            .json(&json!({ "operation": operation, "input": input }))
            .send().map_err(|_| invalid(OFFLINE))?;
        match response.status().as_u16() {
            200 => (),
            401 => return Err(AppError::new(ErrCode::WeflowAuthRequired)),
            403 => return Err(AppError::new(ErrCode::WeflowPermissionDenied)),
            409 | 423 => return Err(AppError::new(ErrCode::WeflowNotReady)
                .detail("WeFlow 账号或消息数据尚未就绪")),
            413 | 429 => return Err(invalid(LARGE)),
            _ => return Err(invalid(OFFLINE)),
        }
        let mut raw = Vec::new();
        response.take(LIMIT + 1).read_to_end(&mut raw).map_err(|_| invalid(OFFLINE))?;
        if raw.len() as u64 > LIMIT { return Err(invalid(LARGE)); }
        let mut v: Value = serde_json::from_slice(&raw).map_err(|_| invalid(FORMAT))?;
        if v["schema"] != "weflow-lite.integration.result.v1" || v["operation"] != operation
            || !v["data"]["items"].is_array() { return Err(invalid(FORMAT)); }
        Ok(v["data"].take())
    }

    pub fn account(&self) -> AppResult<String> {
        let data = self.query("accounts.list", json!({}))?;
        let rows = data["items"].as_array().ok_or_else(|| invalid(FORMAT))?;
        if rows.len() != 1 || rows[0]["ready"] != true {
            return Err(invalid("请在 WeFlow 中选择授权账号，等待就绪后重试。"));
        }
        Ok(id(&rows[0])?.into())
    }

    pub fn discover(&self) -> AppResult<Scope> {
        let account = self.account()?;
        let mut room = None;
        let narrow = || invalid("请在 WeFlow 给这个应用只授权一个群聊，再重新核对。");
        self.pages("conversations.list", json!({"limit": 200}), |item| {
            if room.is_some() || item["kind"] != 2 { return Err(narrow()); }
            let name = item["displayName"].as_str().filter(|s| !s.trim().is_empty())
                .ok_or_else(|| invalid(FORMAT))?;
            room = Some(Scope { account: account.clone(), room: id(&item)?.into(), name: name.into() });
            Ok(())
        })?;
        room.ok_or_else(narrow)
    }

    fn pages(&self, op: &str, mut input: Value, mut accept: impl FnMut(Value) -> AppResult<()>) -> AppResult<()> {
        let mut seen = HashSet::new();
        for _ in 0..80 {
            let mut page = self.query(op, input.clone())?;
            for item in page["items"].as_array_mut().ok_or_else(|| invalid(FORMAT))? {
                accept(item.take())?;
            }
            let cursor = page["nextCursor"].as_str().ok_or_else(|| invalid(FORMAT))?;
            if cursor.is_empty() { return Ok(()); }
            if cursor.len() > 16384 || !seen.insert(cursor.to_owned()) { return Err(invalid(FORMAT)); }
            input["cursor"] = json!(cursor);
        }
        Err(invalid(LARGE))
    }

    pub fn messages(&self, scope: &Scope, start: i64, end: i64,
        mut accept: impl FnMut(Message) -> AppResult<()>) -> AppResult<()> {
        let switched = || invalid("当前账号或群与授权不一致。已停止本次读取，请切回原账号。");
        if self.account()? != scope.account { return Err(switched()); }
        self.pages("messages.list", json!({"limit":100, "conversationId":scope.room,
            "startTimeUnixMs":start, "endTimeUnixMs":end}), |item| {
            let msg: Message = serde_json::from_value(item).map_err(|_| invalid(FORMAT))?;
            if msg.conversation_id != scope.room { return Err(switched()); }
            if msg.id.trim().is_empty() || !(start..=end).contains(&msg.timestamp()?) {
                return Err(invalid(FORMAT));
            }
            accept(msg)
        })?;
        if self.account()? != scope.account { return Err(switched()); }
        Ok(())
    }
}

fn wait_until_ready(client: &Client, base: &str, live: &dyn Fn() -> bool) -> AppResult<()> {
    let deadline = Instant::now() + READY_TIMEOUT;
    let endpoint = format!("{base}/v1/capabilities");
    loop {
        if !live() { return Err(invalid("已停止读取。")); }
        match client.get(&endpoint).send() {
            Ok(response) => {
                let status = response.status();
                let valid = response.status() == 401
                    && response.headers().get("www-authenticate")
                        .and_then(|v| v.to_str().ok())
                        == Some("Bearer realm=\"WeFlow-Lite integrations\"");
                if valid { return Ok(()); }
                // 某些版本会先让 HTTP 服务上线，再由原生运行服务接管
                // capabilities；这段时间可能返回 404/5xx。它们不携带
                // 凭据，短暂等待不会扩大凭据发送范围。
                if status.as_u16() == 404 || status.is_server_error() {
                    if Instant::now() < deadline {
                        thread::sleep(READY_POLL);
                        continue;
                    }
                    return Err(AppError::new(ErrCode::WeflowNotReady)
                        .detail("WeFlow 原生运行服务在等待期限内没有提供授权接口"));
                }
                return Err(invalid(FORMAT));
            }
            Err(_) if Instant::now() < deadline => {
                thread::sleep(READY_POLL);
            }
            Err(_) => {
                return Err(AppError::new(ErrCode::WeflowNotReady)
                    .detail("WeFlow 原生运行服务在等待期限内没有提供授权接口"));
            }
        }
    }
}

fn id(item: &Value) -> AppResult<&str> {
    item["id"].as_str().filter(|s| !s.trim().is_empty() && s.len() <= 1024)
        .ok_or_else(|| invalid(FORMAT))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{Read, Write}, net::TcpListener, sync::{Arc, atomic::{AtomicUsize, Ordering}}};

    #[test]
    fn 启动中的服务先返回未就绪随后可以继续() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("绑定临时端口");
        let port = listener.local_addr().expect("读取端口").port();
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let thread = std::thread::spawn(move || {
            for stream in listener.incoming().take(2) {
                let mut stream = stream.expect("接收请求");
                let mut request = [0_u8; 1024];
                let _ = stream.read(&mut request);
                let call = seen.fetch_add(1, Ordering::SeqCst);
                if call == 0 {
                    stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").expect("返回未就绪");
                } else {
                    stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer realm=\"WeFlow-Lite integrations\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").expect("返回挑战");
                }
            }
        });
        let client = Client::builder().no_proxy().redirect(Policy::none())
            .timeout(Duration::from_secs(2)).build().expect("创建客户端");
        let base = format!("http://127.0.0.1:{port}");
        wait_until_ready(&client, &base, &|| true).expect("应等待到 ready");
        thread.join().expect("服务线程结束");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }
}
