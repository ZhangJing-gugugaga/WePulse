//! 合并算法集成测试（设计文档 3.2 / S01-A3-A4-S10-S11）。
//!
//! 两套去重必须分清：
//! - 消息级 `dedupe_key`：`s:<server_id>` 或 `l:<source>:<group>:<local_key>`；
//! - 待办级 `dedupe_hash`：sha256(group + ownerKind + 归一标题)。
//!
//! 这里只测纯函数（`MergeLookup` 由测试喂入），所以结论是确定性的。

use wepulse_lib::domain::merge::{
    decide, dedupe_hash, is_withdrawn, split_hash, text_hash, MergeDecision, MergeInput, MergeLookup,
};
use wepulse_lib::domain::model::{OwnerKind, RawMessage, SourceRole, SourceKind};

fn input<'a>(
    group_id: &'a str,
    title: &'a str,
    hint: &'a str,
    model_target: Option<&'a str>,
) -> MergeInput<'a> {
    MergeInput {
        group_id,
        owner_kind: OwnerKind::Me,
        title,
        model_target,
        merge_hint: hint,
    }
}

fn empty() -> MergeLookup {
    MergeLookup::default()
}

#[test]
fn 去重哈希稳定且对空白标点不敏感() {
    let a = dedupe_hash(Some("g1"), OwnerKind::Me, "交周报");
    let b = dedupe_hash(Some("g1"), OwnerKind::Me, "  交周报。 ");
    assert_eq!(a, b, "归一标题后应同哈希");
    assert_eq!(a.len(), 64, "sha256 十六进制应为 64 字符");

    assert_ne!(
        a,
        dedupe_hash(Some("g2"), OwnerKind::Me, "交周报"),
        "跨群不同哈希"
    );
    assert_ne!(
        a,
        dedupe_hash(Some("g1"), OwnerKind::Other, "交周报"),
        "归属不同不同哈希"
    );
    assert_ne!(
        dedupe_hash(Some("g1"), OwnerKind::Me, "交周报"),
        dedupe_hash(Some("g1"), OwnerKind::Me, "交月报"),
        "不同事不同哈希"
    );
}

#[test]
fn 拆分条必须换哈希() {
    let normal = dedupe_hash(Some("g1"), OwnerKind::Me, "准备材料");
    let split = split_hash(Some("g1"), OwnerKind::Me, "准备材料", "准备材料（给客户那份）");
    assert_ne!(normal, split, "split 意图必须生成独立哈希，避免被合并回去");
    assert_eq!(
        split,
        split_hash(Some("g1"), OwnerKind::Me, "准备材料", "准备材料（给客户那份）"),
        "同一拆分输入必须稳定"
    );
}

#[test]
fn 模型目标有效时优先合并并改期() {
    let lookup = MergeLookup {
        model_target_valid: Some("todo-a".to_string()),
        same_hash: Some("todo-b".to_string()),
        cross_group: None,
    };
    let decision = decide(&input("g1", "交周报", "reschedule", Some("todo-a")), &lookup);
    match decision {
        MergeDecision::MergeInto {
            target,
            role,
            reschedule,
        } => {
            assert_eq!(target, "todo-a", "模型目标优先于同哈希");
            assert_eq!(role, SourceRole::Reschedule);
            assert!(reschedule, "reschedule 意图必须带改期标记");
        }
        other => panic!("应为合并：{other:?}"),
    }
}

#[test]
fn 模型目标不可信时退回同哈希() {
    let lookup = MergeLookup {
        model_target_valid: None, // 目标不存在/不同群
        same_hash: Some("todo-b".to_string()),
        cross_group: None,
    };
    let decision = decide(&input("g1", "交周报", "new", Some("todo-missing")), &lookup);
    match decision {
        MergeDecision::MergeInto { target, role, reschedule } => {
            assert_eq!(target, "todo-b");
            assert_eq!(role, SourceRole::Primary);
            assert!(!reschedule, "普通重复不应改期");
        }
        other => panic!("应退回同哈希合并：{other:?}"),
    }
}

#[test]
fn 跨群同文本同发送人可合并() {
    let lookup = MergeLookup {
        model_target_valid: None,
        same_hash: None,
        cross_group: Some("todo-c".to_string()),
    };
    match decide(&input("g2", "把口径确认一下", "new", None), &lookup) {
        MergeDecision::MergeInto { target, .. } => assert_eq!(target, "todo-c"),
        other => panic!("应跨群合并：{other:?}"),
    }
}

#[test]
fn 无候选时新建() {
    match decide(&input("g1", "交周报", "new", None), &empty()) {
        MergeDecision::Create => {}
        other => panic!("应新建：{other:?}"),
    }
}

#[test]
fn 原文哈希与消息去重键口径() {
    assert_eq!(text_hash("明天十点前发周报"), text_hash(" 明天十点前发周报。"));
    assert_ne!(text_hash("明天十点前发周报"), text_hash("后天十点前发周报"));

    // 有 server_id 用 s: 口径；没有则用本地键（含来源与群，避免不同来源互相覆盖）
    let server = RawMessage::build_dedupe_key(
        Some("12345"),
        SourceKind::Builtin,
        "g1",
        Some("Msg_x#1"),
    );
    assert_eq!(server, "s:12345");

    let local = RawMessage::build_dedupe_key(None, SourceKind::Import, "g-import", Some("Msg_y#2"));
    assert_eq!(local, "l:import:g-import:Msg_y#2");

    // server_id 为 "0" 视为无效
    let zero = RawMessage::build_dedupe_key(Some("0"), SourceKind::Playback, "g3", Some("k#9"));
    assert_eq!(zero, "l:playback:g3:k#9");
}

#[test]
fn 撤回判定() {
    assert!(!is_withdrawn(None));
    assert!(is_withdrawn(Some("2026-12-12T02:00:00Z")));
}

#[test]
fn 转出角色常量正确() {
    assert_eq!(
        wepulse_lib::domain::merge::transfer_role(),
        SourceRole::Transfer
    );
}
