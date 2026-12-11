//! 群与选群命令：`groups_discover` / `groups_list` / `groups_apply` /
//! `groups_purge_preview` / `groups_remove`。
//!
//! 只读纪律：探测与解密都在**快照副本**上做，绝不写微信原库（设计文档 9.7）。

use tauri::State;

use crate::datasource::wechat::{extract, keysource, page_cipher, probe, snapshot};
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::ipc::emit_todos_changed;
use crate::state::AppState;
use crate::store::{account_repo, coverage_repo, group_repo, message_repo, queue_repo, todo_repo};

/// 组装群视图（带覆盖信息）。
fn group_view(state: &AppState, group: group_repo::GroupRow) -> AppResult<GroupView> {
    let coverage = match coverage_repo::get(&state.db, &group.id)? {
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
            gaps: coverage_repo::gaps_of(&state.db, &group.id)?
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
    for group in group_repo::list(&state.db)? {
        out.push(group_view(state, group)?);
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

/// 发现并写库（供命令与读取流程复用）。
pub fn discover_into_store(state: &AppState) -> AppResult<usize> {
    let probe = probe::detect();
    if !probe.has_storage() {
        return Err(AppError::new(ErrCode::WxNotLoggedIn));
    }
    let account_id = probe
        .account_dir
        .as_ref()
        .and_then(|dir| dir.file_name())
        .map(|name| name.to_string_lossy().to_string())
        .ok_or_else(|| AppError::new(ErrCode::WxNotLoggedIn))?;

    let key_bytes = keysource::resolve_key(&state.work_dir)?;
    let mut key = [0u8; 32];
    if key_bytes.len() != 32 {
        return Err(AppError::new(ErrCode::WxKeyUnavailable).detail("微信密钥长度异常"));
    }
    key.copy_from_slice(&key_bytes);
    let cipher = page_cipher::PageCipher::from_key(key);

    let taken = snapshot::take(&probe, &state.work_dir)?;
    let mut discovered: Vec<(String, String, Option<i64>)> = Vec::new();
    for database in &taken.databases {
        let file_name = database
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| "db".to_string());
        let plain = if snapshot::looks_encrypted(database)? {
            let target = state.work_dir.join(format!("{file_name}.plain"));
            page_cipher::decrypt_database(&cipher, database, &target)
                .map_err(|error| AppError::new(ErrCode::WxSnapshotFailed).detail(error.to_string()))?;
            target
        } else {
            database.clone()
        };
        let conn = rusqlite::Connection::open_with_flags(
            &plain,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|error| AppError::new(ErrCode::WxSchemaUnsupported).detail(error.to_string()))?;
        match extract::discover_groups(&conn) {
            Ok(groups) => {
                for (group_id, group_name, _table) in groups {
                    discovered.push((group_id, group_name, None));
                }
            }
            Err(error) if error.code == ErrCode::WxSchemaUnsupported => {
                tracing::debug!("该库没有可识别的群表，跳过");
            }
            Err(error) => return Err(error),
        }
    }

    if discovered.is_empty() {
        return Err(AppError::new(ErrCode::WxNoLocalRecord));
    }
    // 重新探测不覆盖用户已选的 selected/paused/policy/aliases
    let count = group_repo::upsert_discovered(&state.db, &account_id, &discovered)?;
    state.set_account(&account_id);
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
    for selection in &selections {
        if group_repo::get(&state.db, &selection.group_id)?.is_none() {
            return Err(AppError::new(ErrCode::NotFound)
                .detail(format!("未知群：{}", selection.group_id)));
        }
        if let Some(policy) = selection.policy.as_deref() {
            if !matches!(policy, "all" | "taskOnly" | "intelOnly" | "paused") {
                return Err(AppError::new(ErrCode::InvalidArg).detail(format!("群策略不合法：{policy}")));
            }
        }
        group_repo::apply_selection(
            &state.db,
            &selection.group_id,
            selection.selected,
            selection.paused,
            selection.policy.as_deref(),
            selection.my_aliases.as_deref(),
        )?;
    }
    list_views(state)
}

/// 移除群前的预览（S16：先告诉用户会删掉多少）。
#[tauri::command]
pub fn groups_purge_preview(
    state: State<'_, AppState>,
    group_id: String,
) -> Result<PurgePreviewView, AppError> {
    let state = state.inner();
    if group_repo::get(&state.db, &group_id)?.is_none() {
        return Err(AppError::new(ErrCode::NotFound).detail("群不存在"));
    }
    Ok(PurgePreviewView {
        todos: todo_repo::count_by_group(&state.db, &group_id)?,
        messages: message_repo::count_by_group(&state.db, &group_id)?,
        gaps: coverage_repo::gap_total_of_group(&state.db, &group_id)?,
        runs: coverage_repo::run_count_for_groups(&state.db, &[group_id.clone()])?,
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
    if group_repo::get(&state.db, group_id)?.is_none() {
        return Err(AppError::new(ErrCode::NotFound).detail("群不存在"));
    }
    if !matches!(purge, "none" | "derived" | "all") {
        return Err(AppError::new(ErrCode::InvalidArg).detail("purge 取值不合法"));
    }

    let mut purged = PurgedCount {
        todos: 0,
        messages: 0,
    };
    // 契约（设计文档 5.1 groups_remove）：
    // - none   ：只停止后续读取与处理，保留已有待办与原文；
    // - derived：清原文 + 覆盖/缺口 + 排队，删**机器生成**的待办，保留手工待办；
    // - all    ：在 derived 的基础上，再删剩下的（含手工）待办。
    match purge {
        "derived" => {
            purged.messages = message_repo::delete_by_group(&state.db, group_id)?;
            purged.todos = todo_repo::delete_by_group_keeping_manual(&state.db, group_id)?;
            coverage_repo::delete_by_group(&state.db, group_id)?;
            queue_repo::drop_by_group(&state.db, group_id)?;
        }
        "all" => {
            purged.messages = message_repo::delete_by_group(&state.db, group_id)?;
            purged.todos = todo_repo::delete_by_group(&state.db, group_id)?;
            coverage_repo::delete_by_group(&state.db, group_id)?;
            queue_repo::drop_by_group(&state.db, group_id)?;
        }
        _ => {}
    }
    group_repo::delete(&state.db, group_id)?;

    emit_todos_changed(state, "groupRemoved");
    tracing::info!(group_id, purge, todos = purged.todos, messages = purged.messages, "群已移除");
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
        group_repo::apply_selection(&state.db, "g1", Some(true), Some(true), Some("taskOnly"), None)
            .expect("用户设置");

        group_repo::upsert_discovered(
            &state.db,
            account,
            &[("g1".to_string(), "项目群（改名）".to_string(), Some(13))],
        )
        .expect("再次发现");

        let group = group_repo::get(&state.db, "g1").expect("查询").expect("存在");
        assert!(group.selected, "用户选群状态不能被覆盖");
        assert!(group.paused, "用户暂停状态不能被覆盖");
        assert_eq!(group.policy, "taskOnly");
        assert_eq!(group.name, "项目群（改名）", "群名应更新");
    }
}
