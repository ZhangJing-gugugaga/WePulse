//! 微信连接与密钥命令：`wx_detect` / `key_status` / `key_test_and_save` / `key_clear`。
//!
//! 红线（设计文档 11A）：
//! - 密钥**只进不出**：本模块任何返回值、日志、错误 `detail` 都不含密钥字符；
//! - 来源只有三种：`env` / `dpapi` / `none`，由 `resolve_credential()` 单点判定；
//! - 环境变量命中时不覆盖 DPAPI 已存值（`save_credential` 内部保证）。

use std::path::PathBuf;

use tauri::State;

use crate::config::keys;
use crate::datasource::wechat::{memkeys, probe, WeChatSource};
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

/// 读取用户在设置里手动指定的数据根（未指定或空串则为 `None`）。
pub fn saved_storage_root(state: &AppState) -> Option<PathBuf> {
    saved_storage_root_of(&state.db)
}

/// 同上，只要一个 `Db`（诊断等没有 `AppState` 的入口复用）。
pub fn saved_storage_root_of(db: &crate::store::db::Db) -> Option<PathBuf> {
    settings_repo::get(db, keys::WX_STORAGE_ROOT)
        .ok()
        .flatten()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// 指定位置后只检查该位置。自动模式按配置、用户目录、本机盘符查找。
///
/// 阻塞活（扫盘 + 读配置），调用方负责放到独立线程。
pub fn probe_of(state: &AppState) -> probe::WeChatProbe {
    let mut probe = probe_raw(state);
    let _ = memkeys::prepare_session(&mut probe, &state.work_dir);
    probe
}

/// 只做目录/进程探测，不扫描登录态密钥；供需要看到全部账号目录的 UI 使用。
fn probe_raw(state: &AppState) -> probe::WeChatProbe {
    let hint = saved_storage_root(state);
    probe::detect_with(hint.as_deref())
}

/// 组装探测视图（`wx_detect` / `wx_set_storage_root` 共用同一口径）。
pub fn detect_view(state: &AppState) -> AppResult<WxDetectView> {
    let probe = probe_of(state);
    let source = WeChatSource::with_probe(probe.clone(), state.work_dir.clone());
    let status = source.detect();

    let has_local_record = account_repo::any(&state.db)?
        || coverage_repo::latest_ok_at(&state.db)?.is_some();
    let last_ok_read_at = account_repo::current(&state.db)?.and_then(|row| row.last_ok_read_at);

    Ok(WxDetectView {
        available: status.available,
        installed: probe.install_root.is_some() || probe.client_running == Some(true),
        client_running: probe.client_running,
        account_count: probe.account_count,
        account_verified: probe.account_verified(),
        wx_version: status.wx_version,
        account_masked: status.account_masked,
        storage_root: status.storage_root,
        has_local_record,
        last_ok_read_at,
        reason: status.reason,
        need_path_setup: probe.need_path_setup(),
        hint: probe.hint().or_else(|| (!status.available).then(|| "可继续使用本机清单，或复制诊断信息".to_string())),
    })
}

/// 探测微信可用性（只读文件系统元信息，不打开微信数据库）。
///
/// `(async)`：真机上扫目录 + 读版本要几百毫秒到数秒，
/// 必须离开主线程，否则设置窗会跟着卡住（Tauri 同步命令在主线程执行）。
#[tauri::command(async)]
pub fn wx_detect(state: State<'_, AppState>) -> Result<WxDetectView, AppError> {
    let state = state.inner();
    // 扫目录 + 读版本是阻塞活，隔离到独立线程（别占 async worker）
    crate::util::run_blocking(|| detect_view(state))
}

/// 用户手动指定微信数据根（`...\xwechat_files` 或其父目录）。
///
/// 用户反馈：「找不到路径时指引用户配置路径」——这个命令就是那条「配置路径」的路。
/// 传空串表示清除已保存的路径（回到自动探测）。
///
/// 约定（与 `contract.ts` 一致）：返回 `void`，调用方随后再调一次 `wx_detect` 取最新形态。
///
/// 纪律：只把路径写进本机 settings 表；诊断文本只报「来源类型」，
/// 绝不把用户给的路径明文外发。
#[tauri::command(async)]
pub fn wx_set_storage_root(state: State<'_, AppState>, path: String) -> Result<(), AppError> {
    let state = state.inner();
    let trimmed = path.trim().to_string();

    if trimmed.is_empty() {
        save_location(state, None, None)?;
        tracing::info!("已清除手动指定的微信数据目录，恢复自动探测");
        return Ok(());
    }

    // 目录不存在（被删/写错盘符）→ NOT_FOUND；存在但结构不对 → INVALID_ARG
    if !probe::local_path(std::path::Path::new(&trimmed)) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("请选择本机磁盘中的微信数据目录"));
    }
    if !PathBuf::from(&trimmed).exists() {
        return Err(AppError::new(ErrCode::NotFound).detail("这个目录不存在，请重新选择"));
    }
    let root = probe::validate_storage_root(&trimmed)
        .map_err(|message| AppError::new(ErrCode::InvalidArg).detail(message))?;
    let path = std::path::Path::new(&trimmed);
    let chosen = (path.parent() == Some(root.as_path())).then_some(path);
    save_location(state, Some(&root), chosen)?;
    tracing::info!(source = "userSetting", "已保存用户指定的微信数据目录");
    Ok(())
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

fn check_result_generation(state: &AppState, started: u64) -> AppResult<std::sync::MutexGuard<'_, u64>> {
    let current = state.key_test_generation.lock().map_err(|_| AppError::new(ErrCode::Unknown))?;
    if *current != started {
        let mut error = AppError::new(ErrCode::Cancelled);
        error.user_message = "服务或密钥设置已变化，本次测试已作废".into();
        error.next_action = "请核对当前服务后重新测试".into();
        return Err(error);
    }
    Ok(current)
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

    let (generation, endpoint, model) = {
        let mut current = state.key_test_generation.lock().map_err(|_| AppError::new(ErrCode::Unknown))?;
        *current += 1;
        (*current, state.base_url(), state.model_name())
    };
    // 用「待保存的密钥」构造一次性客户端做连通性测试（max_tokens:1、stream:false）
    let client = OpenAiCompatClient::new(
        endpoint,
        model,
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

    // 服务切换、清除密钥或另一次测试会使旧响应作废。未保存的密钥不得记录为通过。
    let _guard = check_result_generation(state, generation)?;
    let saved = if result.ok { Some(save_credential(&trimmed)?) } else { None };
    if let Ok(value) = serde_json::to_value(&result) {
        settings_repo::set_json(&state.db, keys::KEY_LAST_TEST, &value)?;
    }

    if let Some(source) = saved {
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
    let mut current = state.key_test_generation.lock().map_err(|_| AppError::new(ErrCode::Unknown))?;
    clear_credential()?;
    *current += 1;
    state.refresh_credential();
    settings_repo::set_json(&state.db, keys::KEY_LAST_TEST, &serde_json::Value::Null)?;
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
    fn 服务改动使晚到的测试回包作废() {
        let state = state();
        let generation = *state.key_test_generation.lock().unwrap();
        crate::ipc::cmd_config::apply_patch(&state, &ConfigPatch {
            advanced: Some(AdvancedSettingsPatch {
                base_url: Some("https://another-test.invalid/v2".into()),
                model: None,
            }),
            ..Default::default()
        }).unwrap();
        assert_eq!(check_result_generation(&state, generation).unwrap_err().code, ErrCode::Cancelled);
        assert!(check_result_generation(&state, generation + 1).is_ok());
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

    #[test]
    fn 指定数据根后不能把定位目录当作已具备读取能力() {
        let state = state();
        let temp = std::env::temp_dir().join(format!("wepulse-wx-root-{}", uuid::Uuid::new_v4()));
        let root = temp.join("xwechat_files");
        std::fs::create_dir_all(root.join("wxid_abcdefg123_aaaa").join("db_storage")).expect("建假树");

        settings_repo::set(&state.db, keys::WX_STORAGE_ROOT, &root.display().to_string()).expect("写设置");
        let view = detect_view(&state).expect("探测");
        assert!(!view.available);
        let expected = if view.client_running == Some(false) { ErrCode::WxNotLoggedIn } else { ErrCode::WxKeyUnavailable };
        assert_eq!(view.reason.as_ref().unwrap().code, expected);
        assert_eq!(view.account_count, 1);
        assert!(!view.account_verified);
        assert!(!view.need_path_setup, "已定位路径就不该再要求选路径");
        assert!(view.hint.unwrap().contains("本机清单"));
        assert_eq!(view.storage_root.as_deref(), Some(root.display().to_string().as_str()));
        assert!(view.account_masked.is_some());

        // 清除后回到自动探测（不 panic，返回结构化结果）
        settings_repo::set(&state.db, keys::WX_STORAGE_ROOT, "").expect("清空");
        assert!(saved_storage_root(&state).is_none());
        let _ = detect_view(&state).expect("清空后仍要返回视图");

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn 找不到路径时视图必须带下一步指引() {
        let state = state();
        settings_repo::set(&state.db, keys::WX_STORAGE_ROOT, "").expect("清空");
        let view = detect_view(&state).expect("探测");
        if !view.available {
            assert!(
                view.need_path_setup || view.hint.is_some(),
                "不可用时必须给出「选路径」或「先登录」的指引"
            );
            let hint = view.hint.expect("不可用时必须带提示");
            assert!(!hint.contains('\\'), "提示里不应回显真实路径：{hint}");
            assert!(!hint.to_lowercase().contains("wxid"), "提示里不得出现帐号 id：{hint}");
        }
    }

    #[test]
    fn 探测视图序列化带camelCase字段() {
        let view = WxDetectView {
            available: false,
            installed: false,
            client_running: None,
            account_count: 0,
            account_verified: false,
            wx_version: None,
            account_masked: None,
            storage_root: None,
            has_local_record: false,
            last_ok_read_at: None,
            reason: None,
            need_path_setup: true,
            hint: Some("请选择数据目录".to_string()),
        };
        let value = serde_json::to_value(&view).expect("序列化");
        assert_eq!(value["needPathSetup"], serde_json::json!(true));
        assert_eq!(value["hint"], serde_json::json!("请选择数据目录"));
        assert!(value.get("storageRoot").is_none(), "空字段应省略");
    }
}
// 目录选择只用于核对副本来源。不得由此设置 verified_account_dir 或授予读取权限。
const DIRECTORY_CHOICE: &str = "local.wxDirectory.v1";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryChoice {
    id: String,
    label: String,
    modified: Option<String>,
    has_storage: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Directories {
    entries: Vec<DirectoryChoice>,
    selected: Option<String>,
    stale: bool,
}

fn directory_id(path: &std::path::Path) -> AppResult<String> {
    let meta = std::fs::symlink_metadata(path).map_err(|_| AppError::new(ErrCode::NotFound))?;
    if !meta.is_dir() || !probe::local_path(path) {
        return Err(AppError::new(ErrCode::InvalidArg));
    }
    let created = meta.created().map_err(|_| AppError::new(ErrCode::NotFound))?;
    Ok(crate::datasource::chat_file::digest(&serde_json::to_vec(&(path, created))?))
}

fn save_location(state: &AppState, root: Option<&std::path::Path>, chosen: Option<&std::path::Path>) -> AppResult<()> {
    let selected = if let Some(path) = chosen {
        let parent = root.ok_or_else(|| AppError::new(ErrCode::InvalidArg))?;
        if !probe::accounts(parent).is_ok_and(|list| list.iter().any(|item| item == path)) {
            return Err(AppError::new(ErrCode::InvalidArg));
        }
        directory_id(path)?
    } else { String::new() };
    crate::runtime::flow_watch::change_location(state, || settings_repo::set_many(&state.db, &[
        (keys::WX_STORAGE_ROOT, root.map(|r| r.display().to_string()).unwrap_or_default()),
        (DIRECTORY_CHOICE, selected),
    ]))
}

fn directories(state: &AppState) -> AppResult<Vec<(DirectoryChoice, PathBuf)>> {
    let Some(root) = probe_raw(state).storage_root else { return Ok(vec![]) };
    let paths = probe::accounts(&root).map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?;
    paths.into_iter().map(|path| {
        let id = directory_id(&path)?;
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let tail = name.chars().skip(name.chars().count().saturating_sub(4)).collect::<String>();
        let label = if name.chars().count() > 6 { format!("…{tail}") } else { "已隐藏".into() };
        let modified = path.metadata().and_then(|m| m.modified()).ok()
            .map(|at| chrono::DateTime::<chrono::Local>::from(at).format("%Y-%m-%d %H:%M").to_string());
        let has_storage = path.join("db_storage").symlink_metadata().is_ok_and(|m| m.is_dir());
        Ok((DirectoryChoice { id, label, modified, has_storage }, path))
    }).collect()
}

pub(crate) fn selected_directory(state: &AppState, id: &str) -> AppResult<PathBuf> {
    if !id.is_empty() && settings_repo::get(&state.db, DIRECTORY_CHOICE)?.as_deref() == Some(id) {
        if let Some((_, path)) = directories(state)?.into_iter().find(|(d, _)| d.id == id) {
            return Ok(path);
        }
    }
    Err(crate::datasource::chat_file::invalid("账号目录已变化，请重新检测并选择。"))
}

fn account_choices(state: &AppState, choice: Option<&str>) -> AppResult<Directories> {
    let entries: Vec<_> = directories(state)?.into_iter().map(|(entry, _)| entry).collect();
    let valid = |v: &str| entries.iter().any(|d| d.id == v);
    if let Some(id) = choice {
        if !id.is_empty() && !valid(id) {
            return Err(crate::datasource::chat_file::invalid("账号目录已变化，请重新检测并选择。"));
        }
        crate::runtime::flow_watch::change_location(state, || settings_repo::set(&state.db, DIRECTORY_CHOICE, id))?;
    }
    let value = settings_repo::get_or(&state.db, DIRECTORY_CHOICE, "")?;
    let stale = !value.is_empty() && !valid(&value);
    let selected = valid(&value).then_some(value);
    Ok(Directories { entries, selected, stale })
}

#[tauri::command(async)]
pub fn wx_accounts(window: tauri::WebviewWindow, state: State<'_, AppState>, choice: Option<String>) -> AppResult<Directories> {
    if window.label() != "settings" { return Err(AppError::new(ErrCode::InvalidArg)); }
    crate::util::run_blocking(|| account_choices(&state, choice.as_deref()))
}

#[cfg(test)]
#[path = "account_copy_tests.rs"]
mod account_copy_tests;
