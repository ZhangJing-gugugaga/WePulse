//! 从资料库手动提问。仅将授权会话的一小批文字交给现有服务，模型无工具及写权限。
mod context;
mod history;
#[cfg(test)]
mod tests;

use super::cmd_library::ensure_unlocked;
use crate::config::keys;
use crate::error::{AppError, AppResult, ErrCode};
use crate::pipeline::{model_client, ModelResult};
use crate::runtime::usage;
use crate::state::AppState;
use crate::util;
pub(crate) use history::purge;
use history::{check, load};
use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantScope {
    group_ids: Vec<String>,
    from: String,
    to: String,
    keyword: String,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Question,
    Summary,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantRequest {
    scope: AssistantScope,
    ticket: String,
    question: String,
    mode: Mode,
    remember: bool,
    consent: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AssistantForget {
    scope: AssistantScope,
    ticket: String,
    all: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct Point {
    text: String,
    ids: Vec<i64>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Turn {
    question: String,
    points: Vec<Point>,
    at: String,
    used: usize,
    total: usize,
    tokens: i64,
    attempts: u32,
    compressed: bool,
    model: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantState {
    ticket: String,
    model: String,
    blocked: Option<&'static str>,
    total: usize,
    max_messages: usize,
    turns: Vec<Turn>,
    recent: Vec<AssistantScope>,
    today_calls: i64,
    month_calls: i64,
    day_limit: Option<i64>,
    month_limit: Option<i64>,
    retries: u32,
}

fn fail(code: ErrCode, message: &str, action: &str) -> AppError {
    let mut err = AppError::new(code);
    err.user_message = message.into();
    err.next_action = action.into();
    err
}

fn invalid() -> AppError {
    fail(
        ErrCode::InvalidArg,
        "请核对会话、日期和问题",
        "最多选择 6 个会话，问题限 1000 字。",
    )
}

fn changed() -> AppError {
    fail(
        ErrCode::Cancelled,
        "会话、授权或模型已变化",
        "请刷新范围后重新提问。",
    )
}

fn library(window: &WebviewWindow) -> AppResult<()> {
    if window.label() != "library" {
        return Err(changed());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn assistant_open(
    window: WebviewWindow,
    state: State<'_, AppState>,
    scope: AssistantScope,
) -> AppResult<AssistantState> {
    library(&window)?;
    open(&state, &state.account(), &scope)
}

#[tauri::command(async)]
pub fn assistant_forget(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: AssistantForget,
) -> AppResult<AssistantState> {
    library(&window)?;
    let account = state.account();
    history::forget(&state, &account, &request)?;
    open(&state, &account, &request.scope)
}

#[tauri::command(async)]
pub fn assistant_ask(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: AssistantRequest,
) -> AppResult<AssistantState> {
    library(&window)?;
    util::run_blocking(|| ask(&state, &request))
}

fn open(state: &AppState, account: &str, scope: &AssistantScope) -> AppResult<AssistantState> {
    let caps = usage::load_caps(&state.db)?;
    let usage = usage::summary(&state.db)?;
    let blocked = if state.key_source() == model_client::KeySource::None {
        Some("key")
    } else if !usage::has_quota(&state.db)? {
        Some("quota")
    } else {
        None
    };
    let snapshot = load(state, account, scope)?;
    let (total, recent) = if snapshot.authorized {
        state.db.with(|c| {
            Ok((
                context::count(c, account, scope)?,
                history::recent(c, account)?,
            ))
        })?
    } else {
        (0, vec![])
    };
    check(
        state,
        account,
        scope,
        &snapshot.ticket,
        &snapshot.history.evidence,
        false,
    )?;
    Ok(AssistantState {
        ticket: snapshot.ticket.id,
        model: snapshot.ticket.model,
        blocked: if snapshot.authorized {
            blocked
        } else {
            Some("privacy")
        },
        total,
        recent,
        max_messages: state.preset.batch_max_messages,
        turns: snapshot.history.turns,
        today_calls: usage.today_calls,
        month_calls: usage.month_calls,
        day_limit: caps.daily_calls,
        month_limit: caps.monthly_calls,
        retries: state.preset.max_retries.min(2),
    })
}

fn ask(state: &AppState, request: &AssistantRequest) -> AppResult<AssistantState> {
    // 重复点击或另一个窗口的请求不能同时使用同一份剩余额度。
    static ASK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = ASK.try_lock().map_err(|_| {
        fail(
            ErrCode::Cancelled,
            "上一个问题还在处理中",
            "等它结束后再试。",
        )
    })?;
    if !request.consent
        || request.question.trim().is_empty()
        || request.question.chars().count() > 1000
    {
        return Err(invalid());
    }
    let account = state.account();
    let scope = &request.scope;
    let snapshot = load(state, &account, scope)?;
    if !snapshot.authorized || snapshot.ticket.id != request.ticket {
        return Err(changed());
    }
    let ticket = snapshot.ticket;
    let mut history = snapshot.history;
    if !request.remember {
        history = Default::default();
    }
    let batch = state
        .db
        .with(|conn| context::prepare(conn, &account, request, &history.turns, &state.preset))?;
    history.evidence.extend(&batch.ids);
    history.evidence.sort_unstable();
    history.evidence.dedup();
    let verify = || check(state, &account, scope, &ticket, &history.evidence, true);
    let mut attempt = 0;
    let mut tokens = 0;
    let points = loop {
        if !usage::has_quota(&state.db)? {
            return Err(AppError::new(ErrCode::QuotaLocalCap));
        }
        let credential = state
            .credential
            .lock()
            .ok()
            .and_then(|key| key.clone())
            .ok_or_else(|| AppError::new(ErrCode::ModelNoKey))?;
        let client = model_client::OpenAiCompatClient::new(
            &ticket.endpoint,
            &ticket.model,
            state.preset.timeout_ms,
            Some(credential),
        ).with_protocol(ticket.protocol).with_assistant_session(&mut history.go_session);
        verify()?;
        let result = client.assistant_json(context::SYSTEM, &batch.payload);
        let input = ModelResult::estimate_tokens(
            context::SYSTEM.chars().count() + batch.payload.chars().count(),
        );
        let output = result
            .as_ref()
            .map(|s| ModelResult::estimate_tokens(s.chars().count()))
            .unwrap_or(0);
        tokens += input + output;
        let price = &state.preset.pricing;
        usage::record_call(
            &state.db,
            input,
            output,
            price.input_per_k_micro,
            price.output_per_k_micro,
        )?;
        if let Some(app) = state.app() {
            let _ = usage::emit_usage(&app, state);
        }
        verify()?;
        match result.and_then(|raw| context::points(&raw, &batch.ids)) {
            Ok(points) => break points,
            Err(error) => {
                let Some(delay) =
                    model_client::retry_delay(&error, attempt, state.preset.max_retries.min(2))
                else {
                    return Err(match error.code {
                        ErrCode::ModelBadOutput => fail(
                            error.code,
                            "回答格式或原话编号无法核对，未保存",
                            "请缩小范围后重试。",
                        ),
                        ErrCode::ModelTimeout | ErrCode::ModelRateLimit => {
                            fail(error.code, "模型暂时没有响应", "稍后可以重新发送。")
                        }
                        _ => error,
                    });
                };
                attempt += 1;
                std::thread::sleep(delay);
            }
        }
    };
    let turn = Turn {
        question: request.question.trim().to_string(),
        points,
        at: util::now_local(),
        used: batch.ids.len(),
        total: batch.total,
        tokens,
        attempts: attempt + 1,
        compressed: batch.compressed,
        model: ticket.model.clone(),
    };
    if request.remember {
        history.turns.push(turn);
        history::save(state, &account, scope, &ticket, history)?;
        open(state, &account, scope)
    } else {
        let mut page = open(state, &account, scope)?;
        verify()?;
        page.turns.push(turn);
        Ok(page)
    }
}
