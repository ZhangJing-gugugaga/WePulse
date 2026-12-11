//! 群迹标准 JSON 导入（高级设置）：严格校验 `metadata` 与字段类型。
//!
//! 输入格式（与群迹导出对齐，最小子集）：
//! ```json
//! { "metadata": { "accountId": "wxid_x", "groupId": "g1", "groupName": "项目群" },
//!   "messages": [ { "localKey": "...", "sentAt": "...", "senderName": "...", "text": "..." } ] }
//! ```

use serde::Deserialize;

use crate::datasource::{playback_status, MessageSource};
use crate::domain::model::{GroupBatch, RawMessage, ReadRequest, SourceBatch, SourceKind, SourceStatus};
use crate::error::{AppError, AppResult, ErrCode};

/// 导入夹具结构。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFile {
    pub metadata: ImportMetadata,
    pub messages: Vec<ImportMessage>,
}

/// 元信息。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMetadata {
    pub account_id: String,
    pub group_id: String,
    pub group_name: String,
}

/// 单条消息。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMessage {
    /// 形如 `message_1.db#101`
    pub local_key: String,
    pub sent_at: String,
    #[serde(default)]
    pub sender_name: Option<String>,
    #[serde(default)]
    pub sender_id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub type_code: Option<i64>,
    #[serde(default)]
    pub is_system: bool,
    #[serde(default)]
    pub is_pat: bool,
}

/// 解析并校验（字段缺失带字段名报 `INVALID_ARG`）。
pub fn parse(raw: &str) -> AppResult<ImportFile> {
    let file: ImportFile = serde_json::from_str(raw).map_err(|error| {
        AppError::new(ErrCode::InvalidArg).detail(format!("字段不合规：{error}"))
    })?;
    if file.metadata.group_id.trim().is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("metadata.groupId 不能为空"));
    }
    if file.metadata.group_name.trim().is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("metadata.groupName 不能为空"));
    }
    if file.messages.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("messages 不能为空"));
    }
    for (index, message) in file.messages.iter().enumerate() {
        if message.local_key.trim().is_empty() {
            return Err(AppError::new(ErrCode::InvalidArg)
                .detail(format!("messages[{index}].localKey 不能为空")));
        }
        if crate::util::parse_iso_utc(&message.sent_at).is_none() {
            return Err(AppError::new(ErrCode::InvalidArg)
                .detail(format!("messages[{index}].sentAt 不是合法时间")));
        }
        if message.text.trim().is_empty() {
            return Err(AppError::new(ErrCode::InvalidArg)
                .detail(format!("messages[{index}].text 不能为空")));
        }
    }
    Ok(file)
}

/// 转为统一消息。
pub fn to_batch(file: &ImportFile) -> SourceBatch {
    let mut batch = SourceBatch::default();
    let mut messages = Vec::with_capacity(file.messages.len());
    for message in &file.messages {
        let mut raw = RawMessage {
            server_id: None,
            group_id: file.metadata.group_id.clone(),
            group_name: file.metadata.group_name.clone(),
            sent_at: message.sent_at.clone(),
            sent_at_utc: String::new(),
            sender_id: message.sender_id.clone(),
            sender_name: message.sender_name.clone(),
            type_code: message.type_code.unwrap_or(1),
            type_full: None,
            is_system: message.is_system,
            is_pat: message.is_pat,
            text: message.text.clone(),
            text_decoded: true,
            quote_key: None,
            withdraw_at: None,
            dedupe_key: String::new(),
            source: SourceKind::Import,
            local_key: Some(message.local_key.clone()),
        };
        raw.normalize_times();
        raw.dedupe_key = RawMessage::build_dedupe_key(
            None,
            SourceKind::Import,
            &raw.group_id,
            raw.local_key.as_deref(),
        );
        messages.push(raw);
    }
    let read_to = messages.iter().map(|message| message.sent_at_utc.clone()).max();
    batch.per_group.push(GroupBatch {
        group_id: file.metadata.group_id.clone(),
        group_name: file.metadata.group_name.clone(),
        read_to,
        inserted: 0,
        skipped: 0,
        error: None,
    });
    batch.messages = messages;
    batch
}

/// 从路径导入（管理员高级设置里选文件）。
pub struct JsonImportSource {
    pub path: std::path::PathBuf,
}

impl MessageSource for JsonImportSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Import
    }

    fn detect(&self) -> SourceStatus {
        let mut status = playback_status();
        status.kind = SourceKind::Import;
        status.storage_root = self.path.parent().map(|path| path.display().to_string());
        status.account_masked = None;
        status
    }

    fn read(&self, request: &ReadRequest) -> AppResult<SourceBatch> {
        let raw = std::fs::read_to_string(&self.path)
            .map_err(|error| AppError::new(ErrCode::InvalidArg).detail(error.to_string()))?;
        let file = parse(&raw)?;
        if !request.group_ids.is_empty() && !request.group_ids.contains(&file.metadata.group_id) {
            return Ok(SourceBatch::default());
        }
        Ok(to_batch(&file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "metadata": { "accountId": "wxid_demo", "groupId": "g-import", "groupName": "导入群" },
      "messages": [
        { "localKey": "message_1.db#1", "sentAt": "2026-12-12T10:00:00+08:00",
          "senderName": "张三", "text": "小寇，明天上午十点前把周报发群里" }
      ]
    }"#;

    #[test]
    fn 导入与回放去重键口径一致() {
        let file = parse(SAMPLE).expect("解析");
        let batch = to_batch(&file);
        assert_eq!(batch.messages.len(), 1);
        let key = &batch.messages[0].dedupe_key;
        assert_eq!(key, "l:import:g-import:message_1.db#1");
        assert_eq!(batch.messages[0].sent_at_utc, "2026-12-12T02:00:00Z");
    }

    #[test]
    fn 字段不合规报出字段名() {
        let broken = SAMPLE.replace("\"groupName\": \"导入群\"", "\"groupName\": \"\"");
        let error = parse(&broken).expect_err("应报错");
        assert_eq!(error.code, ErrCode::InvalidArg);
        assert!(error.detail.unwrap_or_default().contains("groupName"));
    }
}
