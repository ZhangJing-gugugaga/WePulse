//! 文本处理：zstd 解压、XML 卡片正文提取、脱敏（移植群迹 `redact`）。
//!
//! 脱敏是**红线**：诊断、日志、错误 detail 都必须过一遍 `redact()`。

/// 解压消息体（`zstd`），失败时原样返回并标记未解码。
pub fn try_decompress(input: &[u8]) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut decoder = zstd::Decoder::new(input).ok()?;
    decoder.window_log_max(23).ok()?;
    let mut out = Vec::new();
    decoder.take(2 * 1024 * 1024).read_to_end(&mut out).ok()?;
    Some(out)
}

/// 解码消息内容：卡片/引用取标题，图片与表情转为占位符。
///
/// WCDB 4.x 的引用回复 `local_type` 是 244813135921 而不是 49，所以按实际
/// XML 结构识别，不依赖单个版本的类型码。媒体消息不把原始 XML 送进识别链路。
/// 返回 `(文本, 是否已解码)`。
pub fn decode_content(raw: &str, msg_type: i64) -> (String, bool) {
    let x = raw.trim();
    let tag = |name| {
        extract_tag_text(x, name)
            .unwrap_or_default()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let attr = |name: &str| {
        let tail = x.split_once(&format!("{name}="))?.1;
        let quote = tail.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
        Some(unescape_xml(tail[1..].split_once(quote)?.0))
    };
    let kind = msg_type & 0xffff_ffff;
    let body = match kind {
        3 => "[图片]".into(),
        34 => {
            let duration=attr("voicelength")
                .and_then(|v| v.parse::<u64>().ok())
                .map_or("[语音]".into(), |ms| format!("[语音 {}s]", ms.div_euclid(1000).max(1)));
            // 只展示来源明确给出的转写，忽略其他属性、媒体地址和嵌套 XML。
            let transcript=["voicetrans","voicetext","transcription"].iter()
                .map(|name|tag(name)).find(|s|!s.is_empty()&&!s.contains('<'));
            match transcript {
                Some(s)=>format!("{duration} {}",s.chars().take(4000).collect::<String>()),
                None=>duration,
            }
        }
        42 => "[名片]".into(),
        43 => "[视频]".into(),
        47 => "[表情]".into(),
        48 => format!(
            "[位置] {}",
            attr("label")
                .filter(|s| !s.is_empty())
                .or_else(|| attr("poiname"))
                .unwrap_or_default()
        ),
        10000 | 10002 if x.contains("<pat") || x.contains("拍了拍") => "[拍了拍]".into(),
        10000 | 10002 if x.starts_with('<') => "[系统消息]".into(),
        _ if kind == 49 || x.contains("<appmsg") || x.contains("<msg>") && x.contains("<title>") => {
            let sub = match msg_type >> 32 {
                0 => tag("type").parse().unwrap_or(0),
                n => n,
            };
            let title = tag("title");
            let url = tag("url");
            match sub {
                2000 => "[转账]".into(),
                2001 => "[红包]".into(),
                33 | 36 | 44 => format!("[小程序] {title}"),
                6 => {
                    let ext = tag("fileext");
                    let suffix = if !ext.is_empty() && !title.ends_with(&format!(".{ext}")) {
                        format!(".{ext}")
                    } else {
                        String::new()
                    };
                    let size = tag("totallen")
                        .parse::<u64>()
                        .map(|v| format!(" ({v} B)"))
                        .unwrap_or_default();
                    format!("[文件] {title}{suffix}{size}")
                }
                19 => {
                    let record = extract_tag_text(x, "recorditem").unwrap_or_default();
                    let mut lines = Vec::new();
                    for part in record.split("</datadesc>").take(20) {
                        if let Some((head, desc)) = part.split_once("<datadesc>") {
                            let name = extract_tag_text(head, "sourcename").unwrap_or_default();
                            lines.push(format!("{name}：{}", strip_cdata(desc)));
                        }
                    }
                    format!("[聊天记录] {}", if lines.is_empty() { title } else { lines.join("\n") })
                        .chars()
                        .take(1500)
                        .collect()
                }
                57 => match extract_quote_text(x).filter(|s| !s.contains('<')) {
                    Some(q) => format!("{title}\n[引用] {}", q.chars().take(160).collect::<String>()),
                    None => title,
                },
                _ if matches!(sub, 4 | 5) || url.starts_with("https://mp.weixin.qq.com/") => {
                    format!("[文章] {title} — {} {url}", tag("sourcedisplayname"))
                }
                _ if !title.is_empty() => title,
                _ => "[分享]".into(),
            }
        }
        _ if x.starts_with('<') && x.contains("<img") => "[图片]".into(),
        _ if x.starts_with('<') && x.contains("<emoji") => "[表情]".into(),
        _ if x.is_empty() || x.starts_with("PK") || x.starts_with('\u{1f}') => {
            return ("（无法解析的消息）".into(), false)
        }
        _ => x.into(),
    };
    (body.trim().into(), true)
}

/// 剥离 XML `<![CDATA[...]]>` 包装。
fn strip_cdata(value: &str) -> &str {
    let trimmed = value.trim();
    if let Some(rest) = trimmed.strip_prefix("<![CDATA[") {
        if let Some(inner) = rest.strip_suffix("]]>") {
            return inner.trim();
        }
    }
    trimmed
}

/// 从 XML 卡片里取指定标签正文（无正则实现，兼容 `<![CDATA[...]]>`）。
pub(crate) fn extract_tag_text(xml: &str, tag: &str) -> Option<String> {
    let start_tag = format!("<{tag}>");
    let end_tag = format!("</{tag}>");
    let start = xml.find(&start_tag)? + start_tag.len();
    let rest = &xml[start..];
    let end = rest.find(&end_tag)?;
    let text = strip_cdata(&rest[..end]);
    if text.is_empty() {
        None
    } else {
        Some(unescape_xml(text))
    }
}

/// 从 XML 卡片里取 `<title>` 正文（无正则实现）。
pub fn extract_card_text(xml: &str) -> Option<String> {
    extract_tag_text(xml, "title")
}

/// 反向读取引用卡片里的 `refer` 文本。
pub fn extract_quote_text(xml: &str) -> Option<String> {
    let block = extract_tag_text(xml, "refermsg")?;
    extract_card_text(&block).or_else(|| extract_tag_text(&block, "content"))
}

/// 从引用回复 XML 中提取被引用消息的 `svrid`（仅接受纯数字 ID）。
pub fn extract_quote_server_id(xml: &str) -> Option<String> {
    let start_tag = "<refermsg>";
    let end_tag = "</refermsg>";
    let start = xml.find(start_tag)? + start_tag.len();
    let rest = &xml[start..];
    let end = rest.find(end_tag)?;
    let block = &rest[..end];
    let id = extract_tag_text(block, "svrid")?;
    let trimmed = id.trim();
    if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// 从撤回系统消息 XML（`<revokemsg>`）中提取被撤回消息的服务端 ID。
pub fn extract_revoke_server_id(xml: &str) -> Option<String> {
    let start_tag = "<revokemsg>";
    let end_tag = "</revokemsg>";
    let start = xml.find(start_tag)? + start_tag.len();
    let rest = &xml[start..];
    let end = rest.find(end_tag)?;
    let block = &rest[..end];
    let id = extract_tag_text(block, "newmsgid").or_else(|| extract_tag_text(block, "svrid"))?;
    let trimmed = id.trim();
    if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn unescape_xml(input: &str) -> String {
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// 脱敏：把可能的敏感片段替换掉。**不改变业务语义**，只用于对外输出。
pub fn redact(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut index = 0;

    while index < chars.len() {
        // wxid_xxx
        if matches_at(&chars, index, "wxid_") {
            out.push_str("wxid_[REDACTED]");
            index += 5;
            while index < chars.len() && (chars[index].is_ascii_alphanumeric() || chars[index] == '_' || chars[index] == '-') {
                index += 1;
            }
            continue;
        }
        // sk-xxx / ak-xxx（密钥前缀）
        if matches_at(&chars, index, "sk-") || matches_at(&chars, index, "ak-") {
            out.push_str("[REDACTED_KEY]");
            index += 3;
            while index < chars.len() && !is_secret_stop(chars[index]) {
                index += 1;
            }
            continue;
        }
        // Bearer <token>
        if matches_at(&chars, index, "Bearer ") {
            out.push_str("Bearer [REDACTED_KEY]");
            index += 7;
            while index < chars.len() && !is_secret_stop(chars[index]) {
                index += 1;
            }
            continue;
        }
        // 邮箱
        if chars[index].is_ascii_alphanumeric() || chars[index] == '.' {
            let mut end = index;
            while end < chars.len()
                && (chars[end].is_ascii_alphanumeric() || matches!(chars[end], '.' | '_' | '-' | '@'))
            {
                end += 1;
            }
            let candidate: String = chars[index..end].iter().collect();
            if candidate.contains('@') && candidate.contains('.') {
                out.push_str("[REDACTED_EMAIL]");
                index = end;
                continue;
            }
        }
        // 11 位手机号
        if chars[index].is_ascii_digit() && matches!(chars[index], '1') {
            let mut end = index;
            while end < chars.len() && chars[end].is_ascii_digit() {
                end += 1;
            }
            if end - index == 11 {
                out.push_str("[REDACTED_PHONE]");
                index = end;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

/// 密钥片段到此为止的边界：空白与常见收尾标点。
///
/// 少了标点边界会「吃掉」诊断文本里的括号/引号（日志被截断语意），
/// 这是 `redact` 曾经的缺陷，见 `redact不吞掉收尾标点` 单测。
fn is_secret_stop(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, ')' | ']' | '}' | '"' | '\'' | ',' | ';' | ':' | '，' | '。' | '）' | '、')
}

fn matches_at(chars: &[char], index: usize, pattern: &str) -> bool {
    let pattern_chars: Vec<char> = pattern.chars().collect();
    if index + pattern_chars.len() > chars.len() {
        return false;
    }
    chars[index..index + pattern_chars.len()]
        .iter()
        .zip(pattern_chars.iter())
        .all(|(left, right)| left.eq_ignore_ascii_case(right))
}

/// 诊断输出统一出口：先脱敏再截断。
pub fn diag_safe(input: &str, max_chars: usize) -> String {
    crate::util::truncate_chars(&redact(input), max_chars)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 卡片正文提取() {
        let xml = r#"<msg><appmsg><title>明天上午十点过需求</title></appmsg></msg>"#;
        assert_eq!(extract_card_text(xml).as_deref(), Some("明天上午十点过需求"));
        assert!(extract_card_text("<msg>无标题</msg>").is_none());
    }

    #[test]
    fn 引用卡片可提取() {
        let xml = r#"<msg><refermsg><title>原话</title><svrid>88001234</svrid></refermsg></msg>"#;
        assert_eq!(extract_quote_text(xml).as_deref(), Some("原话"));
        assert_eq!(extract_quote_server_id(xml).as_deref(), Some("88001234"));
        let cdata = r#"<msg><refermsg><svrid><![CDATA[244813135921]]></svrid><content><![CDATA[明天交报价]]></content></refermsg></msg>"#;
        assert_eq!(extract_quote_server_id(cdata).as_deref(), Some("244813135921"));
        assert_eq!(extract_quote_text(cdata).as_deref(), Some("明天交报价"));
        assert!(extract_quote_server_id(r#"<msg><refermsg><svrid>not-num</svrid></refermsg></msg>"#).is_none());
    }

    #[test]
    fn 撤回系统消息可提取目标id() {
        let xml = r#"<sysmsg type="revokemsg"><revokemsg><session>g@chatroom</session><newmsgid>99005678</newmsgid></revokemsg></sysmsg>"#;
        assert_eq!(extract_revoke_server_id(xml).as_deref(), Some("99005678"));
        let cdata = r#"<sysmsg type="revokemsg"><revokemsg><newmsgid><![CDATA[99005679]]></newmsgid></revokemsg></sysmsg>"#;
        assert_eq!(extract_revoke_server_id(cdata).as_deref(), Some("99005679"));
        assert!(extract_revoke_server_id("<msg>普通撤回文字</msg>").is_none());
    }

    #[test]
    fn 引用回复按标题解码且媒体消息不泄漏原始xml() {
        let quote = "<msg><appmsg><title>都选k3.1pro就行</title><type>57</type></appmsg></msg>";
        assert_eq!(decode_content(quote, 244813135921), ("都选k3.1pro就行".to_string(), true));
        let image = "<?xml version=\"1.0\"?><msg><img aeskey=\"secret\"/></msg>";
        assert_eq!(decode_content(image, 3), ("[图片]".to_string(), true));
        assert_eq!(decode_content("<msg><emoji md5=\"x\"/></msg>", 47), ("[表情]".to_string(), true));
    }

    #[test]
    fn 脱敏不泄漏密钥手机号邮箱账号() {
        let input = "key sk-abcdef123456 wxid_abc12345 手机 13800138000 邮箱 a.b@c.com Bearer token123";
        let out = redact(input);
        assert!(!out.contains("sk-abcdef123456"));
        assert!(!out.contains("wxid_abc12345"));
        assert!(!out.contains("13800138000"));
        assert!(!out.contains("a.b@c.com"));
        assert!(!out.contains("token123"));
        assert!(out.contains("[REDACTED_KEY]"));
        assert!(out.contains("[REDACTED_PHONE]"));
        assert!(out.contains("[REDACTED_EMAIL]"));
    }

    #[test]
    fn 普通文本不被误伤() {
        let input = "明天上午十点前把周报发群里";
        assert_eq!(redact(input), input);
    }

    #[test]
    fn 脱敏不吞掉收尾标点() {
        // 收尾括号/引号必须保留，否则诊断文本会被截断得看不懂
        let out = redact("401 (Bearer sk-live-abcdef0123456789)");
        assert_eq!(out, "401 (Bearer [REDACTED_KEY])");
        assert!(!out.contains("abcdef0123456789"));

        let out = redact("\"Authorization\":\"Bearer token123\",\"x\":1");
        assert!(out.contains("[REDACTED_KEY]"));
        assert!(out.contains("\",\"x\":1"), "逗号与后续字段不能被吃：{out}");
        assert!(!out.contains("token123"));

        // 中文标点同样当边界
        let out = redact("密钥 sk-abcdef123456，请重填");
        assert!(out.contains("[REDACTED_KEY]"));
        assert!(out.ends_with("，请重填"), "中文逗号要保留：{out}");
    }
}

#[cfg(test)]
mod mixed_tests {
    use super::*;
    #[test]
    fn mixed_cards() {
        assert_eq!(decode_content(r#"<voicemsg voicelength="2400"><voicetrans><![CDATA[下午三点开会]]></voicetrans></voicemsg>"#,34).0,"[语音 2s] 下午三点开会");
        assert_eq!(decode_content("<voicemsg><transcription><url>无关数据</url></transcription></voicemsg>",34).0,"[语音]");
        assert_eq!(decode_content(r#"<voicemsg voicelength="2400"/>"#, 34).0, "[语音 2s]");
        assert_eq!(decode_content("x", 43).0, "[视频]");
        assert_eq!(decode_content(r#"<location label="长沙"/>"#, 48).0, "[位置] 长沙");
        assert_eq!(
            decode_content("<title>a.pdf</title><totallen>12</totallen>", (6 << 32) | 49).0,
            "[文件] a.pdf (12 B)"
        );
        assert!(decode_content(
            "<recorditem><sourcename>A</sourcename><datadesc>任务</datadesc></recorditem>",
            (19 << 32) | 49
        )
        .0
        .contains("A：任务"));
        assert!(decode_content(
            "<title>好</title><refermsg><content>原话</content></refermsg>",
            (57 << 32) | 49
        )
        .0
        .contains("原话"));
        assert_eq!(decode_content("x", (2000 << 32) | 49).0, "[转账]");
        let bytes = zstd::encode_all(&vec![1; 3 * 1024 * 1024][..], 1).unwrap();
        assert!(try_decompress(&bytes).is_none_or(|b| b.len() <= 2 * 1024 * 1024));
    }
}

use crate::error::{AppError, AppResult, ErrCode};
use regex::Regex;
use reqwest::Url;
use std::sync::LazyLock;
pub(crate) fn valid(u: &Url) -> bool {
    u.scheme() == "https"
        && u.host_str() == Some("mp.weixin.qq.com")
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none()
}
pub fn allowed(s: &str) -> AppResult<Url> {
    Url::parse(s)
        .ok()
        .filter(|u| valid(u) && !s.contains(['\\', '\r', '\n', '\t']))
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("只允许微信公众号 HTTPS 链接"))
}
pub fn links(text: &str) -> Vec<String> {
    static URL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"https://mp\.weixin\.qq\.com(?::443)?/s[A-Za-z0-9./?_%=+&~#-]*"#).unwrap());
    URL.find_iter(text)
        .filter_map(|m| {
            let mut u = allowed(m.as_str().trim_end_matches('.')).ok()?;
            let short = u.path().strip_prefix("/s/").is_some_and(|id| {
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            });
            if !short && u.path() != "/s" {
                return None;
            }
            let mut pairs: Vec<_> = u
                .query_pairs()
                .filter(|(k, _)| {
                    !matches!(
                        k.as_ref(),
                        "scene" | "mpshare" | "srcid" | "from" | "isappinstalled" | "poc_token"
                    ) && !k.starts_with("sharer_shareinfo")
                })
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            if !short && pairs.is_empty() {
                return None;
            }
            pairs.sort_by_key(|(k, _)| match k.as_str() {
                "__biz" => 0,
                "mid" => 1,
                "idx" => 2,
                "sn" => 3,
                "chksm" => 4,
                _ => 5,
            });
            u.set_fragment(None);
            u.set_query(None);
            if !pairs.is_empty() {
                u.query_pairs_mut().extend_pairs(pairs);
            }
            Some(u.to_string())
        })
        .collect()
}
