//! 领域结构体（设计文档 4.2 的唯一落点）。
//!
//! 命名纪律：Rust 用 `snake_case`，对外序列化统一 `camelCase`（`#[serde(rename_all)]`），
//! 字段名与 `src/ipc/contract.ts` 逐字段同名同义。

use serde::{Deserialize, Serialize};

use crate::util::normalize_title;

/// 数据来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Builtin,
    Import,
    Playback,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::Import => "import",
            Self::Playback => "playback",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "import" => Self::Import,
            "playback" => Self::Playback,
            _ => Self::Builtin,
        }
    }
}

/// 统一消息结构（三个数据源共用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawMessage {
    pub server_id: Option<String>,
    pub group_id: String,
    pub group_name: String,
    /// ISO8601 + 本地偏移
    pub sent_at: String,
    /// ISO8601 Z
    pub sent_at_utc: String,
    pub sender_id: Option<String>,
    pub sender_name: Option<String>,
    pub type_code: i64,
    pub type_full: Option<i64>,
    pub is_system: bool,
    pub is_pat: bool,
    pub text: String,
    pub text_decoded: bool,
    pub quote_key: Option<String>,
    pub withdraw_at: Option<String>,
    /// 唯一去重键
    pub dedupe_key: String,
    pub source: SourceKind,
    /// 形如 `message_1.db#101`
    pub local_key: Option<String>,
}

impl RawMessage {
    /// 去重键（设计文档 3.1，唯一实现）。
    ///
    /// `server_id` 非空且不为 `"0"` → `s:<server_id>`；
    /// 否则 `l:<source>:<group_id>:<local_key>`。
    pub fn build_dedupe_key(
        server_id: Option<&str>,
        source: SourceKind,
        group_id: &str,
        local_key: Option<&str>,
    ) -> String {
        match server_id.map(str::trim) {
            Some(id) if !id.is_empty() && id != "0" => format!("s:{id}"),
            _ => {
                let tail = local_key.unwrap_or("unknown");
                format!("l:{}:{}:{}", source.as_str(), group_id, tail)
            }
        }
    }

    /// 补齐 `sent_at_utc`（数据源只给本地时间时用）。
    pub fn normalize_times(&mut self) {
        if self.sent_at_utc.is_empty() {
            self.sent_at_utc = crate::util::to_utc_string(&self.sent_at);
        }
        if self.sent_at.is_empty() {
            self.sent_at = crate::util::to_local_string(&self.sent_at_utc);
        }
    }

    /// 参与合并判断的原文归一键（消息视图展示用）。
    pub fn text_key(&self) -> String {
        normalize_title(&self.text)
    }
}

/// 数据源状态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStatus {
    pub available: bool,
    pub kind: SourceKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_masked: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wx_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<crate::error::AppError>,
}

/// 单群批次结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupBatch {
    pub group_id: String,
    pub group_name: String,
    /// 本批读到的最新时间（用于覆盖游标）
    pub read_to: Option<String>,
    pub inserted: usize,
    pub skipped: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<crate::error::AppError>,
}

/// 缺口。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub group_id: String,
    pub from_utc: String,
    pub to_utc: String,
    pub reason: String,
}

/// 批次结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceBatch {
    pub messages: Vec<RawMessage>,
    pub per_group: Vec<GroupBatch>,
    pub gaps: Vec<Gap>,
}

/// 读取请求。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadRequest {
    pub group_ids: Vec<String>,
    /// 一批快照内不同群沿用自己的游标，避免历史群扩大新选群的首读范围。
    #[serde(default)]
    pub group_from_utc: std::collections::BTreeMap<String,String>,
    pub from_utc: Option<String>,
    pub to_utc: Option<String>,
    /// 与上次覆盖重叠的分钟数，默认 5
    pub overlap_minutes: i64,
}

impl ReadRequest {
    pub fn from_for(&self, group: &str) -> Option<&str> {
        self.group_from_utc.get(group).map(String::as_str).or(self.from_utc.as_deref())
    }

    pub fn new(group_ids: Vec<String>) -> Self {
        Self {
            group_ids,
            group_from_utc: Default::default(),
            from_utc: None,
            to_utc: None,
            overlap_minutes: 5,
        }
    }
}

/// 群规则（预筛与选群共用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupRule {
    pub group_id: String,
    pub selected: bool,
    pub paused: bool,
    pub policy: String,
    pub my_aliases: Vec<String>,
}

/// 待办来源角色。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceRole {
    Primary,
    Reschedule,
    Completion,
    Transfer,
    Withdraw,
    Rebuilt,
}

impl SourceRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Primary => "primary",
            Self::Reschedule => "reschedule",
            Self::Completion => "completion",
            Self::Transfer => "transfer",
            Self::Withdraw => "withdraw",
            Self::Rebuilt => "rebuilt",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "reschedule" => Self::Reschedule,
            "completion" => Self::Completion,
            "transfer" => Self::Transfer,
            "withdraw" => Self::Withdraw,
            "rebuilt" => Self::Rebuilt,
            _ => Self::Primary,
        }
    }
}

/// 待办来源。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoSource {
    pub msg_dedupe_key: String,
    pub role: SourceRole,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent_at_utc: Option<String>,
}

/// 待办事件。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoEvent {
    pub kind: String,
    pub at: String,
    pub payload: serde_json::Value,
}

/// 来源（assigned / myPromise / followUp / manual / rebuilt）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    Assigned,
    MyPromise,
    FollowUp,
    Manual,
    Rebuilt,
}

impl Origin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Assigned => "assigned",
            Self::MyPromise => "myPromise",
            Self::FollowUp => "followUp",
            Self::Manual => "manual",
            Self::Rebuilt => "rebuilt",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "myPromise" => Self::MyPromise,
            "followUp" => Self::FollowUp,
            "manual" => Self::Manual,
            "rebuilt" => Self::Rebuilt,
            _ => Self::Assigned,
        }
    }

    /// 属于「待我处理」的三种来源。
    pub fn is_mine_bucket(self) -> bool {
        matches!(
            self,
            Self::Assigned | Self::MyPromise | Self::Manual | Self::Rebuilt
        )
    }
}

/// 归属对象。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OwnerKind {
    Me,
    Other,
    Unknown,
}

impl OwnerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Me => "me",
            Self::Other => "other",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "me" => Self::Me,
            "other" => Self::Other,
            _ => Self::Unknown,
        }
    }
}

/// 状态机。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TodoStatus {
    Open,
    ConfirmPending,
    SuspectDone,
    SuspectTransferred,
    Done,
    Closed,
    Rejected,
    Archived,
}

impl TodoStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::ConfirmPending => "confirmPending",
            Self::SuspectDone => "suspectDone",
            Self::SuspectTransferred => "suspectTransferred",
            Self::Done => "done",
            Self::Closed => "closed",
            Self::Rejected => "rejected",
            Self::Archived => "archived",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "confirmPending" => Self::ConfirmPending,
            "suspectDone" => Self::SuspectDone,
            "suspectTransferred" => Self::SuspectTransferred,
            "done" => Self::Done,
            "closed" => Self::Closed,
            "rejected" => Self::Rejected,
            "archived" => Self::Archived,
            _ => Self::Open,
        }
    }

    /// 是否为「还活着」的状态（唯一索引只看这些）。
    pub fn is_active(self) -> bool {
        !matches!(
            self,
            Self::Done | Self::Closed | Self::Rejected | Self::Archived
        )
    }
}

/// 分组桶。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Bucket {
    Mine,
    FollowUp,
    Confirm,
    Earlier,
    Archived,
}

impl Bucket {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mine => "mine",
            Self::FollowUp => "followUp",
            Self::Confirm => "confirm",
            Self::Earlier => "earlier",
            Self::Archived => "archived",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "mine" => Some(Self::Mine),
            "followUp" => Some(Self::FollowUp),
            "confirm" => Some(Self::Confirm),
            "earlier" => Some(Self::Earlier),
            "archived" => Some(Self::Archived),
            _ => None,
        }
    }

    pub const ALL: [Bucket; 5] = [
        Bucket::Mine,
        Bucket::FollowUp,
        Bucket::Confirm,
        Bucket::Earlier,
        Bucket::Archived,
    ];
}

/// 时效等级。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Urgency {
    Normal,
    High,
}

impl Urgency {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::High => "high",
        }
    }

    pub fn from_str(value: &str) -> Self {
        match value {
            "high" => Self::High,
            _ => Self::Normal,
        }
    }
}

/// 待办（对应 `todo` 表一行）。
#[derive(Debug, Clone)]
pub struct Todo {
    pub id: String,
    pub account_id: String,
    pub group_id: Option<String>,
    pub title: String,
    pub action_text: Option<String>,
    pub origin: Origin,
    pub owner_kind: OwnerKind,
    pub owner_name: Option<String>,
    pub status: TodoStatus,
    pub bucket: Bucket,
    pub due_at_utc: Option<String>,
    pub due_at_local: Option<String>,
    pub due_has_clock: bool,
    pub due_raw: Option<String>,
    pub remind_at_utc: Option<String>,
    pub postpone_until_utc: Option<String>,
    pub urgency: Urgency,
    pub priority: i64,
    pub must_read: bool,
    pub model_confirmed: bool,
    pub confidence: Option<f64>,
    pub merge_key: Option<String>,
    pub dedupe_hash: String,
    pub pinned_note: bool,
    pub sort_key: f64,
    pub created_at: String,
    pub updated_at: String,
    pub done_at: Option<String>,
    pub done_by: Option<String>,
    pub last_action_at: String,
    pub archive_before: Option<String>,
    pub merged_into: Option<String>,
    pub closed_reason: Option<String>,
    pub sources: Vec<TodoSource>,
}

/// 解析出的截止时间。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedDue {
    pub date: chrono::NaiveDate,
    pub time: Option<chrono::NaiveTime>,
    pub has_clock: bool,
    pub raw: String,
    pub confidence: u8,
}

/// 归属判定结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Attribution {
    /// 指派给我
    Assigned,
    /// 我承诺的
    MyPromise,
    /// 需跟进（别人负责，我要跟）
    FollowUp,
    /// 无法判断，进待确认
    Confirm,
}

impl Attribution {
    pub fn origin(self) -> Origin {
        match self {
            Self::Assigned => Origin::Assigned,
            Self::MyPromise => Origin::MyPromise,
            Self::FollowUp => Origin::FollowUp,
            Self::Confirm => Origin::Assigned,
        }
    }
}

/// 拒绝/忽略规则（对应 `reject_rule`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectRule {
    pub id: String,
    pub kind: String,
    pub group_id: Option<String>,
    pub pattern: Option<String>,
    pub scope: String,
    pub created_at: String,
    pub revoked_at: Option<String>,
}

/// 模型合并意图。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeHint {
    New,
    Reschedule,
    Duplicate,
    Complete,
    TransferOut,
    Split,
}

/// 模型输出的单条待办。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelItem {
    pub action: String,
    pub owner_kind: String,
    #[serde(default)]
    pub owner_name: Option<String>,
    pub attribution: String,
    #[serde(default)]
    pub due_raw: Option<String>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub due_time: Option<String>,
    #[serde(default)]
    pub due_confidence: Option<f64>,
    #[serde(default = "default_urgency_string")]
    pub urgency: String,
    #[serde(default)]
    pub must_read: bool,
    pub primary_msg_dedupe_key: String,
    #[serde(default)]
    pub evidence_msg_dedupe_keys: Vec<String>,
    #[serde(default)]
    pub merge_target_todo_id: Option<String>,
    #[serde(default = "default_merge_hint_string")]
    pub merge_hint: String,
    #[serde(default = "default_confidence")]
    pub confidence: f64,
}

fn default_urgency_string() -> String {
    "normal".to_string()
}

fn default_merge_hint_string() -> String {
    "new".to_string()
}

fn default_confidence() -> f64 {
    0.5
}

/// 模型输出的「已完成」判定。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    pub todo_id: String,
    pub evidence_msg_dedupe_key: String,
    #[serde(default = "default_confidence")]
    pub confidence: f64,
}

/// 模型整体输出。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOutput {
    #[serde(default)]
    pub items: Vec<ModelItem>,
    #[serde(default)]
    pub completions: Vec<Completion>,
    #[serde(default)]
    pub notes: Option<String>,
}

/// 识别上下文（最小上下文窗口）。
#[derive(Debug, Clone)]
pub struct Context {
    pub group_id: String,
    pub group_name: String,
    pub my_aliases: Vec<String>,
    pub messages: Vec<RawMessage>,
    /// 仅用于解释指代的前文，不能独立建单或完成事项。
    pub references: Vec<RawMessage>,
    /// 可合并的目标待办（供模型引用）
    pub candidate_todos: Vec<(String, String)>,
}

/// 灵动岛视图。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandView {
    pub state: String,
    pub anchor: String,
    pub pending_count: i64,
    pub mine_count: i64,
    pub follow_up_count: i64,
    pub confirm_count: i64,
    pub overdue_count: i64,
    pub reading: bool,
    pub paused: bool,
    pub model_pending: i64,
    pub conn: String,
    pub top_priority: TopPriority,
}

/// 岛首行优先级。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopPriority {
    pub kind: String,
    pub text: String,
    pub tone: String,
}

impl Default for IslandView {
    fn default() -> Self {
        Self {
            state: "strip".to_string(),
            anchor: "top".to_string(),
            pending_count: 0,
            mine_count: 0,
            follow_up_count: 0,
            confirm_count: 0,
            overdue_count: 0,
            reading: false,
            paused: false,
            model_pending: 0,
            conn: "disconnected".to_string(),
            top_priority: TopPriority {
                kind: "empty".to_string(),
                text: "暂无待办".to_string(),
                tone: "neutral".to_string(),
            },
        }
    }
}

pub fn conversation_type(id: &str) -> &'static str {
    if id.ends_with("@chatroom") {
        "group"
    } else {
        "private"
    }
}
