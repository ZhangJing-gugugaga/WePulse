//! 只保存用户确认的查询，不记录逐字输入、消息正文及模型查询。
use super::*;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Save {
        keyword: String,
        #[serde(rename = "groupId")]
        group_id: Option<String>,
    },
    Remove {
        id: i64,
    },
    Clear,
}

pub(super) fn apply(state: &AppState, account: &str, request: Action) -> AppResult<usize> {
    authorize(state, account)?;
    state.db.transaction(|tx| {
        if state.account() != account || crate::ipc::cmd_lock::is_locked(state) {
            return Err(invalid("请重新打开搜索记录"));
        }
        match request {
            Action::Save { keyword, group_id } => {
                let text = keyword.trim();
                let group = group_id.as_deref().unwrap_or("");
                if text.is_empty() || text.chars().count() > 200 {
                    return Err(invalid("请使用 1 到 200 字的搜索词"));
                }
                let count = tx.execute(
                    "INSERT OR REPLACE INTO library_search(account_id,group_id,keyword,searched_at)
                    SELECT ?1,?2,?3,?4 WHERE ?2='' OR EXISTS (SELECT 1 FROM chat_group
                    WHERE account_id=?1 AND id=?2 AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly'))",
                    rusqlite::params![account, group, text, now_utc()],
                )?;
                if count != 1 {
                    return Err(invalid("此会话未授权，无法保存搜索"));
                }
                tx.execute(
                    "DELETE FROM library_search WHERE account_id=?1 AND id IN (
                     SELECT id FROM library_search WHERE account_id=?1 ORDER BY id DESC LIMIT -1 OFFSET 200)",
                    [account],
                )?;
                Ok(count)
            }
            Action::Remove { id } => Ok(tx.execute(
                "DELETE FROM library_search WHERE account_id=?1 AND id=?2",
                (account, id),
            )?),
            Action::Clear => Ok(tx.execute("DELETE FROM library_search WHERE account_id=?1", [account])?),
        }
    })
}

#[tauri::command(async)]
pub fn library_search_history(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    request: Action,
) -> AppResult<usize> {
    if window.label() != "library" {
        return Err(invalid("请在主窗口中管理搜索记录"));
    }
    apply(&state, &state.account(), request)
}
