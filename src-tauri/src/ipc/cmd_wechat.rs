//! 微信连接与密钥命令：`wx_detect` / `key_status` / `key_test_and_save` / `key_clear`。
//!
//! 红线（设计文档 11A）：
//! - 密钥**只进不出**：本模块任何返回值、日志、错误 `detail` 都不含密钥字符；
//! - 来源只有三种：`env` / `dpapi` / `none`，由 `resolve_credential()` 单点判定；
//! - 环境变量命中时不覆盖 DPAPI 已存值（`save_credential` 内部保证）。

use tauri::State;

use crate::config::keys;
use crate::datasource::wechat::{probe, WeChatSource};
use crate::datasource::MessageSource;
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::ipc::{set_conn, events};
use crate::pipeline::ModelClient;
use crate::pipeline::model_client::{
    clear_credential, save_credential, Credential, KeySource, OpenAiCompatClient, TestKind,
    TestResult,
};
use crate::state::AppState;
use crate::store::{account_repo, coverage_repo, settings_repo};

/// 探测微信可用性（只读文件系统元信息，不打开微信数据库）。
///
/// `(async)`：真机上扫目录 + 读版本要几百毫秒到数秒，
/// 必须离开主线程，否则设置窗会跟着卡住（Tauri 同步命令在主线程执行）。
#[tauri::command(async)]
pub fn wx_detect(state: State<'_, AppState>) -> Result<WxDetectView, AppError> {
    let state = state.inner();
    // 扫目录 + 读版本是阻塞活，隔离到独立线程（别占 async worker）
    crate::util::run_blocking(|| {
        let probe = probe::detect();
        let source = WeChatSource::with_probe(probe.clone(), state.work_dir.clone());
        let status = source.detect();

        let has_local_record = account_repo::any(&state.db)?
            || coverage_repo::latest_ok_at(&state.db)?.is_some();

        let last_ok_read_at = account_repo::current(&state.db)?.and_then(|row| row.last_ok_read_at);

        Ok(WxDetectView {
            available: status.available,
            wx_version: status.wx_version,
            account_masked: status.account_masked,
            storage_root: status.storage_root,
            has_local_record,
            last_ok_read_at,
            reason: status.reason,
        })
    })
}

/// 密钥状态（只有「有没有」与「上次测试结论」）。
#[tauri::command]
pub fn key_status(state: State<'_, AppState>) -> Result<KeyStatusView, AppError> {
    let state = state.inner();
    let present = state.key_source() != KeySource::None;
    let last_result = settings_repo::get_json(&state.db, keys::KEY_LAST_TEST)?
        .and_then(|value| serde_json::from_value::<TestResult>(value).ok());
    Ok(KeyStatusView {
        present,
        last_result,
    })
}

/// 测试并保存密钥：**先测试、通过才落盘**；环境变量命中时只测试不写盘。
///
/// 注意：`secret` 只在本次调用的栈上存在，函数结束即释放，绝不写日志。
///
/// **必须是 `(async)`**：`client.test()` 是同步 HTTP，超时按 `preset.timeout_ms = 20000`。
/// 同步命令跑在主线程，网络不通时会把设置窗与托盘冻住最多 20 秒，
/// 恰好掩盖产品要展示的「网络不通 + 唯一下一步」。
#[tauri::command(async)]
pub fn key_test_and_save(state: State<'_, AppState>, secret: String) -> Result<TestResult, AppError> {
    let state = state.inner();
    let trimmed = secret.trim().to_string();
    let credential = Credential::new(trimmed.clone(), KeySource::Dpapi)
        .ok_or_else(|| AppError::new(ErrCode::ModelNoKey).detail("密钥太短（至少 8 位）"))?;

    // 用「待保存的密钥」构造一次性客户端做连通性测试（max_tokens:1、stream:false）
    let client = OpenAiCompatClient::new(
        state.base_url(),
        state.model_name(),
        state.preset.timeout_ms,
        Some(credential),
    );
    tracing::info!(
        thread = std::thread::current().name().unwrap_or("unnamed"),
        timeout_ms = state.preset.timeout_ms,
        "开始测试识别服务连通性"
    );
    // HTTP 必须隔离到独立线程：命令体在 async 上下文里，`reqwest::blocking` 的
    // 内部 runtime 若在异步上下文里被 drop 会 panic（实测过）。
    let result = crate::util::run_blocking(|| Ok(client.test()))?;
    tracing::info!(
        ok = result.ok,
        kind = result.kind.as_str(),
        "连通性测试结束"
    );

    // 记下最后一次测试结论（只有结论，没有密钥）
    if let Ok(value) = serde_json::to_value(&result) {
        settings_repo::set_json(&state.db, keys::KEY_LAST_TEST, &value)?;
    }

    if result.ok {
        let source = save_credential(&trimmed)?;
        state.refresh_credential();
        tracing::info!(source = source.as_str(), model = %state.model_name(), "密钥已通过测试并生效");
        set_conn(state, "ok");
    } else {
        match result.kind {
            TestKind::Balance => set_conn(state, "balance"),
            TestKind::Auth => set_conn(state, "noKey"),
            _ => set_conn(state, "disconnected"),
        }
        tracing::warn!(kind = result.kind.as_str(), "密钥测试未通过");
    }
    Ok(result)
}

/// 清除已存密钥（只删本机 DPAPI 密文，不动环境变量）。
#[tauri::command]
pub fn key_clear(state: State<'_, AppState>) -> Result<(), AppError> {
    let state = state.inner();
    clear_credential()?;
    state.refresh_credential();
    // 环境变量仍在时来源仍是 env，界面应显示「开发环境已注入」
    let source = state.key_source();
    if let Some(app) = state.app() {
        crate::ipc::emit_or_log(
            &app,
            events::ONBOARD_STEP,
            serde_json::json!({"step": settings_repo::onboard_step(&state.db).unwrap_or(0)}),
        );
    }
    set_conn(state, if source == KeySource::None { "noKey" } else { "ok" });
    tracing::info!(source = source.as_str(), "已清除本机保存的密钥密文");
    Ok(())
}

/// 诊断用：密钥来源字符串（调用方不得把 `key()` 的值写进任何输出）。
pub fn key_source_text(state: &AppState) -> AppResult<&'static str> {
    Ok(state.key_source().as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-key-test"))
    }

    #[test]
    fn 未存密钥时来源为none() {
        std::env::remove_var(crate::pipeline::model_client::ENV_KEY_NAME);
        let state = state();
        // 本机若存在真实 credential.bin 时不强行断言 none，只断言「不报 env」
        assert_ne!(state.key_source(), KeySource::Env);
        assert_eq!(key_source_text(&state).expect("来源"), state.key_source().as_str());
    }

    #[test]
    fn 太短的密钥直接报MODEL_NO_KEY() {
        let error = Credential::new("short", KeySource::Dpapi);
        assert!(error.is_none());
    }

    #[test]
    fn 密钥状态结构不含密钥字段() {
        let view = KeyStatusView {
            present: true,
            last_result: None,
        };
        let text = serde_json::to_string(&view).expect("序列化");
        assert!(text.contains("\"present\":true"));
        assert!(!text.to_lowercase().contains("secret"));
        assert!(!text.contains("sk-"));
    }
}
