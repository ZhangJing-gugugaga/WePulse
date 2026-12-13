//! 本地预筛：纯表情 / 系统通知 / 暂停群 / 超长折叠 / 已排除规则。
//!
//! 目的：**不把不值得花钱的消息发给模型**。这里不判「是不是任务」，
//! 只过滤明确无意义的输入（判任务归模型）。

use crate::domain::model::{GroupRule, RawMessage};

/// 超长文本按此长度折叠（超过则截断后再送模型）。
pub const LONG_TEXT_LIMIT: usize = 1200;

/// 展示给识别服务的长度受限时同时保留开头和结尾，并标明省略。
pub fn bounded_text(text: &str) -> String {
    let len = text.chars().count();
    if len <= LONG_TEXT_LIMIT { return text.to_string(); }
    let marker = "…[中间已省略]…";
    let n = (LONG_TEXT_LIMIT - marker.chars().count()) / 2;
    let head: String = text.chars().take(n).collect();
    let tail: String = text.chars().skip(len - n).collect();
    format!("{head}{marker}{tail}")
}

/// 预筛结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// 送模型
    Keep,
    /// 送模型，但原文按长度截断
    KeepTruncated(usize),
    /// 丢弃（附原因，用于诊断统计，不含原文）
    Drop(&'static str),
}

/// 主入口。
pub fn judge(message: &RawMessage, rules: &[GroupRule], reject_patterns: &[String]) -> Verdict {
    if crate::domain::merge::is_withdrawn(message.withdraw_at.as_deref()) {
        return Verdict::Drop("withdrawn");
    }
    if message.text.trim().is_empty() {
        return Verdict::Drop("empty");
    }
    if message.is_system {
        return Verdict::Drop("system_notice");
    }
    if is_noise(&message.text) {
        return Verdict::Drop("noise");
    }

    // 暂停 / 未选 / 只收情报的群
    if let Some(rule) = rules.iter().find(|rule| rule.group_id == message.group_id) {
        if rule.paused || !rule.selected {
            return Verdict::Drop("group_paused");
        }
        if rule.policy == "paused" {
            return Verdict::Drop("group_policy_paused");
        }
        if rule.policy == "intelOnly" {
            return Verdict::Drop("intel_only");
        }
    }

    for pattern in reject_patterns {
        let trimmed = pattern.trim();
        if !trimmed.is_empty() && message.text.contains(trimmed) {
            return Verdict::Drop("reject_rule");
        }
    }

    let length = message.text.chars().count();
    if length > LONG_TEXT_LIMIT {
        return Verdict::KeepTruncated(LONG_TEXT_LIMIT);
    }
    Verdict::Keep
}

/// 纯表情 / 纯标点 / 单字应付。
pub fn is_noise(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    // 「收到」「好的」「嗯」这类不产生待办
    if matches!(
        trimmed,
        "收到" | "好的" | "好" | "嗯" | "嗯嗯" | "ok" | "OK" | "行" | "在" | "谢谢" | "哈"
    ) {
        return true;
    }
    // 微信占位消息：[图片] / [表情] / [语音] 之类
    if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.chars().count() <= 10 {
        return true;
    }
    // 没有任何中日韩文字或字母数字 → 纯表情/标点
    !trimmed
        .chars()
        .any(|c| c.is_alphanumeric() || is_cjk(c))
}

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::SourceKind;

    fn message(text: &str) -> RawMessage {
        RawMessage {
            server_id: Some("1".to_string()),
            group_id: "g1".to_string(),
            group_name: "群".to_string(),
            sent_at: "2026-12-12T10:00:00+08:00".to_string(),
            sent_at_utc: "2026-12-12T02:00:00Z".to_string(),
            sender_id: None,
            sender_name: Some("张三".to_string()),
            type_code: 1,
            type_full: None,
            is_system: false,
            is_pat: false,
            text: text.to_string(),
            text_decoded: true,
            quote_key: None,
            withdraw_at: None,
            dedupe_key: "s:1".to_string(),
            source: SourceKind::Builtin,
            local_key: None,
        }
    }

    fn rules(selected: bool, paused: bool, policy: &str) -> Vec<GroupRule> {
        vec![GroupRule {
            group_id: "g1".to_string(),
            selected,
            paused,
            policy: policy.to_string(),
            my_aliases: vec![],
        }]
    }

    #[test]
    fn 任务消息保留() {
        assert_eq!(judge(&message("小寇，明天上午十点前把周报发群里"), &rules(true, false, "all"), &[]), Verdict::Keep);
    }

    #[test]
    fn 噪音与系统消息丢弃() {
        assert_eq!(judge(&message("[图片]"), &[], &[]), Verdict::Drop("noise"));
        assert_eq!(judge(&message("😀😀"), &[], &[]), Verdict::Drop("noise"));
        let mut system = message("XX 撤回了一条消息");
        system.is_system = true;
        assert_eq!(judge(&system, &[], &[]), Verdict::Drop("system_notice"));
    }

    #[test]
    fn 暂停群与忽略规则丢弃() {
        assert_eq!(
            judge(&message("明天交周报"), &rules(true, true, "all"), &[]),
            Verdict::Drop("group_paused")
        );
        assert_eq!(
            judge(&message("明天交周报"), &rules(true, false, "all"), &["拼单".to_string()]),
            Verdict::Keep
        );
        assert_eq!(
            judge(&message("明天拼单交周报"), &rules(true, false, "all"), &["拼单".to_string()]),
            Verdict::Drop("reject_rule")
        );
    }

    #[test]
    fn 超长文本截断保留() {
        let long = "啊".repeat(LONG_TEXT_LIMIT + 10);
        assert_eq!(
            judge(&message(&long), &[], &[]),
            Verdict::KeepTruncated(LONG_TEXT_LIMIT)
        );
    }
}
