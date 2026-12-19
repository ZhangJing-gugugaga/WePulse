//! 读取主流程：选群检查 → 读取 → 归一 → 去重落库 → 覆盖/缺口 → 触发分析。
//!
//! 覆盖游标纪律（设计文档 3.1）：**只有该批消息全部落库 + 分析入队成功**才前移。

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::datasource::{json_import, wechat, MessageSource};
use crate::domain::model::{ReadRequest, SourceKind};
use crate::error::{AppError, AppResult, ErrCode};
use crate::pipeline::analyze;
use crate::runtime::usage;
use crate::store::settings_repo;
use crate::config::keys;
use crate::pipeline::{ModelClient, ModelResult};
use crate::domain::model::Context;
use crate::state::AppState;
use crate::store::{account_repo, coverage_repo, group_repo, message_repo};
use crate::util::{now_local, now_utc};

/// 事件名。
pub const EVENT_READ_PROGRESS: &str = "wp://read-progress";
pub const EVENT_READ_FINISHED: &str = "wp://read-finished";
pub const EVENT_TODOS_CHANGED: &str = "wp://todos-changed";
pub const EVENT_COVERAGE_CHANGED: &str = "wp://coverage-changed";
pub const EVENT_USAGE_CHANGED: &str = "wp://usage-changed";

/// 单群进度（与 `GroupProgress` DTO 同名同义）。
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupProgress {
    pub group_id: String,
    pub group_name: String,
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_to: Option<String>,
    pub inserted: i64,
    pub skipped: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
}

impl GroupProgress {
    /// 刚入队（还没轮到）：前端「还没读完」列表能立刻显示全部已选群。
    pub fn queued(group_id: &str, group_name: &str) -> Self {
        Self {
            group_id: group_id.to_string(),
            group_name: group_name.to_string(),
            phase: "queued".to_string(),
            read_to: None,
            inserted: 0,
            skipped: 0,
            error: None,
        }
    }
}

/// 进度事件最小间隔（毫秒）。前端只信 `read_state` 快照，事件仅作「该回查了」的信号。
pub const PROGRESS_THROTTLE_MS: u128 = 300;

/// 阶段是否已收尾（`done` / `failed` 都算不再等待）。
pub fn is_finished(phase: &str) -> bool {
    phase == "done" || phase == "failed"
}

/// 一次读取的请求。
#[derive(Debug, Clone)]
pub struct ReadRunRequest {
    /// 由命令层预先生成（前端立刻拿到 `runId` 才能订阅进度）；为空时内部补一个。
    pub run_id: String,
    pub trigger: String,
    pub group_ids: Vec<String>,
    pub from_utc: Option<String>,
    pub to_utc: Option<String>,
}

/// 一次读取的结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadRunReport {
    pub run_id: String,
    pub ok: bool,
    pub inserted: i64,
    pub gaps: i64,
    pub per_group: Vec<GroupProgress>,
}

/// 读取进度载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadProgressPayload {
    pub run_id: String,
    pub per_group: Vec<GroupProgress>,
    pub done_groups: i64,
    pub total_groups: i64,
}

/// 读取结束载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFinishedPayload {
    pub run_id: String,
    pub ok: bool,
    pub gaps: i64,
    pub inserted: i64,
}

/// 执行一次读取（同步，调用方负责放线程）。
pub fn run_once(state: &AppState, request: ReadRunRequest) -> AppResult<ReadRunReport> {
    let account_id = state.account();
    if account_id.is_empty() {
        return Err(AppError::new(ErrCode::WxNotLoggedIn));
    }

    let playback = isolated_playback(state);
    if std::env::var_os("WEPULSE_PLAYBACK").is_some() && !playback {
        return Err(AppError::new(ErrCode::InvalidArg).detail("消息回放仅限独立测试资料"));
    }
    let from = request.from_utc.as_deref().map(crate::util::parse_iso_utc);
    let to = request.to_utc.as_deref().map(crate::util::parse_iso_utc);
    if from == Some(None) || to == Some(None) || matches!((from, to), (Some(a), Some(b)) if a > b) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("请检查读取时间范围"));
    }
    if !playback && !settings_repo::get_bool_or(&state.db, keys::NOTICE_WX, false)? {
        return Err(AppError::new(ErrCode::InvalidArg).detail("请先确认本机读取范围"));
    }
    let targets: Vec<_> = group_repo::selected_for(&state.db, &account_id)?.into_iter()
        .filter(|group| request.group_ids.is_empty() || request.group_ids.contains(&group.id))
        .map(|group| (group.id, group.name)).collect();
    if request.group_ids.iter().any(|id| !targets.iter().any(|(selected,_)| selected == id)) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("只能读取已选且未暂停的群"));
    }
    for (id, _) in &targets { ensure_active(state, &account_id, id)?; }
    if targets.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("还没有选择要读取的群"));
    }

    let run_id = if request.run_id.trim().is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        request.run_id.clone()
    };
    let total = targets.len() as i64;
    mark_running(state, &run_id, &request.trigger, total);
    coverage_repo::start_run(&state.db, &run_id, Some(&account_id), &request.trigger, &request.group_ids)?;

    let report = if playback {
        read_with(state, &account_id, &crate::datasource::playback::PlaybackSource::new(), &targets, &run_id, &request)
    } else {
        let probe = crate::ipc::cmd_wechat::probe_of(state);
        if probe.account_dir.as_deref().and_then(|dir| dir.file_name()).and_then(|id| id.to_str()) != Some(account_id.as_str()) {
            Err(AppError::new(ErrCode::WxNotLoggedIn).detail("请确认登录的是设置时的帐号"))
        } else {
            let source = wechat::WeChatSource::with_probe(probe, state.work_dir.clone());
            read_with(state, &account_id, &source, &targets, &run_id, &request)
        }
    };

    match report {
        Ok((inserted, gaps, per_group)) => {
            let ok = per_group.iter().all(|group| group.phase == "done");
            finish_run(state, &run_id, ok, inserted, gaps);
            coverage_repo::finish_run(
                &state.db,
                &run_id,
                if ok { "ok" } else { "partial" },
                &serde_json::json!({"inserted": inserted, "gaps": gaps}),
            )?;
            if ok && !playback { account_repo::mark_read_ok(&state.db, &account_id)?; }
            if let Some(app) = state.app() {
                let _ = app.emit(
                    EVENT_READ_FINISHED,
                    ReadFinishedPayload {
                        run_id: run_id.clone(),
                        ok,
                        gaps,
                        inserted,
                    },
                );
                let _ = app.emit(
                    EVENT_COVERAGE_CHANGED,
                    serde_json::json!({"groups": targets.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>()}),
                );
            }
            Ok(ReadRunReport {
                run_id,
                ok,
                inserted,
                gaps,
                per_group,
            })
        }
        Err(error) => {
            finish_run(state, &run_id, false, 0, 0);
            coverage_repo::finish_run(
                &state.db,
                &run_id,
                "failed",
                &serde_json::json!({"code": error.code.as_text()}),
            )?;
            Err(error)
        }
    }
}

/// 桌面宿主不能经环境变量切换到回放，持久化测试也不能写正式库。
fn isolated_playback(state: &AppState) -> bool {
    if state.app().is_some() || std::env::var("WEPULSE_PLAYBACK").as_deref() != Ok("1") {
        return false;
    }
    let path = state.db.path();
    path == std::path::Path::new(":memory:") ||
        (state.account() == "playback" && path.file_name() == Some(std::ffi::OsStr::new("playback.db"))
         && path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str())
             .and_then(|s| s.strip_prefix("wepulse-replay-")).is_some_and(|s| uuid::Uuid::parse_str(s).is_ok()))
}

/// 用指定数据源读取并落库 + 分析。
fn read_with(
    state: &AppState,
    account_id: &str,
    source: &dyn MessageSource,
    targets: &[(String, String)],
    run_id: &str,
    request: &ReadRunRequest,
) -> AppResult<(i64, i64, Vec<GroupProgress>)> {
    let group_ids: Vec<String> = targets.iter().map(|(id, _)| id.clone()).collect();
    let mut read_request = ReadRequest::new(group_ids);
    read_request.from_utc = request.from_utc.clone();
    read_request.to_utc = request.to_utc.clone();
    let local = source.kind() == SourceKind::Builtin;
    if local {
        let now = chrono::Utc::now();
        let end = read_request.to_utc.as_deref().and_then(crate::util::parse_iso_utc).unwrap_or(now).min(now);
        read_request.to_utc = Some(end.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
    }
    if local && read_request.from_utc.is_none() {
        let days = settings_repo::get_i64_or(&state.db, keys::READ_FIRST_DAYS, crate::config::Defaults::FIRST_DAYS)?.clamp(1, 365);
        let start = chrono::Utc::now() - chrono::Duration::days(days);
        let overlap = chrono::Duration::minutes(state.preset.read.overlap_minutes.clamp(0, 1440));
        read_request.overlap_minutes = overlap.num_minutes();
        for (id, _) in targets {
            let cursor = coverage_repo::get(&state.db, id)?
                .filter(|row| row.account_id == account_id && row.source == source.kind().as_str())
                .and_then(|row| row.cursor_utc)
                .and_then(|stamp| crate::util::parse_iso_utc(&stamp)).map(|t| t - overlap).unwrap_or(start);
            read_request.group_from_utc.insert(id.clone(),
                cursor.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
        }
    }
    if let Some(end) = read_request.to_utc.as_deref().and_then(crate::util::parse_iso_utc) {
        if targets.iter().any(|(id,_)| read_request.from_for(id).and_then(crate::util::parse_iso_utc).is_some_and(|start|start>end)) {
            return Err(AppError::new(ErrCode::InvalidArg).detail("读取开始时间晚于结束时间"));
        }
    }
    let total = targets.len() as i64;

    // 一进来就把全部已选群落到快照里（phase=queued），
    // 这样「还没读完：A、B」从一开始就有内容，不会等第一个群跑完才出现。
    let mut per_group: Vec<GroupProgress> = targets
        .iter()
        .map(|(group_id, group_name)| GroupProgress::queued(group_id, group_name))
        .collect();
    record_progress(state, run_id, &per_group, total, true);

    crate::ipc::emit_island_view(state);
    // 取整批（快照/解密/提取都发生在数据源内部）
    set_all_phase(&mut per_group, "snapshot");
    record_progress(state, run_id, &per_group, total, true);
    let batch = match source.read(&read_request) {
        Ok(batch) => batch,
        Err(error) => {
            for entry in per_group.iter_mut() {
                if !is_finished(&entry.phase) {
                    if local && ensure_active(state, account_id, &entry.group_id).is_ok() {
                        coverage_repo::mark_read_error(&state.db, account_id, &entry.group_id, error.code)?;
                        record_gap_if_range(&state.db, &entry.group_id, &read_request, error.code);
                    }
                    entry.phase = "failed".to_string();
                    entry.error = Some(error.clone());
                }
            }
            record_progress(state, run_id, &per_group, total, true);
            return Err(error);
        }
    };
    set_all_phase(&mut per_group, "extract");
    record_progress(state, run_id, &per_group, total, true);

    let mut inserted_total = 0i64;
    let analyze_settings = state.analyze_settings();

    let client = GuardedModel { state, account_id, playback: source.kind() == SourceKind::Playback,
        allow_references: !matches!(request.trigger.as_str(), "initial" | "backfill")
            && request.from_utc.is_none() && request.to_utc.is_none(),
        blocked: std::sync::Mutex::new(None) };

    for (index, (group_id, group_name)) in targets.iter().enumerate() {
        ensure_active(state, account_id, group_id)?;
        let group_messages: Vec<_> = batch
            .messages
            .iter()
            .filter(|message| &message.group_id == group_id)
            .cloned()
            .collect();

        let mut records = batch.per_group.iter().filter(|g| g.group_id == *group_id).peekable();
        let from = read_request.from_for(group_id).and_then(crate::util::parse_iso_utc);
        let to = read_request.to_utc.as_deref().and_then(crate::util::parse_iso_utc);
        let group_error = if group_messages.iter().any(|m| {
            m.source != source.kind() || !crate::util::parse_iso_utc(&m.sent_at_utc)
                .is_some_and(|t| from.map_or(true, |v| t >= v) && to.map_or(true, |v| t <= v))
        }) {
            Some(AppError::new(ErrCode::InvalidArg).detail("消息不在本次请求的数据来源或时间范围内"))
        } else if records.peek().is_none() {
            Some(AppError::new(ErrCode::WxNoLocalRecord))
        } else {
            records.find_map(|record| record.error.clone())
        };
        if let Some(error) = group_error {
            if local {
                coverage_repo::mark_read_error(&state.db, account_id, group_id, error.code)?;
                record_gap_if_range(&state.db, group_id, &read_request, error.code);
            }
            per_group[index] = GroupProgress {
                group_id: group_id.clone(),
                group_name: group_name.clone(),
                phase: "failed".to_string(),
                read_to: None,
                inserted: 0,
                skipped: 0,
                error: Some(error),
            };
            record_progress(state, run_id, &per_group, total, false);
            continue;
        }

        per_group[index].phase = "persist".to_string();
        record_progress(state, run_id, &per_group, total, false);

        let (inserted, skipped) = message_repo::insert_checked(
            &state.db, account_id, &group_messages,
            matches!(request.trigger.as_str(), "initial" | "backfill"),
            |conn| client.check_group(conn, group_id, false),
        )?;
        inserted_total += inserted as i64;

        per_group[index].phase = "analyze".to_string();
        per_group[index].inserted = inserted as i64;
        per_group[index].skipped = skipped as i64;
        record_progress(state, run_id, &per_group, total, false);

        // 分析：失败不阻断落库，消息留在待分析队列
        let rule = state.group_rules()?.into_iter().find(|rule| &rule.group_id == group_id && rule.selected && !rule.paused)
            .ok_or_else(|| AppError::new(ErrCode::Cancelled))?;
        let start_row = if request.trigger == "initial" {
            Some(crate::store::first_read::watermark(&state.db)?)
        } else { None };
        let mut pending = message_repo::awaiting_analysis(&state.db, account_id, group_id, group_name, source.kind().as_str())?;
        if matches!(request.trigger.as_str(), "initial" | "backfill") || request.from_utc.is_some() || request.to_utc.is_some() {
            pending.retain(|m| crate::util::parse_iso_utc(&m.sent_at_utc)
                .is_some_and(|t| from.map_or(true, |v| t >= v) && to.map_or(true, |v| t <= v)));
        }
        let outcome: AppResult<()> = (|| {
            for chunk in pending.chunks(state.preset.batch_max_messages.clamp(1, 100)) {
                ensure_active(state, account_id, group_id)?;
                let reject_rules = crate::store::rule_repo::active_for(&state.db, account_id)?;
                analyze::analyze_group(&state.db, account_id, &client, chunk, &rule, &reject_rules, &analyze_settings)?;
            }
            ensure_active(state, account_id, group_id)
        })();

        let read_to = group_messages
            .iter()
            .map(|message| message.sent_at_utc.clone())
            .max();
        match outcome {
            Ok(()) => {
                if let Some(start_row) = start_row {
                    crate::store::first_read::record(&state.db, account_id, group_id, run_id, start_row, &group_messages)?;
                }
                // 只有「消息全部落库 + 分析入队成功」才前移游标
                if local {
                    let end = read_request.to_utc.as_deref().ok_or_else(|| AppError::new(ErrCode::InvalidArg))?;
                    coverage_repo::record_check_with_gaps(
                        &state.db, account_id, source.kind().as_str(), group_id,
                        read_request.from_for(group_id), end, read_to.as_deref(), &batch.gaps,
                        |conn| client.check_group(conn, group_id, false),
                    )?;
                }
                per_group[index] = GroupProgress {
                    group_id: group_id.clone(),
                    group_name: group_name.clone(),
                    phase: "done".to_string(),
                    read_to: read_to.map(|value| crate::util::to_local_string(&value)),
                    inserted: inserted as i64,
                    skipped: skipped as i64,
                    error: crate::store::queue_repo::pending_error_for(&state.db, account_id, group_id)?
                        .map(AppError::new),
                };
                if let Some(app) = state.app() {
                    usage::emit_usage(&app, state)?;
                }
            }
            Err(error) => {
                if error.code == ErrCode::Cancelled { return Err(error); }
                if local && ensure_active(state, account_id, group_id).is_ok() {
                    coverage_repo::mark_read_error(&state.db, account_id, group_id, error.code)?;
                    record_gap_if_range(&state.db, group_id, &read_request, error.code);
                }
                per_group[index] = GroupProgress {
                    group_id: group_id.clone(),
                    group_name: group_name.clone(),
                    phase: "failed".to_string(),
                    read_to: None,
                    inserted: inserted as i64,
                    skipped: skipped as i64,
                    error: Some(error),
                };
            }
        }

        record_progress(state, run_id, &per_group, total, false);
    }
    // 收尾强制刷一次，保证快照与事件都停在最终状态
    record_progress(state, run_id, &per_group, total, true);

    if local && per_group.iter().all(|g| g.phase=="done") && crate::store::queue_repo::pending_count_for(&state.db, account_id)? == 0 {
        crate::ipc::set_conn(state, "ok");
    }
    // 统一走 `ipc::emit_todos_changed`（载荷含 changedIds / counts，与命令层同源）
    crate::ipc::emit_todos_changed(state, "read");
    let mut gaps = 0;
    if local {
        for (group_id, _) in targets {
            gaps += coverage_repo::gap_total_of_group(&state.db, group_id)?;
        }
    }
    Ok((inserted_total, gaps, per_group))
}

/// 失败时记录未完成区间，供后续补读成功时由 `subtract_checked` 自动闭合。
fn record_gap_if_range(db: &crate::store::Db, group_id: &str, request: &ReadRequest, code: ErrCode) {
    let (Some(from), Some(to)) = (request.from_for(group_id), request.to_utc.as_deref()) else {
        return;
    };
    if let (Some(f), Some(t)) = (crate::util::parse_iso_utc(from), crate::util::parse_iso_utc(to)) {
        if f < t {
            let _ = coverage_repo::add_gap(db, group_id, from, to, &code.as_text());
        }
    }
}

/// 批量改阶段（仍处于未收尾的群）。
fn set_all_phase(per_group: &mut [GroupProgress], phase: &str) {
    for entry in per_group.iter_mut() {
        if !is_finished(&entry.phase) {
            entry.phase = phase.to_string();
        }
    }
}

fn ensure_active(state: &AppState, account: &str, group: &str) -> AppResult<()> {
    if !isolated_playback(state) && !settings_repo::get_bool_or(&state.db, keys::NOTICE_WX, false)? {
        return Err(AppError::new(ErrCode::Cancelled));
    }
    let cancelled = state.read.lock().map(|slot| slot.running && slot.cancel.as_ref()
        .is_some_and(|flag| flag.load(std::sync::atomic::Ordering::SeqCst))).unwrap_or(true);
    let active: bool = state.db.with(|conn| Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_group WHERE id=?1 AND account_id=?2 AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly'))",
        [group, account], |row| row.get(0))?))?;
    if state.cancel.load(std::sync::atomic::Ordering::SeqCst) || cancelled || !active || state.account() != account { return Err(AppError::new(ErrCode::Cancelled)); }
    Ok(())
}

struct GuardedModel<'a> {
    state: &'a AppState,
    account_id: &'a str,
    playback: bool,
    allow_references: bool,
    blocked: std::sync::Mutex<Option<ErrCode>>,
}

impl GuardedModel<'_> {
    fn check_group(&self, conn: &rusqlite::Connection, group: &str, success: bool) -> AppResult<()> {
        let cancelled = self.state.read.lock().map(|slot| slot.running && slot.cancel.as_ref()
            .is_some_and(|flag| flag.load(std::sync::atomic::Ordering::SeqCst))).unwrap_or(true);
        let active: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM chat_group WHERE account_id=?1 AND id=?2
            AND selected=1 AND paused=0 AND policy NOT IN ('intelOnly','paused'))",
            [self.account_id, group], |r| r.get(0))?;
        let consent = |key: &str| conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM setting WHERE key=?1 AND lower(value) IN ('1','true'))",
            [key], |r| r.get::<_,bool>(0));
        if cancelled || !active || self.account_id != self.state.account() || self.state.cancel.load(std::sync::atomic::Ordering::SeqCst)
            || (!self.playback && (!consent(keys::NOTICE_WX)? || (success && !consent(keys::NOTICE_MODEL)?))) {
            return Err(AppError::new(ErrCode::Cancelled));
        }
        Ok(())
    }
}

impl ModelClient for GuardedModel<'_> {
    fn model_name(&self) -> String { self.state.model_name() }
    fn allow_references(&self) -> bool { self.allow_references }
    fn check_commit(&self, conn: &rusqlite::Connection, context: &Context, success: bool) -> AppResult<()> {
        self.check_group(conn, &context.group_id, success)
    }
    fn analyze(&self, context: &Context) -> AppResult<ModelResult> {
        let state = self.state;
        ensure_active(state, self.account_id, &context.group_id)?;
        if self.playback { return crate::pipeline::playback_result(context); }
        if !settings_repo::get_bool_or(&state.db, keys::NOTICE_WX, false)? {
            return Err(AppError::new(ErrCode::Cancelled));
        }
        if !settings_repo::get_bool_or(&state.db, keys::NOTICE_MODEL, false)? {
            return Err(AppError::new(ErrCode::ModelNoKey));
        }
        if let Some(code) = *self.blocked.lock().map_err(|_| AppError::new(ErrCode::Unknown))? {
            return Err(AppError::new(code));
        }
        if !usage::has_quota(&state.db)? { return Err(AppError::new(ErrCode::QuotaLocalCap)); }
        let client = state.model();
        let result = client.analyze(context);
        if !matches!(&result, Err(error) if error.code == ErrCode::ModelNoKey) {
            let (input, output) = result.as_ref().map(analyze::tokens_of).unwrap_or_default();
            let price = &state.preset.pricing;
            usage::record_call(&state.db, input, output, price.input_per_k_micro, price.output_per_k_micro)?;
        }
        ensure_active(state, self.account_id, &context.group_id)?;
        if !settings_repo::get_bool_or(&state.db, keys::NOTICE_MODEL, false)?
            || !std::sync::Arc::ptr_eq(&client, &state.model()) {
            return Err(AppError::new(ErrCode::Cancelled));
        }
        if let Err(error) = &result {
            if let Ok(mut blocked) = self.blocked.lock() { *blocked = Some(error.code); }
            match error.code {
                ErrCode::ModelBalance => crate::ipc::set_conn(state, "balance"),
                ErrCode::ModelNoKey | ErrCode::ModelAuth => crate::ipc::set_conn(state, "noKey"),
                _ => {} // 模型超时、限流或输出异常不能据此判定微信断线。
            }
        }
        ensure_active(state, self.account_id, &context.group_id)?;
        result
    }
}

/// 调试文件只在独立内存库中校验、去重。文件字段无权选群、改覆盖或启动识别。
pub fn import_fixture(_state: &AppState, path: &str) -> AppResult<(String, usize)> {
    let source = json_import::JsonImportSource { path: std::path::PathBuf::from(path) };
    let batch = source.read(&ReadRequest::new(Vec::new()))?;
    let isolated = crate::store::Db::in_memory()?;
    let (inserted, _) = message_repo::insert_batch(&isolated, "fixture", &batch.messages)?;
    Ok((uuid::Uuid::new_v4().to_string(), inserted))
}

fn mark_running(state: &AppState, run_id: &str, trigger: &str, total: i64) {
    if let Ok(mut slot) = state.read.lock() {
        let reserved = slot.running && slot.run_id.as_deref() == Some(run_id);
        slot.running = true;
        slot.run_id = Some(run_id.to_string());
        slot.trigger = Some(trigger.to_string());
        slot.started_at = Some(now_utc());
        slot.total_groups = total;
        slot.done_groups = 0;
        slot.per_group = Vec::new();
        slot.last_emit = None;
        if !reserved { slot.cancel = Some(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false))); }
    }
    if let Ok(mut slot) = state.island.lock() {
        slot.reading = true;
    }
}

/// 收尾：`running` 置 false，但**保留** `per_group` 最后一次结果供 `read_state` 回查。
pub(crate) fn finish_run(state: &AppState, run_id: &str, ok: bool, inserted: i64, gaps: i64) {
    if let Ok(mut slot) = state.read.lock() {
        if slot.run_id.as_deref() != Some(run_id) { return; }
        slot.running = false;
        slot.done_groups = slot
            .per_group
            .iter()
            .filter(|entry| is_finished(&entry.phase))
            .count() as i64;
        if slot.total_groups == 0 {
            slot.total_groups = slot.per_group.len() as i64;
        }
    }
    if let Ok(mut slot) = state.island.lock() {
        slot.reading = false;
    }
    tracing::info!(run_id, ok, inserted, gaps, "读取结束，时间 {}", now_local());
}

/// 写入进度快照并按需（节流）广播事件。
///
/// 快照是**唯一事实来源**：`read_state` 直接读 `state.read.per_group`，
/// 事件载荷与它同一份派生（不另存一份状态，避免两套口径漂移）。
/// `force = true` 时无视节流立刻广播（阶段切换关键点与收尾用）。
pub fn record_progress(
    state: &AppState,
    run_id: &str,
    per_group: &[GroupProgress],
    total: i64,
    force: bool,
) {
    let done_groups = per_group
        .iter()
        .filter(|entry| is_finished(&entry.phase))
        .count() as i64;

    let mut should_emit = force;
    if let Ok(mut slot) = state.read.lock() {
        slot.per_group = per_group.to_vec();
        slot.total_groups = total;
        slot.done_groups = done_groups;
        let now = std::time::Instant::now();
        if force {
            slot.last_emit = Some(now);
        } else {
            let idle = slot
                .last_emit
                .map(|at| now.duration_since(at).as_millis())
                .unwrap_or(u128::MAX);
            if idle >= PROGRESS_THROTTLE_MS {
                slot.last_emit = Some(now);
                should_emit = true;
            }
        }
    }
    if !should_emit {
        return;
    }
    let Some(app) = state.app() else {
        return;
    };
    let _ = app.emit(
        EVENT_READ_PROGRESS,
        ReadProgressPayload {
            run_id: run_id.to_string(),
            per_group: per_group.to_vec(),
            done_groups,
            total_groups: total,
        },
    );
}

/// 取消当前读取（`read_cancel`）。
pub fn cancel(state: &AppState, run_id: &str) -> AppResult<()> {
    let slot = state.read.lock().map_err(|_| AppError::new(ErrCode::Unknown))?;
    if !slot.running || slot.run_id.as_deref() != Some(run_id) {
        return Err(AppError::new(ErrCode::NotFound).detail("runId 不匹配"));
    }
    if let Some(flag) = slot.cancel.as_ref() {
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    tracing::info!(run_id, "读取已请求取消");
    Ok(())
}

/// 事件载荷里的 `AppHandle` 便利函数（`runtime` 内部用）。
///
/// 等价于 `crate::ipc::emit_todos_changed`，但只拿得到 `AppHandle` 时用它；
/// 有 `&AppState` 时优先用 ipc 版本（载荷更完整）。
pub fn emit_todos_changed(app: &AppHandle, reason: &str) {
    let _ = app.emit(EVENT_TODOS_CHANGED, serde_json::json!({"reason": reason}));
}
