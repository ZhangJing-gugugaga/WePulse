//! 时间与字符串通用助手（单一事实源，禁止各模块自行格式化）。
//!
//! 约定（设计文档 3.4 / 9.2）：
//! - `IsoLocal`：带本地偏移，例如 `2026-12-12T10:00:00+08:00`，只用于展示；
//! - `IsoUtc`：`2026-12-12T02:00:00Z`，用于排序比较。

use chrono::{DateTime, Local, NaiveDateTime, SecondsFormat, TimeZone, Utc};

/// 当前 UTC 时刻的 ISO 字符串。
pub fn now_utc() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// 当前本地时刻的 ISO 字符串（带偏移）。
pub fn now_local() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}

/// 解析任一 ISO 字符串为 UTC 时刻。
pub fn parse_iso_utc(input: &str) -> Option<DateTime<Utc>> {
    if let Ok(value) = DateTime::parse_from_rfc3339(input) {
        return Some(value.with_timezone(&Utc));
    }
    // 容忍没有偏移的历史数据：按本地时区解释
    if let Ok(naive) = NaiveDateTime::parse_from_str(input, "%Y-%m-%dT%H:%M:%S") {
        return Local
            .from_local_datetime(&naive)
            .single()
            .map(|value| value.with_timezone(&Utc));
    }
    if let Ok(date) = chrono::NaiveDate::parse_from_str(input, "%Y-%m-%d") {
        let naive = date.and_hms_opt(0, 0, 0)?;
        return Local
            .from_local_datetime(&naive)
            .single()
            .map(|value| value.with_timezone(&Utc));
    }
    None
}

/// 把任意 ISO 输入统一成 UTC 字符串；无法解析时原样返回。
pub fn to_utc_string(input: &str) -> String {
    match parse_iso_utc(input) {
        Some(value) => value.to_rfc3339_opts(SecondsFormat::Secs, true),
        None => input.to_string(),
    }
}

/// 把任意 ISO 输入统一成本地带偏移字符串；无法解析时原样返回。
pub fn to_local_string(input: &str) -> String {
    match parse_iso_utc(input) {
        Some(value) => value
            .with_timezone(&Local)
            .to_rfc3339_opts(SecondsFormat::Secs, false),
        None => input.to_string(),
    }
}

/// `UTCdatetime` 的本地日期（用于「今天/明天」的相对基准）。
pub fn local_date_of(input: &str) -> Option<chrono::NaiveDate> {
    parse_iso_utc(input).map(|value| value.with_timezone(&Local).date_naive())
}

/// 生成本地 ISO：日期 + 时间。
pub fn compose_local(date: chrono::NaiveDate, time: Option<chrono::NaiveTime>) -> Option<String> {
    let naive = date.and_time(time.unwrap_or_else(|| chrono::NaiveTime::from_hms_opt(0, 0, 0).unwrap()));
    Local
        .from_local_datetime(&naive)
        .single()
        .map(|value| value.to_rfc3339_opts(SecondsFormat::Secs, false))
}

/// 解析 `HH:MM` 形式的设置项。
pub fn parse_hhmm(input: &str) -> Option<chrono::NaiveTime> {
    chrono::NaiveTime::parse_from_str(input, "%H:%M").ok()
}

/// 分钟数转「日常用语」的时效文字（详情/通知复用）。
pub fn due_text(due_local: Option<&str>, has_clock: bool, now_utc_iso: &str) -> Option<String> {
    let due = due_local?;
    let due_utc = parse_iso_utc(due)?;
    let now = parse_iso_utc(now_utc_iso)?;
    let minutes = (due_utc - now).num_minutes();
    let local = due_utc.with_timezone(&Local);
    if minutes < 0 {
        return Some(format!("已过期 {} 分钟", -minutes));
    }
    let today = Local::now().date_naive();
    let date = local.date_naive();
    let clock = if has_clock {
        Some(local.format("%H:%M").to_string())
    } else {
        None
    };
    let day_text = if date == today {
        "今天".to_string()
    } else if date == today + chrono::Duration::days(1) {
        "明天".to_string()
    } else {
        date.format("%m月%d日").to_string()
    };
    Some(match clock {
        Some(clock) => format!("{day_text} {clock}"),
        None => day_text,
    })
}

/// 截断超长文本（保留可读前缀），用于标题与诊断。
pub fn truncate_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    let mut out: String = input.chars().take(max_chars).collect();
    out.push('…');
    out
}

/// 标题归一化：去首尾空白、压缩连续空白、去掉常见语气词标点。
pub fn normalize_title(input: &str) -> String {
    let compact = input.split_whitespace().collect::<Vec<_>>().join(" ");
    compact
        .trim_matches(|c: char| {
            c.is_whitespace() || matches!(c, '。' | '，' | ',' | '.' | '!' | '！' | '~' | '～')
        })
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc与本地串可互转() {
        let utc = "2026-12-12T02:00:00Z";
        let local = to_local_string(utc);
        assert!(local.contains("+08:00") || local.contains("-"));
        assert_eq!(to_utc_string(&local), utc);
    }

    #[test]
    fn 标题归一化压缩空白() {
        assert_eq!(normalize_title("  交周报， 明天上午 "), "交周报， 明天上午");
    }

    #[test]
    fn 超长文本截断加省略号() {
        let text = "a".repeat(130);
        let out = truncate_chars(&text, 120);
        assert_eq!(out.chars().count(), 121);
        assert!(out.ends_with('…'));
    }
}
