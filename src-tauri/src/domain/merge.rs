//! 合并/拆条/改期/转派/撤回的确定性算法（设计文档 3.2）。
//!
//! 所有函数都是**纯函数**：外部查库结果作为 `MergeLookup` 传入，
//! 这样同一输入永远同一输出，可以被表驱动单测覆盖。

use sha2::{Digest, Sha256};

use crate::domain::model::{OwnerKind, SourceRole};
use crate::util::normalize_title;

/// 去重哈希：群 + 归属对象 + 归一标题。
///
/// 注意：这是**待办级**去重（同一件事只有一条待办），
/// 与消息级 `dedupe_key`（`s:<server_id>` / `l:...`）是两套东西，不要混用。
pub fn dedupe_hash(group_id: Option<&str>, owner_kind: OwnerKind, title: &str) -> String {
    let normalized = normalize_title(title);
    let key = format!(
        "{}|{}|{}",
        group_id.unwrap_or(""),
        owner_kind.as_str(),
        normalized
    );
    hex_sha256(&key)
}

/// 原文归一键（跨群同文本合并用）。
pub fn text_hash(text: &str) -> String {
    hex_sha256(&normalize_title(text))
}

fn hex_sha256(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 合并判断的输入。
#[derive(Debug, Clone)]
pub struct MergeInput<'a> {
    pub group_id: &'a str,
    pub owner_kind: OwnerKind,
    pub title: &'a str,
    /// 模型给出的合并目标（未经校验）
    pub model_target: Option<&'a str>,
    /// 模型给出的合并意图（`new|reschedule|duplicate|complete|transfer_out|split`）
    pub merge_hint: &'a str,
}

/// 外部查库结果。
#[derive(Debug, Clone, Default)]
pub struct MergeLookup {
    /// 模型目标是否真的存在且同群同人
    pub model_target_valid: Option<String>,
    /// 同 `dedupe_hash` 的活跃待办
    pub same_hash: Option<String>,
    /// 跨群同文本、同发送人、时间差 ≤ 30 分钟
    pub cross_group: Option<String>,
}

/// 合并决策。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeDecision {
    /// 新建待办
    Create,
    /// 合并进已有待办：追加来源，可能需要改期
    MergeInto {
        target: String,
        role: SourceRole,
        reschedule: bool,
    },
}

/// 按优先级判断：模型目标 > 同 hash > 跨群同文本 > 新建。
pub fn decide(input: &MergeInput<'_>, lookup: &MergeLookup) -> MergeDecision {
    let wants_reschedule = input.merge_hint == "reschedule";

    if let Some(target) = lookup.model_target_valid.clone() {
        return MergeDecision::MergeInto {
            target,
            role: if wants_reschedule {
                SourceRole::Reschedule
            } else {
                SourceRole::Primary
            },
            reschedule: wants_reschedule,
        };
    }

    if let Some(target) = lookup.same_hash.clone() {
        return MergeDecision::MergeInto {
            target,
            role: if wants_reschedule {
                SourceRole::Reschedule
            } else {
                SourceRole::Primary
            },
            reschedule: wants_reschedule,
        };
    }

    if let Some(target) = lookup.cross_group.clone() {
        return MergeDecision::MergeInto {
            target,
            role: if wants_reschedule {
                SourceRole::Reschedule
            } else {
                SourceRole::Primary
            },
            reschedule: wants_reschedule,
        };
    }

    MergeDecision::Create
}

/// 一条消息拆成多条待办：返回 `(title, 是否独立去重)`。
///
/// 拆条时每条都应有自己的去重哈希（同一标题不同动作不算同一件事）；
/// 因此 `dedupe_hash` 要带上 `action`。
pub fn split_hash(group_id: Option<&str>, owner_kind: OwnerKind, title: &str, action: &str) -> String {
    dedupe_hash(group_id, owner_kind, &format!("{title}#{}", normalize_title(action)))
}

/// 撤回/证据降级判定：`withdraw_at` 非空即证据不再可信。
pub fn is_withdrawn(withdraw_at: Option<&str>) -> bool {
    withdraw_at.map(str::trim).is_some_and(|value| !value.is_empty())
}

/// 转派动作应写入的来源角色。
pub fn transfer_role() -> SourceRole {
    SourceRole::Transfer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 去重哈希对空白与标点不敏感() {
        let left = dedupe_hash(Some("g1"), OwnerKind::Me, "交周报");
        let right = dedupe_hash(Some("g1"), OwnerKind::Me, "  交周报。 ");
        assert_eq!(left, right);
        let other = dedupe_hash(Some("g2"), OwnerKind::Me, "交周报");
        assert_ne!(left, other);
    }

    #[test]
    fn 模型目标优先于同hash() {
        let input = MergeInput {
            group_id: "g1",
            owner_kind: OwnerKind::Me,
            title: "交周报",
            model_target: Some("todo-1"),
            merge_hint: "reschedule",
        };
        let lookup = MergeLookup {
            model_target_valid: Some("todo-1".to_string()),
            same_hash: Some("todo-2".to_string()),
            cross_group: Some("todo-3".to_string()),
        };
        match decide(&input, &lookup) {
            MergeDecision::MergeInto { target, role, reschedule } => {
                assert_eq!(target, "todo-1");
                assert_eq!(role, SourceRole::Reschedule);
                assert!(reschedule);
            }
            other => panic!("应合并进模型目标，实际 {other:?}"),
        }
    }

    #[test]
    fn 模型目标不可信时退回同hash() {
        let input = MergeInput {
            group_id: "g1",
            owner_kind: OwnerKind::Me,
            title: "交周报",
            model_target: Some("bogus"),
            merge_hint: "duplicate",
        };
        let lookup = MergeLookup {
            model_target_valid: None,
            same_hash: Some("todo-2".to_string()),
            cross_group: None,
        };
        assert_eq!(
            decide(&input, &lookup),
            MergeDecision::MergeInto {
                target: "todo-2".to_string(),
                role: SourceRole::Primary,
                reschedule: false
            }
        );
    }

    #[test]
    fn 无候选则新建() {
        let input = MergeInput {
            group_id: "g1",
            owner_kind: OwnerKind::Me,
            title: "交周报",
            model_target: None,
            merge_hint: "new",
        };
        assert_eq!(decide(&input, &MergeLookup::default()), MergeDecision::Create);
    }

    #[test]
    fn 撤回判定() {
        assert!(is_withdrawn(Some("2026-12-12T02:00:00Z")));
        assert!(!is_withdrawn(Some("")));
        assert!(!is_withdrawn(None));
    }
}
