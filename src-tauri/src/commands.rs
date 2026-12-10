//! 命令层：CONTRACT.md 第 1 节全部 16 个 #[tauri::command]。
//!
//! 边界纪律（运行时防御规范）：
//! - IPC 是跨信任域边界：所有入口参数做校验（空串/长度/范围/枚举），失败返回中文结构化错误；
//! - 错误统一归一化为 Result<T, String>，公共接口只有一种失败表示；
//! - 状态用 std::sync::Mutex 保护（原型阶段单窗口低频写入，std Mutex 足够，无需 async 锁）。
//!
//! TODO(chatlog): 接入 sjzar/chatlog 只读底座后，各 list/get 命令改为查询本地解密库，
//! 写命令改为路由 AI 判定结果的状态流转；本层签名与校验逻辑保持不变。

use std::sync::Mutex;
use tauri::State;

use crate::export;
use crate::models::*;
use crate::mock_data;
use crate::mock_insight;

/// 可变共享状态：待办 / 设置 / 灵感（归档与手动新增需要跨命令持久于会话内）
pub struct AppState {
    pub todos: Mutex<Vec<Todo>>,
    pub settings: Mutex<Settings>,
    pub inspirations: Mutex<Vec<Inspiration>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            todos: Mutex::new(mock_data::seed_todos()),
            settings: Mutex::new(mock_data::default_settings()),
            inspirations: Mutex::new(mock_insight::seed_inspirations()),
        }
    }
}

// ---------- 入口校验助手（只在 IPC 边界使用，内部调用不校验） ----------

fn require_non_empty(s: &str, label: &str, max_len: usize) -> Result<(), String> {
    if s.trim().is_empty() {
        return Err(format!("参数 {} 不能为空", label));
    }
    if s.chars().count() > max_len {
        return Err(format!("参数 {} 长度不能超过 {} 字符", label, max_len));
    }
    Ok(())
}

fn parse_action(action: &str) -> Result<TodoAction, String> {
    match action {
        "done" => Ok(TodoAction::Done),
        "pin" => Ok(TodoAction::Pin),
        "not_mine" => Ok(TodoAction::NotMine),
        "defer" => Ok(TodoAction::Defer),
        "archive" => Ok(TodoAction::Archive),
        other => Err(format!("不支持的操作类型: {}，允许值: done/pin/not_mine/defer/archive", other)),
    }
}

fn parse_export_format(format: &str) -> Result<ExportFormat, String> {
    serde_json::from_value(serde_json::Value::String(format.into()))
        .map_err(|_| format!("不支持的导出格式: {}，允许值: md/html/csv", format))
}

fn parse_period(period: &str) -> Result<ReportPeriod, String> {
    serde_json::from_value(serde_json::Value::String(period.into()))
        .map_err(|_| format!("不支持的报告周期: {}，允许值: week/month", period))
}

// ---------- 1. wp_get_status：巡检状态 / 托盘灯 / 健康度 / 今日消耗 ----------

#[tauri::command]
pub fn wp_get_status(state: State<AppState>) -> Result<SystemStatus, String> {
    let mut status = mock_data::system_status();
    // 月度上限与设置中心联动：用户改上限后状态条即时反映
    if let Ok(settings) = state.settings.lock() {
        status.cost_limit_month = settings.cost_limit_month;
    }
    // PRD 成本保护：消耗达上限 80% 触发预警 -> 托盘黄灯
    if status.cost_month >= status.cost_limit_month * 0.8 {
        status.tray = TrayState::Thinking;
    }
    Ok(status)
}

// ---------- 2. wp_scan_now：手动回溯扫描（PRD 2.1 自由历史回溯） ----------

#[tauri::command]
pub fn wp_scan_now(hours: f64) -> Result<ScanResult, String> {
    // 回溯窗口上限 7 天（168h），下限 1 小时：防越界/防 0
    if !(1.0..=168.0).contains(&hours) {
        return Err("回溯时长须在 1-168 小时之间".into());
    }
    let scanned_messages = ((840.0 * hours / 24.0).round() as i64).max(40);
    Ok(ScanResult {
        new_todos: if hours >= 24.0 { 2 } else { 1 },
        scanned_messages,
        // PRD 2.1：滑动窗口重合 10-15 分钟防语义截断
        window_overlap_min: 12,
        skipped_silent: false,
    })
}

// ---------- 3. wp_list_todos ----------

#[tauri::command]
pub fn wp_list_todos(state: State<AppState>) -> Result<Vec<Todo>, String> {
    Ok(state.todos.lock().map_err(lock_err)?.clone())
}

// ---------- 4. wp_update_todo：单条消项 / 纠偏（PRD 一键纠偏沉淀） ----------

#[tauri::command]
pub fn wp_update_todo(state: State<AppState>, id: String, action: String) -> Result<Todo, String> {
    require_non_empty(&id, "id", 64)?;
    let action = parse_action(&action)?;
    let mut todos = state.todos.lock().map_err(lock_err)?;
    let todo = todos
        .iter_mut()
        .find(|t| t.id == id)
        .ok_or_else(|| format!("待办不存在: {}", id))?;
    // 状态流转规则（对齐 PRD 2.3 任务生命周期）：
    // done    -> 已归档（用户确认消项）
    // pin     -> 置顶（桌面 Pin 便签联动）
    // not_mine-> 已归档（纠偏移出，负反馈沉淀由本地过滤规则承接）
    // defer   -> 需跟进（推迟跟进）
    // archive -> 已归档
    match action {
        TodoAction::Done | TodoAction::NotMine | TodoAction::Archive => todo.status = TodoStatus::Archived,
        TodoAction::Pin => todo.pinned = true,
        TodoAction::Defer => todo.status = TodoStatus::NeedFollowUp,
    }
    Ok(todo.clone())
}

// ---------- 5. wp_add_todo：手动新增（浮层内联回车新增，PRD 2.6） ----------

#[tauri::command]
pub fn wp_add_todo(state: State<AppState>, text: String) -> Result<Todo, String> {
    require_non_empty(&text, "text", 200)?;
    let todo = Todo {
        id: format!("todo-manual-{}", chrono::Local::now().timestamp_millis()),
        title: text.trim().to_string(),
        detail: "手动新增的个人待办，与 AI 提取任务混排。".into(),
        status: TodoStatus::PendingMine,
        source_group: "WePulse 自用".into(),
        source_sender: "手动新增".into(),
        priority: Priority::Normal,
        ddl: None,
        pinned: false,
        context: vec![],
    };
    state.todos.lock().map_err(lock_err)?.insert(0, todo.clone());
    Ok(todo)
}

// ---------- 6. wp_list_topics ----------

#[tauri::command]
pub fn wp_list_topics() -> Result<Vec<Topic>, String> {
    Ok(mock_data::seed_topics())
}

// ---------- 7. wp_get_person：单人跨群焦点（wxid 统一主键） ----------

#[tauri::command]
pub fn wp_get_person(wxid: String) -> Result<PersonFocus, String> {
    require_non_empty(&wxid, "wxid", 128)?;
    // 归属校验：wxid 必须命中白名单人物集合，未知 wxid 一律 404 语义，不返回任何推测数据
    mock_insight::person_focus(&wxid).ok_or_else(|| format!("未找到关键人物: {}", wxid))
}

// ---------- 8. wp_list_persons ----------

#[tauri::command]
pub fn wp_list_persons() -> Result<Vec<Person>, String> {
    Ok(mock_insight::seed_persons())
}

// ---------- 9. wp_list_inspirations ----------

#[tauri::command]
pub fn wp_list_inspirations(state: State<AppState>) -> Result<Vec<Inspiration>, String> {
    Ok(state.inspirations.lock().map_err(lock_err)?.clone())
}

// ---------- 10. wp_archive_inspiration：归档到知识库 ----------

#[tauri::command]
pub fn wp_archive_inspiration(state: State<AppState>, id: String) -> Result<Inspiration, String> {
    require_non_empty(&id, "id", 64)?;
    let mut items = state.inspirations.lock().map_err(lock_err)?;
    let item = items
        .iter_mut()
        .find(|i| i.id == id)
        .ok_or_else(|| format!("灵感卡片不存在: {}", id))?;
    item.archived = true;
    // TODO(archive): 真实接入后，此处同步把 Jina 抓取的 Markdown 正文追加写入 topic_dir 层级目录
    Ok(item.clone())
}

// ---------- 11. wp_get_heatmap ----------

#[tauri::command]
pub fn wp_get_heatmap() -> Result<Vec<HeatCell>, String> {
    Ok(mock_insight::seed_heatmap())
}

// ---------- 12. wp_search：跨群全文搜索（mock 语料内过滤） ----------

#[tauri::command]
pub fn wp_search(q: String) -> Result<Vec<SearchHit>, String> {
    require_non_empty(&q, "q", 100)?;
    let needle = q.trim().to_lowercase();
    // 原型：内存过滤；TODO(chatlog): 改为 SQLite FTS5 毫秒级检索（关键词+发言人+群名+日期组合）
    let hits: Vec<SearchHit> = mock_insight::search_corpus()
        .into_iter()
        .filter(|h| h.text.to_lowercase().contains(&needle))
        .take(50)
        .collect();
    Ok(hits)
}

// ---------- 13. wp_export：导出片段（md/html/csv，渲染在 export.rs） ----------

#[tauri::command]
pub fn wp_export(state: State<AppState>, ids: Vec<String>, format: String) -> Result<ExportedFile, String> {
    if ids.is_empty() {
        return Err("导出 id 列表不能为空".into());
    }
    if ids.len() > 200 {
        return Err("单次导出不超过 200 条".into());
    }
    if ids.iter().any(|i| i.trim().is_empty() || i.chars().count() > 64) {
        return Err("导出 id 列表存在非法项".into());
    }
    let fmt = parse_export_format(&format)?;
    let todos_guard = state.todos.lock().map_err(lock_err)?;
    let todos: Vec<Todo> = todos_guard.iter().filter(|t| ids.contains(&t.id)).cloned().collect();
    let hits: Vec<SearchHit> = mock_insight::search_corpus()
        .into_iter()
        .filter(|h| ids.contains(&h.id))
        .collect();
    if todos.is_empty() && hits.is_empty() {
        return Err("没有命中可导出的片段".into());
    }
    Ok(export::render(&todos, &hits, fmt))
}

// ---------- 14. wp_generate_report：周报 / 月报 ----------

#[tauri::command]
pub fn wp_generate_report(period: String) -> Result<Report, String> {
    let period = parse_period(&period)?;
    Ok(mock_data::build_report(period))
}

// ---------- 15. wp_get_settings ----------

#[tauri::command]
pub fn wp_get_settings(state: State<AppState>) -> Result<Settings, String> {
    Ok(state.settings.lock().map_err(lock_err)?.clone())
}

// ---------- 16. wp_update_settings：Partial<Settings> 合并更新 ----------

#[tauri::command]
pub fn wp_update_settings(state: State<AppState>, patch: SettingsPatch) -> Result<Settings, String> {
    // 取值域校验（PRD 2.7 各滑块/开关边界），错误信息指名具体字段与合法区间
    if let Some(v) = patch.opacity {
        if !(20..=100).contains(&v) {
            return Err("透明度取值必须在 20-100 之间".into());
        }
    }
    if let Some(v) = patch.link_score_min {
        if !(1..=10).contains(&v) {
            return Err("链接筛选分数阈值必须在 1-10 之间".into());
        }
    }
    if let Some(v) = patch.scan_start {
        if !(0..=23).contains(&v) {
            return Err("巡检开始时间必须在 0-23 之间".into());
        }
    }
    if let Some(v) = patch.scan_end {
        if !(0..=23).contains(&v) {
            return Err("巡检结束时间必须在 0-23 之间".into());
        }
    }
    if let Some(v) = patch.cost_limit_month {
        if !(v > 0.0 && v <= 100_000.0) {
            return Err("月消耗上限必须为正数且不超过 100000".into());
        }
    }
    if let Some(text) = &patch.interest_radar {
        if text.chars().count() > 500 {
            return Err("兴趣雷达描述长度不能超过 500 字符".into());
        }
    }

    let mut settings = state.settings.lock().map_err(lock_err)?;
    let p = patch;
    // 跨字段约束：巡检时段开始须早于结束（含 patch 内自洽性校验）
    let start = p.scan_start.unwrap_or(settings.scan_start);
    let end = p.scan_end.unwrap_or(settings.scan_end);
    if start >= end {
        return Err("巡检开始时间必须早于结束时间".into());
    }
    if let Some(v) = p.dock_mode { settings.dock_mode = v; }
    if let Some(v) = p.opacity { settings.opacity = v; }
    if let Some(v) = p.screen_shield { settings.screen_shield = v; }
    if let Some(v) = p.sensitivity { settings.sensitivity = v; }
    settings.scan_start = start;
    settings.scan_end = end;
    if let Some(v) = p.cost_limit_month { settings.cost_limit_month = v; }
    if let Some(v) = p.interest_radar { settings.interest_radar = v.trim().to_string(); }
    if let Some(v) = p.link_score_min { settings.link_score_min = v; }
    if let Some(v) = p.keyword_must {
        if v.iter().any(|k| k.trim().is_empty()) {
            return Err("必看关键词不能包含空项".into());
        }
        settings.keyword_must = v;
    }
    if let Some(v) = p.keyword_block {
        if v.iter().any(|k| k.trim().is_empty()) {
            return Err("屏蔽词不能包含空项".into());
        }
        settings.keyword_block = v;
    }
    Ok(settings.clone())
}

/// 锁中毒时归一化为统一错误表示（Mutex 被污染说明进程状态已坏，直接报错不静默）
fn lock_err<T>(_: std::sync::PoisonError<T>) -> String {
    "内部状态异常，请重启应用".into()
}
