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
    #[serde(default)]
    pub analyzed_messages: usize,
    #[serde(default)]
    pub total_messages: usize,
    #[serde(default)]
    pub current_batch: usize,
    #[serde(default)]
    pub total_batches: usize,
    #[serde(default)]
    pub articles_found: usize,
    #[serde(default)]
    pub conversation_type: String,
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
            analyzed_messages: 0,
            total_messages: 0,
            current_batch: 0,
            total_batches: 0,
            articles_found: 0,
            conversation_type: crate::domain::model::conversation_type(group_id).into(),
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
    pub analyzed_messages: usize,
    pub total_messages: usize,
    pub current_batch: usize,
    pub total_batches: usize,
    pub articles_found: usize,
    pub conversation_type: String,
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
    let notices = if !playback && request.from_utc.is_none() && request.to_utc.is_none()
        && matches!(request.trigger.as_str(),"manual"|"scheduled") {
        crate::ipc::cmd_preferences::notice_cursor(state,&account_id).ok().flatten()
    } else { None };
    let total = targets.len() as i64;
    mark_running(state, &run_id, &request.trigger, total);
    coverage_repo::start_run(&state.db, &run_id, Some(&account_id), &request.trigger, &request.group_ids)?;

    let report = if playback {
        read_with(
            state,
            &account_id,
            &crate::datasource::playback::PlaybackSource::new(),
            None,
            &targets,
            &run_id,
            &request,
        )
    } else {
        let probe = crate::ipc::cmd_wechat::probe_of(state);
        if probe.account_dir.as_deref().and_then(|dir| dir.file_name()).and_then(|id| id.to_str()) != Some(account_id.as_str()) {
            Err(AppError::new(ErrCode::WxNotLoggedIn).detail("请确认登录的是设置时的帐号"))
        } else {
            let source = wechat::WeChatSource::with_probe(probe, state.work_dir.clone());
            read_with(state, &account_id, &source, Some(&source), &targets, &run_id, &request)
        }
    };

    match report {
        Ok((inserted, gaps, per_group)) => {
            let ok = per_group
                .iter()
                .all(|group| group.phase == "done" && group.error.is_none());
            finish_run(state, &run_id, ok, inserted, gaps);
            coverage_repo::finish_run(
                &state.db,
                &run_id,
                if ok { "ok" } else { "partial" },
                &serde_json::json!({"inserted": inserted, "gaps": gaps}),
            )?;
            if ok && !playback { account_repo::mark_read_ok(&state.db, &account_id)?; }
            if let Some(cursor)=notices.filter(|_|inserted>0) {
                if crate::ipc::cmd_preferences::notify_new(state,&account_id,cursor).is_err(){
                    tracing::warn!("新消息通知未送达");
                }
            }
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
    builtin: Option<&wechat::WeChatSource>,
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
            let cursor = coverage_repo::get(&state.db, account_id, id)?
                .filter(|row| row.source == source.kind().as_str())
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
    let client = GuardedModel {
        state,
        account_id,
        playback: source.kind() == SourceKind::Playback,
        allow_references: !matches!(request.trigger.as_str(), "initial" | "backfill")
            && request.from_utc.is_none()
            && request.to_utc.is_none(),
        blocked: std::sync::Mutex::new(None),
    };

    let mut stats = std::collections::HashMap::<String, (usize, usize, usize, Option<String>)>::new();
    let silent = matches!(request.trigger.as_str(), "initial" | "backfill");
    let result = if let Some(wx) = builtin {
        wx.read_pages(
            &read_request,
            Some(&mut |page, digests| {
                let id = &page[0].group_id;
                let (added, ignored, found) =
                    message_repo::insert_checked(&state.db, account_id, page, silent, digests, |c| {
                        client.check_group(c, id, false)
                    })?;
                let entry = stats.entry(id.clone()).or_default();
                entry.0 += added;
                entry.1 += ignored;
                entry.2 += found;
                entry.3 = entry.3.take().max(page.last().map(|m| m.sent_at_utc.clone()));
                Ok(())
            }),
        )
    } else {
        source.read(&read_request)
    };
    let mut batch = match result {
        Ok(batch) => batch,
        Err(error) => {
            for entry in per_group.iter_mut() {
                if !is_finished(&entry.phase) {
                    if local && ensure_active(state, account_id, &entry.group_id).is_ok() {
                        coverage_repo::mark_read_error(&state.db, account_id, &entry.group_id, error.code)?;
                        record_gap_if_range(&state.db, account_id, &entry.group_id, &read_request, error.code);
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

    // 按单次读取的会话归并，原样保留每组内的消息顺序，避免逐会话扫描和复制整批正文。
    let mut by_group = std::collections::HashMap::<String, Vec<_>>::new();
    for message in batch.messages {
        by_group.entry(message.group_id.clone()).or_default().push(message);
    }
    let mut source_status = std::collections::HashMap::new();
    for record in batch.per_group {
        let first_error = source_status.entry(record.group_id).or_insert(None);
        if first_error.is_none() {
            *first_error = record.error;
        }
    }
    for (index, (group_id, group_name)) in targets.iter().enumerate() {
        ensure_active(state, account_id, group_id)?;
        let group_messages = by_group.remove(group_id).unwrap_or_default();
        let from = read_request.from_for(group_id).and_then(crate::util::parse_iso_utc);
        let to = read_request.to_utc.as_deref().and_then(crate::util::parse_iso_utc);
        let group_error = if group_messages.iter().any(|m| {
            m.source != source.kind() || !crate::util::parse_iso_utc(&m.sent_at_utc)
                .is_some_and(|t| from.map_or(true, |v| t >= v) && to.map_or(true, |v| t <= v))
        }) {
            Some(AppError::new(ErrCode::InvalidArg).detail("消息不在本次请求的数据来源或时间范围内"))
        } else {
            source_status.remove(group_id).unwrap_or_else(|| Some(AppError::new(ErrCode::WxNoLocalRecord)))
        };
        if let Some(error) = group_error {
            if local {
                coverage_repo::mark_read_error(&state.db, account_id, group_id, error.code)?;
                record_gap_if_range(&state.db, account_id, group_id, &read_request, error.code);
            }
            per_group[index] = GroupProgress {
                group_id: group_id.clone(),
                group_name: group_name.clone(),
                phase: "failed".to_string(),
                read_to: None,
                inserted: 0,
                skipped: 0,
                error: Some(error),
                ..per_group[index].clone()
            };
            record_progress(state, run_id, &per_group, total, false);
            continue;
        }

        per_group[index].phase = "persist".to_string();
        record_progress(state, run_id, &per_group, total, false);

        let (inserted, skipped, found, read_to) = if builtin.is_some() {
            stats.remove(group_id).unwrap_or_default()
        } else {
            let (added, ignored, found) = message_repo::insert_checked(
                &state.db,
                account_id,
                &group_messages,
                silent,
                &Default::default(),
                |conn| client.check_group(conn, group_id, false),
            )?;
            (
                added,
                ignored,
                found,
                group_messages.iter().map(|m| m.sent_at_utc.clone()).max(),
            )
        };
        per_group[index].articles_found = found;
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
        } else {
            None
        };
        let outcome: AppResult<()> = (|| {
            let limited = silent || request.from_utc.is_some() || request.to_utc.is_some();
            let page = |after: &(String, i64)| {
                message_repo::pending_page(
                    &state.db,
                    account_id,
                    group_id,
                    group_name,
                    source.kind().as_str(),
                    (&after.0, after.1),
                    if limited { read_request.from_for(group_id) } else { None },
                    if limited { read_request.to_utc.as_deref() } else { None },
                )
            };
            let mut speakers = Default::default();
            let mut cursor = Default::default();
            let preset = &state.preset;
            let mut sizes = Vec::new();
            loop {
                ensure_active(state, account_id, group_id)?;
                let (rows, next) = page(&cursor)?;
                per_group[index].total_messages += rows.len();
                sizes.push(chunk_sizes(
                    &rows,
                    &rule,
                    preset.batch_max_messages,
                    preset.batch_max_chars,
                ));
                cursor = next;
                if rows.len() < 500 {
                    break;
                }
            }
            per_group[index].total_batches = sizes.iter().map(Vec::len).sum();
            cursor = Default::default();
            for lengths in sizes {
                let (rows, next) = page(&cursor)?;
                cursor = next;
                let mut offset = 0;
                for wave in lengths.chunks(preset.max_concurrency.clamp(1, 4)) {
                    let mut work = Vec::new();
                    for &len in wave {
                        ensure_active(state, account_id, group_id)?;
                        let chunk = rows
                            .get(offset..offset + len)
                            .ok_or_else(|| AppError::new(ErrCode::Cancelled))?;
                        offset += len;
                        let reject = crate::store::rule_repo::active_for(&state.db, account_id)?;
                        let task = analyze::prepare(
                            &state.db,
                            account_id,
                            &client,
                            chunk,
                            &rule,
                            &reject,
                            &analyze_settings,
                            &mut speakers,
                            preset.max_retries,
                            preset.batch_max_chars,
                        )?;
                        work.push((chunk, task));
                    }
                    std::thread::scope(|scope| -> AppResult<()> {
                        let handles: Vec<_> = work
                            .into_iter()
                            .map(|(chunk, task)| (chunk, scope.spawn(move || task.execute())))
                            .collect();
                        for (chunk, handle) in handles {
                            let commit = handle.join().map_err(|_| AppError::new(ErrCode::Unknown))??;
                            let result = commit()?;
                            if let (Some(code), Some((start, mut end))) = (result.failure, result.failed_range) {
                                if start == end {
                                    if let Some(t) = crate::util::parse_iso_utc(&start) {
                                        end = (t + chrono::Duration::seconds(1)).to_rfc3339();
                                    }
                                }
                                batch.gaps.push(crate::domain::model::Gap {
                                    group_id: group_id.clone(),
                                    from_utc: start,
                                    to_utc: end,
                                    reason: code.as_text().into(),
                                });
                            }
                            per_group[index].current_batch += 1;
                            per_group[index].analyzed_messages += chunk.len();
                            record_progress(state, run_id, &per_group, total, false);
                        }
                        Ok(())
                    })?;
                }
                // 仅本页创建的待办需要首读标记。逐页记账，不在内存中保留整轮消息。
                if let Some(start_row) = start_row {
                    crate::store::first_read::record(&state.db, account_id, group_id, run_id, start_row, &rows)?;
                }
            }
            ensure_active(state, account_id, group_id)
        })();
        match outcome {
            Ok(()) => {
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
                    ..per_group[index].clone()
                };
                if let Some(app) = state.app() {
                    usage::emit_usage(&app, state)?;
                }
            }
            Err(error) => {
                if error.code == ErrCode::Cancelled { return Err(error); }
                if local && ensure_active(state, account_id, group_id).is_ok() {
                    coverage_repo::mark_read_error(&state.db, account_id, group_id, error.code)?;
                    record_gap_if_range(&state.db, account_id, group_id, &read_request, error.code);
                }
                per_group[index] = GroupProgress {
                    group_id: group_id.clone(),
                    group_name: group_name.clone(),
                    phase: "failed".to_string(),
                    read_to: None,
                    inserted: inserted as i64,
                    skipped: skipped as i64,
                    error: Some(error),
                    ..per_group[index].clone()
                };
            }
        }

        record_progress(state, run_id, &per_group, total, false);
    }
    let found = per_group.iter().map(|g| g.articles_found).sum::<usize>();
    if found > 0 {
        crate::ipc::cmd_article::changed(state, "discovered", found);
    }
    if builtin.is_some()
        && !matches!(state.key_source(), crate::pipeline::KeySource::None)
        && settings_repo::get_bool_or(&state.db, keys::NOTICE_MODEL, false)?
        && client.blocked.lock().is_ok_and(|slot| slot.is_none())
    {
        let pending = crate::store::article_repo::pending_for_account(&state.db, account_id, 8)?;
        for (i, a) in pending.iter().enumerate() {
            if state.cancel.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            if i > 0 {
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
            let result = crate::pipeline::article::summarize(state, account_id, &a.url, false);
            crate::ipc::cmd_article::changed(state, "auto", 1);
            if result.is_err_and(|e| {
                matches!(
                    e.code,
                    ErrCode::Cancelled | ErrCode::ModelAuth | ErrCode::ModelBalance | ErrCode::QuotaLocalCap
                )
            }) {
                break;
            }
        }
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
            gaps += coverage_repo::gap_total_of_group(&state.db, account_id, group_id)?;
        }
    }
    Ok((inserted_total, gaps, per_group))
}

/// 失败时记录未完成区间，供后续补读成功时由 `subtract_checked` 自动闭合。
fn record_gap_if_range(db: &crate::store::Db, account_id: &str, group_id: &str, request: &ReadRequest, code: ErrCode) {
    let (Some(from), Some(to)) = (request.from_for(group_id), request.to_utc.as_deref()) else {
        return;
    };
    if let (Some(f), Some(t)) = (crate::util::parse_iso_utc(from), crate::util::parse_iso_utc(to)) {
        if f < t {
            let _ = coverage_repo::add_gap(db, account_id, group_id, from, to, &code.as_text());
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

pub(crate) fn ensure_active(state: &AppState, account: &str, group: &str) -> AppResult<()> {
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
            if matches!(
                error.code,
                ErrCode::ModelAuth | ErrCode::ModelBalance | ErrCode::QuotaLocalCap | ErrCode::Cancelled
            ) {
                if let Ok(mut blocked) = self.blocked.lock() {
                    *blocked = Some(error.code);
                }
            }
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
    let active = per_group
        .iter()
        .find(|g| g.phase == "analyze")
        .or_else(|| per_group.iter().rev().find(|g| is_finished(&g.phase)));
    let _ = app.emit(
        EVENT_READ_PROGRESS,
        ReadProgressPayload {
            analyzed_messages: active.map(|p| p.analyzed_messages.clone()).unwrap_or_default(),
            total_messages: active.map(|p| p.total_messages.clone()).unwrap_or_default(),
            current_batch: active.map(|p| p.current_batch.clone()).unwrap_or_default(),
            total_batches: active.map(|p| p.total_batches.clone()).unwrap_or_default(),
            articles_found: active.map(|p| p.articles_found.clone()).unwrap_or_default(),
            conversation_type: active.map(|p| p.conversation_type.clone()).unwrap_or_default(),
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

pub(crate) fn chunk_sizes(
    rows: &[crate::domain::model::RawMessage],
    rule: &crate::domain::model::GroupRule,
    count: usize,
    budget: usize,
) -> Vec<usize> {
    use crate::pipeline::prefilter;
    let mut parts = Vec::new();
    let mut start = 0;
    let mut kept = 0;
    let mut chars = 0;
    for (i, m) in rows.iter().enumerate() {
        if matches!(
            prefilter::judge(m, std::slice::from_ref(rule), &[]),
            prefilter::Verdict::Drop(_)
        ) {
            continue;
        }
        let mut bounded = m.clone();
        bounded.text = prefilter::bounded_text(&m.text, &rule.my_aliases);
        let cost = serde_json::to_string(&bounded).map_or(budget, |s| s.chars().count());
        if kept > 0 && (kept >= count.clamp(1, 100) || chars + cost + 256 > budget) {
            parts.push(i - start);
            start = i;
            kept = 0;
            chars = 0;
        }
        kept += 1;
        chars += cost;
    }
    if start < rows.len() {
        parts.push(rows.len() - start);
    }
    parts
}

/// 仅供无桌面宿主的内存回放测试，复用正式的入库、授权检查和分析流程。
#[doc(hidden)]
pub fn replay_in_memory(
    state: &AppState,
    source: &dyn MessageSource,
    request: &ReadRunRequest,
) -> AppResult<(i64, i64, Vec<GroupProgress>)> {
    if state.db.path() != std::path::Path::new(":memory:") || state.app().is_some() {
        return Err(AppError::new(ErrCode::InvalidArg));
    }
    let account = state.account();
    let targets = group_repo::selected_for(&state.db, &account)?
        .into_iter()
        .filter(|g| request.group_ids.is_empty() || request.group_ids.contains(&g.id))
        .map(|g| (g.id, g.name))
        .collect::<Vec<_>>();
    read_with(state, &account, source, None, &targets, &request.run_id, request)
}
