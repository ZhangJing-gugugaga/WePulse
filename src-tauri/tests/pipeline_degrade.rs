//! 识别降级与恢复合并（S17 / 设计文档 3.8 第 4 条）。
//!
//! 断言四件事：
//! 1. 超时 / 限流 / 余额 / 本机上限 四类错误**都不阻断落库**：消息留在待分析队列；
//! 2. 本地规则兜底出待办，但 `modelConfirmed = false`（界面上要标「待确认」）；
//! 3. 恢复后按**同 `dedupe_hash`** 合并回同一条待办，不出现第二条；
//! 4. 队列清空（`pendingAnalysis` 归零），待办转成 `model_confirmed = true`。

use wepulse_lib::domain::model::{GroupRule, ModelItem, ModelOutput, RawMessage, SourceKind};
use wepulse_lib::error::ErrCode;
use wepulse_lib::pipeline::analyze::{self, AnalyzeSettings};
use wepulse_lib::pipeline::MockModel;
use wepulse_lib::store::db::Db;
use wepulse_lib::store::{message_repo, queue_repo, todo_repo};

/// 合成消息（不含任何真实聊天内容）。
fn message(dedupe_key: &str, text: &str) -> RawMessage {
    RawMessage {
        server_id: Some(dedupe_key.to_string()),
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
        dedupe_key: format!("s:{dedupe_key}"),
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

/// 模型给出的待办（恢复后重放用）。
fn model_output(action: &str, primary_key: &str) -> ModelOutput {
    ModelOutput {
        items: vec![ModelItem {
            action: action.to_string(),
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

/// 建库 + 落一条消息，返回（库、消息）。
fn seed(text: &str) -> (Db, RawMessage) {
    let db = Db::in_memory().expect("内存库应可建");
    let msg = message("1", text);
    message_repo::insert_batch(&db, "acc", std::slice::from_ref(&msg)).expect("落库");
    (db, msg)
}

#[test]
fn 四类可重试错误都降级并留在待分析队列() {
    // 超时 / 限流 / 余额 / 本机上限：都应「先落本地规则结果 + 留着下次重试」
    for code in [
        ErrCode::ModelTimeout,
        ErrCode::ModelRateLimit,
        ErrCode::ModelBalance,
        ErrCode::QuotaLocalCap,
    ] {
        let (db, msg) = seed("@小寇 明天上午十点前把周报发群里");
        let mock = MockModel::with_failure(code);
        let outcome = analyze::analyze_group(
            &db,
            "acc",
            &mock,
            std::slice::from_ref(&msg),
            &rule(),
            &[],
            &AnalyzeSettings::default(),
        )
        .expect("降级路径不能报错（不能阻断落库）");

        assert!(outcome.degraded, "{code:?} 应标记为降级");
        assert!(
            queue_repo::pending_count(&db).expect("队列") >= 1,
            "{code:?} 消息必须留在待分析队列"
        );

        let (items, total) = todo_repo::list(&db, None, false, 50, 0).expect("列待办");
        assert_eq!(total, 1, "{code:?} 本地规则应兜底出 1 条待办");
        assert!(
            !items[0].model_confirmed,
            "{code:?} 降级待办必须 modelConfirmed=false"
        );
        assert!(items[0].sources.len() == 1, "消息来源应挂上");
        assert_eq!(items[0].sources[0].msg_dedupe_key, "s:1");
    }
}

#[test]
fn 恢复后按同哈希合并成一条并转为模型确认() {
    let text = "@小寇 明天上午十点前把周报发群里";
    let (db, msg) = seed(text);

    // 第一轮：模型超时 → 本地降级
    let failing = MockModel::with_failure(ErrCode::ModelTimeout);
    let first = analyze::analyze_group(
        &db,
        "acc",
        &failing,
        std::slice::from_ref(&msg),
        &rule(),
        &[],
        &AnalyzeSettings::default(),
    )
    .expect("降级应成功");
    assert!(first.degraded);
    let (degraded, _) = todo_repo::list(&db, None, false, 50, 0).expect("列待办");
    assert_eq!(degraded.len(), 1);
    assert!(!degraded[0].model_confirmed);
    let degraded_hash = degraded[0].dedupe_hash.clone();
    let degraded_id = degraded[0].id.clone();
    assert!(
        queue_repo::pending_count(&db).expect("队列") >= 1,
        "降级后消息仍在队列里等重试"
    );

    // 第二轮：服务恢复，重放同一条消息（模型标题与本地归一标题一致 → 同 dedupe_hash）
    let ok = MockModel::new(vec![model_output("提交周报", "s:1")]);
    let second = analyze::analyze_group(
        &db,
        "acc",
        &ok,
        std::slice::from_ref(&msg),
        &rule(),
        &[],
        &AnalyzeSettings::default(),
    )
    .expect("恢复后应成功");
    assert!(!second.degraded, "服务恢复后不应再降级");

    let (after, total) = todo_repo::list(&db, None, false, 50, 0).expect("列待办");
    assert_eq!(total, 1, "同 dedupe_hash 必须合并，不能出现第二条：{after:?}");
    assert_eq!(after[0].id, degraded_id, "合并应落在同一条待办上");
    assert_eq!(after[0].dedupe_hash, degraded_hash, "去重哈希不该漂移");
    assert!(after[0].model_confirmed, "恢复后应升级为模型确认");
    assert_eq!(
        queue_repo::pending_count(&db).expect("队列"),
        0,
        "重放成功后队列应清空"
    );
}

#[test]
fn 输出不可用时降级而不是丢消息() {
    // 模型输出结构不合规（action 为空）→ 整批拒绝，消息留在待分析队列等重放
    let (db, msg) = seed("小寇，十点前把口径确认一下");
    let mut output = model_output("", "s:1");
    output.items[0].action = String::new();
    let bad = MockModel::new(vec![output]);
    let error = analyze::analyze_group(
        &db,
        "acc",
        &bad,
        std::slice::from_ref(&msg),
        &rule(),
        &[],
        &AnalyzeSettings::default(),
    )
    .expect("校验错误按本地规则降级");
    assert!(error.degraded);
    assert_eq!(error.failure, Some(ErrCode::ModelBadOutput));
    assert!(
        queue_repo::pending_count(&db).expect("队列") >= 1,
        "消息必须留在待分析队列，不能丢"
    );
    let (items, total) = todo_repo::list(&db, None, false, 50, 0).expect("列待办");
    assert_eq!(total, 0, "不合规输出不能写脏数据：{items:?}");
}

#[test]
fn 引用不存在消息键时只丢弃该条不写脏待办() {
    // 模型多给了一条引用未知消息键的待办：丢那一条，其余照常，整批不算失败
    let (db, msg) = seed("小寇，十点前把口径确认一下");
    let bad = MockModel::new(vec![model_output("确认口径", "s:999")]);
    let outcome = analyze::analyze_group(
        &db,
        "acc",
        &bad,
        std::slice::from_ref(&msg),
        &rule(),
        &[],
        &AnalyzeSettings::default(),
    )
    .expect("未知键不该让整批失败");
    assert!(!outcome.degraded, "这是「丢弃脏条目」，不是降级");
    let (items, total) = todo_repo::list(&db, None, false, 50, 0).expect("列待办");
    assert_eq!(total, 0, "引用未知消息的待办不许落库：{items:?}");
}

#[test]
fn 降级只接受明确提到本人且含时间() {
    for text in ["小寇，明天把周报发群里", "@小寇 请整理周报", "@小寇同学 明天请整理周报"] {
        let (db, msg) = seed(text);
        let mock = MockModel::with_failure(ErrCode::ModelTimeout);
        let outcome = wepulse_lib::pipeline::analyze::analyze_group(&db, "acc", &mock, &[msg], &rule(), &[], &AnalyzeSettings::default()).unwrap();
        assert_eq!(outcome.created, 0, "{text}");
        assert_eq!(queue_repo::pending_count(&db).unwrap(), 1);
    }
}

#[test]
fn private_promise_keeps_mine_for_bare_id_and_alias() {
    for sender in ["wxid_abc", "小寇"] {
        let db = Db::in_memory().unwrap();
        let mut m = message("1", "我晚上改好给你");
        m.sender_id = Some(sender.into());
        let account = "wxid_abc_1234";
        message_repo::insert_batch(&db, account, &[m.clone()]).unwrap();
        let mut output = model_output("改好报告", "s:1");
        output.items[0].attribution = "myPromise".into();
        output.items[0].due_raw = None;
        let model = MockModel::new(vec![output]);
        analyze::analyze_group(&db, account, &model, &[m], &rule(), &[], &AnalyzeSettings::default()).unwrap();
        let (items, n) = todo_repo::list(&db, None, true, 10, 0).unwrap();
        assert_eq!(n, 1);
        assert_eq!(items[0].bucket, wepulse_lib::domain::model::Bucket::Mine);
    }
}

#[test]
fn private_fallback_needs_no_mention() {
    for (sender, text) in [("peer", "帮我看下报告"), ("acc", "我晚上改好给你")] {
        let db = Db::in_memory().unwrap();
        let mut m = message("1", text);
        m.sender_id = Some(sender.into());
        message_repo::insert_batch(&db, "acc", &[m.clone()]).unwrap();
        let model = MockModel::with_failure(ErrCode::ModelTimeout);
        let result =
            analyze::analyze_group(&db, "acc", &model, &[m], &rule(), &[], &AnalyzeSettings::default()).unwrap();
        assert_eq!(result.created, 1);
        assert!(result.degraded);
        let (items, _) = todo_repo::list(&db, None, true, 10, 0).unwrap();
        assert_eq!(items[0].bucket, wepulse_lib::domain::model::Bucket::Mine);
    }
}
