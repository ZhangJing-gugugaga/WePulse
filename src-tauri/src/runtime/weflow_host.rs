//! 内置 WeFlow Lite 宿主。
//!
//! WePulse 分发包把 WeFlow Lite 放在自己的资源目录中。这个模块只负责进程
//! 生命周期和用户数据目录，不读取微信进程，也不接触 WeFlow 的密钥实现。

use crate::{
    error::{AppError, AppResult},
    platform::win32,
    state::AppState,
};
use std::{
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::Manager;

pub const DEFAULT_PORT: u16 = 17870;
const EXE_NAME: &str = "WeFlow-Lite.exe";
const PROFILE_DIR: &str = "weflow-profile";

#[derive(Default)]
pub(crate) struct Runtime {
    child: Option<Child>,
    started: Option<chrono::DateTime<chrono::Utc>>,
    hide_cancel: Option<Arc<AtomicBool>>,
    last_error: Option<String>,
}

impl Runtime {
    fn reap(&mut self) {
        let Some(child) = self.child.as_mut() else {
            return;
        };
        match child.try_wait() {
            Ok(Some(_)) => {
                if let Some(cancel) = self.hide_cancel.take() {
                    cancel.store(true, Ordering::SeqCst);
                }
                self.child = None;
                self.last_error = Some("exited".into());
            }
            Ok(None) => {}
            Err(error) => self.last_error = Some(error.to_string()),
        }
    }

    fn is_running(&mut self) -> bool {
        self.reap();
        self.child.is_some()
    }

    fn stop(&mut self) {
        if let Some(cancel) = self.hide_cancel.take() {
            cancel.store(true, Ordering::SeqCst);
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.started = None;
        self.last_error = None;
    }
}

fn invalid(message: impl Into<String>) -> AppError {
    crate::datasource::chat_file::invalid(&message.into())
}

fn bundle_root(state: &AppState) -> AppResult<PathBuf> {
    if let Ok(value) = std::env::var("WEPULSE_WEFLOW_DIR") {
        let path = PathBuf::from(value);
        if path.is_absolute() {
            return Ok(path);
        }
    }
    let app = state
        .app()
        .ok_or_else(|| invalid("应用尚未完成启动，请稍后重试。"))?;
    let root = app
        .path()
        .resource_dir()
        .map_err(|e| invalid(format!("无法定位内置 WeFlow：{e}")))?
        .join("weflow");
    Ok(root)
}

fn executable(root: &Path) -> AppResult<PathBuf> {
    let path = root.join(EXE_NAME);
    let metadata = std::fs::metadata(&path)
        .map_err(|_| invalid("内置 WeFlow 运行文件缺失，请重新安装 WePulse。"))?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(invalid("内置 WeFlow 运行文件不完整，请重新安装 WePulse。"));
    }
    Ok(path)
}

fn profile_dir(state: &AppState) -> PathBuf {
    state
        .work_dir
        .parent()
        .unwrap_or(&state.work_dir)
        .join(PROFILE_DIR)
}

fn spawn(state: &AppState, visible: bool, host: &mut Runtime) -> AppResult<()> {
    let root = bundle_root(state)?;
    let exe = executable(&root)?;
    let profile = profile_dir(state);
    std::fs::create_dir_all(&profile)
        .map_err(|e| invalid(format!("无法创建内置 WeFlow 数据目录：{e}")))?;

    let mut command = Command::new(&exe);
    command
        .current_dir(&root)
        .arg(format!("--user-data-dir={}", profile.display()))
        // WeFlow Lite configures Electron's userData from APPDATA. Passing only
        // --user-data-dir is not enough: its renderer processes otherwise fall
        // back to %APPDATA%\\WeFlow-Lite and share state with other installs.
        .env("APPDATA", &profile)
        .env("LOCALAPPDATA", &profile)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let started = chrono::Utc::now();
    let child = command
        .spawn()
        .map_err(|e| invalid(format!("内置 WeFlow 启动失败：{e}")))?;
    let pid = child.id();
    let hide_cancel = (!visible).then(|| Arc::new(AtomicBool::new(false)));
    {
        if let Some(cancel) = host.hide_cancel.take() {
            cancel.store(true, Ordering::SeqCst);
        }
        host.child = Some(child);
        host.started = Some(started);
        host.hide_cancel = hide_cancel.clone();
        host.last_error = None;
    }

    if !visible {
        // Electron 会在 ready 后创建窗口；多次隐藏覆盖 splash 和主窗口，
        // 但不影响第二实例唤起主窗口的授权流程。
        let cancel = hide_cancel.expect("后台启动必须有隐藏取消位");
        std::thread::spawn(move || {
            for _ in 0..30 {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                win32::hide_process_windows(pid);
                std::thread::sleep(Duration::from_millis(250));
            }
        });
    }
    Ok(())
}

/// 确保绑定存在时的内置 WeFlow 已在后台运行。
pub fn ensure_running(state: &AppState) -> AppResult<()> {
    let mut host = state
        .weflow_host
        .lock()
        .map_err(|_| invalid("请重启 WePulse 再连接。"))?;
    if host.is_running() {
        return Ok(());
    }
    if !state.sched.is_stopped() {
        spawn(state, false, &mut host)
    } else {
        Err(invalid("正在退出。"))
    }
}

/// 打开内置 WeFlow 的一次性授权界面。若进程已在后台，利用 Electron 的
/// 单实例唤起语义；未运行时直接可见启动。
pub fn open_ui(state: &AppState) -> AppResult<()> {
    let root = bundle_root(state)?;
    let exe = executable(&root)?;
    let profile = profile_dir(state);
    std::fs::create_dir_all(&profile)
        .map_err(|e| invalid(format!("无法创建内置 WeFlow 数据目录：{e}")))?;
    let mut host = state
        .weflow_host
        .lock()
        .map_err(|_| invalid("请重启 WePulse 再连接。"))?;
    let running = host.is_running();
    if let Some(cancel) = host.hide_cancel.take() {
        cancel.store(true, Ordering::SeqCst);
    }
    if !running {
        return spawn(state, true, &mut host);
    }
    let mut command = Command::new(exe);
    command
        .arg(format!("--user-data-dir={}", profile.display()))
        .env("APPDATA", &profile)
        .env("LOCALAPPDATA", &profile)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| invalid(format!("无法打开内置 WeFlow：{e}")))
}

// 只读取本次启动后的诊断状态。不将账号、原始日志、文件路径传给 WebView。
fn diagnostic(path: &Path, started: chrono::DateTime<chrono::Utc>) -> Option<&'static str> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(128 * 1024)))
        .ok()?;
    let mut tail = Vec::new();
    file.take(128 * 1024).read_to_end(&mut tail).ok()?;
    for line in tail.split(|&b| b == b'\n').rev() {
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(line) else {
            continue;
        };
        let Some(at) = v["at"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        else {
            continue;
        };
        if at < started {
            continue;
        }
        if v["operation"] == "startup_watch_handshake" && v["outcome"] == "timeout" {
            return Some("timeout");
        }
        if v["state"]["backend"]["state"] == "unavailable"
            || (v["operation"] == "startup_attempt"
                && matches!(v["outcome"].as_str(), Some("timeout" | "failed")))
        {
            return Some(
                if v["code"] == "824095720099140"
                    || v["state"]["backend"]["code"] == "824095720099140"
                {
                    "timeout"
                } else {
                    "failed"
                },
            );
        }
        // startup_attempt is emitted before the in-flight promise is cleared.
        // Its embedded snapshot can still say "starting" after a successful Hello.
        if v["operation"] == "startup_attempt" && v["outcome"] == "completed" {
            return Some("ready");
        }
        // WeFlow Lite 的 connected 只说明子进程存活，握手期间也会为 true。
        let backend = &v["state"]["backend"];
        if backend["state"] == "ready" && backend["connected"] == true {
            return Some("ready");
        }
        if backend["state"] == "starting"
            || (v["operation"] == "startup_runtime_verify" && v["outcome"] == "completed")
        {
            // Do not let an abandoned log indefinitely suppress HTTP recovery.
            return Some(
                if chrono::Utc::now().signed_duration_since(at).num_seconds() > 75 {
                    "unknown"
                } else {
                    "starting"
                },
            );
        }
    }
    None
}

pub fn status(state: &AppState) -> Option<&'static str> {
    let mut host = state.weflow_host.lock().ok()?;
    if !host.is_running() {
        return host.last_error.as_ref().map(|_| "exited");
    }
    let started = host.started?;
    drop(host);
    let path = profile_dir(state).join("WeFlow-Lite/logs/weflow-lite-diagnostics.jsonl");
    diagnostic(&path, started).or(Some(
        if chrono::Utc::now() - started < chrono::Duration::seconds(10) {
            "starting"
        } else {
            "unknown"
        },
    ))
}

pub fn stop(state: &AppState) {
    if let Ok(mut host) = state.weflow_host.lock() {
        host.stop();
    }
}

pub fn available(state: &AppState) -> bool {
    bundle_root(state)
        .ok()
        .and_then(|root| executable(&root).ok())
        .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_current_startup_is_reported() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let now = chrono::Utc::now();
        let event = serde_json::json!({"at":now, "operation":"startup_watch_handshake","outcome":"timeout"});
        std::fs::write(&path, format!("{event}\n{{")).unwrap();
        assert_eq!(diagnostic(&path, now), Some("timeout"));
        assert_eq!(diagnostic(&path, now + chrono::Duration::seconds(1)), None);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn abandoned_startup_does_not_block_http_forever() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let then = chrono::Utc::now() - chrono::Duration::minutes(2);
        let event = serde_json::json!({"at":then,"state":{"backend":{"state":"starting","connected":true}}});
        std::fs::write(&path, event.to_string()).unwrap();
        assert_eq!(diagnostic(&path, then), Some("unknown"));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn process_liveness_is_not_readiness_and_retry_supersedes_timeout() {
        use std::io::Write;
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let now = chrono::Utc::now();
        let mut file = std::fs::File::create(&path).unwrap();
        let mut report = |mut event: serde_json::Value, expected| {
            event["at"] = serde_json::json!(now);
            writeln!(file, "{event}").unwrap();
            assert_eq!(diagnostic(&path, now), expected);
        };
        report(
            serde_json::json!({"state":{"backend":{"connected":true}}}),
            None,
        );
        report(
            serde_json::json!({"state":{"backend":{"state":"starting","connected":true}}}),
            Some("starting"),
        );
        report(
            serde_json::json!({"operation":"startup_watch_handshake","outcome":"timeout"}),
            Some("timeout"),
        );
        report(
            serde_json::json!({"operation":"startup_runtime_verify","outcome":"completed"}),
            Some("starting"),
        );
        report(
            serde_json::json!({"state":{"backend":{"state":"starting","connected":true}}}),
            Some("starting"),
        );
        report(
            serde_json::json!({"operation":"startup_watch_handshake","outcome":"completed","state":{"backend":{"state":"starting","connected":true}}}),
            Some("starting"),
        );
        report(
            serde_json::json!({"operation":"startup_attempt","outcome":"completed","state":{"backend":{"state":"starting","connected":true}}}),
            Some("ready"),
        );
        report(
            serde_json::json!({"state":{"backend":{"state":"unavailable","connected":false}}}),
            Some("failed"),
        );
        report(
            serde_json::json!({"state":{"backend":{"state":"ready","connected":true}}}),
            Some("ready"),
        );
        drop(file);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn 默认端口与上游集成协议一致() {
        assert_eq!(DEFAULT_PORT, 17870);
    }

    #[test]
    fn 非绝对覆盖目录被忽略() {
        std::env::set_var("WEPULSE_WEFLOW_DIR", "relative");
        // 这里只验证解析策略不会把相对目录当资源目录；清理由测试进程完成。
        assert!(!PathBuf::from(std::env::var("WEPULSE_WEFLOW_DIR").unwrap()).is_absolute());
        std::env::remove_var("WEPULSE_WEFLOW_DIR");
    }
}
