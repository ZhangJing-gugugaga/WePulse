//! 桌面和本机接口共用的已解码卡片。不读取原始 XML，也不请求卡片中的地址。
use crate::store::message_repo::MsgRow;
use serde::Serialize;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MessageCard {
    kind: &'static str,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes: Option<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    lines: Vec<String>,
}

fn public_url(raw: &str) -> Option<String> {
    if raw.len() > 4096 || raw.contains(['<', '>', '\\']) {
        return None;
    }
    let url = url::Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || !url.has_host()
    {
        return None;
    }
    Some(url.into())
}

pub fn decode(m: &MsgRow) -> Option<MessageCard> {
    if m.withdraw_at.is_some() || !m.text_decoded || m.is_system || m.type_code != 49 {
        return None;
    }
    let body = m.text.trim();
    if body.is_empty() || body.starts_with('<') {
        return None;
    }
    let subtype = m.type_full.unwrap_or_default() >> 32;
    let (kind, prefix) = match subtype {
        19 => ("history", "[聊天记录]"),
        6 => ("file", "[文件]"),
        33 | 36 | 44 => ("applet", "[小程序]"),
        4 | 5 => ("link", "[文章]"),
        0 if body.starts_with("[聊天记录]") => ("history", "[聊天记录]"),
        0 if body.starts_with("[文件]") => ("file", "[文件]"),
        0 if body.starts_with("[文章]") => ("link", "[文章]"),
        0 if body.starts_with("[小程序]") => ("applet", "[小程序]"),
        _ => return None,
    };
    let mut title = body.strip_prefix(prefix).unwrap_or(body).trim();
    let mut card = MessageCard {
        kind,
        title: String::new(),
        url: None,
        bytes: None,
        lines: vec![],
    };
    match kind {
        "history" if title.contains('：') || title.contains('\n') => {
            // 来源只保留有上限的预览，保留原有行序，不推测未读到的内容或发言人。
            card.lines = title.lines().map(str::to_owned).collect();
            title = "合并转发的聊天记录";
        }
        "file" => {
            if let Some((name, size)) = title.strip_suffix(" B)").and_then(|v| v.rsplit_once(" ("))
            {
                if let Ok(bytes) = size.parse() {
                    title = name.trim();
                    card.bytes = Some(bytes);
                }
            }
        }
        "link" => {
            if let Some(raw) = title.split_whitespace().last() {
                if let Some(url) = public_url(raw) {
                    title = title[..title.len() - raw.len()]
                        .trim_end()
                        .trim_end_matches('—')
                        .trim();
                    card.url = Some(url);
                }
            }
        }
        _ => {}
    }
    card.title = if title.is_empty() {
        prefix.trim_matches(['[', ']'])
    } else {
        title
    }
    .into();
    Some(card)
}
