//! 归属判定：这句话是给我的、我承诺的、要我跟进的，还是判断不了。
//!
//! 输入只有原文、发送人、本人昵称集合；输出 `Attribution`。
//! 规则保守：证据不足一律 `Confirm`（进待确认），不猜。

use crate::domain::model::Attribution;

/// 判定所需的最小输入。
#[derive(Debug, Clone)]
pub struct AttributionInput<'a> {
    pub text: &'a str,
    pub sender_name: Option<&'a str>,
    pub my_aliases: &'a [String],
    pub is_pat: bool,
}

/// 「我承诺」的动词短语（第一人称）。
const PROMISE_MARKERS: [&str; 8] = [
    "我来", "我看下", "我看一下", "我处理", "我跟", "我确认", "我来处理", "我搞定",
];

/// 「指派给我」的祈使/呼叫标记。
const ASSIGN_MARKERS: [&str; 10] = [
    "你", "麻烦", "请", "帮忙", "记得", "安排", "负责", "尽快", "一下", "辛苦",
];

/// 「需跟进」的第三方指向。
const FOLLOW_MARKERS: [&str; 6] = ["他", "她", "对方", "客户", "供应商", "那边"];

/// 判定归属。
pub fn decide(input: &AttributionInput<'_>) -> Attribution {
    let text = input.text.trim();
    if text.is_empty() {
        return Attribution::Confirm;
    }

    let mentions_me = mentions_alias(text, input.my_aliases) || input.is_pat;
    let first_person = text.starts_with('我') || text.contains("我来") || text.contains("我看");

    if first_person && hits(text, &PROMISE_MARKERS) {
        return Attribution::MyPromise;
    }

    if mentions_me {
        return Attribution::Assigned;
    }

    // 明确指向第三方 → 需跟进（我要盯着）
    if hits(text, &FOLLOW_MARKERS) {
        return Attribution::FollowUp;
    }

    // 有祈使标记但没点名：可能是对群里所有人说的，交给人确认
    if hits(text, &ASSIGN_MARKERS) {
        return Attribution::Confirm;
    }

    Attribution::Confirm
}

fn hits(text: &str, markers: &[&str]) -> bool {
    markers.iter().any(|marker| text.contains(marker))
}

/// 消息表记录稳定账号 ID，登录目录有时多出四位后缀。
pub fn is_account_sender(account: &str, id: &str) -> bool {
    !id.trim().is_empty()
        && (id == account || account.rsplit_once('_').is_some_and(|(base, suffix)| {
            base == id && suffix.len() == 4 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
        }))
}

/// 返回第一个完整点名的字节偏移。昵称前缀、邮箱和空昵称均不算点名。
pub fn mention_start(text: &str, aliases: &[String]) -> Option<usize> {
    aliases.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).filter_map(|alias| {
        let tag = format!("@{alias}");
        let found = text.match_indices(&tag).find(|(start, hit)| {
            text[..*start].chars().next_back().map_or(true, |c| !c.is_alphanumeric() && c != '_')
                && text[start + hit.len()..].chars().next().map_or(true, |c| !c.is_alphanumeric() && c != '_')
        });
        found.map(|(start, _)| start)
    }).min()
}

/// 原文是否点名了本人昵称之一。
pub fn mentions_alias(text: &str, aliases: &[String]) -> bool {
    aliases
        .iter()
        .filter(|alias| !alias.trim().is_empty())
        .any(|alias| text.contains(alias.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input<'a>(text: &'a str, aliases: &'a [String], is_pat: bool) -> AttributionInput<'a> {
        AttributionInput {
            text,
            sender_name: Some("张三"),
            my_aliases: aliases,
            is_pat,
        }
    }

    #[test]
    fn 点名我即指派给我() {
        let aliases = vec!["小寇".to_string()];
        assert_eq!(decide(&input("小寇，明天上午十点前把周报发群里", &aliases, false)), Attribution::Assigned);
    }

    #[test]
    fn 被拍一拍视为指派() {
        let aliases = vec!["小寇".to_string()];
        assert_eq!(decide(&input("明天上午十点交周报", &aliases, true)), Attribution::Assigned);
    }

    #[test]
    fn 我主动承诺() {
        let aliases = vec![] as Vec<String>;
        assert_eq!(decide(&input("我来处理这个报错", &aliases, false)), Attribution::MyPromise);
    }

    #[test]
    fn 指向他人为需跟进() {
        let aliases = vec![] as Vec<String>;
        assert_eq!(decide(&input("客户那边明天要看方案", &aliases, false)), Attribution::FollowUp);
    }

    #[test]
    fn 证据不足进待确认() {
        let aliases = vec![] as Vec<String>;
        assert_eq!(decide(&input("麻烦安排一下这个事", &aliases, false)), Attribution::Confirm);
        assert_eq!(decide(&input("这周的排期要调整", &aliases, false)), Attribution::Confirm);
    }
}
