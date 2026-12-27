//! 本机历史查询、引用与回复候选核对。

use tauri::State;

use crate::datasource::wechat::text;
use crate::domain::reply::ReplyDirection;
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::state::AppState;
use crate::store::{message_repo, todo_repo};

pub(crate) fn to_item(row: &message_repo::MsgRow, has_todo: bool) -> MsgItemView {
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
#[tauri::command(async)]
pub fn msg_search(
    state: State<'_, AppState>,
    group_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    keyword: Option<String>,
    reply_direction: Option<ReplyDirection>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<MsgSearchResultView, AppError> {
    let inner = state.inner();
    let account = inner.account();
    let limit = limit.unwrap_or(50).clamp(1, 500);
    let offset = offset.unwrap_or(0).max(0);
    let from_utc = from.as_deref().map(crate::util::to_utc_string);
    let to_utc = to.as_deref().map(crate::util::to_utc_string);

    if let Some(direction) = reply_direction {
        let args = message_repo::ReplyQuery {
            group_id,
            from: from_utc,
            to: to_utc,
            keyword,
            limit,
            offset,
        };
        let (rows, total) =
            message_repo::reply_candidates(&inner.db, &account, &inner.group_rules()?, &args, direction)?;
        return Ok(MsgSearchResultView {
            items: rows.iter().map(|m| to_item(m, false)).collect(),
            total,
        });
    }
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

    let items = with_links(inner, &account, &rows)?;
    Ok(MsgSearchResultView { items, total })
}

#[tauri::command]
pub fn msg_ignore_reply(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    message_repo::ignore_reply(&state.db, &state.account(), id)
}

/// 单条消息详情（含引用文本与关联待办）。
#[tauri::command]
pub fn msg_get(state: State<'_, AppState>, id: i64) -> Result<MsgDetailView, AppError> {
    get_detail(state.inner(), id)
}

fn get_detail(inner: &AppState, id: i64) -> AppResult<MsgDetailView> {
    let account = inner.account();
    let row = message_repo::get(&inner.db, &account, id)?
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("消息不存在"))?;

    let linked = todo_repo::todos_of_message(&inner.db, &account, &row.dedupe_key)?;
    let has_todo = !linked.is_empty();
    let todos = linked
        .into_iter()
        .map(|(id, title)| MsgTodoRef { id, title })
        .collect();

    // 优先使用同一会话中仍可见的原话，不回退到已撤回的文本副本。
    let quote = if row.withdraw_at.is_some() {
        None
    } else if let Some(key) = &row.quote_key {
        let quoted = message_repo::id_in_scope(&inner.db, &account, &row.group_id, &row.source, key)?;
        let original = quoted
            .map(|id| message_repo::get(&inner.db, &account, id))
            .transpose()?
            .flatten()
            .filter(|m| m.withdraw_at.is_none() && m.text_decoded && !m.is_system);
        Some(MsgQuote {
            sender_name: original.as_ref().and_then(|m| m.sender_name.clone()),
            text: original.map(|m| m.text).unwrap_or_default(),
        })
    } else if row.text.contains("refermsg") {
        text::extract_quote_text(&row.text).map(|value| MsgQuote {
            sender_name: None,
            text: value,
        })
    } else {
        None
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
    let account = state.account();
    let rows = message_repo::by_ids(&state.db, &account, ids)?;
    with_links(state, &account, &rows)
}

fn with_links(state:&AppState, account:&str, rows:&[message_repo::MsgRow]) -> AppResult<Vec<MsgItemView>> {
    if rows.is_empty(){return Ok(Vec::new());}
    let keys:Vec<_>=rows.iter().map(|row| &row.dedupe_key).collect();
    let linked=state.db.with(|conn|{
        let mut q=conn.prepare_cached(
            "SELECT DISTINCT s.msg_dedupe_key FROM todo_source s JOIN todo t ON t.id=s.todo_id
             WHERE t.account_id=?1 AND s.msg_dedupe_key IN (SELECT value FROM json_each(?2))"
        )?;
        let hits=q.query_map((account,serde_json::to_string(&keys)?),|r|r.get::<_,String>(0))?;
        Ok(hits.collect::<rusqlite::Result<std::collections::HashSet<_>>>()?)
    })?;
    if state.account()!=account{return Err(AppError::new(ErrCode::Cancelled));}
    Ok(rows.iter().map(|row|to_item(row,linked.contains(&row.dedupe_key))).collect())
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
    fn quote_is_scoped_and_does_not_restore_withdrawn_content() {
        let app = state();
        select_group(&app);
        let mut reply = message("第二版确认了吗？\n[引用] 原始内容");
        reply.type_code = 49;
        reply.dedupe_key = "s:9002".into();
        reply.server_id = Some("9002".into());
        reply.quote_key = Some("s:9001".into());
        message_repo::insert_batch(&app.db, "acc", &[message("原始内容"), reply]).unwrap();
        assert_eq!(get_detail(&app, 2).unwrap().quote.unwrap().text, "原始内容");
        app.db
            .with(|conn| {
                conn.execute("UPDATE msg SET withdraw_at='now' WHERE id=1", [])?;
                Ok(())
            })
            .unwrap();
        assert!(get_detail(&app, 2).unwrap().quote.unwrap().text.is_empty());
        assert_eq!(get_detail(&app, 2).unwrap().item.text, "第二版确认了吗？");
        assert_eq!(
            message_repo::search(&app.db, "acc", None, None, None, Some("原始内容"), 20, 0)
                .unwrap()
                .1,
            0
        );
        app.set_account("other");
        assert!(get_detail(&app, 2).is_err());
    }

    #[test]
    fn replies_use_following_text_before_filtering_and_do_not_count_media() {
        use message_repo::ReplyQuery;
        use ReplyDirection::{FollowUp, Mine};
        let app = state();
        select_group(&app);
        let make = |id: &str, sender: &str, text: &str| RawMessage {
            dedupe_key: format!("s:{id}"),
            server_id: Some(id.into()),
            sender_id: Some(sender.into()),
            ..message(text)
        };
        let question = make("1", "peer", "能否回复排期？");
        let mut media = make("2", "acc", "[图片]");
        media.type_code = 3;
        let mut ack = make("3", "acc", "收到\n[引用] 能否回复排期？");
        ack.quote_key = Some("s:1".into());
        ack.type_code = 49;
        let query = ReplyQuery {
            group_id: Some("g1".into()),
            from: None,
            to: None,
            keyword: Some("排期".into()),
            limit: 50,
            offset: 0,
        };
        let count = |direction| {
            message_repo::reply_candidates(&app.db, "acc", &app.group_rules().unwrap(), &query, direction)
                .unwrap()
                .1
        };
        message_repo::insert_batch(&app.db, "acc", &[question, media, ack]).unwrap();
        assert_eq!((count(Mine), count(FollowUp)), (1, 0));
        message_repo::insert_batch(&app.db, "acc", &[make("4", "acc", "明天上午十点")]).unwrap();
        assert_eq!(count(Mine), 0);
        message_repo::insert_batch(&app.db, "acc", &[make("5", "acc", "排期能确认吗？")]).unwrap();
        assert_eq!(count(FollowUp), 1);
    }

    #[test]
    fn 活跃群不会挤掉低频私聊的待回复请求() {
        let app = state();
        select_group(&app);
        crate::store::group_repo::upsert_discovered(
            &app.db, "acc", &[("busy@chatroom".into(), "活跃群".into(), None)],
        ).unwrap();
        app.db.with(|conn| {
            conn.execute("UPDATE chat_group SET selected=1 WHERE account_id='acc'", [])?;
            Ok(())
        }).unwrap();
        let question = RawMessage { sender_id: Some("peer".into()), ..message("请确认周五报价？") };
        let rows = std::iter::once(question).chain((0..2001).map(|i| RawMessage {
            group_id: "busy@chatroom".into(), sender_id: Some("someone".into()),
            dedupe_key: format!("busy-{i}"), ..message("讨论")
        })).collect::<Vec<_>>();
        message_repo::insert_batch(&app.db, "acc", &rows).unwrap();
        let args = message_repo::ReplyQuery {
            group_id: None, from: None, to: None, keyword: None, limit: 50, offset: 0,
        };
        let (items, total) = message_repo::reply_candidates(&app.db, "acc",
            &app.group_rules().unwrap(), &args, ReplyDirection::Mine).unwrap();
        assert_eq!(total, 1);
        assert_eq!(items[0].group_id, "g1");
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
            &state.db, &state.account(), "g1", Some(true), None, None, None,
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
        crate::store::group_repo::apply_selection(db, &state.account(), "g1", None, Some(true), None, None).unwrap();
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
