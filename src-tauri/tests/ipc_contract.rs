//! IPC 契约快照测试。
//!
//! 目的：**防止前后端字段漂移**。前端 `src/ipc/contract.ts` 是事实源，
//! 这里逐字段锁定 Rust 侧序列化结果（camelCase、可选字段缺省、命令名清单）。
//!
//! 一旦本测试失败，说明改了对外形状 —— 必须同步改 `contract.ts` 或撤回改动。

use serde_json::json;
use wepulse_lib::ipc::dto::{
    AdvancedSettingsView, ConfigPatch, ConfigView, DisplaySettingsView, IdentitySettingsView,
    PrivacySettingsView, ReadSettingsView, RejectRuleView, ReminderSettingsView, RulesListResult,
    TodoItemView, TodoSourceView, UsageSettingsView,
};
use wepulse_lib::ipc::COMMAND_NAMES;

#[test]
fn 命令名清单与前端契约一致() {
    // contract.ts 的 CommandMap 共 52 条命令（含 rules_list）
    assert_eq!(COMMAND_NAMES.len(), 52, "命令数量必须与 contract.ts 一致");

    for required in [
        "rules_list",
        "key_test_and_save",
        "island_layout",
        "todo_rebuild_from_message",
        "diag_text",
    ] {
        assert!(
            COMMAND_NAMES.contains(&required),
            "契约里缺少命令：{required}"
        );
    }
    // 命令名一律 snake_case
    for name in COMMAND_NAMES {
        assert!(
            name.chars().all(|c| c.is_ascii_lowercase() || c == '_' || c.is_ascii_digit()),
            "命令名必须是 snake_case：{name}"
        );
    }
    // 不允许重复注册
    let mut sorted = COMMAND_NAMES.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), COMMAND_NAMES.len(), "命令名不能重复");
}

#[test]
fn 设置视图字段形状锁定() {
    let view = ConfigView {
        onboard_step: 3,
        onboard_done: false,
        account: None,
        groups: Vec::new(),
        read: ReadSettingsView {
            mode: "scheduled".to_string(),
            interval_minutes: 15,
            first_days: 3,
        },
        identity: IdentitySettingsView {
            my_aliases: vec!["小寇".to_string()],
        },
        reminders: ReminderSettingsView {
            enabled: true,
            lead_minutes: 30,
            high_urgency_card: true,
            dnd_from: None,
            dnd_to: None,
            work_start: "09:00".to_string(),
            off_work: "18:00".to_string(),
        },
        display: DisplaySettingsView {
            mode: "island".to_string(),
            pinned: false,
            reduce_motion: false,
            anchor: "top".to_string(),
            offset: 8,
        },
        privacy: PrivacySettingsView {
            model_notice_accepted: true,
            wx_risk_accepted: true,
        },
        usage: UsageSettingsView {
            today_calls: 12,
            month_calls: 340,
            today_est_micro: 2000,
            month_est_micro: 60000,
            cap_daily_calls: Some(200),
            cap_monthly_calls: Some(3000),
        },
        advanced: AdvancedSettingsView {
            model: "Hy4-Flash".to_string(),
            base_url: "https://aiping.cn/api/v1".to_string(),
            key_source: "dpapi".to_string(),
        },
    };

    let value = serde_json::to_value(&view).expect("序列化");
    for key in [
        "onboardStep",
        "onboardDone",
        "groups",
        "read",
        "identity",
        "reminders",
        "display",
        "privacy",
        "usage",
        "advanced",
    ] {
        assert!(value.get(key).is_some(), "ConfigView 缺少字段：{key}");
    }
    assert!(value.get("account").is_none(), "空账号应省略 account 字段");
    assert_eq!(value["advanced"]["keySource"], json!("dpapi"));
    assert_eq!(value["read"]["intervalMinutes"], json!(15));
    assert_eq!(value["usage"]["capDailyCalls"], json!(200));

    let text = value.to_string();
    assert!(!text.to_lowercase().contains("api_key"));
    assert!(!text.contains("sk-"));
    assert!(!text.contains("Bearer"));
}

#[test]
fn 设置补丁能接收用量上限() {
    // 前端 `cfg_patch({patch: {usage: {capDailyCalls, capMonthlyCalls}}})`
    let patch: ConfigPatch = serde_json::from_value(json!({
        "usage": { "capDailyCalls": 500, "capMonthlyCalls": 8000 }
    }))
    .expect("应能反序列化");
    let usage = patch.usage.expect("usage 段必须被解析");
    assert_eq!(usage.cap_daily_calls, Some(500));
    assert_eq!(usage.cap_monthly_calls, Some(8000));

    // 只传其一也可以
    let patch: ConfigPatch =
        serde_json::from_value(json!({"usage": {"capDailyCalls": 0}})).expect("应能反序列化");
    let usage = patch.usage.expect("usage 段");
    assert_eq!(usage.cap_daily_calls, Some(0));
    assert_eq!(usage.cap_monthly_calls, None);
}

#[test]
fn 规则列表项与前端字段逐条对齐() {
    let item = RejectRuleView {
        id: "rule-1".to_string(),
        kind: "ignore_kind".to_string(),
        group_id: Some("g1".to_string()),
        group_name: Some("项目群".to_string()),
        pattern: Some("拼单".to_string()),
        scope: "group".to_string(),
        created_at: "2026-12-12T02:00:00Z".to_string(),
        revoked_at: Some("2026-12-13T02:00:00Z".to_string()),
    };
    let value = serde_json::to_value(&item).expect("序列化");
    assert_eq!(value["id"], json!("rule-1"));
    assert_eq!(value["kind"], json!("ignore_kind"));
    assert_eq!(value["groupId"], json!("g1"));
    assert_eq!(value["groupName"], json!("项目群"));
    assert_eq!(value["pattern"], json!("拼单"));
    assert_eq!(value["scope"], json!("group"));
    assert_eq!(value["createdAt"], json!("2026-12-12T02:00:00Z"));
    assert_eq!(value["revokedAt"], json!("2026-12-13T02:00:00Z"));

    let list = RulesListResult { items: vec![item] };
    let value = serde_json::to_value(&list).expect("序列化");
    assert!(value["items"].is_array(), "rules_list 返回 {{ items: [...] }}");
}

#[test]
fn 待办列表项字段与前端对齐() {
    let item = TodoItemView {
        id: "t1".to_string(),
        group_id: None,
        group_name: None,
        title: "交周报".to_string(),
        action_text: None,
        origin: "assigned".to_string(),
        owner_kind: "me".to_string(),
        owner_name: None,
        status: "open".to_string(),
        bucket: "mine".to_string(),
        due_at_local: Some("2026-12-12T10:00:00+08:00".to_string()),
        due_has_clock: true,
        due_raw: Some("明天上午十点前".to_string()),
        remind_at: Some("2026-12-12T01:30:00Z".to_string()),
        postpone_until: None,
        urgency: "normal".to_string(),
        must_read: true,
        model_confirmed: true,
        confidence: Some(0.9),
        pinned_note: false,
        created_at: "2026-12-11T10:00:00Z".to_string(),
        updated_at: "2026-12-11T10:00:00Z".to_string(),
        done_at: None,
        overdue_minutes: None,
        sources: vec![TodoSourceView {
            msg_dedupe_key: "s:1".to_string(),
            role: "primary".to_string(),
            quote_text: Some("小寇，明天上午十点前把周报发群里".to_string()),
            sent_at_utc: Some("2026-12-11T10:00:00Z".to_string()),
        }],
    };
    let value = serde_json::to_value(&item).expect("序列化");
    assert_eq!(value["dueHasClock"], json!(true));
    assert_eq!(value["modelConfirmed"], json!(true));
    assert_eq!(value["sources"][0]["msgDedupeKey"], json!("s:1"));
    assert!(value.get("overdueMinutes").is_none(), "未过期时应缺省");
    assert!(value.get("doneAt").is_none());
}
