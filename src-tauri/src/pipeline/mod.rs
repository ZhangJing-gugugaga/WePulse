//! 识别管线出口：`ModelClient` trait、真实 OpenAI 兼容客户端、测试夹具。
//!
//! 依赖方向：`pipeline` 依赖 `domain`、`store`、`platform`；**不得**被 `store` 反向依赖。
//!
//! 本模块是「唯一契约层」：trait 与 `ModelResult` 只在这里定义一次，
//! `model_client.rs` 只提供真实实现（`OpenAiCompatClient`），
//! `MockModel` 只作为测试夹具（**不是产品默认路径**）。

pub mod analyze;
pub mod article;
pub mod context;
pub mod model_client;
pub mod prefilter;
pub mod validate;

pub use model_client::{
    clear_credential, credential_path, resolve_credential, resolve_credential_from, save_credential,
    Credential, KeySource, OpenAiCompatClient, TestKind, TestResult, CREDENTIAL_FILE, ENV_KEY_NAME,
    MIN_KEY_LEN, REDACTED,
};

use crate::domain::model::{Context, ModelOutput};
use crate::error::{AppError, AppResult, ErrCode};

/// 一次识别的结果（含用量估算，供 `usage_counter` 记账）。
#[derive(Debug, Clone, Default)]
pub struct ModelResult {
    pub output: ModelOutput,
    pub tokens_in: i64,
    pub tokens_out: i64,
}

impl ModelResult {
    /// 从模型输出 + 用量构造。
    pub fn new(output: ModelOutput, tokens_in: i64, tokens_out: i64) -> Self {
        Self {
            output,
            tokens_in,
            tokens_out,
        }
    }

    /// 粗估 token 数：约 4 个字符 1 token（仅用于本机估算上限，真实余额以服务商返回为准）。
    pub fn estimate_tokens(chars: usize) -> i64 {
        ((chars as i64) + 3) / 4
    }
}

/// 识别客户端统一接口（真实服务与测试夹具都实现它）。
pub trait ModelClient: Send + Sync {
    /// 模型名（诊断与 `TestResult.model` 用）。
    fn model_name(&self) -> String;
    fn summarize_article(
        &self,
        _title: &str,
        _official_name: &str,
        _digest: &str,
        _body: &str,
        _source_context: &str,
    ) -> AppResult<crate::ipc::dto::ArticleSummaryContent> {
        Err(crate::error::AppError::new(crate::error::ErrCode::InvalidArg).detail("当前模型不支持文章摘要"))
    }

    /// 分析一段最小上下文。
    fn analyze(&self, context: &Context) -> AppResult<ModelResult>;

    /// 指定时间范围的回溯只分析请求内的原话。
    fn allow_references(&self) -> bool { true }

    /// 模型返回后复核应用授权。与落库共用事务，不在此回调内发起网络请求。
    fn check_commit(&self, _conn: &rusqlite::Connection, _context: &Context, _success: bool) -> AppResult<()> { Ok(()) }

    /// 连通性测试。默认实现按「未配置」处理，真实客户端会覆写。
    fn test(&self) -> TestResult {
        TestResult {
            ok: false,
            kind: TestKind::Unknown,
            message: "尚未接通识别服务".to_string(),
            next_action: "请填写并测试密钥".to_string(),
            latency_ms: None,
            model: Some(self.model_name()),
        }
    }
}

/// 仅在独立回放进程内使用，逐批按合成消息键产生预设识别结果。
/// 未登记的消息不会触发网络请求或被误标为分析成功。
pub(crate) fn playback_result(context: &Context) -> AppResult<ModelResult> {
    let mut output = ModelOutput::default();
    for message in &context.messages {
        let (action, owner, attribution, due, hint) = match message.dedupe_key.as_str() {
            "s:4101" => ("发新版报价", "me", "assigned", Some("明天上午十点前"), "new"),
            "s:4102" => ("发新版报价", "me", "assigned", Some("中午"), "reschedule"),
            "s:4201" => ("整理交接清单", "me", "assigned", None, "new"),
            "s:1001" => ("发周报", "me", "assigned", Some("明天上午十点前"), "new"),
            "s:1003" => ("处理报错并给结论", "me", "myPromise", Some("明早"), "new"),
            "s:2001" => ("确认口径", "me", "assigned", Some("十点前"), "new"),
            "s:2002" => ("给客户答复", "unknown", "confirm", Some("下班前"), "new"),
            "s:3001" => ("确认排期", "unknown", "confirm", None, "new"),
            "s:1002" | "s:3002" => continue,
            _ => return Err(AppError::new(ErrCode::ModelBadOutput).detail("该消息未登记回放结果")),
        };
        let target = context.candidate_todos.iter().find(|(_, title)| title == action).map(|(id, _)| id);
        output.items.push(serde_json::from_value(serde_json::json!({
            "action": action, "ownerKind": owner, "attribution": attribution, "dueRaw":due,
            "primaryMsgDedupeKey":message.dedupe_key, "mergeHint":hint, "mergeTargetTodoId":target,
            "confidence":0.96
        }))?);
    }
    MockModel::new(vec![output]).analyze(context)
}

/// 测试夹具：按预设脚本返回固定输出，**不是产品默认路径**。
#[derive(Debug, Clone, Default)]
pub struct MockModel {
    outputs: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<ModelOutput>>>,
    fail_with: std::sync::Arc<std::sync::Mutex<Option<ErrCode>>>,
}

impl MockModel {
    pub fn new(outputs: Vec<ModelOutput>) -> Self {
        Self {
            outputs: std::sync::Arc::new(std::sync::Mutex::new(outputs.into())),
            fail_with: std::sync::Arc::new(std::sync::Mutex::new(None)),
        }
    }

    /// 让下一次调用失败（模拟超时/限流，供降级测试）。
    pub fn with_failure(code: ErrCode) -> Self {
        let mock = Self::default();
        if let Ok(mut slot) = mock.fail_with.lock() {
            *slot = Some(code);
        }
        mock
    }

    /// 预置下一条输出。
    pub fn push(&self, output: ModelOutput) {
        if let Ok(mut queue) = self.outputs.lock() {
            queue.push_back(output);
        }
    }
}

impl ModelClient for MockModel {
    fn model_name(&self) -> String {
        "mock".to_string()
    }

    fn analyze(&self, _context: &Context) -> AppResult<ModelResult> {
        if let Ok(slot) = self.fail_with.lock() {
            if let Some(code) = *slot {
                return Err(AppError::new(code));
            }
        }
        let output = self
            .outputs
            .lock()
            .ok()
            .and_then(|mut queue| queue.pop_front())
            .unwrap_or_default();
        Ok(ModelResult::new(output, 0, 0))
    }

    fn test(&self) -> TestResult {
        TestResult {
            ok: true,
            kind: TestKind::Ok,
            message: "夹具模式（未调用真实服务）".to_string(),
            next_action: "无需操作".to_string(),
            latency_ms: Some(0),
            model: Some("mock".to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> Context {
        Context {
            group_id: "g1".to_string(),
            group_name: "项目群".to_string(),
            my_aliases: vec!["小寇".to_string()],
            messages: vec![],
            references: vec![],
            candidate_todos: vec![],
        }
    }

    #[test]
    fn 夹具按预设返回并可模拟失败() {
        let mock = MockModel::new(vec![ModelOutput {
            items: vec![],
            completions: vec![],
            notes: Some("ok".to_string()),
        }]);
        let result = mock.analyze(&context()).expect("应成功");
        assert_eq!(result.output.notes.as_deref(), Some("ok"));
        assert!(mock.test().ok);

        let failing = MockModel::with_failure(ErrCode::ModelTimeout);
        let error = failing.analyze(&context()).expect_err("应失败");
        assert_eq!(error.code, ErrCode::ModelTimeout);
    }

    #[test]
    fn token估算按四字符一token() {
        assert_eq!(ModelResult::estimate_tokens(0), 0);
        assert_eq!(ModelResult::estimate_tokens(1), 1);
        assert_eq!(ModelResult::estimate_tokens(4), 1);
        assert_eq!(ModelResult::estimate_tokens(5), 2);
    }
}
