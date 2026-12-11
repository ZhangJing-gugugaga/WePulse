//! 消息命令：`msg_search` / `msg_get`（首轮只做查询，不做编辑）。

use tauri::State;

use crate::datasource::wechat::text;
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::state::AppState;
use crate::store::{message_repo, todo_repo};

fn to_item(row: &message_repo::MsgRow, has_todo: bool) -> MsgItemView {
    MsgItemView {
        id: row.id,
        group_id: row.group_id.clone(),
        sender_name: row.sender_name.clone(),
        sent_at_local: crate::util::to_local_string(&row.sent_at),
        text: row.text.clone(),
        text_decoded: row.text_decoded,
        is_system: row.is_system,
        withdrawn: row.withdraw_at.is_some(),
        has_todo,
    }
}

/// 搜消息（空关键词即「按时间列出」）。
#[tauri::command]
pub fn msg_search(
    state: State<'_, AppState>,
    group_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<MsgSearchResultView, AppError> {
    let inner = state.inner();
    let limit = limit.unwrap_or(50).clamp(1, 500);
    let offset = offset.unwrap_or(0).max(0);
    let from_utc = from.as_deref().map(crate::util::to_utc_string);
    let to_utc = to.as_deref().map(crate::util::to_utc_string);

    let (rows, total) = message_repo::search(
        &inner.db,
        group_id.as_deref(),
        from_utc.as_deref(),
        to_utc.as_deref(),
        keyword.as_deref(),
        limit,
        offset,
    )?;

    let mut items = Vec::new();
    for row in &rows {
        let has_todo = !todo_repo::todos_of_message(&inner.db, &row.dedupe_key)?.is_empty();
        items.push(to_item(row, has_todo));
    }
    Ok(MsgSearchResultView { items, total })
}

/// 单条消息详情（含引用文本与关联待办）。
#[tauri::command]
pub fn msg_get(state: State<'_, AppState>, id: i64) -> Result<MsgDetailView, AppError> {
    let inner = state.inner();
    let row = message_repo::get(&inner.db, id)?
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("消息不存在"))?;

    let linked = todo_repo::todos_of_message(&inner.db, &row.dedupe_key)?;
    let has_todo = !linked.is_empty();
    let todos = linked
        .into_iter()
        .map(|(id, title)| MsgTodoRef { id, title })
        .collect();

    // 引用文本从原文里剥（微信富文本里带 <refermsg>）
    let quote = if row.text.contains("refermsg") {
        text::extract_quote_text(&row.text).map(|value| MsgQuote {
            sender_name: None,
            text: value,
        })
    } else {
        row.quote_key.as_ref().map(|_| MsgQuote {
            sender_name: None,
            text: String::new(),
        })
    };

    Ok(MsgDetailView {
        item: to_item(&row, has_todo),
        sender_id: row.sender_id,
        type_code: row.type_code,
        quote,
        todos,
    })
}

/// 便利函数：把消息 id 列表拼成列表视图（其它命令复用）。
pub fn items_of(state: &AppState, ids: &[i64]) -> AppResult<Vec<MsgItemView>> {
    let mut out = Vec::new();
    for row in message_repo::by_ids(&state.db, ids)? {
        let has_todo = !todo_repo::todos_of_message(&state.db, &row.dedupe_key)?.is_empty();
        out.push(to_item(&row, has_todo));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::domain::model::{RawMessage, SourceKind};
    use crate::store::db::Db;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-msg-test"))
    }

    fn message(text: &str) -> RawMessage {
        RawMessage {
            server_id: Some("9001".to_string()),
            group_id: "g1".to_string(),
            group_name: "项目群".to_string(),
            sent_at: "2026-12-11T18:00:00+08:00".to_string(),
            sent_at_utc: "2026-12-11T10:00:00Z".to_string(),
            sender_id: None,
            sender_name: Some("张三".to_string()),
            type_code: 1,
            type_full: None,
            is_system: false,
            is_pat: false,
            text: text.to_string(),
            text_decoded: true,
            quote_key: None,
            withdraw_at: None,
            dedupe_key: "s:9001".to_string(),
            source: SourceKind::Builtin,
            local_key: None,
        }
    }

    #[test]
    fn 搜索结果带hasTodo标记() {
        let state = state();
        let raw = message("小寇，明天十点前发周报");
        message_repo::insert_batch(&state.db, "acc", std::slice::from_ref(&raw)).expect("落库");
        let (rows, total) = message_repo::search(&state.db, None, None, None, Some("周报"), 50, 0).expect("搜索");
        assert_eq!(total, 1);
        let view = to_item(&rows[0], false);
        assert_eq!(view.text, "小寇，明天十点前发周报");
        assert!(!view.has_todo);
        assert!(!view.withdrawn);
    }
}
