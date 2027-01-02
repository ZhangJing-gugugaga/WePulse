//! 桌面会话锁。校验值仅保存在当前 Windows 用户的设置中，不进入待办备份。
//! 这是界面访问控制，不能代替磁盘加密。
use crate::{
    error::{AppError, AppResult, ErrCode},
    state::AppState,
    store::{settings_repo, todo_repo},
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const KEY: &str = "security.appLock.v1";
const EVENT: &str = "wp://lock-changed";
#[derive(Default)]
pub struct Attempts {
    failures: u8,
    until: Option<Instant>,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    salt: [u8; 16],
    verifier: [u8; 32],
    hello: bool,
}

#[derive(Serialize, Clone)]
pub struct Status {
    initializing: bool,
    locked: bool,
    enabled: bool,
    hello: bool,
    #[serde(skip_serializing_if = "Option::is_none", rename = "helloStatus")]
    hello_status: Option<&'static str>,
}

fn error(reason: &str) -> AppError {
    let mut e = AppError::new(ErrCode::InvalidArg);
    e.user_message = reason.to_owned();
    e.next_action.clear();
    e
}

fn mac(password: &str, salt: &[u8]) -> Hmac<Sha256> {
    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, 600_000, &mut key);
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("fixed size");
    mac.update(b"WePulse desktop lock v1");
    mac
}

impl Credential {
    fn new(password: &str, hello: bool) -> AppResult<Self> {
        if !(8..=128).contains(&password.chars().count()) || password.trim().is_empty() {
            return Err(error("密码需包含 8 到 128 个字符，不能全为空格"));
        }
        let salt = *uuid::Uuid::new_v4().as_bytes();
        let verifier = mac(password, &salt).finalize().into_bytes().into();
        Ok(Self {
            salt,
            verifier,
            hello,
        })
    }
    fn verify(&self, attempts: &mut Attempts, password: &str) -> AppResult<()> {
        if attempts.until.is_some_and(|t| Instant::now() < t) {
            return Err(error("尝试过于频繁，请稍后再试"));
        }
        if password.len() > 512
            || mac(password, &self.salt)
                .verify_slice(&self.verifier)
                .is_err()
        {
            attempts.failures = attempts.failures.saturating_add(1);
            if attempts.failures >= 5 {
                attempts.until = Some(Instant::now() + Duration::from_secs(30));
            }
            return Err(error("应用密码不正确"));
        }
        *attempts = Attempts::default();
        Ok(())
    }
}

fn read(state: &AppState) -> AppResult<Option<Credential>> {
    settings_repo::get(&state.db, KEY)?
        .filter(|s| !s.is_empty())
        .map(|s| serde_json::from_str(&s).map_err(|_| error("应用锁设置不可读")))
        .transpose()
}
pub fn restore(state: &AppState) -> AppResult<()> {
    state.locked.store(
        settings_repo::get(&state.db, KEY)?.is_some_and(|s| !s.is_empty()),
        Ordering::Release,
    );
    Ok(())
}
pub fn is_locked(state: &AppState) -> bool {
    state.locked.load(Ordering::Acquire)
}

pub fn guard(
    handler: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    move |invoke| {
        if invoke.message.command() != "app_lock"
            && invoke
                .message
                .webview_ref()
                .try_state::<AppState>()
                .is_none_or(|s| is_locked(&s))
        {
            invoke.resolver.reject(error("请先解锁 WePulse"));
            true
        } else {
            handler(invoke)
        }
    }
}

pub fn show_unlock(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        if super::cmd_library::open(&handle).is_err() {
            tracing::warn!("无法显示解锁窗口");
        }
    });
}

pub fn show_notes(state: &AppState) {
    if let Some(app) = state.app() {
        for id in todo_repo::pinned_ids(&state.db, &state.account()).unwrap_or_default() {
            let _ = crate::platform::windows::open_note(&app, &id);
        }
    }
}

fn hello_status() -> &'static str {
    use windows::Security::Credentials::UI::{
        UserConsentVerifier, UserConsentVerifierAvailability as Availability,
    };
    match UserConsentVerifier::CheckAvailabilityAsync().and_then(|op| op.join()) {
        Ok(Availability::Available) => "available",
        Ok(Availability::NotConfiguredForUser) => "setup",
        Ok(Availability::DisabledByPolicy) => "policy",
        Ok(Availability::DeviceNotPresent) => "absent",
        Ok(Availability::DeviceBusy) => "busy",
        _ => "unknown",
    }
}

fn windows_hello(window: &WebviewWindow) -> AppResult<()> {
    use windows::{
        core::{factory, HSTRING},
        Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier},
        Win32::System::WinRT::IUserConsentVerifierInterop,
    };
    let unavailable = || error("无法使用 Windows Hello，请检查 Windows 登录选项或改用密码");
    let verifier =
        factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(|_| unavailable())?;
    let hwnd = window.hwnd().map_err(|_| unavailable())?;
    // Win32 桌面验证必须绑定发起请求的主窗口。
    let op: windows_future::IAsyncOperation<UserConsentVerificationResult> = unsafe {
        verifier.RequestVerificationForWindowAsync(hwnd, &HSTRING::from("确认访问 WePulse"))
    }
    .map_err(|_| unavailable())?;
    verify_hello_result(op.join().map_err(|_| unavailable())?)
}

fn verify_hello_result(
    result: windows::Security::Credentials::UI::UserConsentVerificationResult,
) -> AppResult<()> {
    use windows::Security::Credentials::UI::UserConsentVerificationResult as ResultCode;
    match result {
        ResultCode::Verified => Ok(()),
        ResultCode::Canceled => Err(error("已取消 Windows Hello 验证")),
        ResultCode::RetriesExhausted => Err(error("Windows Hello 尝试次数已用完，请改用应用密码")),
        ResultCode::DeviceBusy => Err(error("验证设备正在使用中，请稍后重试")),
        ResultCode::DisabledByPolicy => Err(error("系统策略已停用 Windows Hello，请改用应用密码")),
        ResultCode::NotConfiguredForUser => {
            Err(error("请先在 Windows 设置的登录选项中配置 Windows Hello"))
        }
        _ => Err(error(
            "无法使用 Windows Hello，请检查 Windows 登录选项或改用密码",
        )),
    }
}

fn status(state: &AppState, credential: Option<&Credential>) -> Status {
    Status {
        initializing: false,
        locked: is_locked(state),
        enabled: credential.is_some(),
        hello: credential.is_some_and(|c| c.hello),
        hello_status: None,
    }
}

#[tauri::command(async)]
pub fn app_lock(
    window: WebviewWindow,
    action: String,
    password: Option<String>,
    new_password: Option<String>,
    hello: Option<bool>,
) -> AppResult<Status> {
    // 配置中预建的 WebView 有时先于数据库迁移完成。此时禁止访问资料，等宿主就绪后再查。
    let Some(state) = window.try_state::<AppState>() else {
        return if action == "status" {
            Ok(Status {
                initializing: true,
                locked: true,
                enabled: false,
                hello: false,
                hello_status: None,
            })
        } else {
            Err(error("本机资料正在初始化，请稍后再试"))
        };
    };
    if action == "status" {
        return Ok(status(&state, read(&state)?.as_ref()));
    }
    if window.label() != "library" {
        return Err(error("请从主窗口管理应用锁"));
    }
    if action == "helloStatus" && !is_locked(&state) {
        let availability = hello_status();
        super::cmd_library::ensure_unlocked(&state)?;
        let mut result = status(&state, read(&state)?.as_ref());
        result.hello_status = Some(availability);
        return Ok(result);
    }
    let mut attempts = state
        .lock_attempts
        .try_lock()
        .map_err(|_| error("正在验证，请稍后再试"))?;
    let mut credential = read(&state)?;
    let previous = is_locked(&state);
    match action.as_str() {
        "set" | "setHello" | "disable" if !previous => {
            if let Some(c) = &credential {
                c.verify(&mut attempts, password.as_deref().unwrap_or_default())?;
            }
            if action != "disable" {
                let next = if action == "setHello" {
                    let mut current = credential.ok_or_else(|| error("请先设置应用密码"))?;
                    current.hello = hello.ok_or_else(|| error("请选择 Windows Hello 状态"))?;
                    current
                } else {
                    Credential::new(
                        new_password.as_deref().unwrap_or_default(),
                        hello.unwrap_or(false),
                    )?
                };
                if next.hello {
                    windows_hello(&window)?;
                }
                settings_repo::set(&state.db, KEY, &serde_json::to_string(&next)?)?;
                credential = Some(next);
            } else {
                settings_repo::set(&state.db, KEY, "")?;
                credential = None;
            }
        }
        "lock" if credential.is_some() && !previous => {
            state.locked.store(true, Ordering::Release);
            super::cmd_avatars::clear(&state);
            if let Ok(mut alerts) = state.notify.lock() { alerts.message = None; }
            super::cmd_integration::disconnect(&state);
            if let Some(cancel) = state.read_snapshot().cancel {
                cancel.store(true, Ordering::SeqCst);
            }
            for (label, w) in window.app_handle().webview_windows() {
                if label != "library" {
                    let _ = w.hide();
                }
            }
        }
        "password" | "hello" if previous => {
            let c = credential
                .as_ref()
                .ok_or_else(|| error("应用锁设置不可用"))?;
            if action == "hello" && c.hello {
                windows_hello(&window)?;
            } else if action == "password" {
                c.verify(&mut attempts, password.as_deref().unwrap_or_default())?;
            } else {
                return Err(error("请使用应用密码"));
            }
            *attempts = Attempts::default();
            state.locked.store(false, Ordering::Release);
        }
        _ => return Err(error("当前状态不允许此操作")),
    }
    let result = status(&state, credential.as_ref());
    window.app_handle().emit(EVENT, result.clone())?;
    if previous && !result.locked {
        super::apply_saved_layout_instant(&state);
        show_notes(&state);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hello_allows_only_verified_and_rejects_unknown_results() {
        use windows::Security::Credentials::UI::UserConsentVerificationResult as ResultCode;
        assert!(verify_hello_result(ResultCode::Verified).is_ok());
        for result in [
            ResultCode::Canceled,
            ResultCode::DeviceNotPresent,
            ResultCode::DeviceBusy,
            ResultCode::NotConfiguredForUser,
            ResultCode::DisabledByPolicy,
            ResultCode::RetriesExhausted,
            ResultCode(-1),
        ] {
            assert!(verify_hello_result(result).is_err());
        }
    }

    #[test]
    fn desktop_lock_requires_matching_password_and_recovers_on_restart() {
        let state = AppState::new(
            crate::store::Db::in_memory().unwrap(),
            crate::config::Preset::load().unwrap(),
            std::env::temp_dir(),
        );
        restore(&state).unwrap();
        assert!(!is_locked(&state));
        assert!(Credential::new("abc", false).is_err());
        let password = uuid::Uuid::new_v4().to_string();
        let value = Credential::new(&password, false).unwrap();
        let serialized = serde_json::to_string(&value).unwrap();
        assert!(!serialized.contains(&password));
        settings_repo::set(&state.db, KEY, &serialized).unwrap();
        restore(&state).unwrap();
        assert!(is_locked(&state));
        let mut attempts = Attempts {
            failures: 4,
            until: None,
        };
        let saved = read(&state).unwrap().unwrap();
        assert!(saved.verify(&mut attempts, "wrong").is_err());
        assert!(saved.verify(&mut attempts, &password).is_err());
        attempts.until = None;
        saved.verify(&mut attempts, &password).unwrap();
        assert_eq!(attempts.failures, 0);
        assert!(super::super::cmd_library::ensure_unlocked(&state).is_err());
    }
}
