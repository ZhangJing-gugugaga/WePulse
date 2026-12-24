//! 应用内在线更新命令：`update_check` / `update_install`。
//!
//! - 默认更新源来自 `resources/preset.json`（`https://moonzj.com/wepulse/latest.json`），
//!   可在设置「高级设置」里覆盖，并支持用逗号或换行填多个备用地址。
//! - 所有安装包都经过 Minisign 公私钥签名校验，被篡改的包会直接拒绝安装。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, State, Url};
use tauri_plugin_updater::UpdaterExt;

use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::{UpdateCheckView, UpdateProgressPayload};
use crate::ipc::events;
use crate::state::AppState;

/// 更新安装阶段触发退出时置 true，避免托盘常驻逻辑拦截 `ExitRequested`。
pub static UPDATE_EXITING: AtomicBool = AtomicBool::new(false);

/// 防止前端重复点击触发并发下载安装。
static INSTALLING: AtomicBool = AtomicBool::new(false);

struct InstallGuard;

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
    }
}

/// 校验并规范化更新源列表（支持逗号/换行分隔多个备用地址）。
pub fn validate_update_urls(raw: &str) -> AppResult<String> {
    let urls = parse_update_urls(raw)?;
    Ok(urls
        .into_iter()
        .map(|url| url.to_string())
        .collect::<Vec<_>>()
        .join("\n"))
}

fn parse_update_urls(raw: &str) -> AppResult<Vec<Url>> {
    let mut urls = Vec::new();
    for piece in raw.split(|c| c == '\n' || c == '\r' || c == ',') {
        let trimmed = piece.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !trimmed.starts_with("https://") {
            return Err(AppError::new(ErrCode::InvalidArg)
                .detail("更新地址必须以 https:// 开头"));
        }
        let parsed = Url::parse(trimmed).map_err(|error| {
            AppError::new(ErrCode::InvalidArg).detail(format!("更新地址格式不正确：{error}"))
        })?;
        urls.push(parsed);
    }
    if urls.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("至少需要一个有效的更新地址"));
    }
    Ok(urls)
}

fn build_updater(
    app: &AppHandle,
    raw_endpoints: &str,
) -> AppResult<(tauri_plugin_updater::Updater, String)> {
    let urls = parse_update_urls(raw_endpoints)?;
    let primary = urls[0].to_string();

    let updater = app
        .updater_builder()
        .endpoints(urls)
        .map_err(|error| updater_error("更新地址配置无效", error))?
        .build()
        .map_err(|error| updater_error("初始化更新模块失败", error))?;
    Ok((updater, primary))
}

fn updater_error(context: &str, error: impl std::fmt::Display) -> AppError {
    let raw = error.to_string();
    let lower = raw.to_lowercase();
    let mut err = AppError::new(ErrCode::Unknown).detail(format!("{context}：{raw}"));
    if lower.contains("signature") || lower.contains("pubkey") || lower.contains("minisign") {
        err.user_message = "更新包签名校验未通过，已停止安装".to_string();
        err.next_action = "请确认服务器上的 latest.json 与安装包来自同一次签名打包".to_string();
    } else if lower.contains("404") || lower.contains("not found") {
        err.user_message = "服务器上还没有找到更新清单（latest.json）".to_string();
        err.next_action = "请确认更新地址是否正确，或稍后再试".to_string();
    } else if lower.contains("dns")
        || lower.contains("connect")
        || lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("network")
        || lower.contains("error sending request")
    {
        err.user_message = "暂时连不上更新服务器".to_string();
        err.next_action = "检查网络或稍后再试，不影响继续使用当前版本".to_string();
        err.retryable = true;
    } else {
        err.user_message = context.to_string();
        err.next_action = "稍后重试，或到设置里检查更新地址".to_string();
    }
    err
}

/// 检查是否有新版本可用。
///
/// - `manual = true`（用户主动点「检查更新」）时始终展示新版本，即使此前点过忽略；
/// - `manual = false`（启动静默检查）时若新版本等于已忽略版本，仍返回信息但标记 `ignored = true`。
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, AppState>,
    manual: Option<bool>,
) -> Result<UpdateCheckView, AppError> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let raw_endpoints = state.update_url();
    let ignored_ver = state.update_ignored_version();
    let is_manual = manual.unwrap_or(true);

    let (updater, endpoint) = build_updater(&app, &raw_endpoints)?;
    let found = updater
        .check()
        .await
        .map_err(|error| updater_error("检查更新失败", error))?;

    match found {
        Some(update) => {
            let version = update.version.clone();
            let ignored = !is_manual
                && ignored_ver
                    .as_deref()
                    .is_some_and(|saved| saved.eq_ignore_ascii_case(&version));
            Ok(UpdateCheckView {
                current_version,
                available: true,
                version: Some(version),
                date: update.date.map(|dt| dt.to_string()),
                body: update
                    .body
                    .map(|text| text.trim().to_string())
                    .filter(|text| !text.is_empty()),
                ignored,
                endpoint,
            })
        }
        None => Ok(UpdateCheckView {
            current_version,
            available: false,
            version: None,
            date: None,
            body: None,
            ignored: false,
            endpoint,
        }),
    }
}

/// 下载并安装新版本，安装前自动校验数字签名。
#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        let mut err = AppError::new(ErrCode::InvalidArg);
        err.user_message = "更新已经在下载中，请稍候".to_string();
        err.next_action = "等待当前更新完成即可".to_string();
        return Err(err);
    }
    let _guard = InstallGuard;

    let raw_endpoints = state.update_url();
    let (updater, _) = build_updater(&app, &raw_endpoints)?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|error| updater_error("获取更新信息失败", error))?
    else {
        return Ok(());
    };

    let app_progress = app.clone();
    let app_finish = app.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    let _ = app.emit(
        events::UPDATE_PROGRESS,
        UpdateProgressPayload {
            phase: "downloading".to_string(),
            downloaded: 0,
            total: None,
        },
    );

    let result = update
        .download_and_install(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                let finished = content_length.is_some_and(|total| downloaded >= total);
                if finished || last_emit.elapsed() >= Duration::from_millis(120) {
                    last_emit = Instant::now();
                    let _ = app_progress.emit(
                        events::UPDATE_PROGRESS,
                        UpdateProgressPayload {
                            phase: "downloading".to_string(),
                            downloaded,
                            total: content_length,
                        },
                    );
                }
            },
            move || {
                UPDATE_EXITING.store(true, Ordering::SeqCst);
                let _ = app_finish.emit(
                    events::UPDATE_PROGRESS,
                    UpdateProgressPayload {
                        phase: "installing".to_string(),
                        downloaded,
                        total: None,
                    },
                );
            },
        )
        .await;

    match result {
        Ok(()) => {
            UPDATE_EXITING.store(true, Ordering::SeqCst);
            state.sched.stop();
            state.cancel.store(true, Ordering::SeqCst);
            app.restart();
        }
        Err(error) => {
            UPDATE_EXITING.store(false, Ordering::SeqCst);
            Err(updater_error("下载或安装更新失败", error))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 更新地址解析支持单地址与多备用地址() {
        let single = validate_update_urls(" https://moonzj.com/wepulse/latest.json ").unwrap();
        assert_eq!(single, "https://moonzj.com/wepulse/latest.json");

        let multi = validate_update_urls(
            "https://moonzj.com/wepulse/latest.json,\nhttps://backup.moonzj.com/wepulse/latest.json",
        )
        .unwrap();
        assert_eq!(
            multi,
            "https://moonzj.com/wepulse/latest.json\nhttps://backup.moonzj.com/wepulse/latest.json"
        );
    }

    #[test]
    fn 非法更新地址被拒绝() {
        assert!(validate_update_urls("").is_err());
        assert!(validate_update_urls("http://moonzj.com/latest.json").is_err());
        assert!(validate_update_urls("ftp://moonzj.com/latest.json").is_err());
        assert!(validate_update_urls("moonzj.com/latest.json").is_err());
    }
}
