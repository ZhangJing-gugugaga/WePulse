//! 数据源出口：`MessageSource` trait、统一 `RawMessage`、去重键。
//!
//! 三个实现必须产出**同一份** `RawMessage` 语义，`dedupe_key` 规则一致（设计文档 3.1），
//! 这样同一份夹具经不同数据源进入，落库后不会重复。

pub mod chat_file;
pub mod json_import;
pub mod playback;
pub mod wechat;
pub mod weflow;

use crate::domain::model::{ReadRequest, SourceBatch, SourceKind, SourceStatus};
use crate::error::AppResult;

/// 数据源统一接口。
pub trait MessageSource: Send + Sync {
    /// 来源类别。
    fn kind(&self) -> SourceKind;

    /// 探测可用性。**不允许 panic**，失败必须返回带 `reason` 的状态。
    fn detect(&self) -> SourceStatus;

    /// 读取一批消息。失败返回明确错误码，调用方保留旧游标。
    fn read(&self, request: &ReadRequest) -> AppResult<SourceBatch>;
}

/// 回放样本来源标记（界面上必须显示「回放」）。
pub fn playback_status() -> SourceStatus {
    SourceStatus {
        available: true,
        kind: SourceKind::Playback,
        account_masked: Some("回放样本".to_string()),
        wx_version: None,
        storage_root: None,
        reason: None,
    }
}
