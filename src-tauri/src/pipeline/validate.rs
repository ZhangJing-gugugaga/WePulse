//! 模型输出结构校验：字段、枚举、置信度范围、未知 message id 拒绝。
//!
//! 原则：**宁可降级也不写脏数据**。校验失败整体报 `MODEL_BAD_OUTPUT` 进待分析队列。

use std::collections::HashSet;

use crate::domain::model::{MergeHint, ModelItem, ModelOutput};
use crate::error::{AppError, AppResult, ErrCode};

/// 校验输入：允许的 message 键与待办 id。
#[derive(Debug, Clone, Default)]
pub struct ValidateScope {
    pub message_keys: HashSet<String>,
    pub todo_ids: HashSet<String>,
}

/// 校验并清理输出。
pub fn validate(output: &ModelOutput, scope: &ValidateScope) -> AppResult<ModelOutput> {
    let mut cleaned = ModelOutput {
        items: Vec::new(),
        completions: Vec::new(),
        notes: output.notes.clone(),
    };

    for item in &output.items {
        validate_item(item, scope)?;
        // 未知 message 键直接丢弃该条（不是整批失败：模型可能多给了一条）
        if !scope.message_keys.contains(&item.primary_msg_dedupe_key) {
            tracing::warn!("模型返回了未知的消息键，丢弃该条待办");
            continue;
        }
        let mut item = item.clone();
        item.evidence_msg_dedupe_keys
            .retain(|key| scope.message_keys.contains(key));
        if let Some(target) = item.merge_target_todo_id.clone() {
            if !scope.todo_ids.contains(&target) {
                if matches!(item.merge_hint.as_str(), "complete" | "transfer_out" | "reschedule") {
                    continue;
                }
                item.merge_target_todo_id = None;
                item.merge_hint = MergeHint::New
                    .to_string_hint();
            }
        }
        cleaned.items.push(item);
    }

    for completion in &output.completions {
        if !scope.todo_ids.contains(&completion.todo_id) {
            continue;
        }
        if !scope.message_keys.contains(&completion.evidence_msg_dedupe_key) {
            continue;
        }
        if !(0.0..=1.0).contains(&completion.confidence) {
            return Err(AppError::new(ErrCode::ModelBadOutput).detail("completion.confidence 越界"));
        }
        cleaned.completions.push(completion.clone());
    }

    Ok(cleaned)
}

impl MergeHint {
    /// 序列化成模型输出里的枚举字符串。
    pub fn to_string_hint(self) -> String {
        match self {
            Self::New => "new",
            Self::Reschedule => "reschedule",
            Self::Duplicate => "duplicate",
            Self::Complete => "complete",
            Self::TransferOut => "transfer_out",
            Self::Split => "split",
        }
        .to_string()
    }
}

fn validate_item(item: &ModelItem, _scope: &ValidateScope) -> AppResult<()> {
    if item.action.trim().is_empty() {
        return Err(AppError::new(ErrCode::ModelBadOutput).detail("action 为空"));
    }
    if item.action.chars().count() > 120 {
        return Err(AppError::new(ErrCode::ModelBadOutput).detail("action 超过 120 字"));
    }
    match item.owner_kind.as_str() {
        "me" | "other" | "unknown" => {}
        other => {
            return Err(AppError::new(ErrCode::ModelBadOutput).detail(format!("ownerKind 非法：{other}")))
        }
    }
    match item.attribution.as_str() {
        "assigned" | "myPromise" | "followUp" | "confirm" => {}
        other => {
            return Err(AppError::new(ErrCode::ModelBadOutput)
                .detail(format!("attribution 非法：{other}")))
        }
    }
    match item.urgency.as_str() {
        "normal" | "high" => {}
        other => {
            return Err(AppError::new(ErrCode::ModelBadOutput).detail(format!("urgency 非法：{other}")))
        }
    }
    match item.merge_hint.as_str() {
        "new" | "reschedule" | "duplicate" | "complete" | "transfer_out" | "split" => {}
        other => {
            return Err(AppError::new(ErrCode::ModelBadOutput)
                .detail(format!("mergeHint 非法：{other}")))
        }
    }
    if !(0.0..=1.0).contains(&item.confidence) {
        return Err(AppError::new(ErrCode::ModelBadOutput).detail("confidence 越界"));
    }
    if let Some(value) = item.due_confidence {
        if !(0.0..=1.0).contains(&value) {
            return Err(AppError::new(ErrCode::ModelBadOutput).detail("dueConfidence 越界"));
        }
    }
    if item.primary_msg_dedupe_key.trim().is_empty() {
        return Err(AppError::new(ErrCode::ModelBadOutput).detail("缺少 primaryMsgDedupeKey"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::{ModelItem, ModelOutput};

    fn item(key: &str) -> ModelItem {
        ModelItem {
            action: "交周报".to_string(),
            owner_kind: "me".to_string(),
            owner_name: None,
            attribution: "assigned".to_string(),
            due_raw: Some("明天上午十点前".to_string()),
            due_date: None,
            due_time: None,
            due_confidence: Some(0.9),
            urgency: "normal".to_string(),
            must_read: false,
            primary_msg_dedupe_key: key.to_string(),
            evidence_msg_dedupe_keys: vec![],
            merge_target_todo_id: None,
            merge_hint: "new".to_string(),
            confidence: 0.8,
        }
    }

    fn scope() -> ValidateScope {
        ValidateScope {
            message_keys: ["s:1".to_string()].into_iter().collect(),
            todo_ids: ["t1".to_string()].into_iter().collect(),
        }
    }

    #[test]
    fn 正常输出通过() {
        let output = ModelOutput {
            items: vec![item("s:1")],
            completions: vec![],
            notes: None,
        };
        let cleaned = validate(&output, &scope()).expect("应通过");
        assert_eq!(cleaned.items.len(), 1);
    }

    #[test]
    fn 未知消息键被丢弃而不是整批失败() {
        let output = ModelOutput {
            items: vec![item("s:1"), item("s:999")],
            completions: vec![],
            notes: None,
        };
        let cleaned = validate(&output, &scope()).expect("应通过");
        assert_eq!(cleaned.items.len(), 1);
    }

    #[test]
    fn 未知合并目标被清空并降级为新() {
        let mut broken = item("s:1");
        broken.merge_target_todo_id = Some("bogus".to_string());
        broken.merge_hint = "duplicate".to_string();
        let output = ModelOutput {
            items: vec![broken],
            completions: vec![],
            notes: None,
        };
        let cleaned = validate(&output, &scope()).expect("应通过");
        assert!(cleaned.items[0].merge_target_todo_id.is_none());
        assert_eq!(cleaned.items[0].merge_hint, "new");
    }

    #[test]
    fn 枚举非法或置信度越界整批失败() {
        for mutate in [
            |item: &mut ModelItem| item.owner_kind = "nobody".to_string(),
            |item: &mut ModelItem| item.attribution = "maybe".to_string(),
            |item: &mut ModelItem| item.urgency = "urgent".to_string(),
            |item: &mut ModelItem| item.merge_hint = "merge".to_string(),
            |item: &mut ModelItem| item.confidence = 1.5,
            |item: &mut ModelItem| item.action = "".to_string(),
        ] {
            let mut broken = item("s:1");
            mutate(&mut broken);
            let output = ModelOutput {
                items: vec![broken],
                completions: vec![],
                notes: None,
            };
            let error = validate(&output, &scope()).expect_err("应失败");
            assert_eq!(error.code, ErrCode::ModelBadOutput);
        }
    }
}
