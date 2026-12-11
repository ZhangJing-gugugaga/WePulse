//! A4「归属与纠偏」中的**规则跨读取生效**断言（此前无自动化覆盖，本文件补齐）。
//!
//! 验收语义（产品规范 A4 / S04、S09）：
//! 1. 用户点过「不是我的任务」之后，**再次读取同一条消息不得重新生成待办**；
//! 2. 用户点过「忽略此类」之后，同群命中该模式的原文在再次读取时应被本地预筛丢弃；
//! 3. 撤销规则后，规则不再生效（可复现）。
//!
//! 夹具全部为合成消息，不含任何真实聊天内容与密钥。

use wepulse_lib::domain::model::{GroupRule, ModelItem, ModelOutput, RawMessage, SourceKind};
use wepulse_lib::pipeline::analyze::{self, AnalyzeSettings};
use wepulse_lib::pipeline::MockModel;
use wepulse_lib::store::db::Db;
use wepulse_lib::store::{message_repo, rule_repo, todo_repo};

/// 合成消息。
fn message(text: &str) -> RawMessage {
    RawMessage {
        server_id: Some("1".to_string()),
        group_id: "g1".to_string(),
        group_name: "项目群".to_string(),
        sent_at: "2026-12-11T18:00:00+08:00".to_string(),
        sent_at_utc: "2026-12-11T10:00:00Z".to_string(),
        sender_id: None,
        sender_name: Some("张三".to_string()),
        type_code: 1,
        type_full: None,
        is_system: false,
        is_pat: true,
        text: text.to_string(),
        text_decoded: true,
        quote_key: None,
        withdraw_at: None,
        dedupe_key: "s:1".to_string(),
        source: SourceKind::Builtin,
        local_key: None,
    }
}

fn rule() -> GroupRule {
    GroupRule {
        group_id: "g1".to_string(),
        selected: true,
        paused: false,
        policy: "all".to_string(),
        my_aliases: vec!["小寇".to_string()],
    }
}

/// 模型输出：一条新待办（标题与原文同为「交周报」口径，便于断言同哈希）。
fn model_output(title: &str, primary_key: &str) -> ModelOutput {
    ModelOutput {
        items: vec![ModelItem {
            action: title.to_string(),
            owner_kind: "me".to_string(),
            owner_name: None,
            attribution: "assigned".to_string(),
            due_raw: Some("明天上午十点前".to_string()),
            due_date: None,
            due_time: None,
            due_confidence: Some(0.9),
            urgency: "normal".to_string(),
            must_read: true,
            primary_msg_dedupe_key: primary_key.to_string(),
            evidence_msg_dedupe_keys: vec![],
            merge_target_todo_id: None,
            merge_hint: "new".to_string(),
            confidence: 0.9,
        }],
        completions: vec![],
        notes: None,
    }
}

/// 建库 + 落一条消息。
fn seed(text: &str) -> (Db, RawMessage) {
    let db = Db::in_memory().expect("内存库应可建");
    let msg = message(text);
    message_repo::insert_batch(&db, "acc", std::slice::from_ref(&msg)).expect("落库");
    (db, msg)
}

/// 跑一轮识别（携带当前生效规则，模拟「再次读取」）。
fn analyze_once(db: &Db, msg: &RawMessage, output: ModelOutput) -> analyze::AnalyzeOutcome {
    let reject_rules = rule_repo::active(db).expect("读取生效规则");
    let client = MockModel::new(vec![output]);
    analyze::analyze_group(
        db,
        "acc",
        &client,
        std::slice::from_ref(msg),
        &rule(),
        &reject_rules,
        &AnalyzeSettings::default(),
    )
    .expect("识别不应报错")
}

/// A4：点过「不是我的任务」后，再次读取**不得复现**同一条待办。
#[test]
fn 非我任务规则应使再次读取不复现() {
    let text = "张三，你明天上午十点前把周报发群里";
    let (db, msg) = seed(text);

    // 第一轮读取：正常建一条待办
    let first = analyze_once(&db, &msg, model_output("交周报", "s:1"));
    assert_eq!(first.created, 1, "第一轮应新建 1 条待办");
    let (items, total) = todo_repo::list(&db, None, true, 50, 0).expect("列待办");
    assert_eq!(total, 1);
    let todo = items[0].clone();

    // 用户点「不是我的任务」：落 not_mine_msg 规则（pattern 取标题，与 `todo_set_not_mine` 同口径）
    rule_repo::insert(
        &db,
        "rule-1",
        "acc",
        Some("g1"),
        rule_repo::kind::NOT_MINE_MSG,
        Some(&todo.title),
        "single",
    )
    .expect("落规则");
    todo_repo::set_status(&db, &todo.id, wepulse_lib::domain::model::TodoStatus::Rejected, Some("user"))
        .expect("置为已拒绝");

    // 第二轮读取（同一条消息重新进入识别管线）
    let second = analyze_once(&db, &msg, model_output("交周报", "s:1"));

    let (after, total_after) = todo_repo::list(&db, None, true, 50, 0).expect("列待办");
    assert_eq!(
        second.created, 0,
        "「不是我的任务」生效后不得再新建待办（实际新建 {} 条）",
        second.created
    );
    assert_eq!(
        total_after, 1,
        "再次读取后仍应只有 1 条（已拒绝那条），实际 {} 条：{:?}",
        total_after,
        after.iter().map(|item| (&item.title, item.status)).collect::<Vec<_>>()
    );
}

/// A4：点过「忽略此类」后，再次读取时命中模式的原文应被预筛丢弃。
#[test]
fn 忽略此类规则应使再次读取丢弃原文() {
    let text = "张三，你明天上午十点前把周报发群里";
    let (db, msg) = seed(text);

    let _ = analyze_once(&db, &msg, model_output("交周报", "s:1"));
    let (items, _) = todo_repo::list(&db, None, true, 50, 0).expect("列待办");
    // 忽略此类用的 pattern 是归一标题，这里直接取原文子串模拟「同类消息」
    rule_repo::insert(
        &db,
        "rule-2",
        "acc",
        Some("g1"),
        rule_repo::kind::IGNORE_KIND,
        Some("把周报发群里"),
        "group",
    )
    .expect("落规则");
    todo_repo::set_status(
        &db,
        &items[0].id,
        wepulse_lib::domain::model::TodoStatus::Rejected,
        Some("user"),
    )
    .expect("置为已拒绝");

    let second = analyze_once(&db, &msg, model_output("交周报", "s:1"));
    assert_eq!(second.created, 0, "命中「忽略此类」的原文不得再生成待办");
    assert_eq!(second.kept, 0, "该消息应被预筛丢弃（kept = 0）");
}

/// A4/S09：撤销规则后规则不再生效（可复现，用于验证「撤销」真的能恢复读取）。
#[test]
fn 撤销规则后再次读取会重新建待办() {
    let text = "张三，你明天上午十点前把周报发群里";
    let (db, msg) = seed(text);

    rule_repo::insert(
        &db,
        "rule-3",
        "acc",
        Some("g1"),
        rule_repo::kind::IGNORE_KIND,
        Some("把周报发群里"),
        "group",
    )
    .expect("落规则");
    assert!(rule_repo::revoke(&db, "rule-3").expect("撤销"), "撤销应命中");

    let outcome = analyze_once(&db, &msg, model_output("交周报", "s:1"));
    assert_eq!(outcome.created, 1, "撤销后规则失效，应重新建待办");
}
