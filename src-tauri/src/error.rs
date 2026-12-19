//! 统一错误：`ErrCode` + 日常用语 + 唯一下一步。
//!
//! 与 `src/lib/labels.ts`、`src/ipc/contract.ts` 的 `ErrCode` 双向同源（设计文档 5.3）。
//! 界面只展示 `user_message` 与 `next_action`；`detail` 仅供诊断，且调用方必须自行脱敏
//! （禁止放入群名、聊天原文、密钥）。

use serde::{Deserialize, Serialize};

/// 错误码。序列化为 `SCREAMING_SNAKE_CASE`，与 TS 侧字面量一一对应。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrCode {
    WxNotLoggedIn,
    WxVersionUnsupported,
    WxKeyUnavailable,
    WxDbLocked,
    WxSnapshotFailed,
    WxSchemaUnsupported,
    WxBlockedBySecurity,
    WxNoLocalRecord,
    WeflowNotReady,
    WeflowAuthRequired,
    WeflowPermissionDenied,
    ModelNoKey,
    ModelAuth,
    ModelBalance,
    ModelRateLimit,
    ModelTimeout,
    ModelBadOutput,
    QuotaLocalCap,
    DbError,
    NotFound,
    InvalidArg,
    Cancelled,
    Unknown,
}

impl ErrCode {
    /// 对外文本形式（SCREAMING_SNAKE_CASE，与 `contract.ts` 的 `ErrCode` 一致）。
    ///
    /// 存储与诊断一律用它，**不要**用 `format!("{:?}")`（那是 Rust 变体名，会和前端漂移）。
    pub fn as_text(self) -> String {
        serde_json::to_value(self)
            .ok()
            .and_then(|value| value.as_str().map(|text| text.to_string()))
            .unwrap_or_else(|| "UNKNOWN".to_string())
    }

    /// 日常用语原因（设计文档 5.3）。
    pub fn user_message(self) -> &'static str {
        match self {
            Self::WxNotLoggedIn => "请先打开并登录电脑版微信",
            Self::WxVersionUnsupported => "当前微信版本暂不支持",
            Self::WxKeyUnavailable => "当前环境暂不支持自动读取微信记录",
            Self::WxDbLocked => "微信正在使用记录文件，稍后再读",
            Self::WxSnapshotFailed => "读取微信记录时出错",
            Self::WxSchemaUnsupported => "这个微信版本的数据结构暂不支持",
            Self::WxBlockedBySecurity => "读取被系统安全软件拦截",
            Self::WxNoLocalRecord => "本机还没有这个群的记录",
            Self::WeflowNotReady => "未连上 WeFlow，请确认本机服务已开启",
            Self::WeflowAuthRequired => "WeFlow 应用凭据无效、已过期或已撤销",
            Self::WeflowPermissionDenied => "WeFlow 授权范围不足",
            Self::ModelNoKey => "还没有填写密钥",
            Self::ModelAuth => "密钥不对",
            Self::ModelBalance => "API 余额不足，请充值后重试",
            Self::ModelRateLimit => "识别服务太忙，稍后自动重试",
            Self::ModelTimeout => "识别服务没有响应",
            Self::ModelBadOutput => "识别结果不可用，已转本地规则",
            Self::QuotaLocalCap => "已达到今日估算上限",
            Self::DbError => "本地数据读写失败",
            Self::NotFound => "找不到这条内容",
            Self::InvalidArg => "填写的内容不合规",
            Self::Cancelled => "这次读取已取消",
            Self::Unknown => "出了点问题",
        }
    }

    /// 唯一下一步（设计文档 5.3）。
    pub fn next_action(self) -> &'static str {
        match self {
            Self::WxNotLoggedIn => "登录后点「重新检测」",
            Self::WxVersionUnsupported => "复制诊断信息发给管理员",
            Self::WxKeyUnavailable => "复制诊断信息发给管理员",
            Self::WxDbLocked => "复制诊断信息发给管理员",
            Self::WxSnapshotFailed => "复制诊断信息发给管理员",
            Self::WxSchemaUnsupported => "复制诊断信息发给管理员",
            Self::WxBlockedBySecurity => "复制诊断信息发给管理员（手工待办不受影响）",
            Self::WxNoLocalRecord => "先在电脑版微信里打开该群，等同步后重试",
            Self::WeflowNotReady => "确认本机服务已启动后再核对",
            Self::WeflowAuthRequired => "请在 WeFlow 中检查应用凭据后重新核对",
            Self::WeflowPermissionDenied => "请在 WeFlow 中确认账号、目标群和消息分页权限",
            Self::ModelNoKey => "到「密钥与用量」粘贴密钥并点「测试」",
            Self::ModelAuth => "重新复制密钥后再试",
            Self::ModelBalance => "充值后点「重试待分析」",
            Self::ModelRateLimit => "无需操作，积压会自动补",
            Self::ModelTimeout => "稍后自动重试",
            Self::ModelBadOutput => "无需操作，可点「重试待分析」",
            Self::QuotaLocalCap => "调整上限或明天自动恢复",
            Self::DbError => "重新打开应用再试一次",
            Self::NotFound => "刷新后再看一次列表",
            Self::InvalidArg => "按提示改一下再保存",
            Self::Cancelled => "需要时再点一次「立即读取」",
            Self::Unknown => "复制诊断信息发给管理员",
        }
    }

    /// 是否值得自动重试。
    pub fn retryable(self) -> bool {
        matches!(
            self,
            Self::ModelRateLimit | Self::ModelTimeout | Self::WxDbLocked | Self::WeflowNotReady
        )
    }
}

/// 对外统一错误对象。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrCode,
    pub user_message: String,
    pub next_action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub retryable: bool,
}

impl AppError {
    /// 按码构造，文案取自 `ErrCode` 的单一事实源。
    pub fn new(code: ErrCode) -> Self {
        Self {
            code,
            user_message: code.user_message().to_string(),
            next_action: code.next_action().to_string(),
            detail: None,
            retryable: code.retryable(),
        }
    }

    /// 附诊断细节（调用方负责脱敏）。
    pub fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// 便捷构造。
    pub fn code(code: ErrCode) -> Self {
        Self::new(code)
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.detail.as_deref() {
            Some(detail) => write!(f, "{:?}({detail})", self.code),
            None => write!(f, "{:?}", self.code),
        }
    }
}

impl std::error::Error for AppError {}

impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(ErrCode::DbError).detail(error.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(error: serde_json::Error) -> Self {
        Self::new(ErrCode::InvalidArg).detail(error.to_string())
    }
}

impl From<chrono::ParseError> for AppError {
    fn from(error: chrono::ParseError) -> Self {
        Self::new(ErrCode::InvalidArg).detail(error.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self::new(ErrCode::DbError).detail(error.to_string())
    }
}

impl From<tauri::Error> for AppError {
    fn from(error: tauri::Error) -> Self {
        Self::new(ErrCode::Unknown).detail(error.to_string())
    }
}

/// 结果别名。
pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 错误码带日常用语与下一步() {
        let error = AppError::new(ErrCode::ModelNoKey);
        assert_eq!(error.user_message, "还没有填写密钥");
        assert_eq!(error.next_action, "到「密钥与用量」粘贴密钥并点「测试」");
        assert!(!error.retryable);
        assert!(AppError::new(ErrCode::ModelTimeout).retryable);
    }

    #[test]
    fn 错误码序列化为大写蛇形() {
        let json = serde_json::to_string(&ErrCode::WxKeyUnavailable).expect("序列化失败");
        assert_eq!(json, "\"WX_KEY_UNAVAILABLE\"");
    }
}
