//! 本地会话导出。渲染层只传会话和筛选条件，文件夹必须由宿主对话框授予。
//! 同一进程只写一个任务；每份文档完成授权复查后才发布。
use crate::{
    config::keys,
    datasource::chat_file::{digest, invalid},
    error::AppResult,
    state::AppState,
    store::settings_repo,
    util::now_utc,
};
use chrono::{Local, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

pub(crate) mod archive;
mod bridge;
mod data;
pub(crate) mod directory;
mod tables;
pub(super) use bridge::{api_export, api_options, chatlab_sync, records};
#[tauri::command(async)]
pub fn library_table(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    request: tables::Query,
) -> AppResult<Value> {
    tables::run(&window, &state, request)
}
mod files;
mod formats;
mod reader;
pub(crate) mod searches;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Format {
    Html,
    Markdown,
    Txt,
    Json,
    ChatlabJson,
    ChatlabJsonl,
    ArkmeJson,
    Xlsx,
    Weclone,
    Sql,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Copy,
    Overwrite,
    Incremental,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Layout {
    Fixed,
    Job,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
enum Names {
    #[default]
    Display,
    Remark,
    RoomName,
    Nickname,
    Id,
    Anonymous,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    groups: Vec<String>,
    format: Format,
    mode: Mode,
    layout: Layout,
    #[serde(default)]
    names: Names,
    #[serde(default)]
    types: Vec<u8>,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
    #[serde(default)]
    days: Option<u16>,
    // 仅本机接口即时任务使用精确时刻，不允许桌面请求或已保存计划写入。
    #[serde(skip)]
    api_range: Option<(String, String)>,
    #[serde(default)]
    columns: Vec<String>,
    #[serde(default)]
    linked_todos: bool,
    #[serde(default)]
    include_media: bool,
    #[serde(default)]
    include_avatars: bool,
    #[serde(default = "legacy_media_types")]
    media_types: Vec<u8>,
    #[serde(default = "with_transcripts")]
    include_transcripts: bool,
}

// 保持既有计划和本机接口的授权范围，文件需要在桌面另行勾选。
fn legacy_media_types() -> Vec<u8> {
    vec![1, 2, 3, 5]
}
fn with_transcripts() -> bool {
    true
}

impl Options {
    fn validate(&self) -> AppResult<()> {
        if self.groups.is_empty()
            || self.groups.len() > 20000
            || self
                .groups
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 512)
            || self
                .groups
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != self.groups.len()
        {
            return Err(invalid("请选择有效且不重复的会话。"));
        }
        if self.types.len() > 24
            || self
                .types
                .iter()
                .any(|t| !matches!(t,0..=5|7|8|20..=27|80|99))
        {
            return Err(invalid("消息类型不可用。"));
        }
        if self.columns.len() > formats::COLUMNS.len()
            || self
                .columns
                .iter()
                .any(|s| !formats::COLUMNS.contains(&s.as_str()))
        {
            return Err(invalid("表格列选择无效。"));
        }
        if self.layout == Layout::Job && self.mode != Mode::Copy {
            return Err(invalid("增量和覆盖需要固定目录。"));
        }
        if self.names == Names::Anonymous && self.linked_todos {
            return Err(invalid("使用代称时请关闭关联待办。"));
        }
        if self.include_avatars && (self.names == Names::Anonymous
            || !matches!(self.format, Format::Html | Format::ChatlabJson | Format::ChatlabJsonl))
        {
            return Err(invalid("只可在未使用代称的 HTML 或 ChatLab 导出中附带头像。"));
        }
        if self.include_media
            && (self.names == Names::Anonymous
                || matches!(self.format, Format::Xlsx | Format::Sql | Format::Weclone))
        {
            return Err(invalid("代称或当前文件格式不支持打包媒体。"));
        }
        if self.include_media
            && (self.media_types.is_empty()
                || self.media_types.len() > 6
                || self.media_types.iter().any(|t| !matches!(t, 1..=6)))
        {
            return Err(invalid("请至少选择一种有效的附件类型。"));
        }
        if self.linked_todos
            && matches!(
                self.format,
                Format::ChatlabJson | Format::ChatlabJsonl | Format::ArkmeJson | Format::Weclone
            )
        {
            return Err(invalid("此交换格式不包含关联待办。"));
        }
        self.range()?;
        Ok(())
    }
    /// 自选起止日按本地自然日，SQL 区间左闭右开，覆盖整秒和夏令时。
    fn range(&self) -> AppResult<(String, String)> {
        if let Some(range) = &self.api_range {
            return Ok(range.clone());
        }
        let bad = || invalid("请选择有效日期，开始时间不能晚于结束时间。");
        let date = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| bad());
        let boundary = |d| {
            crate::util::compose_local(d, None)
                .map(|v| crate::util::to_utc_string(&v))
                .ok_or_else(bad)
        };
        if let Some(days) = self.days {
            if !(1..=3660).contains(&days) || self.from.is_some() || self.to.is_some() {
                return Err(bad());
            }
            let today = Local::now().date_naive();
            return Ok((
                boundary(today - chrono::Duration::days(days as i64 - 1))?,
                boundary(today.succ_opt().ok_or_else(bad)?)?,
            ));
        }
        let from = self
            .from
            .as_deref()
            .map(date)
            .transpose()?
            .map(boundary)
            .transpose()?
            .unwrap_or_default();
        let to = match self.to.as_deref() {
            Some(s) => boundary(date(s)?.succ_opt().ok_or_else(bad)?)?,
            None => "9999-12-31T23:59:59Z".into(),
        };
        if from >= to {
            return Err(bad());
        }
        Ok((from, to))
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Spec {
    folder: PathBuf,
    options: Options,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Schedule {
    id: String,
    spec: Spec,
    hours: u16,
    next: i64,
}

impl Schedule {
    fn advance(&mut self, now: i64) {
        if self.next > now {
            return;
        }
        let step = i64::from(self.hours.max(1)) * 3600;
        self.next += ((now - self.next) / step + 1) * step;
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Book {
    folder: Option<PathBuf>,
    schedules: Vec<Schedule>,
    history: Vec<Report>,
}

fn book_key(account: &str) -> String {
    format!("export.book.{}", digest(account.as_bytes()))
}
fn load(state: &AppState, account: &str) -> AppResult<Book> {
    match settings_repo::get(&state.db, &book_key(account))? {
        Some(data) => Ok(serde_json::from_str(&data)?),
        None => Ok(Book::default()),
    }
}
fn save(state: &AppState, account: &str, book: &Book) -> AppResult<()> {
    settings_repo::set(&state.db, &book_key(account), &serde_json::to_string(book)?)
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Report {
    id: String,
    at: String,
    scheduled: bool,
    #[serde(default)]
    subject: String,
    // 档案和资料表文件名仅含固定分类、时间和随机编号。聊天文件名仍按会话授权过滤。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    document: Option<String>,
    format: String,
    total: usize,
    processed: usize,
    rows: u64,
    #[serde(default)]
    attachments: Option<usize>,
    written: usize,
    unchanged: usize,
    canceled: bool,
    folder: String,
    files: Vec<String>,
    #[serde(default)]
    file_scopes: Vec<String>,
    errors: Vec<String>,
}

struct Task {
    account: String,
    canceled: AtomicBool,
    progress: Mutex<Report>,
}
impl Task {
    fn new(account: &str, spec: &Spec, scheduled: bool) -> Self {
        let report = Report {
            id: Uuid::new_v4().to_string(),
            at: now_utc(),
            scheduled,
            subject: "聊天记录".into(),
            attachments: spec.options.include_media.then_some(0),
            folder: spec.folder.to_string_lossy().into_owned(),
            format: json!(spec.options.format)
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            total: spec.options.groups.len(),
            ..Report::default()
        };
        Self {
            account: account.to_owned(),
            canceled: AtomicBool::new(false),
            progress: Mutex::new(report),
        }
    }
    fn report(&self) -> Report {
        self.progress
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    fn update(&self, report: &Report) {
        *self.progress.lock().unwrap_or_else(|e| e.into_inner()) = report.clone();
    }
    fn check(&self, state: &AppState) -> AppResult<()> {
        if self.canceled.load(Ordering::Relaxed) {
            return Err(invalid("已取消导出。"));
        }
        authorize(state, &self.account)
    }
}
fn authorize(state: &AppState, account: &str) -> AppResult<()> {
    super::cmd_library::ensure_unlocked(state)?;
    if account.is_empty()
        || state.account() != account
        || !settings_repo::get_bool_or(&state.db, keys::NOTICE_WX, false)?
    {
        return Err(invalid("账号或授权已变更，请确认当前账号和微信读取授权。"));
    }
    Ok(())
}

fn run_job(state: &AppState, spec: &Spec, task: &Task) -> Report {
    let mut report = task.report();
    let result = (|| -> AppResult<()> {
        task.check(state)?;
        spec.options.validate()?;
        let directory = files::job_directory(spec, &report.id)?;
        report.folder = directory.to_string_lossy().into_owned();
        let range = spec.options.range()?;
        for id in &spec.options.groups {
            task.check(state)?;
            let before = report.rows;
            let result = files::write_chat(
                state,
                task,
                &directory,
                &spec.options,
                &range,
                id,
                &mut report,
            );
            match result {
                Ok(Some(name)) => {
                    report.written += 1;
                    if report.files.len() < 100 {
                        report.files.push(name);
                        report.file_scopes.push(id.clone());
                    }
                }
                Ok(None) => report.unchanged += 1,
                Err(e) => {
                    report.rows = before;
                    task.check(state)?;
                    if report.errors.len() < 20 {
                        report.errors.push(format!(
                            "第 {} 个会话 · {}",
                            report.processed + 1,
                            e.user_message
                        ));
                    }
                }
            }
            report.processed += 1;
            task.update(&report);
        }
        Ok(())
    })();
    if let Err(e) = result {
        report.canceled = task.canceled.load(Ordering::Relaxed);
        if !report.canceled {
            report.errors.push(e.user_message);
        }
    }
    report
}

#[derive(Default)]
struct Coordinator(Mutex<Option<Arc<Task>>>);

/// 持有协调器锁时更新计划和历史，避免保存文件夹、删除计划、完成任务互相覆盖。
fn launch(
    app: &AppHandle,
    slot: &mut Option<Arc<Task>>,
    account: &str,
    spec: Spec,
    scheduled: bool,
) -> AppResult<()> {
    if slot.is_some() {
        return Err(invalid("已有导出任务进行中，请稍后再试。"));
    }
    let state = app.state::<AppState>();
    authorize(&state, account)?;
    spec.options.validate()?;
    files::check_folder(&spec.folder)?;
    let task = Arc::new(Task::new(account, &spec, scheduled));
    let worker = task.clone();
    let handle = app.clone();
    std::thread::Builder::new()
        .name("chat-export".into())
        .spawn(move || {
            let state = handle.state::<AppState>();
            let report = run_job(&state, &spec, &worker);
            let coord = handle.state::<Coordinator>();
            let mut active = coord.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Ok(mut book) = load(&state, &worker.account) {
                book.history.insert(0, report);
                book.history.truncate(30);
                if save(&state, &worker.account, &book).is_err() {
                    tracing::warn!("保存导出历史失败");
                }
            }
            *active = None;
        })
        .map_err(|_| invalid("未能启动导出任务，请稍后重试。"))?;
    *slot = Some(task);
    Ok(())
}

fn tick(app: &AppHandle) -> AppResult<()> {
    let state = app.state::<AppState>();
    let account = state.account();
    if super::cmd_lock::is_locked(&state) || account.is_empty() {
        return Ok(());
    }
    let coord = app.state::<Coordinator>();
    let mut active = coord.0.lock().map_err(|_| invalid("导出任务暂不可用。"))?;
    if active.is_some() {
        return Ok(());
    }
    let mut book = load(&state, &account)?;
    let now = Utc::now().timestamp();
    if let Some(plan) = book
        .schedules
        .iter_mut()
        .filter(|p| p.next <= now)
        .min_by_key(|p| p.next)
    {
        authorize(&state, &account)?;
        plan.advance(now);
        let spec = plan.spec.clone();
        save(&state, &account, &book)?;
        if let Err(e) = launch(app, &mut active, &account, spec.clone(), true) {
            let mut report = Task::new(&account, &spec, true).report();
            report.errors.push(e.user_message);
            book.history.insert(0, report);
            book.history.truncate(30);
            save(&state, &account, &book)?;
        }
    }
    Ok(())
}

/// 计划只在应用运行、账号已解锁时执行。重启或唤醒后合并错过的周期。
pub fn start_scheduler(app: AppHandle) {
    if !app.manage(Coordinator::default()) {
        return;
    }
    if std::thread::Builder::new()
        .name("export-timer".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(30));
            if app.try_state::<AppState>().is_none() {
                break;
            }
            let _ = tick(&app);
        })
        .is_err()
    {
        tracing::warn!("导出计划调度器启动失败");
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum ExportRequest {
    PickFolder,
    Status,
    Stats {
        groups: Vec<String>,
        options: Options,
    },
    Start {
        options: Options,
    },
    Schedule {
        options: Options,
        hours: u16,
        first: i64,
    },
    Delete {
        id: String,
    },
    Run {
        id: String,
    },
    Cancel {
        id: String,
    },
    Open {
        id: String,
    },
}

/// 只在返回前按当前授权过滤历史中的文件名和计划中的会话标识。磁盘文件始终由用户保管。
fn view(
    state: &AppState,
    account: &str,
    mut book: Book,
    mut running: Option<Report>,
) -> AppResult<Value> {
    use std::collections::HashSet;
    let allowed: HashSet<_> = if settings_repo::get_bool_or(&state.db, keys::NOTICE_WX, false)? {
        crate::store::group_repo::selected_for(&state.db, account)?
            .into_iter()
            .map(|g| g.id)
            .collect()
    } else {
        HashSet::new()
    };
    for p in &mut book.schedules {
        for id in &mut p.spec.options.groups {
            if !allowed.contains(id) {
                id.clear();
            }
        }
    }
    for r in book.history.iter_mut().chain(running.iter_mut()) {
        r.files = std::mem::take(&mut r.files)
            .into_iter()
            .zip(std::mem::take(&mut r.file_scopes))
            .filter_map(|(name, id)| allowed.contains(&id).then_some(name))
            .collect();
    }
    super::cmd_library::ensure_unlocked(state)?;
    if account != state.account() {
        return Err(invalid("账号已切换，请重新打开导出中心。"));
    }
    Ok(
        json!({"folder":book.folder,"history":book.history,"schedules":book.schedules,"running":running}),
    )
}

#[tauri::command(async)]
pub fn library_export(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    request: ExportRequest,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请从导出中心操作。"));
    }
    let app = window.app_handle();
    super::cmd_library::ensure_unlocked(&state)?;
    let account = state.account();
    if account.is_empty() {
        return Err(invalid("请先连接微信并勾选要导出的会话。"));
    }
    if let ExportRequest::Stats {
        groups,
        mut options,
    } = request
    {
        if groups.len() > 100 {
            return Err(invalid("请分批获取统计。"));
        }
        options.groups = groups;
        options.validate()?;
        authorize(&state, &account)?;
        let results = data::stats(&state.db, &account, &options)?;
        authorize(&state, &account)?;
        return Ok(json!(results));
    }
    let picked = if matches!(&request, ExportRequest::PickFolder) {
        let Some(path) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择导出目录")
            .blocking_pick_folder()
        else {
            return Ok(Value::Null);
        };
        let folder = path
            .into_path()
            .map_err(|_| invalid("请选择本机文件夹。"))?;
        files::check_folder(&folder)?;
        Some(folder)
    } else {
        None
    };
    super::cmd_library::ensure_unlocked(&state)?;
    if account != state.account() {
        return Err(invalid("账号已切换，请重新打开导出中心。"));
    }
    let coord = app.state::<Coordinator>();
    let mut active = coord.0.lock().map_err(|_| invalid("导出任务暂不可用。"))?;
    let mut book = load(&state, &account)?;
    let spec = |options: Options| -> AppResult<Spec> {
        options.validate()?;
        Ok(Spec {
            folder: book
                .folder
                .clone()
                .ok_or_else(|| invalid("请先选择保存位置。"))?,
            options,
        })
    };
    match request {
        ExportRequest::Status => {}
        ExportRequest::PickFolder => {
            book.folder = picked;
            save(&state, &account, &book)?;
        }
        ExportRequest::Start { options } => {
            launch(app, &mut active, &account, spec(options)?, false)?
        }
        ExportRequest::Schedule {
            options,
            hours,
            first,
        } => {
            authorize(&state, &account)?;
            let now = Utc::now().timestamp();
            if !matches!(hours, 1 | 6 | 12 | 24 | 168)
                || first <= now
                || first > now + 366 * 86400
                || book.schedules.len() >= 50
            {
                return Err(invalid("请检查首次执行时间和周期，最多可保存 50 条计划。"));
            }
            let spec = spec(options)?;
            files::check_folder(&spec.folder)?;
            book.schedules.push(Schedule {
                id: Uuid::new_v4().to_string(),
                spec,
                hours,
                next: first,
            });
            save(&state, &account, &book)?;
        }
        ExportRequest::Run { id } => {
            let plan = book
                .schedules
                .iter()
                .find(|p| p.id == id)
                .ok_or_else(|| invalid("这项计划已删除。"))?;
            launch(app, &mut active, &account, plan.spec.clone(), true)?;
        }
        ExportRequest::Delete { id } => {
            book.schedules.retain(|p| p.id != id);
            save(&state, &account, &book)?;
        }
        ExportRequest::Cancel { id } => {
            if let Some(task) = active
                .as_ref()
                .filter(|t| t.account == account && t.report().id == id)
            {
                task.canceled.store(true, Ordering::Relaxed);
            }
        }
        ExportRequest::Open { id } => {
            let report = book
                .history
                .iter()
                .find(|r| r.id == id)
                .ok_or_else(|| invalid("找不到这条导出记录。"))?;
            files::open_folder(std::path::Path::new(&report.folder))?;
        }
        ExportRequest::Stats { .. } => unreachable!(),
    }
    let running = active
        .as_ref()
        .filter(|t| t.account == account)
        .map(|t| t.report());
    drop(active);
    view(&state, &account, book, running)
}
