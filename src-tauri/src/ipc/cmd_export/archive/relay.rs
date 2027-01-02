//! 只在用户单独确认后，将对应语音发给当前已验证的服务。预览和确认均按附件重新核对。
use super::*;
use crate::pipeline::model_client::{OpenAiCompatClient, Protocol};
use crate::runtime::usage;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RelayRequest {
    section: Section,
    handle: String,
    message_id: Option<i64>,
    send: Option<Confirmation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    ticket: String,
    consent: bool,
    model: String,
}

fn changed() -> AppError {
    invalid("语音、账号或服务设置已变化，请重新确认。")
}

const DEFAULT_MODEL: &str = "whisper-1";

fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 128
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/:".contains(&b))
}

fn model_key(account: &str, endpoint: &str) -> String {
    format!(
        "voice.model.{}",
        digest(format!("{account}\0{endpoint}").as_bytes())
    )
}

fn prepare(
    state: &AppState,
    account: &str,
    req: &RelayRequest,
) -> AppResult<(OpenAiCompatClient, String, Media)> {
    authorize(state, account)?;
    let generation = state.key_test_generation.lock().map_err(|_| changed())?;
    if !settings_repo::get_bool_or(&state.db, keys::NOTICE_MODEL, false)? {
        return Err(invalid("请先在「隐私与备份」中确认 AI 整理授权。"));
    }
    let key = state.credential.lock().map_err(|_| changed())?.clone();
    if key.is_none()
        || !settings_repo::get_json(&state.db, keys::KEY_LAST_TEST)?
            .is_some_and(|test| test["ok"] == true)
    {
        return Err(invalid("请在「AI 与密钥」中绑定并测试中转站。"));
    }
    let protocol = Protocol::from_db(&state.db)?;
    let base = settings_repo::get_or(&state.db, keys::BASE_URL, &state.preset.base_url)?;
    let model = req
        .send
        .as_ref()
        .map(|c| c.model.trim())
        .unwrap_or(DEFAULT_MODEL);
    if !valid_model(model) {
        return Err(invalid("请核对中转站的语音转写模型名。"));
    }
    let client = OpenAiCompatClient::new(base, model, 90_000, key).with_protocol(protocol);
    let endpoint = client.transcription_url()?;
    let entry = state
        .db
        .with(|db| links::resolve_entry(db, account, req.section, &req.handle, req.message_id))?;
    let media = entry
        .media
        .into_iter()
        .find(|m| m.handle == req.handle && m.mime.starts_with("audio/"))
        .ok_or_else(changed)?;
    if media.size > 25_000_000 {
        return Err(invalid("中转转写单段最大 25 MB，请选择较小的语音。"));
    }
    let ticket = digest(&serde_json::to_vec(&(
        account,
        req.section.key(),
        req.message_id,
        &media,
        &endpoint,
        protocol,
        *generation,
    ))?);
    authorize(state, account)?;
    Ok((client, ticket, media))
}

pub(super) fn relay(state: &AppState, req: &RelayRequest) -> AppResult<Value> {
    static BUSY: Mutex<()> = Mutex::new(());
    let account = state.account();
    let Some(send) = &req.send else {
        let (client, ticket, _) = prepare(state, &account, req)?;
        let endpoint = client.transcription_url()?;
        let model = settings_repo::get(&state.db, &model_key(&account, &endpoint))?
            .filter(|s| valid_model(s));
        return Ok(
            json!({"endpoint":endpoint,"ticket":ticket,"model":model.as_deref().unwrap_or(DEFAULT_MODEL)}),
        );
    };
    if !send.consent || send.ticket.is_empty() || Uuid::parse_str(&req.handle).is_err() {
        return Err(changed());
    }
    let _guard = BUSY
        .try_lock()
        .map_err(|_| invalid("已有语音正在转写，请稍后再试。"))?;
    if !usage::has_quota(&state.db)? {
        return Err(invalid("已达到本机调用上限。"));
    }
    let bytes = read_media(state, &account, &req.handle, req.message_id)?;
    let (client, ticket, media) = prepare(state, &account, req)?;
    if ticket != send.ticket
        || bytes.len() != media.size
        || media_type(&bytes) != Some(media.mime.as_str())
    {
        return Err(changed());
    }
    let result = client.transcribe_audio(bytes, &media.mime);
    // 语音由服务商按时长或其他规则计费，不套用聊天模型的文字单价。
    usage::record_call(&state.db, 0, 0, 0, 0)?;
    if let Some(app) = state.app() {
        let _ = usage::emit_usage(&app, state);
    }
    if prepare(state, &account, req)?.1 != ticket {
        return Err(changed());
    }
    let text = result?;
    // 偏好写入失败不能丢弃已计费的转写，也不能触发补发。
    let key = model_key(&account, &client.transcription_url()?);
    let _ = settings_repo::set(&state.db, &key, send.model.trim());
    Ok(json!({"text":text}))
}

#[tauri::command(async)]
pub fn library_voice_relay(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: RelayRequest,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请在主窗口中转写语音。"));
    }
    crate::util::run_blocking(|| relay(&state, &request))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_model_is_scoped_to_account_and_endpoint() {
        assert_ne!(model_key("a", "one"), model_key("b", "one"));
        assert_ne!(model_key("a", "one"), model_key("a", "two"));
        assert!(valid_model("provider/model-name.v1:stable"));
        for invalid in ["", "bad model", "other?key=x", &"x".repeat(129)] {
            assert!(!valid_model(invalid));
        }
    }
}
