//! 预置配置与默认设置。
//!
//! `resources/preset.json` 由 `include_str!` 编入二进制，**不含任何密钥**。
//! 允许用户/管理员覆盖的项（服务地址、模型、超时）落到 `setting` 表，读取时覆盖预置值。

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult, ErrCode};

/// 团队预置（编译期固化）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    #[serde(default = "default_schema_version")]
    pub schema_version: i64,
    #[serde(default = "default_name")]
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default = "default_update_url")]
    pub update_url: String,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    #[serde(default = "default_retries")]
    pub max_retries: u32,
    #[serde(default = "default_batch_max")]
    pub batch_max_messages: usize,
    #[serde(default = "default_chars")]
    pub batch_max_chars: usize,
    #[serde(default = "default_concurrency")]
    pub max_concurrency: usize,
    #[serde(default = "default_radius")]
    pub context_window_radius: usize,
    #[serde(default)]
    pub pricing: Pricing,
    #[serde(default)]
    pub read: ReadPreset,
    #[serde(default)]
    pub notice: String,
}

/// 价目（本机估算用，单位：微元 / 千 token）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pricing {
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    /// 每 1K 计量单位（即 1K tokens，按约 4 字符 1 单位估算）的输入成本，微元。
    pub input_per_k_micro: i64,
    #[serde(default)]
    /// 每 1K 计量单位的输出成本，微元。
    pub output_per_k_micro: i64,
}

/// 读取节奏预置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadPreset {
    #[serde(default = "default_first_days")]
    pub default_first_days: i64,
    #[serde(default = "default_interval")]
    pub scheduled_interval_minutes: i64,
    #[serde(default = "default_overlap")]
    pub overlap_minutes: i64,
    #[serde(default = "default_boot_delay")]
    pub boot_delay_seconds: i64,
}

impl Default for ReadPreset {
    fn default() -> Self {
        Self {
            default_first_days: default_first_days(),
            scheduled_interval_minutes: default_interval(),
            overlap_minutes: default_overlap(),
            boot_delay_seconds: default_boot_delay(),
        }
    }
}

fn default_schema_version() -> i64 {
    1
}
fn default_name() -> String {
    "WePulse 团队预置".to_string()
}
fn default_timeout() -> u64 {
    30_000
}
fn default_retries() -> u32 {
    2
}
fn default_chars() -> usize {
    12000
}
fn default_concurrency() -> usize {
    3
}
fn default_batch_max() -> usize {
    40
}
fn default_radius() -> usize {
    4
}
fn default_currency() -> String {
    "CNY".to_string()
}
fn default_first_days() -> i64 {
    3
}
fn default_interval() -> i64 {
    15
}
fn default_overlap() -> i64 {
    5
}
fn default_boot_delay() -> i64 {
    60
}
fn default_update_url() -> String {
    "https://moonzj.com/wepulse/latest.json".to_string()
}

impl Preset {
    /// 载入编译期预置。解析失败属于构建期问题，直接给出明确错误。
    pub fn load() -> AppResult<Self> {
        let raw = include_str!("../resources/preset.json");
        serde_json::from_str(raw).map_err(|error| {
            AppError::new(ErrCode::Unknown).detail(format!("preset.json 解析失败：{error}"))
        })
    }
}

/// 默认设置值（用户未改过时使用）。
pub struct Defaults;

impl Defaults {
    pub const READ_MODE: &'static str = "scheduled";
    pub const FIRST_DAYS: i64 = 3;
    pub const INTERVAL_MINUTES: i64 = 15;
    pub const REMIND_ENABLED: bool = true;
    pub const REMIND_LEAD_MINUTES: i64 = 30;
    pub const HIGH_URGENCY_CARD: bool = false;
    pub const WORK_START: &'static str = "09:00";
    pub const OFF_WORK: &'static str = "18:00";
    pub const DISPLAY_MODE: &'static str = "island";
    pub const ISLAND_ANCHOR: &'static str = "top";
    pub const ISLAND_OFFSET: i64 = 0;
    pub const ONBOARD_STEP: i64 = 0;
    /// 30 天保留、7 天沉底（设计文档 3.3）。
    pub const EARLIER_AFTER_DAYS: i64 = 7;
    pub const ARCHIVE_DONE_AFTER_DAYS: i64 = 30;
}

/// 设置键（`setting` 表的 key 常量，避免散落字符串）。
pub mod keys {
    pub const ONBOARD_STEP: &str = "onboard.step";
    pub const LOCAL_LIST: &str = "onboard.localList";
    pub const ONBOARD_DONE: &str = "onboard.done";
    pub const READ_MODE: &str = "read.mode";
    pub const READ_INTERVAL: &str = "read.intervalMinutes";
    pub const READ_FIRST_DAYS: &str = "read.firstDays";
    pub const MY_ALIASES: &str = "identity.myAliases";
    pub const REMIND_ENABLED: &str = "reminders.enabled";
    pub const REMIND_LEAD: &str = "reminders.leadMinutes";
    pub const REMIND_CARD: &str = "reminders.highUrgencyCard";
    pub const DND_FROM: &str = "reminders.dndFrom";
    pub const DND_TO: &str = "reminders.dndTo";
    pub const WORK_START: &str = "reminders.workStart";
    pub const OFF_WORK: &str = "reminders.offWork";
    pub const DISPLAY_MODE: &str = "display.mode";
    pub const ISLAND_PINNED: &str = "display.pinned";
    pub const REDUCE_MOTION: &str = "display.reduceMotion";
    pub const ISLAND_ANCHOR: &str = "ui.island.anchor";
    pub const ISLAND_SCREEN: &str = "ui.island.screen";
    pub const LIST_BOUNDS: &str = "ui.list.bounds";
    pub const ISLAND_OFFSET: &str = "ui.island.offset";
    pub const NOTICE_MODEL: &str = "privacy.modelNoticeAccepted";
    pub const NOTICE_WX: &str = "privacy.wxRiskAccepted";
    pub const MODEL: &str = "advanced.model";
    pub const BASE_URL: &str = "advanced.baseUrl";
    pub const PROTOCOL: &str = "advanced.protocol";
    pub const KEY_VERIFIED_SOURCE: &str = "key.verifiedSource";
    pub const UPDATE_URL: &str = "advanced.updateUrl";
    pub const UPDATE_IGNORED_VERSION: &str = "update.ignoredVersion";
    pub const CAP_DAILY: &str = "usage.capDailyCalls";
    pub const CAP_MONTHLY: &str = "usage.capMonthlyCalls";
    pub const NOTIFY_PAUSED_UNTIL: &str = "notify.pausedUntil";
    pub const KEY_LAST_TEST: &str = "key.lastTest";
    pub const SCHED_LAST_RUN: &str = "sched.lastRunAt";
    /// 用户在设置里手动指定的微信数据根（`...\xwechat_files`；空串 = 未指定）。
    pub const WX_STORAGE_ROOT: &str = "wx.storageRoot";
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 预置文件可解析且不含密钥() {
        let preset = Preset::load().expect("preset.json 应可解析");
        assert_eq!(preset.base_url, "https://aiping.cn/api/v1");
        assert_eq!(preset.model, "Hy4-Flash");
        let raw = include_str!("../resources/preset.json");
        assert!(!raw.to_lowercase().contains("sk-"), "预置文件不得包含密钥");
        assert!(!raw.contains("api_key"), "预置文件不得包含密钥字段");
    }
}
