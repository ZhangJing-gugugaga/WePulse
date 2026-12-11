//! 时间表达式表集成测试（设计文档 3.4）。
//!
//! 与库内单测互补：这里走**公开 API**（`wepulse_lib::domain::timeparse`），
//! 覆盖 28 条表达式表里最容易回归的代表项，并逐条断言
//! 「日期 / 钟点 / hasClock / 原词保留」四个维度。
//!
//! 硬要求：只给日期时 `has_clock` 必须为 false —— 不许编造钟点。

use chrono::{NaiveDate, NaiveTime};
use wepulse_lib::domain::timeparse::{parse, ClockSettings};

fn base() -> NaiveDate {
    // 2026-12-11 是周五，便于验证「周X / 下周X / 本周X」三种口径
    NaiveDate::from_ymd_opt(2026, 12, 11).expect("合法日期")
}

fn clock() -> ClockSettings {
    ClockSettings {
        work_start: NaiveTime::from_hms_opt(9, 0, 0).expect("合法时间"),
        off_work: NaiveTime::from_hms_opt(18, 0, 0).expect("合法时间"),
    }
}

fn hm(time: Option<NaiveTime>) -> Option<(u32, u32)> {
    use chrono::Timelike;
    time.map(|value| (value.hour(), value.minute()))
}

fn at(hour: u32, minute: u32) -> Option<(u32, u32)> {
    Some((hour, minute))
}

#[test]
fn 相对日短语() {
    let cases = [
        ("今天交", base(), None, false),
        ("明天交", base() + chrono::Duration::days(1), None, false),
        ("明日再说", base() + chrono::Duration::days(1), None, false),
        ("后天交", base() + chrono::Duration::days(2), None, false),
        ("大后天交", base() + chrono::Duration::days(3), None, false),
        ("昨天就该交", base() - chrono::Duration::days(1), None, false),
    ];
    for (text, date, time, has_clock) in cases {
        let parsed = parse(text, base(), &clock()).unwrap_or_else(|| panic!("应解析：{text}"));
        assert_eq!(parsed.date, date, "日期不符：{text}");
        assert_eq!(hm(parsed.time), time, "钟点不符：{text}");
        assert_eq!(parsed.has_clock, has_clock, "hasClock 不符：{text}");
        assert_eq!(parsed.raw, text, "原词必须保留：{text}");
    }
}

#[test]
fn 时段词带默认钟点() {
    let cases = [
        ("今早要", base(), at(9, 0), true),
        ("明早汇报", base() + chrono::Duration::days(1), at(9, 0), true),
        ("今晚给我", base(), at(20, 0), true),
        ("明晚对一下", base() + chrono::Duration::days(1), at(20, 0), true),
        ("中午对一下", base(), at(12, 0), true),
        ("明天早上给我", base() + chrono::Duration::days(1), at(9, 0), true),
    ];
    for (text, date, time, has_clock) in cases {
        let parsed = parse(text, base(), &clock()).unwrap_or_else(|| panic!("应解析：{text}"));
        assert_eq!(parsed.date, date, "日期不符：{text}");
        assert_eq!(hm(parsed.time), time, "钟点不符：{text}");
        assert_eq!(parsed.has_clock, has_clock);
    }
}

#[test]
fn 星期口径区分本周与下周() {
    let cases = [
        ("周三一起过", base() + chrono::Duration::days(5)),
        ("星期三给我", base() + chrono::Duration::days(5)),
        ("礼拜三给我", base() + chrono::Duration::days(5)),
        ("下周三给我", base() + chrono::Duration::days(5)),
        ("本周三给我", base() - chrono::Duration::days(2)),
        ("这周三给我", base() - chrono::Duration::days(2)),
    ];
    for (text, expected) in cases {
        let parsed = parse(text, base(), &clock()).unwrap_or_else(|| panic!("应解析：{text}"));
        assert_eq!(parsed.date, expected, "日期不符：{text}");
        assert!(!parsed.has_clock, "只有星期时不得编造钟点：{text}");
    }
}

#[test]
fn 钟点短语不限日期() {
    let cases = [
        ("上午十点开会", at(10, 0)),
        ("十点开会", at(10, 0)),
        ("10:00 开会", at(10, 0)),
        ("下午三点开会", at(15, 0)),
        ("下午3点开会", at(15, 0)),
        ("晚上八点汇报", at(20, 0)),
        ("早上九点半出发", at(9, 30)),
        ("十点前发我", at(10, 0)),
    ];
    for (text, expected) in cases {
        let parsed = parse(text, base(), &clock()).unwrap_or_else(|| panic!("应解析：{text}"));
        assert_eq!(parsed.date, base(), "未给日期时默认今天：{text}");
        assert_eq!(hm(parsed.time), expected, "钟点不符：{text}");
        assert!(parsed.has_clock);
    }
}

#[test]
fn 上下班前走设置里的钟点() {
    let parsed = parse("上班前给我", base(), &clock()).expect("应解析");
    assert_eq!(hm(parsed.time), at(9, 0));
    let parsed = parse("下班前给我", base(), &clock()).expect("应解析");
    assert_eq!(hm(parsed.time), at(18, 0));

    // 换一套作息，结果跟着变（说明没有硬编码 09/18）
    let custom = ClockSettings {
        work_start: NaiveTime::from_hms_opt(8, 30, 0).expect("合法"),
        off_work: NaiveTime::from_hms_opt(17, 30, 0).expect("合法"),
    };
    let parsed = parse("下班前给我", base(), &custom).expect("应解析");
    assert_eq!(hm(parsed.time), at(17, 30));
}

#[test]
fn 天数区间与绝对日期() {
    let parsed = parse("7 天内交", base(), &clock()).expect("应解析");
    assert_eq!(parsed.date, base() + chrono::Duration::days(7));
    assert!(!parsed.has_clock, "「N 天内」不得编造钟点");

    let parsed = parse("三天内给我", base(), &clock()).expect("应解析");
    assert_eq!(parsed.date, base() + chrono::Duration::days(3));

    let parsed = parse("12月12日交", base(), &clock()).expect("应解析");
    assert_eq!(parsed.date, NaiveDate::from_ymd_opt(2026, 12, 12).expect("合法"));
    assert!(!parsed.has_clock);

    let parsed = parse("12/12 交", base(), &clock()).expect("应解析");
    assert_eq!(parsed.date, NaiveDate::from_ymd_opt(2026, 12, 12).expect("合法"));

    let parsed = parse("12月12日10点交", base(), &clock()).expect("应解析");
    assert_eq!(hm(parsed.time), at(10, 0));
    assert!(parsed.has_clock);
}

#[test]
fn 表外输入一律返回空() {
    for text in ["等下弄一下", "下个月再说", "", "   "] {
        assert!(parse(text, base(), &clock()).is_none(), "不该硬猜：{text}");
    }
}
