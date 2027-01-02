//! WePulse 桌面宿主入口。
//!
//! 职责边界：**只做装配**（模块声明、插件、状态注入、命令注册、窗口摆放、退出收尾），
//! 不含业务逻辑。业务在 `domain/*`、`store/*`、`pipeline/*`、`runtime/*`、`ipc/*`。
//!
//! 启动顺序（每一步失败都只降级不 panic）：
//! 1. 日志 → 2. 单实例 → 3. 官方插件 → 4. 打开数据库 → 5. 注入 `AppState`
//! → 6. 托盘 → 7. 浮层摆位与 Win32 行为 → 8. 调度与提醒 → 9. 注入命令表。

// 单元测试用中文函数名（团队约定：见名知意），`non_snake_case` 会逐条误报；
// 只在 `cfg(test)` 下关掉，产品代码仍受该 lint 约束。
#![cfg_attr(test, allow(non_snake_case))]

pub mod config;
pub mod datasource;
pub mod domain;
pub mod error;
pub mod ipc;
pub mod pipeline;
pub mod platform;
pub mod runtime;
pub mod state;
pub mod store;
pub mod util;

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, Manager, RunEvent};

use crate::config::{keys, Defaults, Preset};
use crate::ipc::{cmd_notify, events};
use crate::runtime::{notify_service, scheduler};
use crate::state::AppState;
use crate::store::{db::Db, settings_repo, todo_repo};

/// 进程入口：由 `main.rs` 调用。
pub fn run() {
    init_tracing();

    let builder = tauri::Builder::default()
        // 单实例必须最先注册：第二次启动只唤起已有实例的浮层，不再开新进程。
        .plugin(tauri_plugin_single_instance::init(
            |app: &AppHandle, argv: Vec<String>, _cwd: String| {
                if argv.iter().skip(1).any(|arg| arg == "--autostart") { return; }
                tracing::info!("检测到第二个实例，唤起已有浮层");
                crate::ipc::show_panel_from_settings(app);
            },
        ));

    // 该插件独立访问系统配置目录，隔离烟测不能恢复或写入真实窗口状态。
    let builder = if isolated_data_dir().is_some() {
        builder
    } else {
        builder
        // 窗口状态只记忆尺寸/位置/最大化等，**不记忆可见性**：
        // 设置窗口是声明式预建的（配置里 `visible: false`），
        // 若连可见性一起恢复，插件会在每次启动时把它显出来。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // 清单和岛共用一个 HWND，分别记忆布局，不能恢复动画中间矩形。
                .with_denylist(&[platform::windows::ISLAND_LABEL, platform::windows::PANEL_LABEL])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
    };
    builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if matches!(window.label(), platform::windows::SETTINGS_LABEL | platform::windows::PANEL_LABEL) {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if window.label() == platform::windows::PANEL_LABEL {
                        platform::windows::PANEL_OPEN.store(false, std::sync::atomic::Ordering::SeqCst);
                    }
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            loop {
                match bootstrap_state(&handle) {
                    Ok(state) => {
                        app.manage(state);
                        break;
                    }
                    Err(error) => {
                        tracing::error!(code = ?error.code, "无法打开本机数据");
                        if !platform::win32::retry_startup() {
                            handle.exit(1);
                            return Ok(());
                        }
                    }
                }
            }
            let state: tauri::State<'_, AppState> = app.state::<AppState>();
            state.attach(handle.clone());
            ipc::cmd_export::start_scheduler(handle.clone());
            let inner = state.inner();
            // 录屏保护是尽力而为的辅助能力：失败时温和提示，不阻塞启动或隐藏清单。
            if settings_repo::get_bool_or(&inner.db, "display.protect", false).unwrap_or(false) {
                let mut failed = false;
                for window in handle.webview_windows().values() {
                    if let Err(error) = window.set_content_protected(true) {
                        failed = true;
                        tracing::warn!(%error, "录屏保护未能生效，清单仍照常显示");
                    }
                }
                if failed {
                    let _ = platform::notify::toast(
                        &handle,
                        "WePulse",
                        "当前环境未能启用录屏保护，待办清单仍照常显示。",
                    );
                }
            }

            if let Err(error) = platform::tray::setup(&handle) {
                tracing::warn!(%error, "托盘创建失败");
            }
            if let Err(error) = cmd_notify::restore_state(inner) {
                tracing::warn!(%error, "恢复提醒暂停状态失败");
            }
            if let Ok(mut cache) = inner.island.lock() {
                cache.tray_only = settings_repo::get_or(&inner.db, keys::DISPLAY_MODE, "island").unwrap_or_default() == "trayOnly";
                cache.pinned = settings_repo::get_bool_or(&inner.db, keys::ISLAND_PINNED, false).unwrap_or(false);
            }
            if !ipc::cmd_lock::is_locked(inner) { ipc::apply_saved_layout_instant(inner); }
            if let Err(error) = platform::windows::prepare_panel(&handle) {
                tracing::warn!(%error, "清单位置将在打开时重试");
            }
            if ipc::cmd_lock::is_locked(inner) {
                ipc::cmd_lock::show_unlock(&handle);
            } else { ipc::cmd_lock::show_notes(inner); }
            start_desktop_watch(&handle);
            start_scheduler(&handle);
            runtime::chat_watch::start(&handle);
            tracing::info!(version = env!("CARGO_PKG_VERSION"), "WePulse 启动完成");
            Ok(())
        })
        .invoke_handler(ipc::cmd_lock::guard(tauri::generate_handler![
            // 配置与信息
            ipc::cmd_config::cfg_get,
            ipc::cmd_config::cfg_patch,
            ipc::cmd_config::app_info,
            ipc::cmd_update::update_check,
            ipc::cmd_update::update_install,
            platform::autostart::startup_preference,
            // 微信连接与密钥
            ipc::cmd_wechat::wx_detect,
            ipc::cmd_wechat::wx_set_storage_root,
            ipc::cmd_wechat::key_status,
            ipc::cmd_wechat::key_test_and_save,
            ipc::cmd_wechat::key_clear,
            // 群与选群
            ipc::cmd_group::groups_discover,
            ipc::cmd_group::groups_list,
            ipc::cmd_group::groups_apply,
            ipc::cmd_group::groups_purge_preview,
            ipc::cmd_group::groups_remove,
            // 读取与覆盖
            ipc::cmd_read::read_start,
            ipc::cmd_read::read_cancel,
            ipc::cmd_read::read_state,
            ipc::cmd_read::coverage_list,
            ipc::cmd_read::import_fixture,
            ipc::cmd_backup::backup_transfer,
            ipc::cmd_article::articles_list,
            ipc::cmd_article::article_get,
            ipc::cmd_article::article_summarize,
            ipc::cmd_article::article_add_todo,
            ipc::cmd_article::open_external_url,
            ipc::cmd_chat::chat_file,
            // 待办
            ipc::cmd_todo::todo_list,
            ipc::cmd_todo::todo_get,
            ipc::cmd_todo::todo_complete,
            ipc::cmd_todo::todo_undo,
            ipc::cmd_todo::todo_reopen,
            ipc::cmd_todo::todo_close,
            ipc::cmd_todo::todo_postpone,
            ipc::cmd_todo::todo_set_not_mine,
            ipc::cmd_todo::todo_ignore_kind,
            ipc::cmd_todo::todo_revoke_rule,
            ipc::cmd_todo::rules_list,
            ipc::cmd_todo::todo_accept_transfer,
            ipc::cmd_todo::todo_reject_transfer,
            ipc::cmd_todo::todo_create_manual,
            ipc::cmd_todo::todo_update,
            ipc::cmd_todo::todo_set_pinned_note,
            ipc::cmd_todo::todo_reorder,
            ipc::cmd_todo::todo_rebuild_from_message,
            ipc::cmd_todo::initial_review,
            ipc::cmd_todo::todo_canned_text,
            // 消息
            ipc::cmd_analytics::analytics_report,
            ipc::cmd_analytics::analytics_save,
            ipc::cmd_export::library_export,
            ipc::cmd_assistant::assistant_open,
            ipc::cmd_assistant::assistant_ask,
            ipc::cmd_assistant::assistant_forget,
            ipc::cmd_lock::app_lock,
            ipc::cmd_export::library_table,
            ipc::cmd_export::directory::library_directory,
            ipc::cmd_avatars::library_avatars,
            ipc::cmd_export::searches::library_search_history,
            ipc::cmd_preferences::library_preferences,
            ipc::cmd_preferences::library_notice,
            ipc::cmd_integration::library_integration,
            ipc::cmd_export::archive::library_archive,
            ipc::cmd_export::archive::library_media,
            ipc::cmd_export::archive::voice::library_transcribe,
            ipc::cmd_export::archive::relay::library_voice_relay,
            ipc::cmd_library::library_glass,
            ipc::cmd_library::library_open,
            ipc::cmd_library::library_catalog,
            ipc::cmd_library::library_calendar,
            ipc::cmd_library::library_page,
            ipc::cmd_library::library_star,
            ipc::cmd_message::msg_search,
            ipc::cmd_message::msg_get,
            ipc::cmd_message::msg_ignore_reply,
            // 灵动岛与窗口
            ipc::cmd_island::island_state,
            ipc::cmd_island::island_layout,
            ipc::cmd_island::island_set_pinned,
            ipc::cmd_island::island_set_mode,
            ipc::cmd_island::island_show_panel,
            ipc::cmd_island::island_hide,
            ipc::cmd_island::note_open,
            ipc::cmd_island::note_close,
            ipc::cmd_island::settings_open,
            // 提醒与诊断
            ipc::cmd_notify::notify_pause,
            ipc::cmd_notify::notify_resume,
            ipc::cmd_notify::notify_status,
            ipc::cmd_diag::diag_text,
        ]))
        .build(tauri::generate_context!())
        .expect("Tauri 应用构建失败：请检查 tauri.conf.json 与 src-tauri/icons/")
        .run(|app, event| match event {
            // 用户点掉最后一个窗口（如设置窗）时**不退出**：常驻靠托盘。
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() && !ipc::cmd_update::UPDATE_EXITING.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    tracing::debug!("窗口全部关闭，按托盘常驻处理（不退出）");
                } else {
                    let Some(state) = app.try_state::<AppState>() else { return };
                    ipc::cmd_integration::stop(&state);
                    state.sched.stop();
                    state.cancel.store(true, Ordering::SeqCst);
                    tracing::info!("显式退出：调度已停止");
                }
            }
            RunEvent::Exit => {
                tracing::info!("进程退出");
            }
            _ => {}
        });
}

/// 初始化日志。调试构建输出到控制台，发行构建静默丢弃（首轮不做文件日志）。
fn init_tracing() {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .with_target(false)
        .try_init();
}

fn isolated_data_dir() -> Option<std::path::PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    absolute_data_dir(std::env::var_os("WEPULSE_DATA_DIR"))
}

fn absolute_data_dir(value: Option<std::ffi::OsString>) -> Option<std::path::PathBuf> {
    value.map(std::path::PathBuf::from).filter(|path| path.is_absolute())
}

#[test]
fn isolated_data_dir_requires_absolute_path() {
    assert_eq!(absolute_data_dir(None), None);
    assert_eq!(absolute_data_dir(Some("".into())), None);
    assert_eq!(absolute_data_dir(Some("relative".into())), None);
    let root = std::env::temp_dir().join("wepulse-isolated");
    assert_eq!(absolute_data_dir(Some(root.clone().into_os_string())), Some(root));
}

/// 打开数据库、读预置、解析凭据，装配 `AppState`。
fn bootstrap_state(app: &AppHandle) -> error::AppResult<AppState> {
    let data_dir = match isolated_data_dir() {
        Some(dir) => dir,
        None => app.path().app_data_dir()?,
    };
    std::fs::create_dir_all(&data_dir)?;
    let db = Db::open(&data_dir.join("wepulse.db"))?;
    let preset = Preset::load()?;

    let state = AppState::new(db, preset, data_dir.join("snapshot"));

    ipc::cmd_lock::restore(&state)?;
    // 已探测过的帐号直接沿用，避免启动后第一批命令拿不到 accountId
    if let Some(account) = crate::store::account_repo::current(&state.db)? {
        state.set_account(&account.id);
    }
    // 进程启动时恢复连接态：已保存的凭据只在测试通过后落盘，环境变量凭据由下一次读取校验。
    // 否则首次调度前岛会误报「读取未连接」，即使凭据和读取授权都已配置。
    let startup_conn = if state.key_source() != crate::pipeline::model_client::KeySource::None { "ok" } else { "noKey" };
    if let Ok(mut slot) = state.island.lock() {
        slot.conn = startup_conn.to_string();
    }
    Ok(state)
}

/// 窗口跟随桌面状态，提醒独立于微信轮询。显式退出时停止。
fn start_desktop_watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let mut count = 0u32;
        let mut desktop_watch = platform::windows::DesktopWatch::default();
        let mut paused = false;
        while !state.sched.is_stopped() {
            if ipc::cmd_lock::is_locked(&state) {
                std::thread::sleep(std::time::Duration::from_millis(250));
                continue;
            }
            platform::windows::watch_windows(&app, &mut desktop_watch);
            if count % 40 == 0 {
                let now_paused = state.notify.lock().map(|v| v.until_iso().is_some()).unwrap_or(false);
                if count % 240 == 0 || paused != now_paused {
                    let before = chrono::Utc::now() - chrono::Duration::days(Defaults::EARLIER_AFTER_DAYS);
                    let _ = todo_repo::sink_earlier(&state.db, &before.to_rfc3339());
                    ipc::emit_todos_changed(&state, "clock");
                }
                paused = now_paused;
                // 冷启动先让 WebView 注册事件监听，再开始派发岛内卡片。
                if count > 0 {
                    scan_notices(&app, &state);
                }
            }
            count = count.wrapping_add(1);
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    });
}

/// 微信定时读取。
fn start_scheduler(app: &AppHandle) {
    let state = app.state::<AppState>();
    let inner = state.inner();
    let interval =
        settings_repo::get_i64_or(&inner.db, keys::READ_INTERVAL, Defaults::INTERVAL_MINUTES)
            .unwrap_or(Defaults::INTERVAL_MINUTES);
    inner.sched.set_interval_minutes(interval);

    let tick_handle = app.clone();
    inner.sched.start(move || {
        let state = tick_handle.state::<AppState>();
        let inner = state.inner();
        if ipc::cmd_lock::is_locked(inner) || inner.account().is_empty()
            || !settings_repo::get_bool_or(&inner.db, keys::ONBOARD_DONE, false).unwrap_or(false)
            || !settings_repo::get_bool_or(&inner.db, keys::NOTICE_WX, false).unwrap_or(false)
            || crate::store::group_repo::selected_for(&inner.db, &inner.account()).unwrap_or_default().is_empty() { return; }

        let mode = settings_repo::get_or(&inner.db, keys::READ_MODE, Defaults::READ_MODE)
            .unwrap_or_else(|_| Defaults::READ_MODE.to_string());
        if mode != "scheduled" {
            return;
        }
        if inner.read.lock().map(|slot| slot.running).unwrap_or(false) {
            return;
        }
        match ipc::cmd_read::spawn_read(tick_handle.clone(), "scheduled", Vec::new(), None, None) {
            Ok(run_id) => {
                inner.sched.mark_run();
                tracing::info!(%run_id, "定时读取已启动");
            }
            Err(error) => tracing::warn!(code = ?error.code, "定时读取启动失败"),
        }
    });
    tracing::info!(interval_minutes = interval, "定时调度已启动（开机静默 60 秒）");
}

/// 扫一遍到点提醒：系统 Toast 与岛内卡片按设计文档 2.5 分流，且去重。
fn scan_notices(app: &AppHandle, state: &AppState) {
    let card_available = || state.island.lock().is_ok_and(|cache| {
        !cache.tray_only
    }) && app
        .get_webview_window(platform::windows::ISLAND_LABEL)
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let account = state.account();
    let notices = match notify_service::plan_current(&state.db, &account, None, card_available()) {
        Ok(list) => list,
        Err(error) => {
            tracing::warn!(code = ?error.code, "提醒计划失败");
            return;
        }
    };

    for planned in notices {
        if state.sched.is_stopped() || account != state.account()
            || state.notify.lock().map_or(true, |n| n.until_iso().is_some()) { break; }
        // 上一条调用 Windows 时可能已暂停群、完成、改期或修改保护设置。
        let fresh = notify_service::plan_current(&state.db, &account, Some(&planned.todo_id), card_available());
        let notice = match fresh {
            Ok(items) => match items.into_iter().find(|n| n.dedupe_key == planned.dedupe_key) {
                Some(item) => item,
                None => continue,
            },
            Err(error) => {
                tracing::warn!(code = ?error.code, "无法复核提醒范围，本轮停止派发");
                break;
            }
        };
        if notice.channel == "system" {
            let protected = settings_repo::get_bool_or(&state.db, "display.protect", false).unwrap_or(true);
            let body = notice
                .due_text
                .clone()
                .unwrap_or_else(|| "该处理了".to_string());
            let (title, body) = if protected {
                ("WePulse", "有待办需要处理，请打开清单查看")
            } else { (notice.title.as_str(), body.as_str()) };
            if let Err(error) = platform::notify::actionable(
                app, title, body, &account, platform::notify::Target::Todo(notice.todo_id.clone()),
            ) {
                if let Ok(mut status) = state.notify.lock() {
                    status.last_failure = Some(crate::util::now_utc());
                }
                tracing::warn!(code = ?error.code, "系统提醒发送失败");
                continue;
            }
            if let Ok(mut status) = state.notify.lock() { status.last_failure = None; }
        } else {
            if app.emit_to("island", events::TOAST, &notice).is_err() { continue; }
        }
        if let Err(error) = notify_service::mark_fired(
            &state.db,
            &notice.todo_id,
            "remind",
            &notice.dedupe_key,
        ) {
            tracing::warn!(code = ?error.code, "记录提醒失败");
        }
    }
}

/// 显式停止调度（供测试与退出流程复用）。
pub fn stop_scheduler(app: &AppHandle) {
    let state = app.state::<AppState>();
    scheduler::Scheduler::stop(&state.sched);
}
