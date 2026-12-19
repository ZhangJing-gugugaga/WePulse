//! 待办状态机、分组与排序（设计文档 3.3）。

use crate::domain::model::{Bucket, Origin, OwnerKind, TodoStatus, Urgency};
use crate::util::parse_iso_utc;

/// 排序键：越小越前。
pub mod sort {
    /// 已过期
    pub const OVERDUE: f64 = 0.0;
    /// 有钟点的今天
    pub const TODAY_CLOCK: f64 = 1.0;
    /// 有日期
    pub const HAS_DATE: f64 = 2.0;
    /// 时间未知
    pub const NO_DATE: f64 = 3.0;
    /// 较早
    pub const EARLIER: f64 = 4.0;
}

/// 计算 `sort_key`（同组内再按 `due_at_utc` 升序、`created_at` 升序，由 SQL 负责）。
pub fn sort_key(
    due_utc: Option<&str>,
    has_clock: bool,
    now_utc: &str,
    base_local_date: Option<chrono::NaiveDate>,
) -> f64 {
    let Some(due) = due_utc else {
        return sort::NO_DATE;
    };
    let (Some(due_at), Some(now)) = (parse_iso_utc(due), parse_iso_utc(now_utc)) else {
        return sort::NO_DATE;
    };
    let due_local_date = base_local_date.or_else(|| Some(due_at.with_timezone(&chrono::Local).date_naive()));
    let today = now.with_timezone(&chrono::Local).date_naive();
    if (has_clock && due_at < now) || (!has_clock && due_local_date.is_some_and(|date|date < today)) {
        return sort::OVERDUE;
    }
    if has_clock && due_local_date == Some(today) {
        return sort::TODAY_CLOCK;
    }
    sort::HAS_DATE
}

/// 由状态与截止时间派生分组（**不要冗余改 bucket**）。
pub fn derive_bucket(
    origin: Origin,
    status: TodoStatus,
    owner_kind: OwnerKind,
    due_utc: Option<&str>,
    last_action_at: &str,
    now_utc: &str,
    earlier_after_days: i64,
) -> Bucket {
    if matches!(status, TodoStatus::Archived) {
        return Bucket::Archived;
    }
    if matches!(status, TodoStatus::Done | TodoStatus::Closed | TodoStatus::Rejected) {
        return Bucket::Archived;
    }
    if status == TodoStatus::ConfirmPending || owner_kind == OwnerKind::Unknown {
        return Bucket::Confirm;
    }
    if origin == Origin::FollowUp {
        return Bucket::FollowUp;
    }
    // 无截止时间且超过 N 天没动作 → 较早
    if due_utc.is_none() {
        if let (Some(last), Some(now)) = (parse_iso_utc(last_action_at), parse_iso_utc(now_utc)) {
            if (now - last).num_days() >= earlier_after_days {
                return Bucket::Earlier;
            }
        }
    }
    Bucket::Mine
}

/// 是否已过期。
pub fn is_overdue(due_utc: Option<&str>, status: TodoStatus, now_utc: &str) -> bool {
    if !status.is_active() {
        return false;
    }
    let (Some(due), Some(now)) = (
        due_utc.and_then(parse_iso_utc),
        parse_iso_utc(now_utc),
    ) else {
        return false;
    };
    due < now
}

/// 只有日期时，整天都是有效期。次日本地零点只用于计算过期时长。
pub fn display_overdue_minutes(due: Option<&str>, has_clock: bool, status: TodoStatus, now: &str) -> Option<i64> {
    if has_clock { return overdue_minutes(due,status,now); }
    if !status.is_active() { return None; }
    let day = crate::util::local_date_of(due?)?;
    let tomorrow = day.succ_opt()?;
    let now = parse_iso_utc(now)?;
    if now.with_timezone(&chrono::Local).date_naive() < tomorrow { return None; }
    let boundary = parse_iso_utc(&crate::util::compose_local(tomorrow,None)?)?;
    Some((now - boundary).num_minutes().max(0))
}

/// 过期分钟数（供 `TodoItem.overdueMinutes`）。
pub fn overdue_minutes(due_utc: Option<&str>, status: TodoStatus, now_utc: &str) -> Option<i64> {
    if !is_overdue(due_utc, status, now_utc) {
        return None;
    }
    let due = due_utc.and_then(parse_iso_utc)?;
    let now = parse_iso_utc(now_utc)?;
    Some((now - due).num_minutes().max(0))
}

/// 提醒时间：截止前 `lead_minutes`；无钟点时不给系统 Toast（避免虚假精确）。
pub fn remind_at(due_utc: Option<&str>, has_clock: bool, lead_minutes: i64) -> Option<String> {
    if !has_clock {
        return None;
    }
    let due = due_utc.and_then(parse_iso_utc)?;
    let remind = due - chrono::Duration::minutes(lead_minutes.max(0));
    Some(remind.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

/// 完成后的 30 天保留：超期应归档。
pub fn should_archive_done(done_at: Option<&str>, now_utc: &str, keep_days: i64) -> bool {
    let (Some(done), Some(now)) = (
        done_at.and_then(parse_iso_utc),
        parse_iso_utc(now_utc),
    ) else {
        return false;
    };
    (now - done).num_days() >= keep_days
}

/// 高时效：模型判定 high 且设置开启。
pub fn is_high_urgency(urgency: Urgency, card_enabled: bool) -> bool {
    urgency == Urgency::High && card_enabled
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-12-11T10:00:00Z";

    #[test]
    fn 过期排最前且计算分钟数() {
        let due = "2026-12-11T09:00:00Z";
        assert_eq!(sort_key(Some(due), true, NOW, None), sort::OVERDUE);
        assert!(is_overdue(Some(due), TodoStatus::Open, NOW));
        assert_eq!(overdue_minutes(Some(due), TodoStatus::Open, NOW), Some(60));
        assert_eq!(overdue_minutes(Some(due), TodoStatus::Done, NOW), None);
    }

    #[test]
    fn 无钟点的当天事项在跨日后才过期() {
        let day = chrono::NaiveDate::from_ymd_opt(2026,12,14).unwrap();
        let due = crate::util::compose_local(day,None).unwrap();
        let now = crate::util::compose_local(day,chrono::NaiveTime::from_hms_opt(22,10,0)).unwrap();
        let later = crate::util::compose_local(day.succ_opt().unwrap(),chrono::NaiveTime::from_hms_opt(0,20,0)).unwrap();
        assert_eq!(sort_key(Some(&due),false,&now,None),sort::HAS_DATE);
        assert_eq!(display_overdue_minutes(Some(&due),false,TodoStatus::Open,&now),None);
        assert_eq!(display_overdue_minutes(Some(&due),false,TodoStatus::Open,&later),Some(20));
        assert!(display_overdue_minutes(Some(&due),true,TodoStatus::Open,&now).is_some());
    }

    #[test]
    fn 排序键分级() {
        let today_clock = "2026-12-11T11:00:00Z"; // 本地 19:00 同一天
        assert_eq!(sort_key(Some(today_clock), true, NOW, None), sort::TODAY_CLOCK);
        let later = "2026-12-15T02:00:00Z";
        assert_eq!(sort_key(Some(later), false, NOW, None), sort::HAS_DATE);
        assert_eq!(sort_key(None, false, NOW, None), sort::NO_DATE);
    }

    #[test]
    fn 分组派生() {
        let now = NOW;
        assert_eq!(
            derive_bucket(Origin::Assigned, TodoStatus::Open, OwnerKind::Me, Some("2026-12-12T02:00:00Z"), NOW, now, 7),
            Bucket::Mine
        );
        assert_eq!(
            derive_bucket(Origin::FollowUp, TodoStatus::Open, OwnerKind::Other, Some("2026-12-12T02:00:00Z"), NOW, now, 7),
            Bucket::FollowUp
        );
        assert_eq!(
            derive_bucket(Origin::Assigned, TodoStatus::ConfirmPending, OwnerKind::Unknown, None, NOW, now, 7),
            Bucket::Confirm
        );
        assert_eq!(
            derive_bucket(Origin::Assigned, TodoStatus::Open, OwnerKind::Me, None, "2026-12-01T00:00:00Z", now, 7),
            Bucket::Earlier
        );
        assert_eq!(
            derive_bucket(Origin::Assigned, TodoStatus::Done, OwnerKind::Me, None, NOW, now, 7),
            Bucket::Archived
        );
    }

    #[test]
    fn 无钟点不提醒() {
        assert!(remind_at(Some("2026-12-12T02:00:00Z"), false, 30).is_none());
        assert_eq!(
            remind_at(Some("2026-12-12T02:00:00Z"), true, 30).as_deref(),
            Some("2026-12-12T01:30:00Z")
        );
    }
}
