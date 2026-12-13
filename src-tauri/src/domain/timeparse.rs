//! 中文时间解析（设计文档 3.7 表达式表，28 条）。
//!
//! 硬要求：
//! - 相对时间基准是**消息 `sent_at` 的本地日期 D**，不是「现在」；
//! - 只解析出日期时 `has_clock=false`，**绝不编造钟点**；
//! - 表外输入返回 `None`，由调用方「原文保留 + 进待确认」。

use chrono::{Datelike, Duration, NaiveDate, NaiveTime, Weekday};

use crate::domain::model::ParsedDue;

/// 解析依赖的时钟设置。
#[derive(Debug, Clone)]
pub struct ClockSettings {
    pub work_start: NaiveTime,
    pub off_work: NaiveTime,
}

impl Default for ClockSettings {
    fn default() -> Self {
        Self {
            work_start: NaiveTime::from_hms_opt(9, 0, 0).expect("09:00 合法"),
            off_work: NaiveTime::from_hms_opt(18, 0, 0).expect("18:00 合法"),
        }
    }
}

/// 时间段词。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Period {
    Morning,
    Noon,
    Afternoon,
    Evening,
    None,
}

/// 主入口：`text` 为消息原文或模型抽取的 `dueRaw`，`base` 为消息本地日期。
pub fn parse(text: &str, base: NaiveDate, clock: &ClockSettings) -> Option<ParsedDue> {
    let raw = text.trim().to_string();
    if raw.is_empty() {
        return None;
    }
    let chars: Vec<char> = raw.chars().map(normalize_width).collect();
    let joined: String = chars.iter().collect();

    // 1) 相对量：「N 天内」优先，避免被当成日期
    if let Some(days) = parse_days_within(&joined) {
        let date = base.checked_add_signed(Duration::try_days(days)?)?;
        return Some(parsed(date, None, false, &raw, 80));
    }

    // 2) 日期短语
    let date = parse_date_phrase(&joined, base);
    // 3) 钟点短语
    let time_hit = parse_time_hit(&chars);

    match (date, time_hit) {
        (Some(date), Some((hour, minute))) => {
            let time = NaiveTime::from_hms_opt(hour, minute, 0)?;
            Some(parsed(date, Some(time), true, &raw, 95))
        }
        (Some(date), None) => {
            if joined.contains("上班前") || joined.contains("下班前") {
                let time = if joined.contains("上班前") { clock.work_start } else { clock.off_work };
                return Some(parsed(date, Some(time), true, &raw, 90));
            }
            // 只给日期：特定词有产品约定的默认钟点
            if joined.contains("今晚") || joined.contains("明晚") {
                let time = NaiveTime::from_hms_opt(20, 0, 0)?;
                return Some(parsed(date, Some(time), true, &raw, 90));
            }
            if joined.contains("今早") || joined.contains("明早") || joined.contains("明天早上") {
                let time = NaiveTime::from_hms_opt(9, 0, 0)?;
                return Some(parsed(date, Some(time), true, &raw, 90));
            }
            Some(parsed(date, None, false, &raw, 85))
        }
        (None, Some((hour, minute))) => {
            let time = NaiveTime::from_hms_opt(hour, minute, 0)?;
            // 「上班前 / 下班前」走设置里的钟点
            if joined.contains("上班前") {
                return Some(parsed(base, Some(clock.work_start), true, &raw, 90));
            }
            if joined.contains("下班前") {
                return Some(parsed(base, Some(clock.off_work), true, &raw, 90));
            }
            Some(parsed(base, Some(time), true, &raw, 90))
        }
        (None, None) => {
            if joined.contains("上班前") {
                return Some(parsed(base, Some(clock.work_start), true, &raw, 85));
            }
            if joined.contains("下班前") {
                return Some(parsed(base, Some(clock.off_work), true, &raw, 85));
            }
            // 只有时段词（中午/下午/晚上…）：按产品约定的默认钟点，今天
            for (word, hour) in [
                ("中午", 12u32),
                ("下午", 15),
                ("傍晚", 18),
                ("晚上", 20),
                ("早上", 9),
                ("上午", 9),
            ] {
                if joined.contains(word) {
                    let time = NaiveTime::from_hms_opt(hour, 0, 0)?;
                    return Some(parsed(base, Some(time), true, &raw, 80));
                }
            }
            // 「尽快 / 马上」：今天、无钟点、保留原词
            if joined.contains("尽快")
                || joined.contains("马上")
                || joined.contains("越快越好")
                || joined.contains("今天之内")
            {
                return Some(parsed(base, None, false, &raw, 70));
            }
            None
        }
    }
}

fn parsed(date: NaiveDate, time: Option<NaiveTime>, has_clock: bool, raw: &str, confidence: u8) -> ParsedDue {
    ParsedDue {
        date,
        time,
        has_clock,
        raw: raw.to_string(),
        confidence,
    }
}

/// 全角 → 半角（数字与冒号），其它字符原样。
fn normalize_width(c: char) -> char {
    match c {
        '０'..='９' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
        '：' => ':',
        '　' => ' ',
        _ => c,
    }
}

/// 数字字符集合（含中文数字）。
fn is_numeral(c: char) -> bool {
    c.is_ascii_digit()
        || matches!(
            c,
            '零' | '一'
                | '二'
                | '两'
                | '三'
                | '四'
                | '五'
                | '六'
                | '七'
                | '八'
                | '九'
                | '十'
                | '百'
        )
}

/// 中文/阿拉伯数字 → u32。
pub fn parse_number(input: &str) -> Option<u32> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = trimmed.parse::<u32>() {
        return Some(value);
    }
    // 中文数字：支持 1..99
    let digit = |c: char| -> Option<u32> {
        match c {
            '零' => Some(0),
            '一' => Some(1),
            '二' | '两' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        }
    };
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() == 1 {
        if chars[0] == '十' {
            return Some(10);
        }
        return digit(chars[0]);
    }
    if chars.len() == 2 {
        if chars[0] == '十' {
            return digit(chars[1]).map(|value| 10 + value);
        }
        if chars[1] == '十' {
            return digit(chars[0]).map(|value| value * 10);
        }
    }
    if chars.len() == 3 && chars[1] == '十' {
        let tens = digit(chars[0])?;
        let ones = digit(chars[2])?;
        return Some(tens * 10 + ones);
    }
    None
}

/// 「N 天内 / N 天之内」→ 天数偏移。
fn parse_days_within(text: &str) -> Option<i64> {
    let marker = "天";
    let mut search_from = 0;
    while let Some(index) = text[search_from..].find(marker) {
        let absolute = search_from + index;
        let after: String = text[absolute..].chars().skip(1).take(2).collect();
        if after.starts_with('内') || after.starts_with("之内") {
            let before: String = text[..absolute]
                .chars()
                .rev()
                .filter(|c| !c.is_whitespace())
                .take_while(|c| is_numeral(*c))
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            if let Some(days) = parse_number(&before) {
                return Some(i64::from(days));
            }
        }
        search_from = absolute + marker.len();
    }
    None
}

/// 日期短语（含星期、绝对日期）。
fn parse_date_phrase(text: &str, base: NaiveDate) -> Option<NaiveDate> {
    if text.contains("大后天") {
        return Some(base + Duration::days(3));
    }
    if text.contains("后天") {
        return Some(base + Duration::days(2));
    }
    if text.contains("明天") || text.contains("明日") || text.contains("明早") || text.contains("明晚") {
        return Some(base + Duration::days(1));
    }
    if text.contains("昨天") {
        return Some(base - Duration::days(1));
    }
    if text.contains("前天") {
        return Some(base - Duration::days(2));
    }
    if text.contains("今天") || text.contains("今晚") || text.contains("今早") || text.contains("今日")
    {
        return Some(base);
    }

    // 星期：下周X / 本周X / 这周X / 周X
    if let Some(weekday) = parse_weekday(text) {
        if text.contains("下周") {
            return Some(next_week(base, weekday));
        }
        if text.contains("本周") || text.contains("这周") || text.contains("这个星期") {
            return Some(this_week(base, weekday));
        }
        return Some(nearest_upcoming(base, weekday));
    }

    // 绝对日期：M月D日 / M/D
    if let Some(date) = parse_absolute_date(text, base) {
        return Some(date);
    }

    None
}

/// 中文星期词 → `Weekday`。
fn parse_weekday(text: &str) -> Option<Weekday> {
    let chars: Vec<char> = text.chars().collect();
    let mut index = 0usize;
    while index < chars.len() {
        // 标记词长度：周 / 星期 / 礼拜
        let marker_len = if chars[index] == '周' {
            1
        } else if chars[index] == '星' && chars.get(index + 1) == Some(&'期') {
            2
        } else if chars[index] == '礼' && chars.get(index + 1) == Some(&'拜') {
            2
        } else {
            index += 1;
            continue;
        };
        let Some(target) = chars.get(index + marker_len).copied() else {
            return None;
        };
        let weekday = match target {
            '一' => Some(Weekday::Mon),
            '二' => Some(Weekday::Tue),
            '三' => Some(Weekday::Wed),
            '四' => Some(Weekday::Thu),
            '五' => Some(Weekday::Fri),
            '六' => Some(Weekday::Sat),
            '日' | '天' => Some(Weekday::Sun),
            _ => None,
        };
        if weekday.is_some() {
            return weekday;
        }
        index += marker_len + 1;
    }
    None
}

/// 本自然周（周一为起点）的某个星期。
fn this_week(base: NaiveDate, weekday: Weekday) -> NaiveDate {
    let monday = base - Duration::days(i64::from(base.weekday().num_days_from_monday()));
    monday + Duration::days(i64::from(weekday.num_days_from_monday()))
}

/// 下一周的某个星期。
fn next_week(base: NaiveDate, weekday: Weekday) -> NaiveDate {
    this_week(base, weekday) + Duration::days(7)
}

/// 最近的下一个（含今天）。
fn nearest_upcoming(base: NaiveDate, weekday: Weekday) -> NaiveDate {
    let current = i64::from(base.weekday().num_days_from_monday());
    let target = i64::from(weekday.num_days_from_monday());
    let delta = (target - current).rem_euclid(7);
    base + Duration::days(delta)
}

/// `12月12日` / `12/12` → 该日期（跨年取未来）。
fn parse_absolute_date(text: &str, base: NaiveDate) -> Option<NaiveDate> {
    // M月D日
    if let Some(month_index) = text.find('月') {
        let month_digits: String = text[..month_index]
            .chars()
            .rev()
            .take_while(|c| is_numeral(*c))
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        let day_digits: String = text[month_index..]
            .chars()
            .skip(1)
            .take_while(|c| is_numeral(*c))
            .collect();
        let month = parse_number(&month_digits)?;
        let day = parse_number(&day_digits)?;
        return build_date(base.year(), month, day, base);
    }

    // M/D 或 M-D
    let chars: Vec<char> = text.chars().collect();
    for index in 0..chars.len() {
        if chars[index] != '/' && chars[index] != '-' {
            continue;
        }
        let left: String = chars[..index]
            .iter()
            .rev()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        let right: String = chars[index + 1..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if left.len() == 1 || left.len() == 2 {
            if let (Some(month), Some(day)) = (parse_number(&left), parse_number(&right)) {
                if month >= 1 && month <= 12 && day >= 1 && day <= 31 {
                    return build_date(base.year(), month, day, base);
                }
            }
        }
    }
    None
}

/// 组日期；当年已过则顺延到下一年（跨年取未来）。
fn build_date(year: i32, month: u32, day: u32, base: NaiveDate) -> Option<NaiveDate> {
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    if date < base {
        NaiveDate::from_ymd_opt(year + 1, month, day)
    } else {
        Some(date)
    }
}

/// 钟点短语 → `(hour, minute)`。
fn parse_time_hit(chars: &[char]) -> Option<(u32, u32)> {
    // 1) `HH:MM`
    for index in 0..chars.len() {
        if chars[index] == ':' {
            let left: String = chars[..index]
                .iter()
                .rev()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            let right: String = chars[index + 1..]
                .iter()
                .take_while(|c| c.is_ascii_digit())
                .take(2)
                .collect();
            if let (Some(hour), Some(minute)) = (parse_number(&left), parse_number(&right)) {
                if hour <= 24 && minute < 60 {
                    let period = period_before(chars, index - left.chars().count());
                    return Some(apply_period(hour, minute, period, chars));
                }
            }
        }
    }

    // 2) `X点` / `X时` / `X点半` / `X点30分`
    for index in 0..chars.len() {
        if chars[index] != '点' && chars[index] != '时' {
            continue;
        }
        let numeral_start = back_numeral_start(chars, index);
        let number: String = chars[numeral_start..index].iter().collect();
        // “时间改到下午三点”中的第一个“时”没有钟点，不应中止后续搜索。
        let Some(hour_raw) = parse_number(&number) else { continue; };
        if hour_raw >= 24 { continue; }
        let mut minute = 0u32;
        let after = index + 1;
        if chars.get(after) == Some(&'半') {
            minute = 30;
        } else {
            let digits: String = chars[after..].iter().take_while(|c| is_numeral(**c)).collect();
            if !digits.is_empty() {
                let end = after + digits.chars().count();
                if chars.get(end) == Some(&'分') || digits.chars().all(|c| c.is_ascii_digit()) {
                    minute = parse_number(&digits)?;
                    if minute >= 60 { return None; }
                }
            }
        }
        let period = period_before(chars, numeral_start);
        let (hour, minute) = apply_period_with_minute(hour_raw, minute, period, chars);
        return Some((hour, minute));
    }

    None
}

/// 向前找数字起点。
fn back_numeral_start(chars: &[char], end: usize) -> usize {
    let mut start = end;
    while start > 0 && is_numeral(chars[start - 1]) {
        start -= 1;
    }
    start
}

/// 向前识别时间段词（最多看 4 个字符）。
fn period_before(chars: &[char], start: usize) -> Period {
    let window: String = chars[start.saturating_sub(3)..start].iter().collect();
    if window.contains("凌晨") {
        return Period::Morning;
    }
    if window.contains("早上") || window.contains("早晨") || window.contains("上午") || window.contains("今早") {
        return Period::Morning;
    }
    if window.contains("中午") {
        return Period::Noon;
    }
    if window.contains("下午") || window.contains("晌午") {
        return Period::Afternoon;
    }
    if window.contains("晚上") || window.contains("傍晚") || window.contains("今晚") || window.contains("明晚") {
        return Period::Evening;
    }
    Period::None
}

fn apply_period(hour: u32, minute: u32, period: Period, _chars: &[char]) -> (u32, u32) {
    apply_period_with_minute(hour, minute, period, _chars)
}

/// 12 小时制换算：下午/晚上 +12；中午按 12 点。
fn apply_period_with_minute(hour: u32, minute: u32, period: Period, _chars: &[char]) -> (u32, u32) {
    match period {
        Period::Noon => {
            if hour == 12 || hour == 0 {
                (12, minute)
            } else {
                (if hour < 12 { hour + 12 } else { hour }, minute)
            }
        }
        Period::Afternoon | Period::Evening => {
            if hour >= 1 && hour < 12 {
                (hour + 12, minute)
            } else {
                (hour, minute)
            }
        }
        Period::Morning | Period::None => (hour, minute),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn base() -> NaiveDate {
        // 2026-12-11 是周五
        NaiveDate::from_ymd_opt(2026, 12, 11).expect("合法日期")
    }

    fn clock() -> ClockSettings {
        ClockSettings::default()
    }

    fn hm(value: Option<NaiveTime>) -> Option<(u32, u32)> {
        value.map(|time| (time.hour(), time.minute()))
    }

    fn at(hour: u32, minute: u32) -> Option<(u32, u32)> {
        Some((hour, minute))
    }

    #[test]
    fn 表达式表二十八条() {
        let cases: Vec<(&str, NaiveDate, Option<(u32, u32)>, bool)> = vec![
            ("今天发我", base(), None, false),
            ("今晚给我", base(), at(20, 0), true),
            ("今早要", base(), at(9, 0), true),
            ("明天交", base() + Duration::days(1), None, false),
            ("明日再说", base() + Duration::days(1), None, false),
            ("明早汇报", base() + Duration::days(1), at(9, 0), true),
            ("明天早上给我", base() + Duration::days(1), at(9, 0), true),
            ("明晚对一下", base() + Duration::days(1), at(20, 0), true),
            ("后天交", base() + Duration::days(2), None, false),
            ("大后天交", base() + Duration::days(3), None, false),
            ("昨天就该交", base() - Duration::days(1), None, false),
            ("前天说的", base() - Duration::days(2), None, false),
            ("周三一起过", base() + Duration::days(5), None, false),
            ("星期三给我", base() + Duration::days(5), None, false),
            ("礼拜三给我", base() + Duration::days(5), None, false),
            ("下周三给我", base() + Duration::days(5), None, false),
            ("本周三给我", base() - Duration::days(2), None, false),
            ("这周三给我", base() - Duration::days(2), None, false),
            ("上午十点开会", base(), at(10, 0), true),
            ("十点开会", base(), at(10, 0), true),
            ("10:00 开会", base(), at(10, 0), true),
            ("10点开会", base(), at(10, 0), true),
            ("下午三点开会", base(), at(15, 0), true),
            ("下午3点开会", base(), at(15, 0), true),
            ("中午对一下", base(), at(12, 0), true),
            ("晚上八点汇报", base(), at(20, 0), true),
            ("早上九点半出发", base(), at(9, 30), true),
            ("时间改到下午三点三十五分", base(), at(15, 35), true),
            ("明天十点25分", base() + Duration::days(1), at(10, 25), true),
            ("明天上班前发", base() + Duration::days(1), at(9, 0), true),
            ("明天上午十点前交", base() + Duration::days(1), at(10, 0), true),
            ("十点前发我", base(), at(10, 0), true),
            ("上班前给我", base(), at(9, 0), true),
            ("下班前给我", base(), at(18, 0), true),
            ("尽快处理", base(), None, false),
            ("马上要", base(), None, false),
            ("7 天内交", base() + Duration::days(7), None, false),
            ("三天内给我", base() + Duration::days(3), None, false),
            ("12月12日交", NaiveDate::from_ymd_opt(2026, 12, 12).expect("日期"), None, false),
            ("12/12 交", NaiveDate::from_ymd_opt(2026, 12, 12).expect("日期"), None, false),
            ("12月12日10点交", NaiveDate::from_ymd_opt(2026, 12, 12).expect("日期"), at(10, 0), true),
        ];
        for (text, expected_date, expected_time, expected_has_clock) in cases {
            let parsed = parse(text, base(), &clock()).unwrap_or_else(|| panic!("应解析成功：{text}"));
            assert_eq!(parsed.date, expected_date, "日期不符：{text}");
            assert_eq!(hm(parsed.time), expected_time, "钟点不符：{text}");
            assert_eq!(parsed.has_clock, expected_has_clock, "hasClock 不符：{text}");
            assert_eq!(parsed.raw, text, "原词必须保留：{text}");
        }
    }

    #[test]
    fn 表外输入返回空() {
        assert!(parse("等下弄一下", base(), &clock()).is_none());
        assert!(parse("下个月再说", base(), &clock()).is_none());
        assert!(parse("", base(), &clock()).is_none());
    }

    #[test]
    fn 只解析日期不编造钟点() {
        let parsed = parse("明天交周报", base(), &clock()).expect("应解析");
        assert!(!parsed.has_clock);
        assert!(parsed.time.is_none());
    }

    #[test]
    fn 中文数字解析() {
        assert_eq!(parse_number("十"), Some(10));
        assert_eq!(parse_number("十一"), Some(11));
        assert_eq!(parse_number("三"), Some(3));
        assert_eq!(parse_number("二十"), Some(20));
        assert_eq!(parse_number("三十一"), Some(31));
        assert_eq!(parse_number("12"), Some(12));
        assert_eq!(parse_number("x"), None);
    }
}
