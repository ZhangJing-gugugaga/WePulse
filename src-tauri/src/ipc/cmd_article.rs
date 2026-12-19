use crate::{
    domain::model::{SourceRole, TodoSource},
    error::{AppError, AppResult, ErrCode},
    ipc::dto::{detail_of, ArticleListResult, ArticleView, TodoDetailView},
    pipeline::article,
    state::AppState,
    store::{article_repo, todo_repo},
};
use tauri::{Emitter, Manager, State};

pub(crate) fn changed(state: &AppState, reason: &str, count: usize) {
    if let Some(app) = state.app() {
        let _ = app.emit(
            super::events::ARTICLES_CHANGED,
            serde_json::json!({"reason":reason,"count":count}),
        );
    }
}
#[tauri::command]
pub fn articles_list(
    state: State<'_, AppState>,
    group_id: Option<String>,
    status: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<ArticleListResult> {
    let (items, total) = article_repo::list(
        &state.db,
        &state.account(),
        group_id.as_deref(),
        status.as_deref(),
        keyword.as_deref(),
        limit.unwrap_or(50),
        offset.unwrap_or(0),
    )?;
    Ok(ArticleListResult { items, total })
}
#[tauri::command]
pub fn article_get(state: State<'_, AppState>, url: String) -> AppResult<ArticleView> {
    article_repo::get(&state.db, &state.account(), &url)
}
#[tauri::command]
pub async fn article_summarize(app: tauri::AppHandle, url: String, force: Option<bool>) -> AppResult<ArticleView> {
    let account = app.state::<AppState>().account();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let result = article::summarize(&state, &account, &url, force.unwrap_or(false));
        changed(&state, "manual", 1);
        result
    })
    .await
    .map_err(|_| AppError::new(ErrCode::Unknown))?
}
#[tauri::command]
pub fn article_add_todo(
    state: State<'_, AppState>,
    url: String,
    title: String,
    due_at_local: Option<String>,
    due_has_clock: Option<bool>,
) -> AppResult<TodoDetailView> {
    let account = state.account();
    let a = article_repo::get(&state.db, &account, &url)?;
    let mut todo = super::cmd_todo::local_todo(
        &title,
        due_at_local.as_deref(),
        due_has_clock,
        Some(url.clone()),
        state.analyze_settings().remind_lead_minutes,
    )?;
    todo.account_id = account.clone();
    todo.group_id = a.group_id;
    state.db.transaction(|tx|{
 if account!=state.account(){return Err(AppError::new(ErrCode::Cancelled))}
 todo_repo::insert(tx,&todo)?;
 if let Some(id)=a.msg_id{
 let source=tx.query_row("SELECT dedupe_key,sent_at_utc FROM msg WHERE id=?1 AND account_id=?2 AND group_id=?3 AND withdraw_at IS NULL",rusqlite::params![id,account,todo.group_id],|r|Ok(TodoSource{msg_dedupe_key:r.get(0)?,sent_at_utc:r.get(1)?,role:SourceRole::Primary,quote_text:Some(url.clone())}))?;
 todo_repo::add_source(tx,&todo.id,&source,Some(id))?;
 }
 todo_repo::add_event(tx,&todo.id,"created",&serde_json::json!({"by":"article"}))
 })?;
    super::emit_todos_changed(&state, "article");
    detail_of(&state.db, &todo.id)
}
#[tauri::command]
pub fn open_external_url(url: String) -> AppResult<()> {
    let link = article::allowed(&url)?;
    std::process::Command::new("explorer.exe")
        .arg(link.as_str())
        .spawn()
        .map_err(|_| AppError::new(ErrCode::Unknown).detail("无法打开浏览器"))?;
    Ok(())
}
