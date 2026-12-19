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
        conversation_type: Some(crate::domain::model::conversation_type(&row.group_id).into()),
        group_id: row.group_id.clone(),
        sender_name: row.sender_name.clone(),
        sent_at_local: crate::util::to_local_string(&row.sent_at),
        text: if row.withdraw_at.is_some() { String::new() } else { row.text.clone() },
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
    let account = inner.account();
    let limit = limit.unwrap_or(50).clamp(1, 500);
    let offset = offset.unwrap_or(0).max(0);
    let from_utc = from.as_deref().map(crate::util::to_utc_string);
    let to_utc = to.as_deref().map(crate::util::to_utc_string);

    let (rows, total) = message_repo::search(
        &inner.db,
        &account,
        group_id.as_deref(),
        from_utc.as_deref(),
        to_utc.as_deref(),
        keyword.as_deref(),
        limit,
        offset,
    )?;

    let mut items = Vec::new();
    for row in &rows {
        let has_todo = !todo_repo::todos_of_message(&inner.db, &account, &row.dedupe_key)?.is_empty();
        items.push(to_item(row, has_todo));
    }
    Ok(MsgSearchResultView { items, total })
}

/// 单条消息详情（含引用文本与关联待办）。
#[tauri::command]
pub fn msg_get(state: State<'_, AppState>, id: i64) -> Result<MsgDetailView, AppError> {
    let inner = state.inner();
    let account = inner.account();
    let row = message_repo::get(&inner.db, &account, id)?
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("消息不存在"))?;

    let linked = todo_repo::todos_of_message(&inner.db, &account, &row.dedupe_key)?;
    let has_todo = !linked.is_empty();
    let todos = linked
        .into_iter()
        .map(|(id, title)| MsgTodoRef { id, title })
        .collect();

    // 引用文本从原文里剥（微信富文本里带 <refermsg>）
    let quote = if row.withdraw_at.is_some() {
        None
    } else if row.text.contains("refermsg") {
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
    let account = state.account();
    for row in message_repo::by_ids(&state.db, &account, ids)? {
        let has_todo = !todo_repo::todos_of_message(&state.db, &account, &row.dedupe_key)?.is_empty();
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
        select_group(&state);
        let (rows, total) = message_repo::search(&state.db, &state.account(), None, None, None, Some("周报"), 50, 0).expect("搜索");
        assert_eq!(total, 1);
        let view = to_item(&rows[0], false);
        assert_eq!(view.text, "小寇，明天十点前发周报");
        assert!(!view.has_todo);
        assert!(!view.withdrawn);
        let mut withdrawn = rows[0].clone();
        withdrawn.withdraw_at = Some("2026-12-11T10:01:00Z".to_string());
        assert!(to_item(&withdrawn, false).text.is_empty());
    }

    fn select_group(state: &AppState) {
        state.set_account("acc");
        crate::store::group_repo::upsert_discovered(
            &state.db, "acc", &[("g1".into(), "项目群".into(), None)],
        ).unwrap();
        crate::store::group_repo::apply_selection(
            &state.db, "g1", Some(true), None, None, None,
        ).unwrap();
    }

    #[test]
    fn 历史搜索计数按号查看和补建只允许本帐号启用群() {
        let state = state();
        let db = &state.db;
        let first = message("进度 80%");
        let second = RawMessage {
            dedupe_key: "s:9002".into(),
            group_id: "g2".into(),
            ..message("未选群")
        };
        message_repo::insert_batch(db, "acc", &[first.clone(), second]).unwrap();
        message_repo::insert_batch(db, "other", &[first]).unwrap();
        let total = |group| message_repo::search(db, &state.account(), group, None, None, None, 1, 0).unwrap().1;
        assert_eq!(total(None), 0);
        select_group(&state);
        assert_eq!(total(None), 1);
        assert_eq!(total(Some("g2")), 0);
        assert_eq!(items_of(&state, &[1, 2, 3]).unwrap().len(), 1);
        assert_eq!(message_repo::require(db, "acc", 1).unwrap().text, "进度 80%");
        assert!(message_repo::require(db, "acc", 2).is_err());
        assert!(message_repo::require(db, "acc", 3).is_err());
        // 即使两个帐号具有同名群和相同消息键，也不能借用另一帐号的选群授权。
        state.set_account("other");
        assert_eq!(total(None), 0);
        assert!(items_of(&state, &[1, 2, 3]).unwrap().is_empty());
        state.set_account("acc");
        crate::store::group_repo::apply_selection(db, "g1", None, Some(true), None, None).unwrap();
        assert_eq!(total(None), 0);
        assert!(message_repo::get(db, "acc", 1).unwrap().is_none());
        assert!(message_repo::require(db, "acc", 1).is_err());
    }

    #[test]
    fn 相同消息键的关联待办只返回当前帐号() {
        let state = state();
        let db = &state.db;
        db.with(|conn| {
            conn.execute_batch(
                "INSERT INTO todo (id,account_id,title,origin,owner_kind,status,bucket,dedupe_hash,
                                   created_at,updated_at,last_action_at)
                 VALUES ('a','acc','A','assigned','me','open','mine','same','now','now','now'),
                        ('b','other','B','assigned','me','open','mine','same','now','now','now');
                 INSERT INTO todo_source(todo_id,msg_dedupe_key,role,added_at)
                 VALUES ('a','s:9001','primary','now'),('b','s:9001','primary','now');"
            )?;
            Ok(())
        }).unwrap();
        let linked = todo_repo::todos_of_message(db, "acc", "s:9001").unwrap();
        assert_eq!(linked, vec![("a".to_string(), "A".to_string())]);
    }
}
