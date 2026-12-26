//! 从本机原话筛选需要人工核对的问句，不创建待办或改变任务状态。
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplyDirection {
    Mine,
    FollowUp,
}

pub fn recipient(text: &str) -> Option<&str> {
    text.match_indices('@').find_map(|(at, _)| {
        if text[..at].ends_with(|c: char| c.is_alphanumeric() || c == '_') {
            return None;
        }
        text[at + 1..]
            .split(|c: char| c.is_whitespace() || "，,：:？?。！!@".contains(c))
            .next()
            .filter(|name| !name.is_empty())
    })
}

pub fn infer(text: &str, self_sent: bool, private: bool, aliases: &[String]) -> Option<ReplyDirection> {
    let text = text.trim();
    if text.is_empty()
        || text.starts_with("http")
        || text.contains("@所有人")
        || text.contains("@全体成员")
        || ["不用回", "无需回复", "不必回复", "不用确认"]
            .iter()
            .any(|s| text.contains(s))
    {
        return None;
    }
    let asks = text.ends_with(['?', '？', '吗', '么'])
        || [
            "请回复",
            "请确认",
            "请问",
            "能否",
            "是否",
            "什么时候",
            "方便回复",
            "给个答复",
            "回我一下",
            "确认一下",
        ]
        .iter()
        .any(|s| text.contains(s));
    if !asks {
        return None;
    }
    if !private {
        if self_sent {
            let name = recipient(text)?;
            if aliases.iter().any(|a| a.trim() == name) {
                return None;
            }
        } else {
            super::attribution::mention_start(text, aliases)?;
        }
    }
    Some(if self_sent {
        ReplyDirection::FollowUp
    } else {
        ReplyDirection::Mine
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direction_requires_a_request_and_a_specific_recipient() {
        let aliases = ["小明".to_string()];
        let group = |s, me| infer(s, me, false, &aliases);
        assert_eq!(group("@小明 排期确定了吗？", false), Some(ReplyDirection::Mine));
        assert_eq!(group("@同事 请确认排期", true), Some(ReplyDirection::FollowUp));
        assert_eq!(group("发到 test@example.com 可以吗？", true), None);
        assert_eq!(group("test@小明 请确认", false), None);
        assert_eq!(group("@小明 确认了吗？", true), None);
        assert_eq!(recipient("请 @同事，确认一下"), Some("同事"));
        assert_eq!(group("@小明 我们不用回复吗？", true), None);
        assert_eq!(
            infer("能否明早给答复", false, true, &[]),
            Some(ReplyDirection::Mine)
        );
        for s in [
            "@小明同学 请确认",
            "@所有人 有没有问题？",
            "大家看过了吗？",
            "@小明 收到",
            "@小明 不用回复了",
        ] {
            assert_eq!(group(s, false), None);
        }
    }
}
