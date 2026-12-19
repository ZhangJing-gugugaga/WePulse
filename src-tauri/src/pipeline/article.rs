//! 微信单篇文章。参考 wechat-article-exporter 2.3.21 (MIT)
//! shared/utils/html.ts 的 js_content 与删除提示，纯 Rust 只提取可读文本。
use crate::{
    error::{AppError, AppResult, ErrCode},
    ipc::dto::ArticleView,
    state::AppState,
    store::article_repo,
};
use regex::Regex;
use reqwest::Url;
use std::{io::Read, sync::LazyLock, time::Duration};

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_links() {
        for s in [
            "http://mp.weixin.qq.com/s/1",
            "https://mp.weixin.qq.com.evil.com/s/1",
            "https://mp.weixin.qq.com@localhost/s/1",
            "https://mp.weixin.qq.com:444/s/a",
            "https://evil@mp.weixin.qq.com/s/a",
        ] {
            assert!(allowed(s).is_err())
        }
        assert_eq!(
            links("链接 https://mp.weixin.qq.com/s/abc-1?scene=2#wechat_redirect。"),
            ["https://mp.weixin.qq.com/s/abc-1"]
        );
        let x=crate::datasource::wechat::text::decode_content("<appmsg><type>5</type><title>题</title><url>https://mp.weixin.qq.com/s?__biz=b&amp;mid=1&amp;idx=2&amp;sn=3&amp;chksm=4</url></appmsg>",49);
        assert_eq!(links(&x.0), ["https://mp.weixin.qq.com/s?__biz=b&mid=1&idx=2&sn=3&chksm=4"]);
    }
    #[test]
    fn balanced_and_metadata() {
        let html = r#"<meta property="og:title" content="A&amp;B"><meta name="author" content="甲"><script>var ct="1700000000";var nickname='号';</script><div id="js_content"><div>甲&#x4E59;</div><p>验证&#65;</p><script>bad()</script>尾</div>排除"#;
        let db = crate::store::Db::in_memory().unwrap();
        article_repo::upsert_discovered(&db, "a", "g", 1, "u", "", "", "").unwrap();
        let mut a = article_repo::get(&db, "a", "u").unwrap();
        let b = parse(html, &mut a).unwrap();
        assert!(b.contains("甲乙") && b.contains("验证A") && b.ends_with("尾") && !b.contains("bad"));
        assert_eq!(a.title, "A&B");
        assert_eq!(a.author.as_deref(), Some("甲"));
        assert_eq!(a.official_name.as_deref(), Some("号"));
        assert!(a.published_at.is_some());
        assert_eq!(parse("环境异常，请验证", &mut a).unwrap_err().0, "blocked");
        assert_eq!(parse("该内容已被发布者删除", &mut a).unwrap_err().0, "deleted");
    }
}

use crate::datasource::wechat::text::valid;
pub use crate::datasource::wechat::text::{allowed, links};
type Failure = (&'static str, &'static str);
fn fetch(url: Url) -> Result<String, Failure> {
    let fail = ("failed", "文章请求失败");
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() <= 5 && valid(a.url()) {
                a.follow()
            } else {
                a.error("拒绝重定向")
            }
        }))
        .user_agent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50 NetType/WIFI Language/zh_CN")
        .build()
        .map_err(|_| fail)?;
    let res = client
        .get(url)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .header("Referer", "https://mp.weixin.qq.com/")
        .send()
        .map_err(|_| fail)?;
    match res.status().as_u16() {
        403 | 429 => return Err(("blocked", "访问受限")),
        404 | 410 => return Err(("deleted", "链接已失效")),
        200..=299 => (),
        _ => return Err(fail),
    }
    const MAX: u64 = 10 * 1024 * 1024;
    let mut data = Vec::new();
    res.take(MAX + 1).read_to_end(&mut data).map_err(|_| fail)?;
    if data.len() as u64 > MAX {
        return Err(("failed", "正文超过 10 MiB"));
    }
    String::from_utf8(data).map_err(|_| fail)
}
fn entities(s: &str) -> String {
    static ENTITY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|nbsp);").unwrap());
    ENTITY
        .replace_all(s, |c: &regex::Captures| {
            match &c[1] {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "nbsp" => ' ',
                v => v
                    .strip_prefix("#x")
                    .map_or_else(|| v[1..].parse(), |n| u32::from_str_radix(n, 16))
                    .ok()
                    .and_then(char::from_u32)
                    .unwrap_or('�'),
            }
            .to_string()
        })
        .into_owned()
}
fn capture(html: &str, pattern: &str) -> Option<String> {
    let re = Regex::new(pattern).ok()?;
    let c = re.captures(html)?;
    let value = entities(c.get(1)?.as_str().trim());
    (!value.is_empty()).then_some(value)
}
fn meta(html: &str, key: &str) -> Option<String> {
    let re = Regex::new(r"(?is)<meta\b[^>]*>").unwrap();
    let result = re.find_iter(html).find_map(|m| {
        let tag = m.as_str();
        if !tag.contains(key) {
            return None;
        }
        capture(tag, r#"(?i)\bcontent\s*=\s*"([^"]+)""#).or_else(|| capture(tag, r"(?i)\bcontent\s*=\s*'([^']+)'"))
    });
    result
}
fn parse(html: &str, a: &mut ArticleView) -> Result<String, Failure> {
    let var = |k: &str| capture(html, &format!(r#"(?s)\bvar\s+{k}\s*=\s*["'](.*?)["']"#));
    if let Some(t) = meta(html, "og:title")
        .or_else(|| var("msg_title"))
        .or_else(|| capture(html, r#"(?is)<h1[^>]*rich_media_title[^>]*>\s*([^<]+)"#))
    {
        a.title = t;
    }
    a.official_name = var("nick_?name")
        .or_else(|| capture(html, r#"(?is)<[^>]*\bid=["']js_name["'][^>]*>\s*([^<]+)"#))
        .or_else(|| capture(html, r"(?is)<[^>]*profile_nickname[^>]*>\s*([^<]+)"))
        .or_else(|| capture(html, r#"(?s)\bnick_name\s*:\s*JsDecode\(['"]([^'"]+)['"]\)"#))
        .or(a.official_name.take());
    a.author = meta(html, "author").or_else(|| var("author")).or(a.author.take());
    a.digest = meta(html, "og:description")
        .or_else(|| var("msg_desc"))
        .or(a.digest.take());
    a.published_at = capture(html, r#"\b(?:ct|create_time)\s*=\s*["']?(\d+)"#)
        .and_then(|s| chrono::DateTime::from_timestamp(s.parse().ok()?, 0))
        .map(|t| t.to_rfc3339())
        .or(a.published_at.take());

    let start = Regex::new(r#"(?is)<div\b[^>]*\bid\s*=\s*["']js_content["'][^>]*>"#)
        .unwrap()
        .find(html)
        .or_else(|| {
            Regex::new(r#"(?is)<div\b[^>]*\bclass\s*=\s*["'][^"']*\brich_media_content\b[^"']*["'][^>]*>"#)
                .unwrap()
                .find(html)
        });
    if start.is_none() || html.contains("weui-msg__title") || html.contains("wappoc_appmsgcaptcha") {
        if [
            "该内容已被发布者删除",
            "The content has been deleted by the author.",
            "此内容因违规无法查看",
            "链接已过期",
        ]
        .iter()
        .any(|w| html.contains(w))
        {
            return Err(("deleted", "文章已删除或失效"));
        }
        if ["环境异常", "去验证", "wappoc_appmsgcaptcha", "secitptpage/verify"]
            .iter()
            .any(|w| html.contains(w))
        {
            return Err(("blocked", "访问受限，需要验证"));
        }
    }
    let body = if let Some(found) = start {
        let tail = &html[found.end()..];
        let stripped = Regex::new(r"(?is)<!--.*?-->|<script\b[^>]*>.*?</script\s*>|<style\b[^>]*>.*?</style\s*>|<noscript\b[^>]*>.*?</noscript\s*>")
            .unwrap()
            .replace_all(tail, "");
        let mut depth = 1;
        let div = Regex::new(r"(?i)</?div\b[^>]*>").unwrap();
        let end = div
            .find_iter(&stripped)
            .find(|m| {
                if m.as_str().starts_with("</") {
                    depth -= 1
                } else if !m.as_str().ends_with("/>") {
                    depth += 1
                }
                depth == 0
            })
            .ok_or(("failed", "文章正文不完整"))?
            .start();
        let lines = Regex::new(r"(?i)</?(?:p|br|div|h[1-6]|li|tr)\b[^>]*>")
            .unwrap()
            .replace_all(&stripped[..end], "\n");
        let plain = entities(&Regex::new("<[^>]*>").unwrap().replace_all(&lines, ""));
        plain
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    } else if let Some(js_body) = capture(html, r#"(?s)\bcontent_noencode\s*:\s*JsDecode\(['"](.*?)['"]\)"#) {
        js_body
            .replace("\\x0a", "\n")
            .replace("\\n", "\n")
            .replace("\\x26", "&")
            .replace("\\x3c", "<")
            .replace("\\x3e", ">")
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    } else if let Some(d) = a.digest.as_deref().filter(|d| !d.trim().is_empty()) {
        // 图文/小绿书/视频号等无 #js_content 正文容器时，保留页面摘要供总结
        d.trim().to_string()
    } else {
        return Err(("failed", "未找到文章正文"));
    };
    if body.is_empty() {
        return Err(("failed", "正文为空"));
    }
    let body = if body.chars().count() > 12000 {
        format!(
            "{}\n…\n{}",
            body.chars().take(7997).collect::<String>(),
            body.chars()
                .rev()
                .take(4000)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<String>()
        )
    } else {
        body
    };
    Ok(body)
}

pub fn summarize(state: &AppState, account: &str, url: &str, force: bool) -> AppResult<ArticleView> {
    use crate::{config::keys, runtime::usage, store::settings_repo};
    let link = allowed(url)?;
    // 手动和自动入口共享同一请求，等待后重新读取缓存。
    static FETCH_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = FETCH_LOCK.lock().map_err(|_| AppError::new(ErrCode::Unknown))?;
    let mut a = article_repo::get(&state.db, account, url)?;
    if !force && (a.summary.is_some() || !matches!(a.fetch_status.as_str(), "pending" | "fetched")) {
        return Ok(a);
    }
    let group = a.group_id.clone();
    let check = || {
        if let Some(id) = &group {
            crate::runtime::read_service::ensure_active(state, account, id)?;
        }
        if state.account() != account || !settings_repo::get_bool_or(&state.db, keys::NOTICE_MODEL, false)? {
            return Err(AppError::new(ErrCode::Cancelled));
        }
        if matches!(state.key_source(), crate::pipeline::model_client::KeySource::None) {
            return Err(AppError::new(ErrCode::ModelNoKey));
        }
        if !usage::has_quota(&state.db)? {
            return Err(AppError::new(ErrCode::QuotaLocalCap));
        }
        Ok(())
    };
    check()?;
    let cached = !force && a.fetch_status == "fetched";
    let body = if cached {
        article_repo::excerpt(&state.db, account, url)?
    } else {
        match fetch(link).and_then(|html| parse(&html, &mut a)) {
            Ok(text) => {
                a.fetch_status = "fetched".into();
                a.error_note = None;
                text
            }
            Err((status, note)) => {
                a.fetch_status = status.into();
                a.error_note = Some(
                    if !a.title.trim().is_empty() && a.digest.as_deref().is_some_and(|d| !d.trim().is_empty()) {
                        format!("{note}，仅基于分享卡片摘要")
                    } else {
                        note.into()
                    },
                );
                String::new()
            }
        }
    };
    check()?;
    if !cached {
        article_repo::save_fetch(&state.db, account, &a, &body)?;
    }
    if !body.is_empty()
        || (!a.title.trim().is_empty() && a.digest.as_deref().is_some_and(|d| !d.trim().is_empty()))
    {
        let model = state.model();
        let digest = a.digest.as_deref().unwrap_or("");
        let result = model.summarize_article(
            &a.title,
            a.official_name.as_deref().unwrap_or(""),
            digest,
            &body,
            if body.is_empty() {
                "仅基于分享卡片摘要"
            } else {
                "微信分享"
            },
        );
        check()?;
        if !std::sync::Arc::ptr_eq(&model, &state.model()) {
            return Err(AppError::new(ErrCode::Cancelled));
        }
        let price = &state.preset.pricing;
        let input = crate::pipeline::ModelResult::estimate_tokens(
            body.chars().count() + digest.chars().count() + a.title.chars().count(),
        );
        let output = result
            .as_ref()
            .ok()
            .map(|s| {
                crate::pipeline::ModelResult::estimate_tokens(
                    serde_json::to_string(s).unwrap_or_default().chars().count(),
                )
            })
            .unwrap_or(0);
        usage::record_call(
            &state.db,
            input,
            output,
            price.input_per_k_micro,
            price.output_per_k_micro,
        )?;
        article_repo::save_summary(&state.db, account, url, &result?)?;
    }
    article_repo::get(&state.db, account, url)
}
