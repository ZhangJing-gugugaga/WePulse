//! IPC 出口：命令注册、事件常量、跨命令共用的副作用小工具。
//!
//! 契约事实源：`src/ipc/contract.ts`（前端）与本模块 `dto.rs`（后端）双向同名同义。
//! 命令名一律 `snake_case`，事件名一律 `wp://kebab-case`。

pub mod cmd_backup;
pub mod cmd_config;
pub mod cmd_diag;
pub mod cmd_group;
pub mod cmd_island;
pub mod cmd_message;
pub mod cmd_notify;
pub mod cmd_read;
pub mod cmd_todo;
pub mod cmd_wechat;
pub mod dto;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppResult;
use crate::platform::windows;
use crate::state::AppState;

/// 事件名常量（与 `contract.ts` 的 `EventMap` 一一对应）。
pub mod events {
    pub use crate::runtime::read_service::{
        EVENT_COVERAGE_CHANGED, EVENT_READ_FINISHED, EVENT_READ_PROGRESS, EVENT_TODOS_CHANGED,
        EVENT_USAGE_CHANGED,
    };

    /// 短别名（内部代码更常引用这几个）。
    pub const TODOS_CHANGED: &str = EVENT_TODOS_CHANGED;
    pub const READ_PROGRESS: &str = EVENT_READ_PROGRESS;
    pub const READ_FINISHED: &str = EVENT_READ_FINISHED;
    pub const COVERAGE_CHANGED: &str = EVENT_COVERAGE_CHANGED;
    pub const USAGE_CHANGED: &str = EVENT_USAGE_CHANGED;

    /// 灵动岛视图刷新。
    pub const ISLAND_VIEW: &str = "wp://island-view";
    /// 岛内提醒卡片。
    pub const TOAST: &str = "wp://toast";
    /// 连接状态变化。
    pub const CONN_CHANGED: &str = "wp://conn-changed";
    /// 请求前端打开某条待办详情（托盘 / 通知点击）。
    ///
    /// **当前无发射点**（`contract.ts::EventMap` 声明了它，前端也监听了，但后端没有触发源）：
    /// - 系统通知：`tauri-plugin-notification` 的 `builder().show()` 不返回点击回调，
    ///   没有带 `todoId` 的点击事件可用；
    /// - 托盘「打开待办」：语义是「展开列表」而非「打开某条详情」，走 `TRAY_OPEN_TODOS`。
    ///
    /// 处理口径：等通知点击回调（或岛内卡片点击）真正带上 `todoId` 时再接上；
    /// 在那之前这条契约属于空头承诺，前端应从 `EventMap` 删除或标注「暂未启用」。
    pub const OPEN_DETAIL: &str = "wp://open-detail";
    /// 引导步骤推进。
    pub const ONBOARD_STEP: &str = "wp://onboard-step";
    /// 托盘「打开待办」：**后端私有信号**（托盘内部用），不在 `EventMap` 里，前端不监听。
    pub const TRAY_OPEN_TODOS: &str = "wp://tray-open-todos";
}

/// 契约测试用的命令名清单（顺序即注册顺序，便于逐条核对）。
pub const COMMAND_NAMES: &[&str] = &[
    // 配置与信息
    "cfg_get",
    "cfg_patch",
    "app_info",
    // 微信连接与密钥
    "wx_detect",
    "wx_set_storage_root",
    "key_status",
    "key_test_and_save",
    "key_clear",
    // 群与选群
    "groups_discover",
    "groups_list",
    "groups_apply",
    "groups_purge_preview",
    "groups_remove",
    // 读取与覆盖
    "read_start",
    "read_cancel",
    "read_state",
    "coverage_list",
    "import_fixture",
    "backup_transfer",
    // 待办
    "todo_list",
    "todo_get",
    "todo_complete",
    "todo_undo",
    "todo_reopen",
    "todo_close",
    "todo_postpone",
    "todo_set_not_mine",
    "todo_ignore_kind",
    "todo_revoke_rule",
    "rules_list",
    "todo_accept_transfer",
    "todo_reject_transfer",
    "todo_create_manual",
    "todo_update",
    "todo_set_pinned_note",
    "todo_reorder",
    "todo_rebuild_from_message",
    "todo_archive_before",
    "todo_canned_text",
    // 消息
    "msg_search",
    "msg_get",
    // 灵动岛与窗口
    "island_state",
    "island_layout",
    "island_set_pinned",
    "island_set_mode",
    "island_show_panel",
    "island_hide",
    "note_open",
    "note_close",
    "settings_open",
    // 提醒与诊断
    "notify_pause",
    "notify_resume",
    "notify_status",
    "diag_text",
];

/// 取当前受管状态（后台线程里用 `AppHandle` 反查）。
pub fn state_of(app: &AppHandle) -> tauri::State<'_, AppState> {
    app.state::<AppState>()
}

/// 广播灵动岛视图（前端 `wp://island-view` 单点刷新）。
pub fn emit_island_view(state: &AppState) {
    let Some(app) = state.app() else {
        return;
    };
    let _ = app.emit(events::ISLAND_VIEW, state.island_view());
}

/// 广播待办变化（带各桶计数，前端不必再拉一次）。
pub fn emit_todos_changed(state: &AppState, reason: &str) {
    let Some(app) = state.app() else {
        return;
    };
    let counts = crate::store::todo_repo::counts(&state.db)
        .map(|(counts, _)| counts)
        .unwrap_or_default();
    let payload = serde_json::json!({
        "reason": reason,
        "changedIds": Vec::<String>::new(),
        "counts": counts,
    });
    let _ = app.emit(events::TODOS_CHANGED, payload);
    emit_island_view(state);
}

/// 更新连接状态并广播（`conn` 取值见 `contract.ts` 的 `ConnState`）。
pub fn set_conn(state: &AppState, conn: &str) {
    if let Ok(mut slot) = state.island.lock() {
        slot.conn = conn.to_string();
    }
    if let Some(app) = state.app() {
        let _ = app.emit(events::CONN_CHANGED, serde_json::json!({"conn": conn}));
    }
    emit_island_view(state);
}

/// 按设置里的锚点/偏移重摆浮层（设置变更后立即生效）。
pub fn apply_saved_layout(state: &AppState) {
    let current = state
        .island
        .lock()
        .map(|slot| slot.state)
        .unwrap_or(crate::platform::windows::IslandState::Strip);
    apply_layout_for(state, current, true);
}

/// 当前态的「按设置直接落位」（启动用）：不做平滑，别把启动拖慢 120ms。
pub fn apply_saved_layout_instant(state: &AppState) {
    let current = state
        .island
        .lock()
        .map(|slot| slot.state)
        .unwrap_or(crate::platform::windows::IslandState::Strip);
    apply_layout_for(state, current, false);
}

/// 按设置摆放某个态的浮层（托盘唤起 / 设置变更 / 启动共用）。
///
/// `animate`：是否用分帧平滑移动（用户拖动/状态切换要动效，启动时直接落位）。
pub fn apply_layout_for(state: &AppState, target: crate::platform::windows::IslandState, animate: bool) {
    let Some(app) = state.app() else {
        return;
    };
    let (anchor, offset, reduce_motion) = crate::store::settings_repo::island_layout(&state.db)
        .unwrap_or_else(|_| {
            (
                crate::config::Defaults::ISLAND_ANCHOR.to_string(),
                crate::config::Defaults::ISLAND_OFFSET as f64,
                false,
            )
        });
    // 每次布局都推进序号：正在滑动的旧动画检测到序号变化会立刻让位给新目标
    let token = state.bump_island_seq();
    if let Some(parsed) = crate::platform::windows::Anchor::parse(&anchor) {
        if let Ok(mut slot) = state.island.lock() {
            slot.anchor = parsed;
        }
    }
    // Windows 切换工具窗口属性时可能重新显示窗口，必须先设置属性再决定可见性。
    if let Some(window) = app.get_webview_window(windows::ISLAND_LABEL) {
        windows::enforce_overlay_flags(&window);
    }
    let _ = windows::apply_layout_watched(
        &app,
        target.as_str(),
        &anchor,
        None,
        Some(offset),
        reduce_motion || !animate,
        Some(&state.island_seq),
        token,
    );
}

/// 托盘 / 单实例唤起：展开面板并贴回用户设置的位置（带平滑移动）。
pub fn show_panel_from_settings(app: &AppHandle) {
    let state = state_of(app);
    let inner = state.inner();
    // 由前端按当前列表长度提交一次布局，避免先展开成最大高度再跳回。
    if inner.island.lock().is_ok_and(|cache| cache.state == windows::IslandState::Panel) {
        if let Some(window) = app.get_webview_window(windows::ISLAND_LABEL) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    emit_or_log(app, events::TRAY_OPEN_TODOS, serde_json::json!({}));
    emit_island_view(inner);
}

/// 序列化广播的统一入口（失败只记日志，不让命令莫名报错）。
pub fn emit_or_log<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: T) {
    if let Err(error) = app.emit(event, payload) {
        tracing::warn!(%error, event, "事件广播失败");
    }
}

/// 把任意 `AppResult` 映射成命令返回（保持 `AppError` 语义不变）。
pub fn finish<T>(result: AppResult<T>) -> Result<T, crate::error::AppError> {
    result
}
