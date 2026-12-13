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
use crate::domain::notify_rules::ReminderConfig;
use crate::ipc::{cmd_notify, events};
use crate::runtime::{notify_service, scheduler};
use crate::state::AppState;
use crate::store::{db::Db, settings_repo, todo_repo};

/// 进程入口：由 `main.rs` 调用。
pub fn run() {
    init_tracing();

    tauri::Builder::default()
        // 单实例必须最先注册：第二次启动只唤起已有实例的浮层，不再开新进程。
        .plugin(tauri_plugin_single_instance::init(
            |app: &AppHandle, argv: Vec<String>, _cwd: String| {
                if argv.iter().skip(1).any(|arg| arg == "--autostart") { return; }
                tracing::info!("检测到第二个实例，唤起已有浮层");
                crate::ipc::show_panel_from_settings(app);
            },
        ))
        // 窗口状态只记忆尺寸/位置/最大化等，**不记忆可见性**：
        // 设置窗口是声明式预建的（配置里 `visible: false`），
        // 若连可见性一起恢复，插件会在每次启动时把它显出来。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // 清单和岛共用一个 HWND，分别记忆布局，不能恢复动画中间矩形。
                .with_denylist(&[platform::windows::ISLAND_LABEL])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_window_event(|window, event| {
            if window.label() == platform::windows::SETTINGS_LABEL {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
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
            let inner = state.inner();
            // 未恢复用户要求的录屏保护前，保持各窗口隐藏，保留原设置。
            loop {
                let retry = match settings_repo::get_bool_or(&inner.db, "display.protect", false) {
                    Ok(false) => break,
                    Ok(true) => {
                        if handle.webview_windows().values().all(|w| w.set_content_protected(true).is_ok()) {
                            break;
                        }
                        platform::win32::retry_protection()
                    }
                    Err(_) => platform::win32::retry_startup(),
                };
                if !retry {
                    handle.exit(1);
                    return Ok(());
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
            ipc::apply_saved_layout_instant(inner);
            for todo in todo_repo::list_for(&inner.db, Some(&inner.account()), None, false, -1, 0).unwrap_or_default().0 {
                if todo.pinned_note { let _ = platform::windows::open_note(&handle, &todo.id, &todo.title); }
            }
            start_desktop_watch(&handle);
            start_scheduler(&handle);
            tracing::info!(version = env!("CARGO_PKG_VERSION"), "WePulse 启动完成");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // 配置与信息
            ipc::cmd_config::cfg_get,
            ipc::cmd_config::cfg_patch,
            ipc::cmd_config::app_info,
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
            ipc::cmd_message::msg_search,
            ipc::cmd_message::msg_get,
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
        ])
        .build(tauri::generate_context!())
        .expect("Tauri 应用构建失败：请检查 tauri.conf.json 与 src-tauri/icons/")
        .run(|app, event| match event {
            // 用户点掉最后一个窗口（如设置窗）时**不退出**：常驻靠托盘。
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() {
                    api.prevent_exit();
                    tracing::debug!("窗口全部关闭，按托盘常驻处理（不退出）");
                } else {
                    let Some(state) = app.try_state::<AppState>() else { return };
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

/// 打开数据库、读预置、解析凭据，装配 `AppState`。
fn bootstrap_state(app: &AppHandle) -> error::AppResult<AppState> {
    let data_dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    let db = Db::open(&data_dir.join("wepulse.db"))?;
    let preset = Preset::load()?;

    let state = AppState::new(db, preset, data_dir.join("snapshot"));

    // 已探测过的帐号直接沿用，避免启动后第一批命令拿不到 accountId
    if let Some(account) = crate::store::account_repo::current(&state.db)? {
        state.set_account(&account.id);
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
        if inner.account().is_empty()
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
    let enabled = settings_repo::get_bool_or(&state.db, keys::REMIND_ENABLED, Defaults::REMIND_ENABLED)
        .unwrap_or(Defaults::REMIND_ENABLED);
    if !enabled {
        return;
    }
    let paused = state
        .notify
        .lock()
        .map(|slot| slot.until_iso().is_some())
        .unwrap_or(false);
    if paused {
        return;
    }

    let config = ReminderConfig {
        enabled,
        lead_minutes: settings_repo::get_i64_or(
            &state.db,
            keys::REMIND_LEAD,
            Defaults::REMIND_LEAD_MINUTES,
        )
        .unwrap_or(Defaults::REMIND_LEAD_MINUTES),
        high_urgency_card: settings_repo::get_bool_or(
            &state.db,
            keys::REMIND_CARD,
            Defaults::HIGH_URGENCY_CARD,
        )
        .unwrap_or(Defaults::HIGH_URGENCY_CARD),
        dnd_from: settings_repo::get(&state.db, keys::DND_FROM)
            .ok()
            .flatten()
            .filter(|value| !value.trim().is_empty()),
        dnd_to: settings_repo::get(&state.db, keys::DND_TO)
            .ok()
            .flatten()
            .filter(|value| !value.trim().is_empty()),
        work_start: settings_repo::get_or(&state.db, keys::WORK_START, Defaults::WORK_START)
            .unwrap_or_else(|_| Defaults::WORK_START.to_string()),
        off_work: settings_repo::get_or(&state.db, keys::OFF_WORK, Defaults::OFF_WORK)
            .unwrap_or_else(|_| Defaults::OFF_WORK.to_string()),
    };

    let todos = match todo_repo::list_for(&state.db, Some(&state.account()), None, false, -1, 0) {
        Ok((items, _)) => items,
        Err(error) => {
            tracing::warn!(code = ?error.code, "读取待办失败，跳过本轮提醒");
            return;
        }
    };

    // 用户正在编辑或锁定清单时，改走系统通知，避免收起后弹出失效的卡片。
    let card_available = state.island.lock().is_ok_and(|cache| {
        !cache.tray_only && cache.state != platform::windows::IslandState::Panel
    }) && app
        .get_webview_window(platform::windows::ISLAND_LABEL)
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let now_hhmm = chrono::Local::now().format("%H:%M").to_string();

    let notices = match notify_service::plan_notices(
        &state.db,
        &todos,
        &config,
        &now_hhmm,
        false,
        card_available,
    ) {
        Ok(list) => list,
        Err(error) => {
            tracing::warn!(code = ?error.code, "提醒计划失败");
            return;
        }
    };

    let protected = settings_repo::get_bool_or(&state.db, "display.protect", false).unwrap_or(true);
    for notice in notices {
        if state.sched.is_stopped() || state.notify.lock().map_or(true, |n| n.until_iso().is_some()) { break; }
        if notice.channel == "system" {
            let body = notice
                .due_text
                .clone()
                .unwrap_or_else(|| "该处理了".to_string());
            let (title, body) = if protected {
                ("WePulse", "有待办需要处理，请打开清单查看")
            } else { (notice.title.as_str(), body.as_str()) };
            if let Err(error) = platform::notify::toast(app, title, body) {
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
