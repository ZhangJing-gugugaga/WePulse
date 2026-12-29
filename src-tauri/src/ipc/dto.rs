//! IPC 数据传输对象：**唯一事实源是 `src/ipc/contract.ts`**。
//!
//! 纪律：
//! 1. 所有结构一律 `#[serde(rename_all = "camelCase")]`，字段名与 TS 侧逐字段同名同义；
//! 2. 可选字段一律 `Option` + `skip_serializing_if`，前端不得假设字段必然存在；
//! 3. 本文件**只做形状转换**，不含业务判断（业务在 `domain/*`、`store/*`、`runtime/*`）；
//! 4. 任何字段都**不得**承载密钥、群名原文以外的敏感信息；密钥一律 `[REDACTED_KEY]`。

use serde::{Deserialize, Serialize};

use crate::domain::model::{
    Bucket, OwnerKind, RejectRule, Todo, TodoSource, TodoStatus, Urgency,
};
use crate::error::{AppError, AppResult, ErrCode};
use crate::store::db::Db;
use crate::store::{group_repo, todo_repo};
use crate::util::now_utc;

// ---------------------------------------------------------------------------
// 错误码解析（用于还原历史错误，例如 `scan_coverage.last_error_code`）
// ---------------------------------------------------------------------------

/// 把存储里的错误码文本还原成 `ErrCode`（未知文本回退 `UNKNOWN`）。
pub fn parse_code(text: &str) -> ErrCode {
    match text {
        "WX_NOT_LOGGED_IN" => ErrCode::WxNotLoggedIn,
        "WX_VERSION_UNSUPPORTED" => ErrCode::WxVersionUnsupported,
        "WX_KEY_UNAVAILABLE" => ErrCode::WxKeyUnavailable,
        "WX_DB_LOCKED" => ErrCode::WxDbLocked,
        "WX_SNAPSHOT_FAILED" => ErrCode::WxSnapshotFailed,
        "WX_SCHEMA_UNSUPPORTED" => ErrCode::WxSchemaUnsupported,
        "WX_BLOCKED_BY_SECURITY" => ErrCode::WxBlockedBySecurity,
        "WX_NO_LOCAL_RECORD" => ErrCode::WxNoLocalRecord,
        "MODEL_NO_KEY" => ErrCode::ModelNoKey,
        "MODEL_AUTH" => ErrCode::ModelAuth,
        "MODEL_BALANCE" => ErrCode::ModelBalance,
        "MODEL_RATE_LIMIT" => ErrCode::ModelRateLimit,
        "MODEL_TIMEOUT" => ErrCode::ModelTimeout,
        "MODEL_BAD_OUTPUT" => ErrCode::ModelBadOutput,
        "QUOTA_LOCAL_CAP" => ErrCode::QuotaLocalCap,
        "DB_ERROR" => ErrCode::DbError,
        "NOT_FOUND" => ErrCode::NotFound,
        "INVALID_ARG" => ErrCode::InvalidArg,
        "CANCELLED" => ErrCode::Cancelled,
        _ => ErrCode::Unknown,
    }
}

// ---------------------------------------------------------------------------
// 待办
// ---------------------------------------------------------------------------

/// 待办来源视图。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoSourceView {
    pub msg_dedupe_key: String,
    pub role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent_at_utc: Option<String>,
}

impl From<&TodoSource> for TodoSourceView {
    fn from(source: &TodoSource) -> Self {
        Self {
            msg_dedupe_key: source.msg_dedupe_key.clone(),
            role: source.role.as_str().to_string(),
            quote_text: source.quote_text.clone(),
            sent_at_utc: source.sent_at_utc.clone(),
        }
    }
}

/// 列表项。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItemView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_type: Option<String>,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_text: Option<String>,
    pub origin: String,
    pub owner_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    pub status: String,
    pub bucket: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_at_local: Option<String>,
    pub due_has_clock: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remind_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub postpone_until: Option<String>,
    pub urgency: String,
    pub must_read: bool,
    pub model_confirmed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f64>,
    pub pinned_note: bool,
    pub pinned_top: bool,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overdue_minutes: Option<i64>,
    pub sources: Vec<TodoSourceView>,
}

impl TodoItemView {
    /// 由领域对象构造（群名从库里查，查不到就不带该字段）。
    pub fn from_todo(db: &Db, todo: Todo) -> AppResult<Self> {
        let group_name = match todo.group_id.as_deref() {
            Some(group_id) => group_repo::get(db, &todo.account_id, group_id)?.map(|group| group.name),
            None => None,
        };
        let overdue = crate::domain::todo_rules::display_overdue_minutes(
            todo.due_at_utc.as_deref(), todo.due_has_clock,
            todo.status,
            &now_utc(),
        );
        Ok(Self {
            id: todo.id,
            conversation_type: todo
                .group_id
                .as_deref()
                .map(|id| crate::domain::model::conversation_type(id).into()),
            group_id: todo.group_id,
            group_name,
            title: todo.title,
            action_text: todo.action_text,
            origin: todo.origin.as_str().to_string(),
            owner_kind: todo.owner_kind.as_str().to_string(),
            owner_name: todo.owner_name,
            status: todo.status.as_str().to_string(),
            bucket: todo.bucket.as_str().to_string(),
            due_at_local: todo.due_at_local,
            due_has_clock: todo.due_has_clock,
            due_raw: todo.due_raw,
            remind_at: todo.remind_at_utc,
            postpone_until: todo.postpone_until_utc,
            urgency: todo.urgency.as_str().to_string(),
            must_read: todo.must_read,
            model_confirmed: todo.model_confirmed,
            confidence: todo.confidence,
            pinned_note: todo.pinned_note,
            pinned_top: todo.sort_key == -1.0,
            created_at: todo.created_at,
            updated_at: todo.updated_at,
            done_at: todo.done_at,
            overdue_minutes: overdue,
            sources: todo.sources.iter().map(TodoSourceView::from).collect(),
        })
    }
}

/// 待办事件视图。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoEventView {
    pub kind: String,
    pub at: String,
    pub payload: serde_json::Value,
}

/// 消息链项（详情页展示「这句话从哪来」）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageChainItem {
    pub id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_name: Option<String>,
    pub sent_at_local: String,
    pub text: String,
    pub text_decoded: bool,
    pub is_system: bool,
    pub withdrawn: bool,
}

/// 详情。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoDetailView {
    #[serde(flatten)]
    pub item: TodoItemView,
    pub events: Vec<TodoEventView>,
    pub message_chain: Vec<MessageChainItem>,
    pub can_undo: bool,
    pub can_reopen: bool,
}

/// 列表结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoListResultView {
    pub items: Vec<TodoItemView>,
    pub total: i64,
    pub counts: std::collections::BTreeMap<String, i64>,
    pub overdue_count: i64,
}

/// `todo_list` 入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TodoListArgs {
    pub bucket: Option<String>,
    pub include_done: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// `todo_update` 的 patch。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TodoUpdatePatch {
    pub title: Option<String>,
    pub due_at_local: Option<String>,
    pub due_has_clock: Option<bool>,
    pub owner_kind: Option<String>,
    pub note: Option<String>,
    pub pin_to_top: Option<bool>,
}

// ---------------------------------------------------------------------------
// 消息
// ---------------------------------------------------------------------------

/// 消息列表项。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MsgItemView {
    #[serde(default)]
    pub conversation_type: Option<String>,
    pub id: i64,
    pub group_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_name: Option<String>,
    pub sent_at_local: String,
    pub text: String,
    pub text_decoded: bool,
    pub is_system: bool,
    pub withdrawn: bool,
    pub has_todo: bool,
}

/// 消息详情。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MsgDetailView {
    #[serde(flatten)]
    pub item: MsgItemView,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_id: Option<String>,
    pub type_code: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<MsgQuote>,
    pub todos: Vec<MsgTodoRef>,
}

/// 引用消息。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MsgQuote {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_name: Option<String>,
    pub text: String,
}

/// 消息关联的待办引用。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MsgTodoRef {
    pub id: String,
    pub title: String,
}

/// 消息搜索结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MsgSearchResultView {
    pub items: Vec<MsgItemView>,
    pub total: i64,
}

/// `msg_search` 入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MsgSearchArgs {
    pub group_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub keyword: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

/// 账号视图。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub masked_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wx_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ok_read_at: Option<String>,
}

/// 覆盖缺口。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageGapView {
    pub from: String,
    pub to: String,
    pub reason: String,
}

/// 覆盖视图。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageView {
    pub group_id: String,
    pub group_name: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covered_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covered_to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ok_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<AppError>,
    pub gaps: Vec<CoverageGapView>,
}

/// 群视图。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupView {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member_count: Option<i64>,
    pub selected: bool,
    pub paused: bool,
    pub policy: String,
    pub my_aliases: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coverage: Option<CoverageView>,
}

/// `groups_apply` 的单条入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GroupSelection {
    pub group_id: String,
    pub selected: Option<bool>,
    pub paused: Option<bool>,
    pub policy: Option<String>,
    pub my_aliases: Option<Vec<String>>,
}

/// 读取设置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadSettingsView {
    pub mode: String,
    pub interval_minutes: i64,
    pub first_days: i64,
}

/// 身份设置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentitySettingsView {
    pub my_aliases: Vec<String>,
}

/// 提醒设置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettingsView {
    pub enabled: bool,
    pub lead_minutes: i64,
    pub high_urgency_card: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dnd_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dnd_to: Option<String>,
    pub work_start: String,
    pub off_work: String,
}

/// 显示设置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySettingsView {
    pub protect: bool,
    pub mode: String,
    pub pinned: bool,
    pub reduce_motion: bool,
    pub anchor: String,
    pub offset: i64,
}

/// 隐私确认。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacySettingsView {
    pub model_notice_accepted: bool,
    pub wx_risk_accepted: bool,
}

/// 用量设置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSettingsView {
    pub today_calls: i64,
    pub month_calls: i64,
    pub today_est_micro: i64,
    pub month_est_micro: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cap_daily_calls: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cap_monthly_calls: Option<i64>,
}

/// 高级设置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedSettingsView {
    pub protocol: crate::pipeline::model_client::Protocol,
    pub model: String,
    pub base_url: String,
    /// `env` / `dpapi` / `none` —— **只报来源，绝不回显密钥任何字符**。
    pub key_source: String,
    /// 当前生效的在线更新地址（默认来自 preset.json，可在高级设置里覆盖）。
    pub update_url: String,
    /// 编译期预置的默认更新地址（便于界面提供「恢复默认」）。
    pub default_update_url: String,
    /// 用户忽略的版本号（如 `"0.2.2"`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update_ignored_version: Option<String>,
}

/// 设置总视图。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigView {
    pub onboard_step: i64,
    pub onboard_done: bool,
    #[serde(default)]
    pub local_list: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountView>,
    pub groups: Vec<GroupView>,
    pub read: ReadSettingsView,
    pub identity: IdentitySettingsView,
    pub reminders: ReminderSettingsView,
    pub display: DisplaySettingsView,
    pub privacy: PrivacySettingsView,
    pub usage: UsageSettingsView,
    pub advanced: AdvancedSettingsView,
}

/// `cfg_patch` 的 read 段。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadSettingsPatch {
    pub mode: Option<String>,
    pub interval_minutes: Option<i64>,
    pub first_days: Option<i64>,
}

/// `cfg_patch` 的 identity 段。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IdentitySettingsPatch {
    pub my_aliases: Option<Vec<String>>,
}

/// `cfg_patch` 的 reminders 段。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReminderSettingsPatch {
    pub enabled: Option<bool>,
    pub lead_minutes: Option<i64>,
    pub high_urgency_card: Option<bool>,
    pub dnd_from: Option<String>,
    pub dnd_to: Option<String>,
    pub work_start: Option<String>,
    pub off_work: Option<String>,
}

/// `cfg_patch` 的 display 段。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DisplaySettingsPatch {
    pub protect: Option<bool>,
    pub mode: Option<String>,
    pub pinned: Option<bool>,
    pub reduce_motion: Option<bool>,
    pub anchor: Option<String>,
    pub offset: Option<i64>,
}

/// `cfg_patch` 的 privacy 段。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrivacySettingsPatch {
    pub model_notice_accepted: Option<bool>,
    pub wx_risk_accepted: Option<bool>,
}

/// `cfg_patch` 的 advanced 段（**不接受密钥字段**）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdvancedSettingsPatch {
    pub protocol: Option<crate::pipeline::model_client::Protocol>,
    pub model: Option<String>,
    pub base_url: Option<String>,
    /// 空串表示恢复默认预置地址。
    pub update_url: Option<String>,
    /// 空串表示清除已忽略版本。
    pub update_ignored_version: Option<String>,
}

/// `cfg_patch` 的 usage 段（只调本机估算上限）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageSettingsPatch {
    pub cap_daily_calls: Option<i64>,
    pub cap_monthly_calls: Option<i64>,
}

/// `cfg_patch` 入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigPatch {
    pub onboard_step: Option<i64>,
    pub onboard_done: Option<bool>,
    pub local_list: Option<bool>,
    pub read: Option<ReadSettingsPatch>,
    pub identity: Option<IdentitySettingsPatch>,
    pub reminders: Option<ReminderSettingsPatch>,
    pub display: Option<DisplaySettingsPatch>,
    pub privacy: Option<PrivacySettingsPatch>,
    pub advanced: Option<AdvancedSettingsPatch>,
    pub usage: Option<UsageSettingsPatch>,
}

/// 应用信息。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfoView {
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wx_version: Option<String>,
    pub win_version: String,
    pub mode: String,
    pub first_run: bool,
}

/// 在线更新检查结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckView {
    pub current_version: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    pub ignored: bool,
    pub endpoint: String,
}

/// 更新下载/安装进度事件载荷（`wp://update-progress`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressPayload {
    /// `"downloading"` | `"installing"`
    pub phase: String,
    pub downloaded: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
}

// ---------------------------------------------------------------------------
// 微信连接与密钥
// ---------------------------------------------------------------------------

/// 微信探测结果。
///
/// 分别报告安装、运行、目录、当前身份和授权。目录和运行状态不能推断登录态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WxDetectView {
    pub available: bool,
    #[serde(default)]
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_running: Option<bool>,
    #[serde(default)]
    pub account_count: usize,
    #[serde(default)]
    pub account_verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wx_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_masked: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage_root: Option<String>,
    pub has_local_record: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ok_read_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<AppError>,
    /// 是否该引导用户手动指定数据根（**必填布尔**，前端据此切换「选择数据目录」）。
    pub need_path_setup: bool,
    /// 日常用语提示（不含群名/聊天内容/密钥，可直接显示在界面上）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

/// 密钥状态（**只有布尔与上次测试结论，没有密钥**）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatusView {
    pub present: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_result: Option<crate::pipeline::TestResult>,
}

// ---------------------------------------------------------------------------
// 读取与覆盖
// ---------------------------------------------------------------------------

/// 读取运行态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadStateView {
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    pub total_groups: i64,
    pub done_groups: i64,
    pub per_group: Vec<crate::runtime::read_service::GroupProgress>,
    pub pending_analysis: i64,
}

/// `read_start` 入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReadStartArgs {
    pub trigger: Option<String>,
    pub group_ids: Option<Vec<String>>,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// `read_start` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadStartResult {
    pub run_id: String,
}

// ---------------------------------------------------------------------------
// 移除群（S16）
// ---------------------------------------------------------------------------

/// 移除预览。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgePreviewView {
    pub todos: i64,
    pub messages: i64,
    pub gaps: i64,
    pub runs: i64,
}

/// 移除结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeResultView {
    pub removed: bool,
    pub purged: PurgedCount,
}

/// 已清除的派生数据条数。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgedCount {
    pub todos: i64,
    pub messages: i64,
}

// ---------------------------------------------------------------------------
// 灵动岛
// ---------------------------------------------------------------------------

/// `island_layout` 入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandLayoutArgs {
    pub state: String,
    pub anchor: Option<String>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub offset: Option<f64>,
}

// ---------------------------------------------------------------------------
// 提醒
// ---------------------------------------------------------------------------

/// 提醒状态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyStatusView {
    pub system_allowed: Option<bool>,
    pub last_failure: Option<String>,
    pub paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
    pub enabled: bool,
}

/// `notify_pause` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyPauseResult {
    pub paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
}

/// `notify_resume` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyResumeResult {
    pub paused: bool,
}

// ---------------------------------------------------------------------------
// 规则
// ---------------------------------------------------------------------------

/// 规则视图（`rules_list` 返回项）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectRuleView {
    pub id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    pub scope: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<String>,
}

impl RejectRuleView {
    /// 由领域对象构造（群名尽力补齐，缺群则不带该字段）。
    pub fn from_rule(db: &Db, account: &str, rule: RejectRule) -> AppResult<Self> {
        let group_name = match rule.group_id.as_deref() {
            Some(group_id) => group_repo::get(db, account, group_id)?.map(|group| group.name),
            None => None,
        };
        Ok(Self {
            id: rule.id,
            kind: rule.kind,
            group_id: rule.group_id,
            group_name,
            pattern: rule.pattern,
            scope: rule.scope,
            created_at: rule.created_at,
            revoked_at: rule.revoked_at,
        })
    }
}

/// `rules_list` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RulesListResult {
    pub items: Vec<RejectRuleView>,
}

/// `todo_set_not_mine` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleCreated {
    pub rule_id: String,
}

/// `todo_ignore_kind` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreKindResult {
    pub rule_id: String,
    pub scope: String,
    pub affected_count: i64,
}

/// `todo_archive_before` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveResult {
    pub archived: i64,
}

/// `todo_canned_text` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CannedTextResult {
    pub text: String,
}

/// `import_fixture` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFixtureResult {
    pub count: usize,
    pub run_id: String,
}

/// `diag_text` 出参。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagTextView {
    pub text: String,
}

/// `todo_create_manual` 入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateManualArgs {
    pub title: String,
    pub due_at_local: Option<String>,
    pub due_has_clock: Option<bool>,
    pub note: Option<String>,
}

/// `todo_rebuild_from_message` 入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildArgs {
    pub reply_direction: Option<crate::domain::reply::ReplyDirection>,
    pub message_id: i64,
    pub title: String,
    pub due_at_local: Option<String>,
    pub due_has_clock: Option<bool>,
}

// ---------------------------------------------------------------------------
// 内部复用：桶解析
// ---------------------------------------------------------------------------

/// 解析桶名（未知返回 `None`，调用方报 `INVALID_ARG`）。
pub fn parse_bucket(value: Option<&str>) -> Option<Option<Bucket>> {
    match value {
        None => Some(None),
        Some("") => Some(None),
        Some(text) => Bucket::from_str(text).map(Some),
    }
}

/// 解析归属（未知回退 `unknown`，与预筛口径一致）。
pub fn parse_owner_kind(value: &str) -> OwnerKind {
    OwnerKind::from_str(value)
}

/// 解析状态（未知回退 `open`）。
pub fn parse_status(value: &str) -> TodoStatus {
    TodoStatus::from_str(value)
}

/// 解析时效（未知回退 `normal`）。
pub fn parse_urgency(value: &str) -> Urgency {
    Urgency::from_str(value)
}

/// `todo_get` 便捷出口：取详情（`NotFound` 由调用方抛出）。
pub fn detail_of(db: &Db, todo_id: &str) -> AppResult<TodoDetailView> {
    let todo = todo_repo::get(db, todo_id)?
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("待办不存在或已删除"))?;
    let status = todo.status;
    let account = todo.account_id.clone();
    let item = TodoItemView::from_todo(db, todo)?;

    let events = todo_repo::events_of(db, todo_id)?
        .into_iter()
        .map(|(kind, at, payload)| TodoEventView { kind, at, payload })
        .collect();

    let mut message_chain = Vec::new();
    let ids = todo_repo::source_msg_ids(db, todo_id)?;
    for row in crate::store::message_repo::by_ids(db, &account, &ids)? {
        message_chain.push(MessageChainItem {
            id: row.id,
            sender_name: row.sender_name,
            sent_at_local: crate::util::to_local_string(&row.sent_at),
            text: if row.withdraw_at.is_some() { String::new() } else { row.text },
            text_decoded: row.text_decoded,
            is_system: row.is_system,
            withdrawn: row.withdraw_at.is_some(),
        });
    }

    Ok(TodoDetailView {
        item,
        events,
        message_chain,
        can_undo: matches!(
            status,
            TodoStatus::Done | TodoStatus::Closed | TodoStatus::Rejected
        ),
        can_reopen: matches!(
            status,
            TodoStatus::Done | TodoStatus::Closed | TodoStatus::Archived
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 错误码文本可还原() {
        assert_eq!(parse_code("MODEL_NO_KEY"), ErrCode::ModelNoKey);
        assert_eq!(parse_code("WX_SCHEMA_UNSUPPORTED"), ErrCode::WxSchemaUnsupported);
        assert_eq!(parse_code("怪物"), ErrCode::Unknown);
    }

    #[test]
    fn 桶解析接受空值() {
        assert_eq!(parse_bucket(None), Some(None));
        assert_eq!(parse_bucket(Some("")), Some(None));
        assert_eq!(parse_bucket(Some("followUp")), Some(Some(Bucket::FollowUp)));
        assert_eq!(parse_bucket(Some("nope")), None);
    }

    #[test]
    fn 规则视图序列化为camelCase且不外泄密钥() {
        let view = RejectRuleView {
            id: "r1".to_string(),
            kind: "not_mine_pattern".to_string(),
            group_id: Some("g1".to_string()),
            group_name: None,
            pattern: Some("通知".to_string()),
            scope: "group".to_string(),
            created_at: "2026-12-12T02:00:00Z".to_string(),
            revoked_at: None,
        };
        let text = serde_json::to_string(&view).expect("序列化");
        assert!(text.contains("\"groupId\":\"g1\""));
        assert!(text.contains("\"createdAt\""));
        assert!(!text.contains("revokedAt"), "None 字段应被跳过");
        assert!(!text.to_lowercase().contains("api_key"));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArticleSummaryContent {
    pub one_liner: String,
    pub key_points: Vec<String>,
    pub action_items: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArticleView {
    pub url: String,
    pub group_id: Option<String>,
    pub group_name: Option<String>,
    pub msg_id: Option<i64>,
    pub title: String,
    pub official_name: Option<String>,
    pub author: Option<String>,
    pub published_at: Option<String>,
    pub digest: Option<String>,
    pub summary: Option<ArticleSummaryContent>,
    pub fetch_status: String,
    pub error_note: Option<String>,
    pub fetched_at: Option<String>,
    pub summarized_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArticleListResult {
    pub items: Vec<ArticleView>,
    pub total: i64,
}

// 同一 ID 同时用于配置快照和列表，序列化时派生类型，避免两个入口不一致。
impl Serialize for GroupView {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("kind", &crate::domain::model::conversation_type(&self.id))?;
        map.serialize_entry("id", &self.id)?;
        map.serialize_entry("name", &self.name)?;
        if let Some(v) = &self.member_count {
            map.serialize_entry("memberCount", v)?;
        }
        map.serialize_entry("selected", &self.selected)?;
        map.serialize_entry("paused", &self.paused)?;
        map.serialize_entry("policy", &self.policy)?;
        map.serialize_entry("myAliases", &self.my_aliases)?;
        if let Some(v) = &self.coverage {
            map.serialize_entry("coverage", v)?;
        }
        map.end()
    }
}

// 同一 ID 同时用于配置快照和列表，序列化时派生类型，避免两个入口不一致。
impl Serialize for CoverageView {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry(
            "conversationType",
            &crate::domain::model::conversation_type(&self.group_id),
        )?;
        map.serialize_entry("groupId", &self.group_id)?;
        map.serialize_entry("groupName", &self.group_name)?;
        map.serialize_entry("source", &self.source)?;
        if let Some(v) = &self.covered_from {
            map.serialize_entry("coveredFrom", v)?;
        }
        if let Some(v) = &self.covered_to {
            map.serialize_entry("coveredTo", v)?;
        }
        if let Some(v) = &self.last_ok_at {
            map.serialize_entry("lastOkAt", v)?;
        }
        if let Some(v) = &self.last_error {
            map.serialize_entry("lastError", v)?;
        }
        map.serialize_entry("gaps", &self.gaps)?;
        map.end()
    }
}
