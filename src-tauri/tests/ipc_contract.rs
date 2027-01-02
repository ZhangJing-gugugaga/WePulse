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
    assert_eq!(COMMAND_NAMES.len(), 88, "命令数量必须与 contract.ts 一致");

    for required in [
        "analytics_report",
        "analytics_save",
        "library_export",
        "assistant_open",
        "assistant_ask",
        "assistant_forget",
        "app_lock",
        "library_table",
        "library_directory",
        "library_avatars",
        "library_search_history",
        "library_preferences",
        "library_notice",
        "library_integration",
        "library_archive",
        "library_media",
        "library_transcribe",
        "library_voice_relay",
        "library_glass",
        "library_open",
        "library_page",
        "library_catalog",
        "library_calendar",
        "library_star",
        "update_check",
        "update_install",
        "articles_list",
        "article_get",
        "article_summarize",
        "article_add_todo",
        "open_external_url",
        "chat_file",
        "msg_ignore_reply",
        "rules_list",
        "key_test_and_save",
        "island_layout",
        "todo_rebuild_from_message",
        "diag_text",
        "wx_set_storage_root",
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
    // 逐个命令核对真实注册、前端命令契约和清单，防止仅数量相同的错位。
    let lib = include_str!("../src/lib.rs");
    let handlers = lib.split_once("tauri::generate_handler![").unwrap().1.split_once("])").unwrap().0;
    let contract = include_str!("../../src/ipc/contract.ts");
    let map = contract.split_once("export interface CommandMap {").unwrap().1.split_once("export type CommandName").unwrap().0;
    for name in COMMAND_NAMES {
        assert!(handlers.contains(&format!("::{name},")), "Rust 未注册：{name}");
        assert!(map.lines().any(|line|line.starts_with(&format!("  {name}:"))), "前端未声明：{name}");
    }
    assert_eq!(handlers.lines().filter(|line|line.trim().ends_with(',')&&line.contains("::")).count(),COMMAND_NAMES.len());
    // 不允许重复注册
    let mut sorted = COMMAND_NAMES.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), COMMAND_NAMES.len(), "命令名不能重复");
}

/// 造一份设置视图（`keySource` 可变，用于三态断言）。
fn sample_view(key_source: &str) -> ConfigView {
    ConfigView {
        onboard_step: 3,
        onboard_done: false,
        local_list: false,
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
            protect: false,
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
            protocol: Default::default(),
            model: "Hy4-Flash".to_string(),
            base_url: "https://aiping.cn/api/v1".to_string(),
            key_source: key_source.to_string(),
            update_url: "https://moonzj.com/wepulse/latest.json".to_string(),
            default_update_url: "https://moonzj.com/wepulse/latest.json".to_string(),
            update_ignored_version: None,
        },
    }
}

#[test]
fn 设置视图字段形状锁定() {
    let view = sample_view("dpapi");

    let value = serde_json::to_value(&view).expect("序列化");
    for key in [
        "onboardStep",
        "onboardDone",
        "localList",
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

/// 微信探测的三态指引字段（用户反馈：不能只显示「连接失败」）。
///
/// `needPathSetup` 是**必填布尔**，`hint` 是可选日常用语；两者都不许带路径/帐号/密钥明文外发口径下的敏感内容。
#[test]
fn 微信探测视图的指引字段形状锁定() {
    use wepulse_lib::error::{AppError, ErrCode};
    use wepulse_lib::ipc::dto::WxDetectView;

    let need = WxDetectView {
        available: false,
        installed: true,
        client_running: Some(true),
        account_count: 0,
        account_verified: false,
        wx_version: None,
        account_masked: None,
        storage_root: None,
        has_local_record: false,
        last_ok_read_at: None,
        reason: Some(AppError::new(ErrCode::WxKeyUnavailable)),
        need_path_setup: true,
        hint: Some("已检查 12 个常见位置，请点「选择数据目录」指定微信数据目录".to_string()),
    };
    let value = serde_json::to_value(&need).expect("序列化");
    assert_eq!(value["available"], json!(false));
    assert_eq!(value["installed"], json!(true));
    assert_eq!(value["clientRunning"], json!(true));
    assert_eq!(value["accountVerified"], json!(false));
    assert_eq!(value["accountCount"], json!(0));
    assert_eq!(value["needPathSetup"], json!(true), "必须带 needPathSetup 供前端切换指引");
    assert!(value["hint"].is_string(), "必须带日常用语提示");
    assert_eq!(value["reason"]["code"], json!("WX_KEY_UNAVAILABLE"));
    let text = value.to_string().to_lowercase();
    for banned in ["wxid_", "sk-", "secret", "bearer"] {
        assert!(!text.contains(banned), "探测视图不得含敏感内容 {banned}：{text}");
    }

    // 可读时：hint 缺省、needPathSetup 为 false
    let ready = WxDetectView {
        available: true,
        account_count: 1,
        account_verified: true,
        reason: None,
        need_path_setup: false,
        hint: None,
        ..need
    };
    let value = serde_json::to_value(&ready).expect("序列化");
    assert_eq!(value["needPathSetup"], json!(false));
    assert!(value.get("hint").is_none(), "无需指引时应省略 hint");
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
        conversation_type: None,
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
        pinned_top: true,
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
    assert_eq!(value["pinnedTop"], json!(true));
    assert_eq!(value["dueHasClock"], json!(true));
    assert_eq!(value["modelConfirmed"], json!(true));
    assert_eq!(value["sources"][0]["msgDedupeKey"], json!("s:1"));
    assert!(value.get("overdueMinutes").is_none(), "未过期时应缺省");
    assert!(value.get("doneAt").is_none());
}

#[test]
fn 密钥只报来源且全链路脱敏() {
    use wepulse_lib::datasource::wechat::text;
    use wepulse_lib::pipeline::{Credential, KeySource, REDACTED};

    // 1) 三态字面量固定为 env / dpapi / none（`cfg_get` 的 `advanced.keySource`）
    assert_eq!(KeySource::Env.as_str(), "env");
    assert_eq!(KeySource::Dpapi.as_str(), "dpapi");
    assert_eq!(KeySource::None.as_str(), "none");

    // 2) `cfg_get` 返回的设置视图只报来源，任何三态下都不带密钥
    for source in ["env", "dpapi", "none"] {
        let value = serde_json::to_value(sample_view(source)).expect("序列化");
        assert_eq!(value["advanced"]["keySource"], json!(source));
        let serialized = value.to_string().to_lowercase();
        for banned in ["sk-", "bearer", "api_key", "secret", "token"] {
            assert!(
                !serialized.contains(banned),
                "设置视图不得出现 {banned}：{serialized}"
            );
        }
    }

    // 3) 内存凭据 `Debug` 只打来源，绝不打密钥
    let credential = Credential::new("sk-live-abcdef0123456789", KeySource::Env).expect("应能构造");
    let debug = format!("{credential:?}");
    assert!(debug.contains(REDACTED), "Debug 必须脱敏：{debug}");
    assert!(
        !debug.contains("abcdef0123456789"),
        "Debug 不能带密钥字符：{debug}"
    );
    assert!(debug.contains("env"), "Debug 应报来源：{debug}");

    // 4) 日志与诊断里的鉴权头一律 `Bearer [REDACTED_KEY]`
    let sample = "Authorization: Bearer sk-live-abcdef0123456789";
    let redacted = text::redact(sample);
    assert!(redacted.contains(REDACTED), "应替换成 {REDACTED}：{redacted}");
    assert!(
        !redacted.contains("abcdef0123456789"),
        "日志脱敏漏了密钥：{redacted}"
    );
    let diag_safe = text::diag_safe(sample, 200);
    assert!(diag_safe.contains(REDACTED));
    assert!(!diag_safe.contains("abcdef0123456789"));

    // 5) 错误 `detail` 不许承载密钥（调用方脱敏后固化口径）
    let detail = text::redact(
        "POST https://aiping.cn/api/v1/chat/completions 401 (Bearer sk-live-abcdef0123456789)",
    );
    let error = wepulse_lib::error::AppError::new(wepulse_lib::error::ErrCode::ModelAuth)
        .detail(detail);
    let serialized = serde_json::to_value(&error).expect("序列化").to_string();
    assert!(
        !serialized.contains("abcdef0123456789"),
        "错误 detail 不能带密钥：{serialized}"
    );
    assert!(
        serialized.contains("Bearer [REDACTED_KEY]"),
        "错误 detail 里的鉴权头必须换成占位：{serialized}"
    );
    assert!(
        !serialized.contains("Bearer sk-"),
        "错误 detail 不能带真实鉴权头：{serialized}"
    );

    // 6) 真跑一遍诊断文本（`diag_text` 命令的同一份构建逻辑）
    let db = wepulse_lib::store::db::Db::in_memory().expect("建库");
    let preset = wepulse_lib::config::Preset::load().expect("预置");
    let state = wepulse_lib::state::AppState::new(
        db,
        preset,
        std::env::temp_dir().join("wepulse-contract-diag"),
    );
    let diag = wepulse_lib::ipc::cmd_diag::build_diag_text(&state).expect("生成诊断");
    assert!(!diag.contains("Bearer"), "诊断文本不得出现鉴权头：{diag}");
    assert!(
        !diag.to_lowercase().contains("sk-"),
        "诊断文本不得出现密钥：{diag}"
    );
    assert!(diag.contains(REDACTED), "诊断文本应只留占位：{diag}");
    let source_text = state.key_source().as_str();
    assert!(
        ["env", "dpapi", "none"].contains(&source_text),
        "keySource 只能是三态之一：{source_text}"
    );
    assert!(diag.contains(source_text), "诊断里应报出密钥来源：{diag}");
}

#[test]
fn wave2_contract() {
    use wepulse_lib::ipc::dto::{ArticleView, GroupView};
    for (id, kind) in [("g@chatroom", "group"), ("peer", "private")] {
        let g: GroupView = serde_json::from_value(
            json!({"id":id,"name":"测试","selected":false,"paused":false,"policy":"all","myAliases":[]}),
        )
        .unwrap();
        assert_eq!(serde_json::to_value(g).unwrap()["kind"], kind);
        let progress = wepulse_lib::runtime::read_service::GroupProgress::queued(id, "测试");
        let value = serde_json::to_value(progress).unwrap();
        assert_eq!(value["conversationType"], kind);
        for key in [
            "analyzedMessages",
            "totalMessages",
            "currentBatch",
            "totalBatches",
            "articlesFound",
        ] {
            assert_eq!(value[key], 0);
        }
    }
    let row = json!({"url":"https://mp.weixin.qq.com/s/a","groupId":null,"groupName":null,"msgId":1,"title":"标题","officialName":null,"author":null,"publishedAt":null,"digest":null,"summary":{"oneLiner":"内容","keyPoints":[],"actionItems":[],"tags":[]},"fetchStatus":"summarized","errorNote":null,"fetchedAt":null,"summarizedAt":null,"createdAt":"2026-12-20"});
    assert_eq!(
        serde_json::to_value(serde_json::from_value::<ArticleView>(row.clone()).unwrap()).unwrap(),
        row
    );
}
