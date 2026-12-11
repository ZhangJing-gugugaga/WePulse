//! 文本处理：zstd 解压、XML 卡片正文提取、脱敏（移植群迹 `redact`）。
//!
//! 脱敏是**红线**：诊断、日志、错误 detail 都必须过一遍 `redact()`。

/// 解压消息体（`zstd`），失败时原样返回并标记未解码。
pub fn try_decompress(input: &[u8]) -> Option<Vec<u8>> {
    zstd::decode_all(input).ok()
}

/// 解码消息内容：`msg_type==49`（卡片/引用）时尝试 XML 提取。
///
/// 返回 `(文本, 是否已解码)`。
pub fn decode_content(raw: &str, msg_type: i64) -> (String, bool) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return ("（无法解析的消息）".to_string(), false);
    }
    if trimmed.starts_with("PK") || trimmed.starts_with('\u{1f}') {
        // 压缩体：调用方应先 `try_decompress`
        return ("（压缩消息，未解压）".to_string(), false);
    }
    if msg_type == 49 && (trimmed.starts_with('<') || trimmed.contains("<msg>")) {
        if let Some(text) = extract_card_text(trimmed) {
            return (text, true);
        }
    }
    (trimmed.to_string(), true)
}

/// 从 XML 卡片里取 `<title>` 正文（无正则实现）。
pub fn extract_card_text(xml: &str) -> Option<String> {
    let start_tag = "<title>";
    let end_tag = "</title>";
    let start = xml.find(start_tag)? + start_tag.len();
    let rest = &xml[start..];
    let end = rest.find(end_tag)?;
    let text = rest[..end].trim();
    if text.is_empty() {
        None
    } else {
        Some(unescape_xml(text))
    }
}

/// 反向读取引用卡片里的 `refer` 文本。
pub fn extract_quote_text(xml: &str) -> Option<String> {
    let marker = "<refermsg>";
    let start = xml.find(marker)? + marker.len();
    let rest = &xml[start..];
    let end = rest.find("</refermsg>")?;
    extract_card_text(&rest[..end])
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
        let xml = r#"<msg><refermsg><title>原话</title></refermsg></msg>"#;
        assert_eq!(extract_quote_text(xml).as_deref(), Some("原话"));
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
