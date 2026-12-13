//! 规则集成测试：分桶 / 排序 / 过期 / 提醒时刻 / 免打扰（设计文档 3.3 / 2.5）。

use wepulse_lib::domain::model::{Bucket, Origin, OwnerKind, TodoStatus, Urgency};
use wepulse_lib::domain::notify_rules::{self, Channel, ReminderConfig};
use wepulse_lib::domain::todo_rules::{self, sort};

const NOW: &str = "2026-12-11T10:00:00Z";

#[test]
fn 状态优先于来源决定分桶() {
    // 终态一律归档
    for status in [
        TodoStatus::Done,
        TodoStatus::Closed,
        TodoStatus::Rejected,
        TodoStatus::Archived,
    ] {
        assert_eq!(
            todo_rules::derive_bucket(Origin::Assigned, status, OwnerKind::Me, None, NOW, NOW, 7),
            Bucket::Archived,
            "终态必须归档：{status:?}"
        );
    }
    // 待确认 + 归属未知 → confirm
    assert_eq!(
        todo_rules::derive_bucket(
            Origin::Assigned,
            TodoStatus::ConfirmPending,
            OwnerKind::Me,
            None,
            NOW,
            NOW,
            7
        ),
        Bucket::Confirm
    );
    assert_eq!(
        todo_rules::derive_bucket(Origin::Assigned, TodoStatus::Open, OwnerKind::Unknown, None, NOW, NOW, 7),
        Bucket::Confirm
    );
    // 跟进 → followUp
    assert_eq!(
        todo_rules::derive_bucket(Origin::FollowUp, TodoStatus::Open, OwnerKind::Other, None, NOW, NOW, 7),
        Bucket::FollowUp
    );
    // 正常我的 → mine
    assert_eq!(
        todo_rules::derive_bucket(Origin::Assigned, TodoStatus::Open, OwnerKind::Me, None, NOW, NOW, 7),
        Bucket::Mine
    );
}

#[test]
fn 无截止且长期无动作沉到较早() {
    let old = "2026-12-01T10:00:00Z"; // 10 天前
    assert_eq!(
        todo_rules::derive_bucket(Origin::Assigned, TodoStatus::Open, OwnerKind::Me, None, old, NOW, 7),
        Bucket::Earlier,
        "超过 7 天没动作应沉底"
    );
    // 有截止时间就不沉底
    assert_eq!(
        todo_rules::derive_bucket(
            Origin::Assigned,
            TodoStatus::Open,
            OwnerKind::Me,
            Some("2026-12-20T10:00:00Z"),
            old,
            NOW,
            7
        ),
        Bucket::Mine
    );
}

#[test]
fn 排序键分级() {
    let overdue = todo_rules::sort_key(Some("2026-12-10T10:00:00Z"), true, NOW, None);
    assert_eq!(overdue, sort::OVERDUE, "已过期排最前");

    let today_clock = todo_rules::sort_key(Some("2026-12-11T12:00:00Z"), true, NOW, None);
    assert_eq!(today_clock, sort::TODAY_CLOCK, "今天有钟点排第二");

    let future = todo_rules::sort_key(Some("2026-12-20T10:00:00Z"), true, NOW, None);
    assert_eq!(future, sort::HAS_DATE);

    let no_due = todo_rules::sort_key(None, false, NOW, None);
    assert_eq!(no_due, sort::NO_DATE);

    assert!(overdue < today_clock && today_clock < future && future < no_due);
}

#[test]
fn 过期判定与分钟数() {
    assert!(todo_rules::is_overdue(
        Some("2026-12-11T09:00:00Z"),
        TodoStatus::Open,
        NOW
    ));
    assert!(!todo_rules::is_overdue(
        Some("2026-12-11T09:00:00Z"),
        TodoStatus::Done,
        NOW
    ));
    assert!(!todo_rules::is_overdue(None, TodoStatus::Open, NOW));
    assert_eq!(
        todo_rules::overdue_minutes(Some("2026-12-11T09:00:00Z"), TodoStatus::Open, NOW),
        Some(60)
    );
    assert_eq!(
        todo_rules::overdue_minutes(Some("2026-12-11T09:00:00Z"), TodoStatus::Done, NOW),
        None,
        "已完成不再算过期"
    );
}

#[test]
fn 无钟点不设置提醒时刻() {
    // 只有日期：不提醒（避免「只知道日期却弹具体时刻」的假精确）
    assert_eq!(
        todo_rules::remind_at(Some("2026-12-12T02:00:00Z"), false, 30),
        None
    );
    // 有钟点：提前 30 分钟
    assert_eq!(
        todo_rules::remind_at(Some("2026-12-12T02:00:00Z"), true, 30).as_deref(),
        Some("2026-12-12T01:30:00Z")
    );
    assert_eq!(todo_rules::remind_at(None, true, 30), None);
}

#[test]
fn 完成后按保留期归档() {
    assert!(todo_rules::should_archive_done(
        Some("2026-11-01T10:00:00Z"), // 40 天前
        NOW,
        30
    ));
    assert!(!todo_rules::should_archive_done(
        Some("2026-12-10T10:00:00Z"),
        NOW,
        30
    ));
    assert!(!todo_rules::should_archive_done(None, NOW, 30));
}

#[test]
fn 提醒窗口与高时效分流() {
    let config = ReminderConfig::default();

    // 距截止 30 分钟（= lead）：normal 走系统提醒
    let plan = notify_rules::plan("t1", Some(30), "normal", &config, false, true).expect("应提醒");
    assert_eq!(plan.channel, Channel::System);
    assert_eq!(plan.dedupe_key, "todo:t1:due");

    // 恢复后仍未到期，使用同一个派发键
    assert_eq!(notify_rules::plan("t1", Some(10), "normal", &config, false, true).unwrap().dedupe_key, "todo:t1:due");

    // 已过期不弹
    assert!(notify_rules::plan("t1", Some(-5), "normal", &config, false, true).is_none());

    // 高时效：岛可见走岛内卡片，岛不可见回退系统
    let plan = notify_rules::plan("t2", None, "high", &config, false, true).expect("应提醒");
    assert_eq!(plan.channel, Channel::IslandCard);
    let plan = notify_rules::plan("t2", None, "high", &config, false, false).expect("应提醒");
    assert_eq!(plan.channel, Channel::System);

    // 暂停时不提醒
    assert!(notify_rules::plan("t1", Some(30), "normal", &config, true, true).is_none());
    assert_eq!(notify_rules::overdue_key("t1"), "todo:t1:overdue");
}

#[test]
fn 免打扰支持跨零点() {
    let mut config = ReminderConfig::default();
    config.dnd_from = Some("22:00".to_string());
    config.dnd_to = Some("08:00".to_string());

    assert!(notify_rules::in_dnd(&config, "23:30"), "跨零点区间内");
    assert!(notify_rules::in_dnd(&config, "01:00"), "跨零点区间内");
    // 口径：含起点、不含终点（22:00 算进，08:00 已出）
    assert!(notify_rules::in_dnd(&config, "22:00"), "起点算在区间内");
    assert!(!notify_rules::in_dnd(&config, "08:00"), "终点不算在区间内");
    assert!(!notify_rules::in_dnd(&config, "12:00"), "白天不在区间");
    assert!(!notify_rules::in_dnd(&config, "21:59"), "区间外");

    // 未设置免打扰：永远不在区间
    let plain = ReminderConfig::default();
    assert!(!notify_rules::in_dnd(&plain, "23:59"));
}

#[test]
fn 高时效开关联动() {
    assert!(todo_rules::is_high_urgency(Urgency::High, true));
    assert!(!todo_rules::is_high_urgency(Urgency::High, false), "用户关了卡片就不升级");
    assert!(!todo_rules::is_high_urgency(Urgency::Normal, true));
}
