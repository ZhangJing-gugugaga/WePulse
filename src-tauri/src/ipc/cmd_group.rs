//! 群与选群命令：`groups_discover` / `groups_list` / `groups_apply` /
//! `groups_purge_preview` / `groups_remove`。
//!
//! 只读纪律：探测与解密都在**快照副本**上做，绝不写微信原库（设计文档 9.7）。

use tauri::State;

use crate::datasource::wechat::{extract, snapshot};
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::ipc::emit_todos_changed;
use crate::state::AppState;
use crate::store::{account_repo, coverage_repo, group_repo};

fn stop_read(state: &AppState) {
    if let Some(cancel) = state.read_snapshot().cancel {
        cancel.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 组装群视图（带覆盖信息）。
fn group_view(state: &AppState, account: &str, group: group_repo::GroupRow) -> AppResult<GroupView> {
    let coverage = match coverage_repo::get(&state.db, account, &group.id)? {
        Some(row) => Some(CoverageView {
            group_id: row.group_id,
            group_name: group.name.clone(),
            source: row.source,
            covered_from: row.covered_from.map(|value| crate::util::to_local_string(&value)),
            covered_to: row.covered_to.map(|value| crate::util::to_local_string(&value)),
            last_ok_at: row.last_ok_at,
            last_error: row
                .last_error_code
                .map(|code| AppError::new(parse_code(&code))),
            gaps: coverage_repo::gaps_of(&state.db, account, &group.id)?
                .into_iter()
                .map(|(from, to, reason)| CoverageGapView {
                    from: crate::util::to_local_string(&from),
                    to: crate::util::to_local_string(&to),
                    reason,
                })
                .collect(),
        }),
        None => None,
    };
    Ok(GroupView {
        id: group.id,
        name: group.name,
        member_count: group.member_count,
        selected: group.selected,
        paused: group.paused,
        policy: group.policy,
        my_aliases: group.my_aliases,
        coverage,
    })
}

/// 内部实现：把库里所有群拼成视图（两条命令共用，避免口径漂移）。
fn list_views(state: &AppState) -> AppResult<Vec<GroupView>> {
    let mut out = Vec::new();
    let account = state.account();
    for group in group_repo::list_for(&state.db, &account)? {
        out.push(group_view(state, &account, group)?);
    }
    Ok(out)
}

/// 列出已入库的群（不访问微信）。
#[tauri::command]
pub fn groups_list(state: State<'_, AppState>) -> Result<Vec<GroupView>, AppError> {
    list_views(state.inner())
}

/// 从微信本地库重新发现群（需要数据库密钥；失败给出明确错误码）。
///
/// `(async)`：内部要做 contact.db 快照 + 逐库解密 + 遍历群，
/// 真机上是百毫秒到数秒级，不能占着主线程（否则设置窗「发现群」期间整窗不响应）。
#[tauri::command(async)]
pub fn groups_discover(state: State<'_, AppState>) -> Result<Vec<GroupView>, AppError> {
    let state = state.inner();
    // 快照 + 解密 + 遍历群是阻塞活（真机百毫秒到数秒），隔离到独立线程
    crate::util::run_blocking(|| {
        discover_into_store(state)?;
        list_views(state)
    })
}

/// 发现会话和手动更新通讯录共用已授权的只读快照。
pub(super) fn with_contact_snapshot<T>(
    state: &AppState,
    read: impl FnOnce(crate::datasource::wechat::probe::WeChatProbe, String, Vec<std::path::PathBuf>) -> AppResult<T>,
) -> AppResult<T> {
    if !crate::store::settings_repo::get_bool_or(&state.db, crate::config::keys::NOTICE_WX, false)? {
        return Err(AppError::new(ErrCode::InvalidArg).detail("请先在首次设置中确认本机读取范围"));
    }
    let probe = super::cmd_wechat::probe_of(state);
    crate::datasource::wechat::WeChatSource::with_probe(probe.clone(), state.work_dir.clone())
        .check_access()?;
    let account_id = probe
        .account_dir
        .as_ref()
        .and_then(|dir| dir.file_name())
        .map(|name| name.to_string_lossy().to_string())
        .ok_or_else(|| AppError::new(ErrCode::WxNotLoggedIn))?;

    if !state.account().is_empty() && state.account() != account_id {
        return Err(AppError::new(ErrCode::WxNotLoggedIn).detail("本机帐号已改变，请切回原帐号"));
    }
    let taken = snapshot::take(&probe, &state.work_dir)?;
    let files = snapshot::readable_files_with_keys(&taken, &state.work_dir)?;
    // Snapshot 离开作用域时清理全部文件，读取必须在此之前完成。
    read(probe, account_id, files)
}

/// 发现并写库（供命令与读取流程复用）。
pub fn discover_into_store(state: &AppState) -> AppResult<usize> {
    with_contact_snapshot(state, |probe, account_id, files| {
        store_discovered(state, probe, account_id, files)
    })
}

fn store_discovered(
    state: &AppState,
    probe: crate::datasource::wechat::probe::WeChatProbe,
    account_id: String,
    files: Vec<std::path::PathBuf>,
) -> AppResult<usize> {
    let mut discovered: Vec<(String, String, Option<i64>)> = Vec::new();
    let contacts = extract::contacts_of(&files)?;
    for plain in files {
        let conn = rusqlite::Connection::open_with_flags(
            &plain,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|error| AppError::new(ErrCode::WxSchemaUnsupported).detail(error.to_string()))?;
        match extract::groups_with_contacts(&conn, &contacts) {
            Ok(groups) => {
                for (group_id, group_name, _table) in groups {
                    discovered.push((group_id, group_name, None));
                }
            }
            Err(error) if error.code == ErrCode::WxNoLocalRecord => {
                tracing::debug!("该库没有可识别的群表，跳过");
            }
            Err(error) => return Err(error),
        }
    }

    discovered.sort_by(|a, b| a.0.cmp(&b.0));
    discovered.dedup_by(|a, b| a.0 == b.0);
    if discovered.is_empty() {
        return Err(AppError::new(ErrCode::WxNoLocalRecord));
    }
    // 重新探测不覆盖用户已选的 selected/paused/policy/aliases
    let count = group_repo::upsert_discovered(&state.db, &account_id, &discovered)?;
    account_repo::upsert(
        &state.db,
        &account_id,
        &account_repo::mask_id(&account_id),
        probe.wx_version.as_deref(),
        probe
            .storage_root
            .as_ref()
            .map(|path| path.display().to_string())
            .as_deref(),
    )?;
    super::cmd_preferences::select_known(state, &account_id)?;
    tracing::info!(count, "群发现完成");
    Ok(count)
}

/// 批量应用选群设置。
#[tauri::command]
pub fn groups_apply(
    state: State<'_, AppState>,
    selections: Vec<GroupSelection>,
) -> Result<Vec<GroupView>, AppError> {
    let state = state.inner();
    let account = state.account();
    state.db.transaction(|tx| {
        for selection in &selections {
            if selection.policy.as_deref().is_some_and(|p| !matches!(p, "all" | "taskOnly" | "intelOnly" | "paused")) {
                return Err(AppError::new(ErrCode::InvalidArg).detail("群策略不合法"));
            }
            let aliases = selection.my_aliases.as_ref().map(serde_json::to_string).transpose()?;
            let changed = tx.execute(
                "UPDATE chat_group SET selected=coalesce(?3,selected), paused=coalesce(?4,paused),
                 policy=coalesce(?5,policy), my_aliases=coalesce(?6,my_aliases), updated_at=?7
                 WHERE id=?1 AND account_id=?2",
                rusqlite::params![selection.group_id,account,selection.selected,selection.paused,
                    selection.policy,aliases,crate::util::now_utc()])?;
            if changed != 1 { return Err(AppError::new(ErrCode::NotFound)); }
        }
        Ok(())
    })?;
    if selections.iter().any(|s| s.selected==Some(false) || s.paused==Some(true)
        || matches!(s.policy.as_deref(),Some("paused" | "intelOnly"))) {
        stop_read(state);
    }
    super::cmd_integration::stop(state);
    super::cmd_avatars::clear(state);
    emit_todos_changed(state, "scope");
    list_views(state)
}

/// 移除群前的预览（S16：先告诉用户会删掉多少）。
#[tauri::command]
pub fn groups_purge_preview(
    state: State<'_, AppState>,
    group_id: String,
) -> Result<PurgePreviewView, AppError> {
    let state = state.inner();
    purge_preview(state, &state.account(), &group_id)
}

fn purge_preview(state: &AppState, account: &str, group_id: &str) -> AppResult<PurgePreviewView> {
    if group_repo::get(&state.db, account, group_id)?.is_none() {
        return Err(AppError::new(ErrCode::NotFound).detail("群不存在"));
    }
    let (todos, messages) = state.db.with(|conn| {
        Ok(conn.query_row(
            "SELECT (SELECT COUNT(*) FROM todo WHERE account_id=?1 AND group_id=?2),
                    (SELECT COUNT(*) FROM msg WHERE account_id=?1 AND group_id=?2)",
            [account, group_id], |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    })?;
    Ok(PurgePreviewView {
        todos,
        messages,
        gaps: coverage_repo::gap_total_of_group(&state.db, account, group_id)?,
        runs: coverage_repo::run_count_for_groups(&state.db, account, &[group_id.to_owned()])?,
    })
}

/// 移除群，并按 `purge` 决定是否清派生数据。
#[tauri::command]
pub fn groups_remove(
    state: State<'_, AppState>,
    group_id: String,
    purge: String,
) -> Result<PurgeResultView, AppError> {
    purge_group(state.inner(), &group_id, &purge)
}

/// 移除群的实际逻辑（命令与测试共用，三种 purge 语义要能逐条断言）。
pub fn purge_group(state: &AppState, group_id: &str, purge: &str) -> AppResult<PurgeResultView> {
    if !matches!(purge, "none" | "derived" | "all") {
        return Err(AppError::new(ErrCode::InvalidArg).detail("purge 取值不合法"));
    }
    let account = state.account();
    let (purged, notes) = state.db.transaction(|tx| {
        if tx.execute("DELETE FROM chat_group WHERE id=?1 AND account_id=?2", [group_id, &account])? != 1 {
            return Err(AppError::new(ErrCode::NotFound).detail("群不存在"));
        }
        let mut purged = PurgedCount { todos: 0, messages: 0 };
        let mut notes = Vec::new();
        let args = [group_id, &account];
        let msg = "SELECT id FROM msg WHERE group_id=?1 AND account_id=?2";
        if purge == "none" {
            tx.execute(&format!("UPDATE candidate SET stage='dropped' WHERE msg_id IN ({msg}) AND stage IN ('queued','failed')"),args)?;
        } else {
            crate::ipc::cmd_assistant::purge(tx, &account, Some(group_id))?;
            // 只移除本群的来源。跨群待办仍有其他可核对来源时保留，并清掉旧正文。
            let mut stmt = tx.prepare("SELECT id FROM todo WHERE group_id=?1 AND account_id=?2 AND (?3 OR origin!='manual')")?;
            let ids = stmt.query_map(rusqlite::params![group_id,account,purge=="all"], |r| r.get::<_,String>(0))?
                .collect::<Result<Vec<_>,_>>()?;
            for id in ids {
                let moved = tx.execute(
                    "UPDATE todo SET group_id=(SELECT m.group_id FROM todo_source s JOIN msg m ON m.id=s.msg_id
                      WHERE s.todo_id=?1 AND m.group_id!=?2 AND m.account_id=?3 AND m.withdraw_at IS NULL LIMIT 1),
                     action_text=NULL,due_raw=NULL WHERE id=?1 AND EXISTS (SELECT 1 FROM todo_source s JOIN msg m
                      ON m.id=s.msg_id WHERE s.todo_id=?1 AND m.group_id!=?2 AND m.account_id=?3 AND m.withdraw_at IS NULL)",
                    rusqlite::params![id,group_id,account])?;
                if moved == 1 { continue; }
                for table in ["todo_source","todo_event","notify_log"] {
                    tx.execute(&format!("DELETE FROM {table} WHERE todo_id=?1"), [&id])?;
                }
                purged.todos += tx.execute("DELETE FROM todo WHERE id=?1", [&id])? as i64;
                notes.push(id);
            }
            tx.execute(&format!("DELETE FROM todo_source WHERE msg_id IN ({msg})"),args)?;
            tx.execute(&format!("DELETE FROM candidate WHERE msg_id IN ({msg})"),args)?;
            tx.execute("DELETE FROM reject_rule WHERE group_id=?1 AND account_id=?2",args)?;
            tx.execute(
                "DELETE FROM analysis_batch WHERE group_id=?1 AND EXISTS (
                     SELECT 1 FROM json_each(analysis_batch.msg_ids) AS ref
                     JOIN msg m ON m.id=ref.value WHERE m.group_id=?1 AND m.account_id=?2
                 )", args,
            )?;
            tx.execute("DELETE FROM coverage_gap WHERE group_id=?1 AND account_id=?2",args)?;
            tx.execute("DELETE FROM scan_coverage WHERE group_id=?1 AND account_id=?2",args)?;
            purged.messages = tx.execute("DELETE FROM msg WHERE group_id=?1 AND account_id=?2",args)? as i64;
        }
        Ok((purged,notes))
    })?;
    stop_read(state);
    if let Some(app) = state.app() {
        for id in notes { let _ = crate::platform::windows::close_note(&app,&id); }
    }
    super::cmd_integration::stop(state);
    super::cmd_avatars::clear(state);
    emit_todos_changed(state, "groupRemoved");
    tracing::info!(purge, todos = purged.todos, messages = purged.messages, "群已移除");
    Ok(PurgeResultView {
        removed: true,
        purged,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-group-test"))
    }

    #[test]
    fn 重新探测不覆盖用户选群设置() {
        let state = state();
        let account = "wxid_test_account";
        group_repo::upsert_discovered(
            &state.db,
            account,
            &[("g1".to_string(), "项目群".to_string(), Some(12))],
        )
        .expect("首次发现");
        group_repo::apply_selection(&state.db, account, "g1", Some(true), Some(true), Some("taskOnly"), None)
            .expect("用户设置");

        group_repo::upsert_discovered(
            &state.db,
            account,
            &[("g1".to_string(), "项目群（改名）".to_string(), Some(13))],
        )
        .expect("再次发现");

        let group = group_repo::get(&state.db, account, "g1").expect("查询").expect("存在");
        assert!(group.selected, "用户选群状态不能被覆盖");
        assert!(group.paused, "用户暂停状态不能被覆盖");
        assert_eq!(group.policy, "taskOnly");
        assert_eq!(group.name, "项目群（改名）", "群名应更新");
    }
}
