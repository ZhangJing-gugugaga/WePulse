//! 临时媒体链接。只访问逐个授权的 HTTPS 主机，不转发 WePulse 访问令牌。
use super::*;
use std::net::{IpAddr, ToSocketAddrs};
use url::Url;

#[cfg(test)]
mod tests;

const TTL: Duration = Duration::from_secs(300);
const UNAVAILABLE: Error = (502, "MEDIA_UNAVAILABLE");
const BUSY: Error = (429, "MEDIA_BUSY");
const MB: u64 = 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Image,
    Icon,
    Video,
}

#[derive(Clone)]
struct Ticket {
    url: Url,
    kind: Kind,
    at: Instant,
}

#[derive(Default)]
pub(super) struct Remote {
    pub hosts: Vec<String>,
    tickets: Mutex<HashMap<String, Ticket>>,
    downloading: Mutex<()>,
}

impl Remote {
    pub fn new(mut hosts: Vec<String>) -> AppResult<Self> {
        if hosts.is_empty() || hosts.len() > 16 {
            return Err(invalid("请填写 1 至 16 个允许访问的域名"));
        }
        for name in &mut hosts {
            name.make_ascii_lowercase();
            if name.len() > 253
                || !name.contains('.')
                || name.split('.').any(|part| {
                    part.is_empty()
                        || part.len() > 63
                        || part.starts_with('-')
                        || part.ends_with('-')
                        || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
                || !matches!(url::Host::parse(name), Ok(url::Host::Domain(ref domain)) if domain == name)
                || matches!(
                    name.rsplit('.').next(),
                    Some("localhost" | "local" | "internal" | "lan" | "home" | "arpa" | "onion")
                )
            {
                return Err(invalid(
                    "请输入完整公网域名，不要附带协议、端口、路径、IP 或通配符",
                ));
            }
        }
        hosts.sort();
        hosts.dedup();
        Ok(Self {
            hosts,
            ..Self::default()
        })
    }

    pub fn clear(&self) {
        if let Ok(mut tickets) = self.tickets.lock() {
            tickets.clear();
        }
    }

    fn target(&self, source: &str, kind: Kind) -> ResultApi<Url> {
        if source.len() > 4096 || source.contains(['\\', '\r', '\n', '\t']) {
            return Err(INVALID);
        }
        let mut url = Url::parse(source).map_err(|_| INVALID)?;
        let domain = url.domain().ok_or(DENIED)?;
        if url.scheme() != "https"
            || url.port_or_known_default() != Some(443)
            || !url.username().is_empty()
            || url.password().is_some()
            || !self.hosts.iter().any(|name| name == domain)
        {
            return Err(DENIED);
        }
        url.set_fragment(None);
        if kind == Kind::Icon {
            url.set_path("/favicon.ico");
            url.set_query(None);
        }
        Ok(url)
    }

    pub fn issue(&self, api: &Service, path: &str, args: &Value) -> ResultApi<Value> {
        let kind = match path {
            "remote/image" => Kind::Image,
            "remote/favicon" => Kind::Icon,
            "remote/video" => Kind::Video,
            _ => return Err(INVALID),
        };
        let url = self.target(query::param(args, &["url"])?.ok_or(INVALID)?, kind)?;
        let mut tickets = self.tickets.lock().map_err(|_| UNAVAILABLE)?;
        tickets.retain(|_, t| t.at.elapsed() < TTL);
        if tickets.len() >= 128 {
            return Err(BUSY);
        }
        let id = Uuid::new_v4().simple().to_string();
        tickets.insert(
            id.clone(),
            Ticket {
                url,
                kind,
                at: Instant::now(),
            },
        );
        Ok(
            json!({"url":format!("{}/api/v1/media/proxy/{id}",api.origin()),
            "expires_in":TTL.as_secs()}),
        )
    }

    fn ticket(&self, id: &str) -> ResultApi<Ticket> {
        self.tickets
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .get(id)
            .filter(|t| t.at.elapsed() < TTL)
            .cloned()
            .ok_or(NOT_FOUND)
    }

    pub fn download(
        &self,
        state: &AppState,
        api: &Service,
        id: &str,
    ) -> ResultApi<(String, Vec<u8>)> {
        api.check(state)?;
        let ticket = self.ticket(id)?;
        let _guard = self.downloading.try_lock().map_err(|_| BUSY)?;
        let host = ticket.url.domain().ok_or(DENIED)?;
        let client = public_client(host)?;
        api.check(state)?;
        self.ticket(id)?;
        let res = client.get(ticket.url).send().map_err(|_| UNAVAILABLE)?;
        if res.status().as_u16() != 200 {
            return Err(UNAVAILABLE);
        }
        let size = res.content_length();
        let data = read_media(res, size, ticket.kind)?;
        api.check(state)?;
        self.ticket(id)?;
        Ok(data)
    }
}

pub(in crate::ipc) fn public_client(host: &str) -> ResultApi<reqwest::blocking::Client> {
    let addresses: Vec<_> = (host, 443)
        .to_socket_addrs()
        .map_err(|_| UNAVAILABLE)?
        .filter(|a| public(a.ip()))
        .take(8)
        .collect();
    if addresses.is_empty() {
        return Err((403, "MEDIA_ADDRESS_NOT_PUBLIC"));
    }
    // TLS 仍校验原域名，只连接本轮已检查的公网地址。禁止第二次解析、重定向与系统代理。
    reqwest::blocking::Client::builder()
        .https_only(true)
        .no_proxy()
        .no_gzip()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host, &addresses)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| UNAVAILABLE)
}

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || a == 100 && (64..=127).contains(&b)
                || a == 192 && matches!((b, c), (0, 0) | (88, 99))
                || a == 198 && matches!(b, 18 | 19))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}

fn read_media(reader: impl Read, length: Option<u64>, kind: Kind) -> ResultApi<(String, Vec<u8>)> {
    let limit = match kind {
        Kind::Icon => MB,
        Kind::Image => 10 * MB,
        Kind::Video => 32 * MB,
    };
    if length.is_some_and(|len| len > limit) {
        return Err(LARGE);
    }
    let mut bytes = Vec::new();
    reader
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > limit {
        return Err(LARGE);
    }
    if length.is_some_and(|len| len != bytes.len() as u64) {
        return Err(UNAVAILABLE);
    }
    let mime = match (kind, crate::ipc::cmd_export::archive::media_type(&bytes)) {
        (Kind::Video, Some("video/mp4"))
            if bytes.len() >= 16
                && matches!(
                    &bytes[8..12],
                    b"isom"
                        | b"iso2"
                        | b"iso4"
                        | b"iso5"
                        | b"iso6"
                        | b"mp41"
                        | b"mp42"
                        | b"avc1"
                        | b"M4V "
                ) =>
        {
            "video/mp4"
        }
        (Kind::Icon | Kind::Image, Some(m)) if m.starts_with("image/") && bytes.len() >= 12 => m,
        (Kind::Icon, _)
            if bytes.len() >= 22 && bytes.starts_with(&[0, 0, 1, 0]) && bytes[4..6] != [0, 0] =>
        {
            "image/x-icon"
        }
        _ => return Err((415, "MEDIA_FORMAT_UNSUPPORTED")),
    };
    Ok((mime.into(), bytes))
}
