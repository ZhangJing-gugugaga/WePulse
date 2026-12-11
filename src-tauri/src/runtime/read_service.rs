//! 读取主流程：选群检查 → 读取 → 归一 → 去重落库 → 覆盖/缺口 → 触发分析。
//!
//! 覆盖游标纪律（设计文档 3.1）：**只有该批消息全部落库 + 分析入队成功**才前移。

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::datasource::{json_import, wechat, MessageSource};
use crate::domain::model::{ReadRequest, SourceBatch, SourceKind};
use crate::error::{AppError, AppResult, ErrCode};
use crate::pipeline::analyze;
use crate::runtime::usage;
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

    // 选群检查：显式指定则用它，否则取已选且未暂停的群
    let selected = group_repo::selected(&state.db)?;
    let targets: Vec<(String, String)> = if request.group_ids.is_empty() {
        selected
            .iter()
            .map(|group| (group.id.clone(), group.name.clone()))
            .collect()
    } else {
        let mut out = Vec::new();
        for group_id in &request.group_ids {
            match group_repo::get(&state.db, group_id)? {
                Some(group) => out.push((group.id, group.name)),
                None => {
                    return Err(AppError::new(ErrCode::InvalidArg).detail(format!("未知群：{group_id}")))
                }
            }
        }
        out
    };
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

    let source_kind = if std::env::var("WEPULSE_PLAYBACK").is_ok() {
        SourceKind::Playback
    } else {
        SourceKind::Builtin
    };

    let report = match source_kind {
        SourceKind::Playback => read_with(
            state,
            &account_id,
            &ReadPlaybackSource::new(),
            &targets,
            &run_id,
            &request,
        ),
        _ => {
            let wechat_source = wechat::WeChatSource::new(state.work_dir.clone());
            let status = wechat_source.detect();
            if !status.available {
                let error = status.reason.unwrap_or_else(|| AppError::new(ErrCode::WxKeyUnavailable));
                finish_run(state, &run_id, false, 0, 0);
                coverage_repo::finish_run(&state.db, &run_id, "failed", &serde_json::json!({"code": error.code.as_text()}))?;
                return Err(error);
            }
            read_with(state, &account_id, &wechat_source, &targets, &run_id, &request)
        }
    };

    match report {
        Ok((inserted, gaps, per_group)) => {
            finish_run(state, &run_id, true, inserted, gaps);
            coverage_repo::finish_run(
                &state.db,
                &run_id,
                "ok",
                &serde_json::json!({"inserted": inserted, "gaps": gaps}),
            )?;
            account_repo::mark_read_ok(&state.db, &account_id)?;
            if let Some(app) = state.app() {
                let _ = app.emit(
                    EVENT_READ_FINISHED,
                    ReadFinishedPayload {
                        run_id: run_id.clone(),
                        ok: true,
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
                ok: true,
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
            if let Some(app) = state.app() {
                let _ = app.emit(
                    EVENT_READ_FINISHED,
                    ReadFinishedPayload {
                        run_id: run_id.clone(),
                        ok: false,
                        gaps: 0,
                        inserted: 0,
                    },
                );
            }
            Err(error)
        }
    }
}

/// 回放数据源（`WEPULSE_PLAYBACK=1` 时用于演示/自动化，界面上标「回放」）。
struct ReadPlaybackSource;

impl ReadPlaybackSource {
    fn new() -> Self {
        Self
    }
}

impl MessageSource for ReadPlaybackSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Playback
    }

    fn detect(&self) -> crate::domain::model::SourceStatus {
        crate::datasource::playback_status()
    }

    fn read(&self, request: &ReadRequest) -> AppResult<SourceBatch> {
        crate::datasource::playback::PlaybackSource::new().read(request)
    }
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
    let total = targets.len() as i64;

    // 一进来就把全部已选群落到快照里（phase=queued），
    // 这样「还没读完：A、B」从一开始就有内容，不会等第一个群跑完才出现。
    let mut per_group: Vec<GroupProgress> = targets
        .iter()
        .map(|(group_id, group_name)| GroupProgress::queued(group_id, group_name))
        .collect();
    record_progress(state, run_id, &per_group, total, true);

    // 取整批（快照/解密/提取都发生在数据源内部）
    set_all_phase(&mut per_group, "snapshot");
    record_progress(state, run_id, &per_group, total, true);
    let batch = match source.read(&read_request) {
        Ok(batch) => batch,
        Err(error) => {
            for entry in per_group.iter_mut() {
                if !is_finished(&entry.phase) {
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
    let rules = state.group_rules()?;
    let analyze_settings = state.analyze_settings();
    let reject_rules = crate::store::rule_repo::active(&state.db)?;
    let client = state.model();

    for (index, (group_id, group_name)) in targets.iter().enumerate() {
        let group_messages: Vec<_> = batch
            .messages
            .iter()
            .filter(|message| &message.group_id == group_id)
            .cloned()
            .collect();

        if group_messages.is_empty() {
            coverage_repo::mark_error(&state.db, group_id, ErrCode::WxNoLocalRecord)?;
            per_group[index] = GroupProgress {
                group_id: group_id.clone(),
                group_name: group_name.clone(),
                phase: "failed".to_string(),
                read_to: None,
                inserted: 0,
                skipped: 0,
                error: Some(AppError::new(ErrCode::WxNoLocalRecord)),
            };
            record_progress(state, run_id, &per_group, total, false);
            continue;
        }

        per_group[index].phase = "persist".to_string();
        record_progress(state, run_id, &per_group, total, false);

        let (inserted, skipped) = message_repo::insert_batch(&state.db, account_id, &group_messages)?;
        inserted_total += inserted as i64;

        per_group[index].phase = "analyze".to_string();
        per_group[index].inserted = inserted as i64;
        per_group[index].skipped = skipped as i64;
        record_progress(state, run_id, &per_group, total, false);

        // 分析：失败不阻断落库，消息留在待分析队列
        let rule = rules
            .iter()
            .find(|rule| &rule.group_id == group_id)
            .cloned()
            .unwrap_or_else(|| crate::domain::model::GroupRule {
                group_id: group_id.clone(),
                selected: true,
                paused: false,
                policy: "all".to_string(),
                my_aliases: vec![],
            });
        let outcome = analyze::analyze_group(
            &state.db,
            account_id,
            client.as_ref(),
            &group_messages,
            &rule,
            &reject_rules,
            &analyze_settings,
        );

        let read_to = group_messages
            .iter()
            .map(|message| message.sent_at_utc.clone())
            .max();
        match outcome {
            Ok(outcome) => {
                // 只有「消息全部落库 + 分析入队成功」才前移游标
                if let Some(read_to) = read_to.as_deref() {
                    coverage_repo::advance(
                        &state.db,
                        account_id,
                        source.kind().as_str(),
                        group_id,
                        read_request.from_utc.as_deref(),
                        read_to,
                    )?;
                }
                per_group[index] = GroupProgress {
                    group_id: group_id.clone(),
                    group_name: group_name.clone(),
                    phase: "done".to_string(),
                    read_to: read_to.map(|value| crate::util::to_local_string(&value)),
                    inserted: inserted as i64,
                    skipped: skipped as i64,
                    error: None,
                };
                if let Some(app) = state.app() {
                    usage::emit_usage(&app, state)?;
                }
                let _ = outcome;
            }
            Err(error) => {
                coverage_repo::mark_error(&state.db, group_id, error.code)?;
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

    // 统一走 `ipc::emit_todos_changed`（载荷含 changedIds / counts，与命令层同源）
    crate::ipc::emit_todos_changed(state, "read");
    let gaps = coverage_repo::gap_total(&state.db)?;
    Ok((inserted_total, gaps, per_group))
}

/// 批量改阶段（仍处于未收尾的群）。
fn set_all_phase(per_group: &mut [GroupProgress], phase: &str) {
    for entry in per_group.iter_mut() {
        if !is_finished(&entry.phase) {
            entry.phase = phase.to_string();
        }
    }
}

/// 导入 JSON 夹具（高级设置）。
pub fn import_fixture(state: &AppState, path: &str) -> AppResult<String> {
    let account_id = state.account();
    if account_id.is_empty() {
        return Err(AppError::new(ErrCode::WxNotLoggedIn));
    }
    let source = json_import::JsonImportSource {
        path: std::path::PathBuf::from(path),
    };
    let batch = source.read(&ReadRequest::new(Vec::new()))?;
    let run_id = uuid::Uuid::new_v4().to_string();

    for group in &batch.per_group {
        group_repo::upsert_discovered(
            &state.db,
            &account_id,
            &[(group.group_id.clone(), group.group_name.clone(), None)],
        )?;
        group_repo::apply_selection(&state.db, &group.group_id, Some(true), None, None, None)?;
    }

    let (inserted, _) = message_repo::insert_batch(&state.db, &account_id, &batch.messages)?;
    let rules = state.group_rules()?;
    let analyze_settings = state.analyze_settings();
    let client = state.model();
    let reject_rules = crate::store::rule_repo::active(&state.db)?;
    for group in &batch.per_group {
        let messages: Vec<_> = batch
            .messages
            .iter()
            .filter(|message| message.group_id == group.group_id)
            .cloned()
            .collect();
        let rule = rules
            .iter()
            .find(|rule| rule.group_id == group.group_id)
            .cloned()
            .unwrap_or_else(|| crate::domain::model::GroupRule {
                group_id: group.group_id.clone(),
                selected: true,
                paused: false,
                policy: "all".to_string(),
                my_aliases: vec![],
            });
        let _ = analyze::analyze_group(
            &state.db,
            &account_id,
            client.as_ref(),
            &messages,
            &rule,
            &reject_rules,
            &analyze_settings,
        );
        if let Some(read_to) = group.read_to.as_deref() {
            coverage_repo::advance(&state.db, &account_id, "import", &group.group_id, None, read_to)?;
        }
    }

    tracing::info!(inserted, "导入夹具完成");
    Ok(run_id)
}

fn mark_running(state: &AppState, run_id: &str, trigger: &str, total: i64) {
    if let Ok(mut slot) = state.read.lock() {
        slot.running = true;
        slot.run_id = Some(run_id.to_string());
        slot.trigger = Some(trigger.to_string());
        slot.started_at = Some(now_utc());
        slot.total_groups = total;
        slot.done_groups = 0;
        slot.per_group = Vec::new();
        slot.last_emit = None;
        slot.cancel = Some(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
    }
    if let Ok(mut slot) = state.island.lock() {
        slot.reading = true;
    }
}

/// 收尾：`running` 置 false，但**保留** `per_group` 最后一次结果供 `read_state` 回查。
fn finish_run(state: &AppState, run_id: &str, ok: bool, inserted: i64, gaps: i64) {
    if let Ok(mut slot) = state.read.lock() {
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
    let current = state
        .read
        .lock()
        .ok()
        .and_then(|slot| slot.run_id.clone());
    if current.as_deref() != Some(run_id) {
        return Err(AppError::new(ErrCode::NotFound).detail("runId 不匹配"));
    }
    if let Ok(slot) = state.read.lock() {
        if let Some(flag) = slot.cancel.as_ref() {
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        }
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
