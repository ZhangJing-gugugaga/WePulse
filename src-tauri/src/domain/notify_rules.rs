//! 提醒规则：节奏、免打扰、去重键（设计文档 3.6）。

use crate::util::parse_hhmm;

/// 提醒设置（来自 `setting` 表）。
#[derive(Debug, Clone)]
pub struct ReminderConfig {
    pub enabled: bool,
    pub lead_minutes: i64,
    pub high_urgency_card: bool,
    pub dnd_from: Option<String>,
    pub dnd_to: Option<String>,
    pub work_start: String,
    pub off_work: String,
}

impl Default for ReminderConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            lead_minutes: 30,
            high_urgency_card: true,
            dnd_from: None,
            dnd_to: None,
            work_start: "09:00".to_string(),
            off_work: "18:00".to_string(),
        }
    }
}

/// 提醒渠道。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    /// 系统 Toast
    System,
    /// 岛内临时通知卡
    IslandCard,
}

/// 一次提醒计划。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyPlan {
    pub channel: Channel,
    pub dedupe_key: String,
}

/// 系统 Toast 的触发窗口（截止前 lead_minutes 起 5 分钟内）。
pub const TOAST_WINDOW_MINUTES: i64 = 5;

/// 判定某待办此刻是否应提醒。
///
/// `minutes_to_due`：距离截止的分钟数（负数表示已过期）。
pub fn plan(
    todo_id: &str,
    minutes_to_due: Option<i64>,
    urgency: &str,
    config: &ReminderConfig,
    paused: bool,
    island_visible: bool,
) -> Option<NotifyPlan> {
    if paused || !config.enabled || minutes_to_due.is_some_and(|minutes| minutes < 0) {
        return None;
    }

    // 高时效：岛内卡片优先；岛不可见时走系统 Toast
    if urgency == "high" && config.high_urgency_card {
        return Some(NotifyPlan {
            channel: if island_visible { Channel::IslandCard } else { Channel::System },
            dedupe_key: format!("todo:{todo_id}:urgent"),
        });
    }

    let minutes = minutes_to_due?;
    if minutes <= config.lead_minutes && minutes > config.lead_minutes - TOAST_WINDOW_MINUTES {
        return Some(NotifyPlan {
            channel: Channel::System,
            dedupe_key: format!("todo:{todo_id}:due"),
        });
    }
    None
}

/// 过期置顶去重键（避免重复提醒）。
pub fn overdue_key(todo_id: &str) -> String {
    format!("todo:{todo_id}:overdue")
}

/// 是否处于免打扰时段（支持跨零点）。
pub fn in_dnd(config: &ReminderConfig, now_local_hhmm: &str) -> bool {
    let (Some(from), Some(to)) = (
        config.dnd_from.as_deref().and_then(parse_hhmm),
        config.dnd_to.as_deref().and_then(parse_hhmm),
    ) else {
        return false;
    };
    let Some(now) = parse_hhmm(now_local_hhmm) else {
        return false;
    };
    if from == to {
        return false;
    }
    if from < to {
        now >= from && now < to
    } else {
        // 跨零点，例如 22:00 → 08:00
        now >= from || now < to
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> ReminderConfig {
        ReminderConfig::default()
    }

    #[test]
    fn 截止前三十分钟提醒一次() {
        let planned = plan("t1", Some(30), "normal", &config(), false, true).expect("应提醒");
        assert_eq!(planned.channel, Channel::System);
        assert_eq!(planned.dedupe_key, "todo:t1:due");
        // 窗口外不重复
        assert!(plan("t1", Some(10), "normal", &config(), false, true).is_none());
    }

    #[test]
    fn 过期不重复弹窗() {
        assert!(plan("t1", Some(-5), "normal", &config(), false, true).is_none());
        assert!(plan("t1", Some(-5), "high", &config(), false, true).is_none());
        assert_eq!(overdue_key("t1"), "todo:t1:overdue");
    }

    #[test]
    fn 高时效走岛内卡片岛不可见回退系统() {
        assert_eq!(
            plan("t1", None, "high", &config(), false, true).map(|plan| plan.channel),
            Some(Channel::IslandCard)
        );
        assert_eq!(
            plan("t1", None, "high", &config(), false, false).map(|plan| plan.channel),
            Some(Channel::System)
        );
    }

    #[test]
    fn 暂停与关闭时不提醒() {
        assert!(plan("t1", Some(30), "high", &config(), true, true).is_none());
        let mut disabled = config();
        disabled.enabled = false;
        assert!(plan("t1", Some(30), "normal", &disabled, false, true).is_none());
    }

    #[test]
    fn 免打扰跨零点() {
        let mut config = config();
        config.dnd_from = Some("22:00".to_string());
        config.dnd_to = Some("08:00".to_string());
        assert!(in_dnd(&config, "23:30"));
        assert!(in_dnd(&config, "07:59"));
        assert!(!in_dnd(&config, "08:00"));
        assert!(!in_dnd(&config, "12:00"));
    }
}
