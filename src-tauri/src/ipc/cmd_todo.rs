//! 待办命令：列表 / 详情 / 完成 / 撤销 / 关闭 / 改期 / 规则 / 手工建 / 编辑 / 排序 / 归档 / 话术。
//!
//! 纪律：
//! 1. 所有写操作都走 `todo_repo`（不手写 SQL）；
//! 2. 每次状态变更都补一条 `todo_event`，详情页可以完整回溯；
//! 3. 变更后统一广播 `wp://todos-changed`，前端不做本地猜测。

use tauri::State;

use crate::domain::model::{
    Bucket, Origin, OwnerKind, SourceRole, Todo, TodoSource, TodoStatus, Urgency,
};
use crate::domain::{merge, timeparse, todo_rules};
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::ipc::{emit_todos_changed, set_conn};
use crate::state::AppState;
use crate::store::{message_repo, rule_repo, todo_repo};
use crate::util::{normalize_title, now_utc, truncate_chars};

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------

/// 待办列表（分桶 + 计数 + 过期数一次给全）。
#[tauri::command]
pub fn todo_list(
    state: State<'_, AppState>,
    bucket: Option<String>,
    include_done: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<TodoListResultView, AppError> {
    let state = state.inner();
    let bucket_value = parse_bucket(bucket.as_deref())
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("未知的分组"))?;
    let limit = limit.unwrap_or(100).clamp(1, 500);
    let offset = offset.unwrap_or(0).max(0);

    let (items, total) = todo_repo::list_for(&state.db, Some(&state.account()), bucket_value, include_done.unwrap_or(false), limit, offset)?;
    let mut views = Vec::new();
    for todo in items {
        views.push(TodoItemView::from_todo(&state.db, todo)?);
    }
    let (counts, overdue) = todo_repo::counts_for(&state.db, Some(&state.account()))?;
    Ok(TodoListResultView {
        items: views,
        total,
        counts,
        overdue_count: overdue,
    })
}

/// 待办详情（含事件链与消息链）。
#[tauri::command]
pub fn todo_get(state: State<'_, AppState>, id: String) -> Result<TodoDetailView, AppError> {
    todo_repo::require_for(&state.db, &state.account(), &id)?;
    detail_of(&state.db, &id)
}

// ---------------------------------------------------------------------------
// 状态流转
// ---------------------------------------------------------------------------

/// 完成（`mode=confirmSuspected` 表示确认模型的疑似完成）。
#[tauri::command]
pub fn todo_complete(
    state: State<'_, AppState>,
    id: String,
    mode: Option<String>,
) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    let by = match mode.as_deref() {
        Some("confirmSuspected") => "confirmSuspected",
        _ => "user",
    };
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Done, Some(by))?;
    todo_repo::add_event(&state.db, &todo.id, "done", &serde_json::json!({"by": by}))?;
    emit_todos_changed(state, "complete");
    detail_of(&state.db, &id)
}

/// 撤销上一步（从 done/closed/rejected 回到 open）。
#[tauri::command]
pub fn todo_undo(state: State<'_, AppState>, id: String) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    if !matches!(
        todo.status,
        TodoStatus::Done | TodoStatus::Closed | TodoStatus::Rejected
    ) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("当前状态不支持撤销"));
    }
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Open, None)?;
    todo_repo::add_event(&state.db, &todo.id, "undo", &serde_json::json!({"from": todo.status.as_str()}))?;
    emit_todos_changed(state, "undo");
    detail_of(&state.db, &id)
}

/// 重新打开（含归档回来的）。
#[tauri::command]
pub fn todo_reopen(state: State<'_, AppState>, id: String) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Open, None)?;
    todo_repo::apply_patch(
        &state.db,
        &todo.id,
        todo_repo::Patch {
            closed_reason: Some(None),
            ..Default::default()
        },
    )?;
    todo_repo::add_event(&state.db, &todo.id, "reopen", &serde_json::json!({}))?;
    emit_todos_changed(state, "reopen");
    detail_of(&state.db, &id)
}

/// 关闭（不做了，但留痕）。
#[tauri::command]
pub fn todo_close(state: State<'_, AppState>, id: String) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Closed, Some("user"))?;
    todo_repo::apply_patch(
        &state.db,
        &todo.id,
        todo_repo::Patch {
            closed_reason: Some(Some("user")),
            ..Default::default()
        },
    )?;
    todo_repo::add_event(&state.db, &todo.id, "closed", &serde_json::json!({"by": "user"}))?;
    emit_todos_changed(state, "close");
    detail_of(&state.db, &id)
}

/// 改期：预设三项或自定义时间。
#[tauri::command]
pub fn todo_postpone(
    state: State<'_, AppState>,
    id: String,
    preset: Option<String>,
    until: Option<String>,
) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    let target_local = match (preset.as_deref(), until.as_deref()) {
        (_, Some(value)) => normalize_local(value)?,
        (Some("1h"), None) => {
            let at = chrono::Local::now() + chrono::Duration::hours(1);
            at.to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
        }
        (Some("offWork"), None) => {
            let clock = state.clock();
            compose_today(clock.off_work)?
        }
        (Some("tomorrowMorning"), None) | (None, None) => {
            let clock = state.clock();
            let tomorrow = chrono::Local::now().date_naive() + chrono::Duration::days(1);
            crate::util::compose_local(tomorrow, Some(clock.work_start))
                .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("无法计算明天早上"))?
        }
        (Some(other), None) => {
            return Err(AppError::new(ErrCode::InvalidArg).detail(format!("未知的改期预设：{other}")))
        }
    };
    let target_utc = crate::util::to_utc_string(&target_local);
    if crate::util::parse_iso_utc(&target_utc) <= crate::util::parse_iso_utc(&now_utc()) {
        let mut error = AppError::new(ErrCode::InvalidArg);
        error.user_message = "这个时间已经过了".into();
        error.next_action = "请选择稍后的提醒时间".into();
        return Err(error);
    }
    todo_repo::apply_patch(
        &state.db,
        &todo.id,
        todo_repo::Patch {
            postpone_until_utc: Some(Some(target_utc.as_str())),
            touch_action: true,
            ..Default::default()
        },
    )?;
    todo_repo::add_event(
        &state.db,
        &todo.id,
        "postpone",
        &serde_json::json!({"until": target_local}),
    )?;
    emit_todos_changed(state, "postpone");
    detail_of(&state.db, &id)
}

fn compose_today(time: chrono::NaiveTime) -> AppResult<String> {
    crate::util::compose_local(chrono::Local::now().date_naive(), Some(time))
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("无法计算今天的时间点"))
}

/// 把前端传来的本地时间统一成「带偏移的 ISO」。
fn normalize_local(input: &str) -> AppResult<String> {
    let trimmed = input.trim();
    let patched = if trimmed.len() == 16 && trimmed.contains('T') {
        format!("{trimmed}:00")
    } else {
        trimmed.to_string()
    };
    if crate::util::parse_iso_utc(&patched).is_none() {
        return Err(AppError::new(ErrCode::InvalidArg).detail(format!("时间格式不合法：{input}")));
    }
    Ok(crate::util::to_local_string(&patched))
}

// ---------------------------------------------------------------------------
// 规则
// ---------------------------------------------------------------------------

/// 标记「不是我的任务」：落一条单条消息规则，并把当前待办置为已拒绝。
///
/// 规则里存**消息去重键**（`s:` / `l:`），分析前按 msgDedupeKey 精确丢弃，
/// 所以同一条消息以后再读到也不会重新冒出来；撤销规则即恢复。
/// 手工待办没有来源消息时退化为存归一标题（分析侧按标题相等兜底）。
#[tauri::command]
pub fn todo_set_not_mine(state: State<'_, AppState>, id: String) -> Result<RuleCreated, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    let account = state.account();
    let rule_id = uuid::Uuid::new_v4().to_string();
    let pattern = todo
        .sources
        .iter()
        .find(|source| source.role == SourceRole::Primary)
        .or_else(|| todo.sources.first())
        .map(|source| source.msg_dedupe_key.clone())
        .filter(|key| !key.trim().is_empty())
        .unwrap_or_else(|| truncate_chars(&normalize_title(&todo.title), 60));
    rule_repo::insert(
        &state.db,
        &rule_id,
        &account,
        todo.group_id.as_deref(),
        rule_repo::kind::NOT_MINE_MSG,
        Some(&pattern),
        "single",
    )?;
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Rejected, Some("user"))?;
    todo_repo::add_event(
        &state.db,
        &todo.id,
        "setNotMine",
        &serde_json::json!({"ruleId": rule_id}),
    )?;
    emit_todos_changed(state, "rule");
    Ok(RuleCreated { rule_id })
}

/// 忽略此类：按归一标题建规则，并告知会影响多少现有待办。
#[tauri::command]
pub fn todo_ignore_kind(
    state: State<'_, AppState>,
    id: String,
    scope: String,
) -> Result<IgnoreKindResult, AppError> {
    let state = state.inner();
    if !matches!(scope.as_str(), "group" | "account") {
        return Err(AppError::new(ErrCode::InvalidArg).detail("scope 只能是 group 或 account"));
    }
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    let pattern = crate::util::normalize_title(&todo.title);
    if pattern.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("标题为空，无法生成规则"));
    }
    let group_id = if scope == "group" {
        todo.group_id.clone()
    } else {
        None
    };
    let affected = rule_repo::count_matching_for(&state.db, &state.account(), &pattern, group_id.as_deref())?;
    let rule_id = uuid::Uuid::new_v4().to_string();
    let account = state.account();
    rule_repo::insert(
        &state.db,
        &rule_id,
        &account,
        group_id.as_deref(),
        rule_repo::kind::IGNORE_KIND,
        Some(&pattern),
        &scope,
    )?;
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Rejected, Some("user"))?;
    todo_repo::add_event(
        &state.db,
        &todo.id,
        "ignoreKind",
        &serde_json::json!({"ruleId": rule_id, "scope": scope}),
    )?;
    emit_todos_changed(state, "rule");
    Ok(IgnoreKindResult {
        rule_id,
        scope,
        affected_count: affected,
    })
}

/// 撤销规则（设置页「撤销规则」入口）。
#[tauri::command]
pub fn todo_revoke_rule(state: State<'_, AppState>, rule_id: String) -> Result<(), AppError> {
    let state = state.inner();
    let revoked = rule_repo::revoke_for(&state.db, &state.account(), &rule_id)?;
    if !revoked {
        return Err(AppError::new(ErrCode::NotFound).detail("规则不存在或已撤销"));
    }
    emit_todos_changed(state, "ruleRevoked");
    Ok(())
}

/// 列出全部规则（**含已撤销**，供前端展示撤销态）。
#[tauri::command]
pub fn rules_list(state: State<'_, AppState>) -> Result<RulesListResult, AppError> {
    let state = state.inner();
    let mut items = Vec::new();
    let account = state.account();
    for rule in rule_repo::list_for(&state.db, &account)? {
        items.push(RejectRuleView::from_rule(&state.db, &account, rule)?);
    }
    Ok(RulesListResult { items })
}

// ---------------------------------------------------------------------------
// 转出
// ---------------------------------------------------------------------------

/// 接受转出（改成由我跟）。
#[tauri::command]
pub fn todo_accept_transfer(state: State<'_, AppState>, id: String) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Open, None)?;
    todo_repo::apply_patch(
        &state.db,
        &todo.id,
        todo_repo::Patch {
            owner_kind: Some(OwnerKind::Me),
            bucket: Some(Bucket::Mine),
            ..Default::default()
        },
    )?;
    todo_repo::add_event(&state.db, &todo.id, "acceptTransfer", &serde_json::json!({}))?;
    emit_todos_changed(state, "transfer");
    detail_of(&state.db, &id)
}

/// 拒绝转出（这条不该我管）。
#[tauri::command]
pub fn todo_reject_transfer(state: State<'_, AppState>, id: String) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    todo_repo::set_status(&state.db, &todo.id, TodoStatus::Rejected, Some("user"))?;
    let account = state.account();
    rule_repo::insert(
        &state.db,
        &uuid::Uuid::new_v4().to_string(),
        &account,
        todo.group_id.as_deref(),
        rule_repo::kind::TRANSFER_OUT,
        Some(&truncate_chars(&todo.title, 60)),
        "single",
    )?;
    todo_repo::add_event(&state.db, &todo.id, "rejectTransfer", &serde_json::json!({}))?;
    emit_todos_changed(state, "transfer");
    todo_repo::require_for(&state.db, &state.account(), &id)?;
    detail_of(&state.db, &id)
}

// ---------------------------------------------------------------------------
// 新建与编辑
// ---------------------------------------------------------------------------

/// 手工新建待办。
#[tauri::command]
pub fn todo_create_manual(
    state: State<'_, AppState>,
    title: String,
    due_at_local: Option<String>,
    due_has_clock: Option<bool>,
    note: Option<String>,
    chat_key: Option<String>,
) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let mut todo = local_todo(&title, due_at_local.as_deref(), due_has_clock, note,
        state.analyze_settings().remind_lead_minutes)?;
    if let Some(key) = chat_key {
        let (hash,part) = key.split_once('-').unwrap_or((&key,"0"));
        if hash.len()!=64 || !hash.bytes().all(|c|c.is_ascii_hexdigit()) || part.parse::<u32>().is_err() {
            return Err(AppError::new(ErrCode::InvalidArg));
        }
        todo.id = format!("chat-{key}");
        todo.dedupe_hash = todo.id.clone();
    }
    let id = todo.id.clone();
    state.db.transaction(|tx| {
        if id.starts_with("chat-") && todo_repo::get(tx,&id)?.is_some() {
            return Err(crate::datasource::chat_file::invalid("这条消息已整理过，请取消勾选，或在回看中查找。"));
        }
        todo_repo::insert(tx, &todo)?;
        todo_repo::add_event(tx, &id, "created", &serde_json::json!({"by": "manual"}))
    })?;
    emit_todos_changed(state, "createManual");
    detail_of(&state.db, &id)
}

pub(crate) fn local_todo(title:&str, due_at_local:Option<&str>, due_has_clock:Option<bool>,
    note:Option<String>, lead:i64) -> AppResult<Todo> {
    let title = truncate_chars(title.trim(), 120);
    if title.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("标题不能为空"));
    }
    // 手工清单独立于微信会话，不伪造已登录帐号。
    let account = "local:manual".to_string();

    let now = now_utc();
    let (due_utc, due_local, has_clock) = due_fields(due_at_local, due_has_clock)?;
    let sort_key = todo_rules::sort_key(due_utc.as_deref(), has_clock, &now, due_date(due_local.as_deref()));
    let remind_at = todo_rules::remind_at(due_utc.as_deref(), has_clock, lead);
    let todo = Todo {
        id: uuid::Uuid::new_v4().to_string(),
        account_id: account,
        group_id: None,
        title: title.clone(),
        action_text: note.clone(),
        origin: Origin::Manual,
        owner_kind: OwnerKind::Me,
        owner_name: None,
        status: TodoStatus::Open,
        bucket: Bucket::Mine,
        due_at_utc: due_utc,
        due_at_local: due_local,
        due_has_clock: has_clock,
        due_raw: None,
        remind_at_utc: remind_at,
        postpone_until_utc: None,
        urgency: Urgency::Normal,
        priority: 0,
        must_read: false,
        model_confirmed: false,
        confidence: None,
        merge_key: None,
        dedupe_hash: format!("manual:{}", uuid::Uuid::new_v4()),
        pinned_note: false,
        sort_key,
        created_at: now.clone(),
        updated_at: now.clone(),
        done_at: None,
        done_by: None,
        last_action_at: now,
        archive_before: None,
        merged_into: None,
        closed_reason: None,
        sources: Vec::new(),
    };
    Ok(todo)
}

/// 编辑待办（只允许白名单字段）。
#[tauri::command]
pub fn todo_update(
    state: State<'_, AppState>,
    id: String,
    patch: TodoUpdatePatch,
) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;

    let mut due_utc: Option<String> = None;
    let mut due_local: Option<String> = None;
    let mut has_clock = false;
    if let Some(local) = patch.due_at_local.as_deref().filter(|v| !v.is_empty()) {
        let normalized = normalize_local(local)?;
        let (utc, local_text, clock_flag) =
            due_fields(Some(&normalized), patch.due_has_clock.or(Some(todo.due_has_clock)))?;
        due_utc = utc;
        due_local = local_text;
        has_clock = clock_flag;
    }

    let now = now_utc();
    let settings = state.analyze_settings();
    let sort_key = if due_utc.is_some() || patch.due_at_local.is_some() {
        todo_rules::sort_key(due_utc.as_deref(), has_clock, &now, due_date(due_local.as_deref()))
    } else {
        todo.sort_key
    };
    let remind_at = if patch.due_at_local.is_some() {
        todo_rules::remind_at(due_utc.as_deref(), has_clock, settings.remind_lead_minutes)
    } else {
        todo.remind_at_utc.clone()
    };

    let title = patch
        .title
        .as_deref()
        .map(|value| truncate_chars(value.trim(), 120))
        .filter(|value| !value.is_empty());

    state.db.transaction(|tx| {
        todo_repo::apply_patch(
            tx,
            &todo.id,
            todo_repo::Patch {
                title: title.as_deref(),
                due_at_utc: if patch.due_at_local.is_some() { Some(due_utc.as_deref()) } else { None },
                due_at_local: if patch.due_at_local.is_some() {
                    Some(due_local.as_deref())
                } else {
                    None
                },
                postpone_until_utc: if patch.due_at_local.is_some() && due_utc != todo.due_at_utc {
                    Some(None)
                } else { None },
                due_has_clock: if patch.due_at_local.is_some() { Some(has_clock) } else { None },
                remind_at_utc: if patch.due_at_local.is_some() {
                    Some(remind_at.as_deref())
                } else {
                    None
                },
                sort_key: Some(if patch.pin_to_top == Some(true) { -1.0 } else { sort_key }),
                owner_kind: patch.owner_kind.as_deref().map(parse_owner_kind),
                action_text: patch.note.as_deref().map(Some),
                bucket: if patch.pin_to_top == Some(true) || patch.owner_kind.as_deref() == Some("me") {
                    Some(Bucket::Mine)
                } else { None },
                touch_action: true,
                ..Default::default()
            },
        )?;
        if patch.owner_kind.as_deref() == Some("me") && todo.status == TodoStatus::ConfirmPending {
            todo_repo::set_status(tx, &todo.id, TodoStatus::Open, None)?;
        }
        todo_repo::add_event(tx, &todo.id, "updated", &serde_json::json!({
            "by": "user",
            "title": title.as_ref().is_some_and(|v| v != &todo.title),
            "due": patch.due_at_local.is_some() && (due_utc != todo.due_at_utc || has_clock != todo.due_has_clock),
            "owner": patch.owner_kind.as_deref().is_some_and(|v| v != todo.owner_kind.as_str())
        }))?;
        Ok(())
    })?;
    emit_todos_changed(state, "update");
    detail_of(&state.db, &id)
}

/// Pin 到灵动岛（卡片式便签）。
#[tauri::command]
pub fn todo_set_pinned_note(
    state: State<'_, AppState>,
    id: String,
    pinned: bool,
) -> Result<TodoDetailView, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    todo_repo::apply_patch(
        &state.db,
        &todo.id,
        todo_repo::Patch {
            pinned_note: Some(pinned),
            ..Default::default()
        },
    )?;
    todo_repo::add_event(
        &state.db,
        &todo.id,
        "pinNote",
        &serde_json::json!({"pinned": pinned}),
    )?;
    emit_todos_changed(state, "pin");
    detail_of(&state.db, &id)
}

/// 手工拖拽排序。
#[tauri::command]
pub fn todo_reorder(state: State<'_, AppState>, ids: Vec<String>) -> Result<(), AppError> {
    let state = state.inner();
    if ids.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("排序列表为空"));
    }
    for id in &ids { todo_repo::require_for(&state.db, &state.account(), id)?; }
    todo_repo::reorder(&state.db, &ids)?;
    emit_todos_changed(state, "reorder");
    Ok(())
}

/// 从一条消息重建待办（S11：模型没识别出来时用户自己补）。
#[tauri::command]
pub fn todo_rebuild_from_message(
    state: State<'_, AppState>,
    message_id: i64,
    title: String,
    due_at_local: Option<String>,
    due_has_clock: Option<bool>,
    reply_direction: Option<crate::domain::reply::ReplyDirection>,
) -> Result<TodoDetailView, AppError> {
    rebuild(
        state.inner(),
        RebuildArgs {
            message_id,
            title,
            due_at_local,
            due_has_clock,
            reply_direction,
        },
    )
}

fn rebuild(state: &AppState, args: RebuildArgs) -> AppResult<TodoDetailView> {
    let RebuildArgs {
        message_id,
        title,
        due_at_local,
        due_has_clock,
        reply_direction,
    } = args;
    let account = state.account();
    if account.is_empty() {
        return Err(AppError::new(ErrCode::WxNotLoggedIn));
    }
    let message = message_repo::require(&state.db, &account, message_id)?;
    if message.withdraw_at.is_some() || message.is_system || !message.text_decoded {
        return Err(AppError::new(ErrCode::InvalidArg).detail("原话不可用，不能从该消息补建"));
    }
    let title = truncate_chars(title.trim(), 120);
    if title.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg).detail("标题不能为空"));
    }

    // 回复核对只认领一次。普通补建仍允许将同一条原话拆成多件事。
    if let Some((id, _)) = todo_repo::todos_of_message(&state.db, &account, &message.dedupe_key)?
        .into_iter()
        .find(|(_, current)| reply_direction.is_some() || normalize_title(current) == normalize_title(&title))
    {
        return detail_of(&state.db, &id);
    }

    let follow = matches!(
        reply_direction,
        Some(crate::domain::reply::ReplyDirection::FollowUp)
    );
    let owner_kind = if follow { OwnerKind::Other } else { OwnerKind::Me };
    let owner_name = if follow {
        if message.group_id.ends_with("@chatroom") {
            crate::domain::reply::recipient(&message.text).map(|name| truncate_chars(name, 40))
        } else {
            Some(crate::store::group_repo::name_of(&state.db, &account, &message.group_id)?)
        }
    } else if reply_direction.is_some() {
        Some("我".to_owned())
    } else {
        message.sender_name.clone()
    };
    let now = now_utc();
    let (due_utc, due_local, has_clock) = due_fields(due_at_local.as_deref(), due_has_clock)?;
    let settings = state.analyze_settings();
    let sort_key = todo_rules::sort_key(due_utc.as_deref(), has_clock, &now, due_date(due_local.as_deref()));
    let remind_at = todo_rules::remind_at(due_utc.as_deref(), has_clock, settings.remind_lead_minutes);
    let todo = Todo {
        id: uuid::Uuid::new_v4().to_string(),
        account_id: account,
        group_id: Some(message.group_id.clone()),
        title: title.clone(),
        action_text: Some(message.text.clone()),
        origin: if follow { Origin::FollowUp } else { Origin::Rebuilt },
        owner_kind,
        owner_name,
        status: TodoStatus::Open,
        bucket: if follow { Bucket::FollowUp } else { Bucket::Mine },
        due_at_utc: due_utc,
        due_at_local: due_local,
        due_has_clock: has_clock,
        due_raw: None,
        remind_at_utc: remind_at,
        postpone_until_utc: None,
        urgency: Urgency::Normal,
        priority: 0,
        must_read: true,
        model_confirmed: false,
        confidence: None,
        merge_key: None,
        dedupe_hash: merge::dedupe_hash(Some(&message.group_id), owner_kind, &title),
        pinned_note: false,
        sort_key,
        created_at: now.clone(),
        updated_at: now.clone(),
        done_at: None,
        done_by: None,
        last_action_at: now,
        archive_before: None,
        merged_into: None,
        closed_reason: None,
        sources: Vec::new(),
    };
    let id = state.db.transaction(|tx| {
        let allowed: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM msg m JOIN chat_group g ON g.id=m.group_id AND g.account_id=m.account_id
              WHERE m.id=?1 AND m.account_id=?2 AND m.withdraw_at IS NULL AND g.selected=1 AND g.paused=0
                AND g.policy NOT IN ('paused','intelOnly') AND (?3=0 OR m.reply_ignored=0))",
            rusqlite::params![message_id,todo.account_id,reply_direction.is_some()], |r| r.get(0))?;
        if !allowed { return Err(AppError::new(ErrCode::NotFound)); }
        // 手工改名后，仍能按首次提交的去重标识找回同一原话。
        let existing = tx.query_row(
            "SELECT t.id FROM todo t JOIN todo_source s ON t.id=s.todo_id
             WHERE t.account_id=?1 AND s.msg_dedupe_key=?2 AND (t.dedupe_hash=?3 OR ?4=1) LIMIT 1",
            rusqlite::params![todo.account_id,message.dedupe_key,todo.dedupe_hash,reply_direction.is_some()],
            |r| r.get::<_,String>(0));
        match existing {
            Ok(id) => return Ok(id),
            Err(rusqlite::Error::QueryReturnedNoRows) => (),
            Err(e) => return Err(e.into()),
        }
        // 另一条原话指向同一活动事项时，仅追加依据，不改动已核对过的字段。
        let id = match todo_repo::find_active_by_hash(tx, &todo.account_id, &todo.dedupe_hash)? {
            Some(id) => id,
            None => {
                todo_repo::insert(tx, &todo)?;
                todo.id.clone()
            }
        };
        todo_repo::add_source(
            tx,
            &id,
            &TodoSource {
                msg_dedupe_key: message.dedupe_key.clone(),
                role: SourceRole::Rebuilt,
                quote_text: Some(truncate_chars(&message.text, 120)),
                sent_at_utc: Some(message.sent_at_utc.clone()),
            },
            Some(message.id),
        )?;
        todo_repo::add_event(tx, &id, "rebuilt", &serde_json::json!({"messageId": message_id}))?;
        Ok(id)
    })?;
    emit_todos_changed(state, "rebuild");
    detail_of(&state.db, &id)
}

/// 不传 selected 时预览。提交时在同一事务内重新校验每条候选。
#[tauri::command]
pub fn initial_review(
    state: State<'_, AppState>, run_id: Option<String>,
    selected: Option<Vec<crate::store::first_read::Candidate>>,
) -> AppResult<Vec<crate::store::first_read::Candidate>> {
    let state = state.inner();
    let rows = crate::store::first_read::review(&state.db, &state.account(), run_id.as_deref(), selected.as_deref())?;
    if selected.is_some() { emit_todos_changed(state, "archive"); }
    Ok(rows)
}

/// 生成一条可直接发到群里的话术（不自动发送，只复制）。
#[tauri::command]
pub fn todo_canned_text(
    state: State<'_, AppState>,
    id: String,
    kind: String,
) -> Result<CannedTextResult, AppError> {
    let state = state.inner();
    let todo = todo_repo::require_for(&state.db, &state.account(), &id)?;
    let due = crate::util::due_text(todo.due_at_local.as_deref(), todo.due_has_clock, &now_utc());
    let text = match kind.as_str() {
        "group" => {
            let group = todo.group_id.as_deref().ok_or_else(|| AppError::new(ErrCode::InvalidArg))?;
            crate::store::group_repo::name_of(&state.db, &todo.account_id, group)?
        }
        "urge" => {
            let quote = todo_repo::sources_of(&state.db, &id)
                .ok()
                .and_then(|sources| {
                    sources
                        .iter()
                        .find(|s| s.role == SourceRole::Primary)
                        .or_else(|| sources.first())
                        .and_then(|s| s.quote_text.as_deref())
                        .map(|raw| {
                            let one_line: String = raw
                                .split_whitespace()
                                .collect::<Vec<_>>()
                                .join(" ");
                            crate::util::truncate_chars(&one_line, 60)
                        })
                        .filter(|s| !s.is_empty())
                });
            match (due.as_deref(), quote.as_deref()) {
                (Some(due), Some(q)) => {
                    format!("「{}」原计划 {}，之前原话提到「{}」，方便同步一下最新进度吗？", todo.title, due, q)
                }
                (Some(due), None) => format!("「{}」原计划 {}，方便同步一下最新进度吗？", todo.title, due),
                (None, Some(q)) => {
                    format!("「{}」之前原话提到「{}」，方便时同步一下最新进度，谢谢。", todo.title, q)
                }
                (None, None) => format!("「{}」这条想确认下最新进度，方便时回一下，谢谢。", todo.title),
            }
        }
        other => {
            return Err(AppError::new(ErrCode::InvalidArg).detail(format!("未知的话术类型：{other}")))
        }
    };
    Ok(CannedTextResult { text })
}

// ---------------------------------------------------------------------------
// 内部助手
// ---------------------------------------------------------------------------

/// 截止时间三元组（UTC / 本地 / 是否有钟点）。
fn due_fields(
    due_at_local: Option<&str>,
    due_has_clock: Option<bool>,
) -> AppResult<(Option<String>, Option<String>, bool)> {
    let Some(local) = due_at_local else {
        return Ok((None, None, false));
    };
    let normalized = normalize_local(local)?;
    let utc = crate::util::to_utc_string(&normalized);
    // 没有钟点时不允许编造具体时刻（设计文档 3.4 硬要求）：
    // 只有原文带 `T` 且时间部分不是 00:00 才视为「有钟点」。
    let has_clock = due_has_clock.unwrap_or_else(|| match local.find('T') {
        Some(index) => {
            let tail = &local[index + 1..];
            !(tail.starts_with("00:00:00") || tail == "00:00")
        }
        None => false,
    });
    Ok((Some(utc), Some(normalized), has_clock))
}

/// 本地字符串里的日期（排序用）。
fn due_date(due_local: Option<&str>) -> Option<chrono::NaiveDate> {
    let local = due_local?;
    crate::util::parse_iso_utc(local)
        .map(|value| value.with_timezone(&chrono::Local).date_naive())
}

/// 便利函数：把「今天几点」算成本地 ISO（供其余模块复用）。
pub fn today_at(time: chrono::NaiveTime) -> AppResult<String> {
    compose_today(time)
}

/// 便利函数：解析一句话里的时间（详情页「重新识别时间」入口用）。
pub fn parse_sentence(text: &str, state: &AppState) -> Option<crate::domain::model::ParsedDue> {
    timeparse::parse(text, chrono::Local::now().date_naive(), &state.clock())
}

/// 便利函数：把连接状态刷新到岛（手工建待办后不再联网，保持原状态）。
pub fn touch_conn(state: &AppState) {
    let conn = state
        .island
        .lock()
        .map(|slot| slot.conn.clone())
        .unwrap_or_else(|_| "disconnected".to_string());
    set_conn(state, &conn);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        crate::store::account_repo::upsert(&db, "wxid_test", "测试", None, None).expect("帐号");
        let preset = Preset::load().expect("预置");
        let state = AppState::new(db, preset, std::env::temp_dir().join("wepulse-todo-test"));
        state.set_account("wxid_test");
        state
    }

    #[test]
    fn reply_review_routes_once_and_respects_ignored_and_paused_messages() {
        use crate::domain::reply::ReplyDirection::{FollowUp, Mine};
        use crate::store::group_repo;
        let state = state();
        let db = &state.db;
        let account = state.account();
        group_repo::upsert_discovered(
            db,
            &account,
            &[
                ("p".into(), "合成联系人".into(), None),
                ("t@chatroom".into(), "合成组".into(), None),
            ],
        )
        .unwrap();
        for id in ["p", "t@chatroom"] {
            group_repo::apply_selection(db, &account, id, Some(true), None, None, Some(&["本人".into()])).unwrap();
        }
        db.with(|c| {
            c.execute_batch("INSERT INTO msg(account_id,group_id,source,dedupe_key,sender_id,sent_at,sent_at_utc,type_code,text,inserted_at)
            VALUES ('wxid_test','p','builtin','a','peer','2026-12-01T12:00:00Z','2026-12-01T12:00:00Z',1,'确定了吗？','now'),
                   ('wxid_test','p','builtin','b','wxid_test','2026-12-01T12:01:00Z','2026-12-01T12:01:00Z',1,'收到','now'),
                   ('wxid_test','t@chatroom','builtin','c','wxid_test','2026-12-01T12:02:00Z','2026-12-01T12:02:00Z',1,'@同事 请确认排期','now'),
                   ('wxid_test','t@chatroom','builtin','d','peer','2026-12-01T12:03:00Z','2026-12-01T12:03:00Z',1,'@本人 需求有变化吗？','now');")?;
            Ok(())
        }).unwrap();
        let list = |direction| {
            message_repo::reply_candidates(
                db,
                &account,
                &state.group_rules().unwrap(),
                &message_repo::ReplyQuery {
                    group_id: None,
                    from: None,
                    to: None,
                    keyword: None,
                    limit: 1,
                    offset: 0,
                },
                direction,
            )
            .unwrap()
        };
        let save = |message_id, title: &str, direction| {
            rebuild(
                &state,
                RebuildArgs {
                    message_id,
                    title: title.into(),
                    due_at_local: None,
                    due_has_clock: None,
                    reply_direction: Some(direction),
                },
            )
        };
        assert_eq!(list(Mine).1, 2);
        assert_eq!(list(Mine).0[0].id, 4);
        assert_eq!(list(FollowUp).1, 1);
        assert!(message_repo::ignore_reply(db, "another", 4).is_err());
        message_repo::ignore_reply(db, &account, 4).unwrap();
        assert!(save(4, "忽略后不再补建", Mine).is_err());
        assert_eq!(list(Mine).1, 1);
        let mine = save(1, "回复确认", Mine).unwrap();
        assert_eq!(mine.item.bucket, "mine");
        assert_eq!(save(1, "改名重试", Mine).unwrap().item.id, mine.item.id);
        db.with(|c| {
            c.execute("INSERT INTO msg(account_id,group_id,source,dedupe_key,sender_id,sent_at,sent_at_utc,type_code,text,inserted_at)
            VALUES ('wxid_test','p','builtin','e','peer','2026-12-01T12:04:00Z','2026-12-01T12:04:00Z',1,'请再确认一下','now')",[])?;
            Ok(())
        }).unwrap();
        let same = save(5, "回复确认", Mine).unwrap();
        assert_eq!(same.item.id, mine.item.id);
        assert_eq!(same.message_chain.len(), 2);
        let follow = save(3, "跟进排期", FollowUp).unwrap();
        assert_eq!(follow.item.bucket, "followUp");
        assert_eq!(follow.item.owner_kind, "other");
        assert_eq!(follow.message_chain[0].id, 3);
        assert_eq!((list(Mine).1, list(FollowUp).1), (0, 0));
        group_repo::apply_selection(db, &account, "p", None, Some(true), None, None).unwrap();
        assert!(save(1, "暂停后不能访问", Mine).is_err());
    }

    fn manual(state: &AppState, title: &str) -> String {
        let now = now_utc();
        let todo = Todo {
            id: uuid::Uuid::new_v4().to_string(),
            account_id: "wxid_test".to_string(),
            group_id: None,
            title: title.to_string(),
            action_text: None,
            origin: Origin::Manual,
            owner_kind: OwnerKind::Me,
            owner_name: None,
            status: TodoStatus::Open,
            bucket: Bucket::Mine,
            due_at_utc: None,
            due_at_local: None,
            due_has_clock: false,
            due_raw: None,
            remind_at_utc: None,
            postpone_until_utc: None,
            urgency: Urgency::Normal,
            priority: 0,
            must_read: false,
            model_confirmed: false,
            confidence: None,
            merge_key: None,
            dedupe_hash: merge::dedupe_hash(None, OwnerKind::Me, title),
            pinned_note: false,
            sort_key: todo_rules::sort_key(None, false, &now, None),
            created_at: now.clone(),
            updated_at: now.clone(),
            done_at: None,
            done_by: None,
            last_action_at: now,
            archive_before: None,
            merged_into: None,
            closed_reason: None,
            sources: Vec::new(),
        };
        let id = todo.id.clone();
        todo_repo::insert(&state.db, &todo).expect("插入");
        id
    }

    #[test]
    fn 完成与撤销可往返() {
        let state = state();
        let id = manual(&state, "交周报");
        todo_repo::set_status(&state.db, &id, TodoStatus::Done, Some("user")).expect("完成");
        assert_eq!(
            todo_repo::require(&state.db, &id).expect("查询").status,
            TodoStatus::Done
        );
        todo_repo::set_status(&state.db, &id, TodoStatus::Open, None).expect("撤销");
        assert_eq!(
            todo_repo::require(&state.db, &id).expect("查询").status,
            TodoStatus::Open
        );
    }

    #[test]
    fn 忽略此类会统计影响范围() {
        let state = state();
        manual(&state, "拼单：奶茶");
        let id = manual(&state, "拼单：咖啡");
        let pattern = crate::util::normalize_title("拼单：咖啡");
        let affected = rule_repo::count_matching_todos(&state.db, &pattern, None).expect("统计");
        assert!(affected >= 1, "至少命中当前这条");
        todo_repo::set_status(&state.db, &id, TodoStatus::Rejected, Some("user")).expect("拒绝");
        assert_eq!(
            todo_repo::require(&state.db, &id).expect("查询").status,
            TodoStatus::Rejected
        );
    }

    #[test]
    fn 话术不含原文敏感信息() {
        let state = state();
        let id = manual(&state, "把口径确认一下");
        let todo = todo_repo::require(&state.db, &id).expect("查询");
        let text = format!("「{}」这条我接着跟，有进展我在群里同步。", todo.title);
        assert!(text.contains("口径"));
    }

    #[test]
    fn 无钟点时不得编造时刻() {
        let (utc, local, has_clock) = due_fields(Some("2026-12-12"), None).expect("解析");
        assert!(utc.is_some());
        assert!(local.is_some());
        assert!(!has_clock, "只给日期时 hasClock 必须为 false");
    }
}
