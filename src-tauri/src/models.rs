//! 数据模型层：与 CONTRACT.md 第 2 节逐字对齐。
//!
//! 规则（来自数据建模规范）：
//! - 字段名一律 snake_case（Rust 原生命名，无需 serde rename 字段名）；
//! - 枚举取值域用 serde rename 锁死，杜绝"状态字符串自由填"；
//! - 金额字段 cost_today / cost_month / cost_limit_month 契约锁定为元（f64），
//!   原型阶段遵守契约；接入真实账目时内部改存整数分，仅在序列化边界换算，避免浮点累积误差。
//!
//! 契约变更流程：先改 CONTRACT.md 并通知前端，再改本文件。

use serde::{Deserialize, Serialize};

// ---------- 托盘状态灯（PRD 2.3：绿/黄/红/免打扰） ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrayState {
    /// 绿：正常巡检中
    Idle,
    /// 黄：正在补扫/同步中
    Thinking,
    /// 红：有新待办或异常
    Alert,
    /// 下班免打扰
    Sleeping,
}

// ---------- 系统状态（wp_get_status） ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemStatus {
    pub tray: TrayState,
    pub wechat_connected: bool,
    pub scanned_groups: i64,
    pub scanned_messages: i64,
    /// ISO 8601 时间
    pub last_scan: String,
    /// 今日消耗（人民币元）。TODO(真实接入)：内部改存整数分，防浮点累积误差
    pub cost_today: f64,
    pub cost_month: f64,
    pub cost_limit_month: f64,
    pub version: String,
}

// ---------- 回溯扫描（wp_scan_now） ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub new_todos: i64,
    pub scanned_messages: i64,
    /// 滑动窗口重合分钟（PRD 2.1：每次扫描向前带入 10-15 分钟防语义截断）
    pub window_overlap_min: i64,
    /// 本小时无事 -> 静默（PRD 四级路由：静默跳过）
    pub skipped_silent: bool,
}

// ---------- 待办看板 ----------

/// 待办状态：契约锁定为中文四档，前端左侧任务树按此分组
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TodoStatus {
    #[serde(rename = "待我处理")]
    PendingMine,
    #[serde(rename = "需跟进")]
    NeedFollowUp,
    #[serde(rename = "疑似完成")]
    SuspectedDone,
    #[serde(rename = "已归档")]
    Archived,
}

impl TodoStatus {
    /// 中文显示名（与 serde 序列化值一致，供导出渲染使用）
    pub fn status_display(&self) -> &'static str {
        match self {
            TodoStatus::PendingMine => "待我处理",
            TodoStatus::NeedFollowUp => "需跟进",
            TodoStatus::SuspectedDone => "疑似完成",
            TodoStatus::Archived => "已归档",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    High,
    Normal,
    Low,
}

/// 原始聊天上下文片段（待办卡片可展开查看）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoContextItem {
    pub sender: String,
    pub time: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub status: TodoStatus,
    pub source_group: String,
    pub source_sender: String,
    pub priority: Priority,
    /// DDL，ISO 时间；无截止为 null
    pub ddl: Option<String>,
    pub pinned: bool,
    pub context: Vec<TodoContextItem>,
}

/// wp_update_todo 的 action 取值域（契约锁定）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TodoAction {
    Done,
    Pin,
    NotMine,
    Defer,
    Archive,
}

// ---------- 话题洞察 ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Topic {
    pub id: String,
    pub title: String,
    pub group: String,
    pub consensus: Vec<String>,
    pub disagreements: Vec<String>,
    pub risks: Vec<String>,
    /// 热度 0-100
    pub heat: i64,
    pub updated: String,
}

// ---------- 人物焦点（以 wxid 为统一主键，PRD 2.4） ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Person {
    pub wxid: String,
    pub name: String,
    pub groups: Vec<String>,
    pub mentions: i64,
}

/// 跨群反复强调的内容
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonRepeatedItem {
    pub text: String,
    pub group: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonFocus {
    pub wxid: String,
    pub name: String,
    pub repeated: Vec<PersonRepeatedItem>,
    pub todos: Vec<String>,
}

// ---------- 灵感墙与知识库 ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Platform {
    #[serde(rename = "公众号")]
    WeChatOfficial,
    #[serde(rename = "B站")]
    Bilibili,
    #[serde(rename = "新闻")]
    News,
    #[serde(rename = "研报")]
    ResearchReport,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Inspiration {
    pub id: String,
    pub title: String,
    pub platform: Platform,
    pub url: String,
    /// 兴趣雷达评分 1-10（PRD 2.5：打分过滤水文）
    pub score: i64,
    pub recommend_by: String,
    pub recommend_quote: String,
    pub insight: String,
    /// 知识库归档目录（Obsidian 兼容的 Markdown 层级目录）
    pub topic_dir: String,
    pub archived: bool,
}

// ---------- 热力图 / 搜索 / 导出 / 周报 ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeatCell {
    /// YYYY-MM-DD
    pub date: String,
    /// 0-23
    pub hour: i64,
    pub group: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub id: String,
    pub group: String,
    pub sender: String,
    pub time: String,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum ExportFormat {
    #[serde(rename = "md")]
    Markdown,
    #[serde(rename = "html")]
    Html,
    #[serde(rename = "csv")]
    Csv,
}

/// wp_export 输出：文件名 + 内容字符串（写入文件由前端或后续 fs 能力决定，Rust 只产文本）
#[derive(Debug, Clone, Serialize)]
pub struct ExportedFile {
    pub filename: String,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReportPeriod {
    #[serde(rename = "week")]
    Week,
    #[serde(rename = "month")]
    Month,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Collaborator {
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    pub period: ReportPeriod,
    /// 如 "2025-12-01 ~ 2025-12-07"
    pub range: String,
    /// 本期完成的大任务
    pub done: Vec<String>,
    /// 各群核心结论
    pub conclusions: Vec<String>,
    pub top_collaborators: Vec<Collaborator>,
    /// 可直接粘贴进周报的 Markdown 草稿
    pub markdown: String,
}

// ---------- 设置中心（PRD 2.7 五类可调项，契约锁定字段） ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DockMode {
    /// 桌宠模式
    Pet,
    /// 半透明灵动岛模式（默认）
    Island,
    /// 关闭常驻仅托盘
    TrayOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sensitivity {
    /// 精简大事
    Lean,
    /// 均衡常规（默认）
    Balanced,
    /// 全面细节
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub dock_mode: DockMode,
    /// 半透明悬浮窗透明度 20-100
    pub opacity: i64,
    /// 录屏与投屏隐身保护（WDA_EXCLUDEFROMCAPTURE）
    pub screen_shield: bool,
    pub sensitivity: Sensitivity,
    /// 巡检时段（小时，0-23）
    pub scan_start: i64,
    pub scan_end: i64,
    /// 月消耗上限（元）。TODO(真实接入)：内部改存整数分
    pub cost_limit_month: f64,
    /// 自然语言兴趣雷达（PRD：大白话写下长期关注方向）
    pub interest_radar: String,
    /// 链接筛选分数阈值 1-10
    pub link_score_min: i64,
    /// 必看关键词
    pub keyword_must: Vec<String>,
    /// 屏蔽词
    pub keyword_block: Vec<String>,
}

/// wp_update_settings 的 patch：Partial<Settings>，所有字段可选，仅更新携带的字段。
/// 未知字段由 serde 默认忽略（宽松策略）；取值域校验在命令入口完成。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct SettingsPatch {
    #[serde(default)]
    pub dock_mode: Option<DockMode>,
    #[serde(default)]
    pub opacity: Option<i64>,
    #[serde(default)]
    pub screen_shield: Option<bool>,
    #[serde(default)]
    pub sensitivity: Option<Sensitivity>,
    #[serde(default)]
    pub scan_start: Option<i64>,
    #[serde(default)]
    pub scan_end: Option<i64>,
    #[serde(default)]
    pub cost_limit_month: Option<f64>,
    #[serde(default)]
    pub interest_radar: Option<String>,
    #[serde(default)]
    pub link_score_min: Option<i64>,
    #[serde(default)]
    pub keyword_must: Option<Vec<String>>,
    #[serde(default)]
    pub keyword_block: Option<Vec<String>>,
}
