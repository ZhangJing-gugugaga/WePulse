//! 读取与覆盖命令：`read_start` / `read_cancel` / `read_state` / `coverage_list` / `import_fixture`。
//!
//! 纪律：读取重活在**后台线程**跑，命令立即返回 `runId`，进度靠事件回传；
//! 命令层绝不阻塞 UI 线程。

use tauri::{Manager, State};

use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::ipc::{emit_or_log, emit_todos_changed, events};
use crate::runtime::read_service::{self, ReadRunRequest};
use crate::state::AppState;
use crate::store::{coverage_repo, group_repo, queue_repo};

/// 启动一次读取（后台线程执行）。
#[tauri::command]
pub fn read_start(
    state: State<'_, AppState>,
    trigger: Option<String>,
    group_ids: Option<Vec<String>>,
    from: Option<String>,
    to: Option<String>,
) -> Result<ReadStartResult, AppError> {
    let app = state
        .inner()
        .app()
        .ok_or_else(|| AppError::new(ErrCode::Unknown).detail("应用尚未就绪"))?;
    let run_id = spawn_read(
        app,
        trigger.as_deref().unwrap_or("manual"),
        group_ids.unwrap_or_default(),
        from.as_deref(),
        to.as_deref(),
    )?;
    Ok(ReadStartResult { run_id })
}

/// 在后台线程里跑一次读取，立刻返回 `runId`（命令 / 托盘 / 调度三处共用）。
pub fn spawn_read(
    app: tauri::AppHandle,
    trigger: &str,
    group_ids: Vec<String>,
    from: Option<&str>,
    to: Option<&str>,
) -> AppResult<String> {
    let run_id = uuid::Uuid::new_v4().to_string();
    {
        let state = app.state::<AppState>();
        let mut slot = state.read.lock().map_err(|_| AppError::new(ErrCode::Unknown))?;
        if slot.running {
            return Err(AppError::new(ErrCode::InvalidArg).detail("已有读取在进行，请稍候"));
        }
        slot.running = true;
        slot.run_id = Some(run_id.clone());
        slot.cancel = Some(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
        slot.per_group.clear();
        slot.total_groups = 0;
        slot.done_groups = 0;
    }

    let request = ReadRunRequest {
        run_id: run_id.clone(),
        trigger: trigger.to_string(),
        group_ids,
        from_utc: from.map(crate::util::to_utc_string),
        to_utc: to.map(crate::util::to_utc_string),
    };

    let spawned = run_id.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let inner = state.inner();
        match read_service::run_once(inner, request) {
            Ok(report) => {
                tracing::info!(
                    run_id = %report.run_id,
                    inserted = report.inserted,
                    gaps = report.gaps,
                    "读取完成"
                );
            }
            Err(error) => {
                read_service::finish_run(inner, &spawned, false, 0, 0);
                tracing::warn!(code = ?error.code, "读取失败");
                if let Some(handle) = inner.app() {
                    emit_or_log(
                        &handle,
                        events::READ_FINISHED,
                        serde_json::json!({"runId": spawned, "ok": false, "error": error, "gaps": 0, "inserted": 0}),
                    );
                }
                if error.code != ErrCode::Cancelled { crate::ipc::set_conn(inner, conn_for(&error)); }
            }
        }
        emit_todos_changed(inner, "read");
    });
    Ok(run_id)
}

/// 错误码 → 连接状态。
fn conn_for(error: &AppError) -> &'static str {
    match error.code {
        ErrCode::ModelNoKey => "noKey",
        ErrCode::ModelBalance => "balance",
        ErrCode::WxVersionUnsupported | ErrCode::WxSchemaUnsupported => "unsupported",
        _ => "disconnected",
    }
}

/// 取消当前读取（`runId` 必须匹配，防止前端拿过期 id 误取消）。
#[tauri::command]
pub fn read_cancel(state: State<'_, AppState>, run_id: String) -> Result<(), AppError> {
    read_service::cancel(state.inner(), &run_id)
}

/// 当前读取运行态。
///
/// `perGroup` 直接来自 `state.read.per_group` —— 与 `wp://read-progress` 事件载荷同源，
/// 运行中反映当前阶段，结束后保留最后一次结果（前端只信这份快照）。
#[tauri::command]
pub fn read_state(state: State<'_, AppState>) -> Result<ReadStateView, AppError> {
    let inner = state.inner();
    let snapshot = inner.read_snapshot();
    let pending_analysis = queue_repo::pending_count_for(&inner.db, &inner.account())?;
    Ok(ReadStateView {
        running: snapshot.running,
        run_id: snapshot.run_id,
        trigger: snapshot.trigger,
        started_at: snapshot.started_at,
        total_groups: snapshot.total_groups,
        done_groups: snapshot.done_groups,
        per_group: snapshot.per_group,
        pending_analysis,
    })
}

/// 覆盖清单（含缺口，供设置页展示「读到哪、断了哪」）。
#[tauri::command]
pub fn coverage_list(state: State<'_, AppState>) -> Result<Vec<CoverageView>, AppError> {
    let inner = state.inner();
    let mut out = Vec::new();
    let account = inner.account();
    if account.is_empty() { return Ok(out); }
    for row in coverage_repo::list(&inner.db, &account)? {
        if row.source != crate::domain::model::SourceKind::Builtin.as_str() {
            continue;
        }
        let group_name = group_repo::name_of(&inner.db, &account, &row.group_id)?;
        let gaps = coverage_repo::gaps_of(&inner.db, &account, &row.group_id)?
            .into_iter()
            .map(|(from, to, reason)| CoverageGapView {
                from,
                to,
                reason,
            })
            .collect();
        out.push(CoverageView {
            group_id: row.group_id,
            group_name,
            source: row.source,
            covered_from: row.covered_from.map(|value| crate::util::to_local_string(&value)),
            covered_to: row.covered_to.map(|value| crate::util::to_local_string(&value)),
            last_ok_at: row.last_ok_at,
            last_error: row
                .last_error_code
                .map(|code| AppError::new(parse_code(&code))),
            gaps,
        });
    }
    Ok(out)
}

/// 隔离校验 JSON 夹具。
#[tauri::command(async)]
pub fn import_fixture(
    state: State<'_, AppState>,
    path: String,
) -> Result<ImportFixtureResult, AppError> {
    let inner = state.inner();
    let (run_id, count) = read_service::import_fixture(inner, &path)?;
    Ok(ImportFixtureResult { run_id, count })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    fn state(name: &str) -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join(name))
    }

    #[test]
    fn 读取态初始为未运行() {
        let state = state("wepulse-read-test");
        let snapshot = state.read.lock().expect("加锁").clone();
        assert!(!snapshot.running);
        assert_eq!(queue_repo::pending_count(&state.db).expect("队列"), 0);
    }

    #[test]
    fn 取消时runId不匹配要报NOT_FOUND() {
        let state = state("wepulse-read-test2");
        let error = read_service::cancel(&state, "不存在的run").expect_err("应报错");
        assert_eq!(error.code, ErrCode::NotFound);
    }
}
