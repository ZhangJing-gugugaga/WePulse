//! 四种模型接口只处理请求与回包。待办和助手仍由上层核对来源、权限和结果结构。
use super::{AppError, AppResult, Credential, ErrCode, ANALYZE_MAX_TOKENS};
use reqwest::blocking::RequestBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Protocol {
    #[default]
    Chat,
    Responses,
    Anthropic,
    Gemini,
}

fn bad() -> AppError {
    AppError::new(ErrCode::ModelBadOutput).detail("模型响应为空、未完成或与所选协议不匹配")
}

fn validate_base(input: &str) -> AppResult<()> {
    let invalid = || {
        AppError::new(ErrCode::InvalidArg)
            .detail("请填写 HTTPS 服务根地址，HTTP 仅允许本机回环地址")
    };
    let url = reqwest::Url::parse(input).map_err(|_| invalid())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(input.starts_with("https://") || input.starts_with("http://"))
        || url.host_str().is_none()
        || !(url.scheme() == "https" || local && url.scheme() == "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || input.contains('\\')
        || input.chars().any(char::is_whitespace)
    {
        return Err(invalid());
    }
    Ok(())
}

impl Protocol {
    pub fn from_db(db: &crate::store::Db) -> AppResult<Self> {
        let value = crate::store::settings_repo::get(db, crate::config::keys::PROTOCOL)?;
        match value {
            None => Ok(Self::default()),
            Some(s) => serde_json::from_str(&s)
                .map_err(|_| AppError::new(ErrCode::InvalidArg).detail("请重新选择模型协议")),
        }
    }

    pub fn endpoint(self, base: &str, model: &str) -> AppResult<String> {
        validate_base(base)?;
        Ok(match self {
            Self::Chat => format!("{base}/chat/completions"),
            Self::Responses => format!("{base}/responses"),
            Self::Anthropic => format!("{base}/messages"),
            Self::Gemini => {
                let name = model.strip_prefix("models/").unwrap_or(model);
                if name.is_empty()
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                {
                    return Err(AppError::new(ErrCode::InvalidArg).detail("请填写 Gemini 模型名称"));
                }
                format!("{base}/models/{name}:generateContent")
            }
        })
    }

    pub(super) fn authenticate(
        self,
        request: RequestBuilder,
        credential: &Credential,
    ) -> RequestBuilder {
        match self {
            Self::Chat | Self::Responses => {
                request.header(reqwest::header::AUTHORIZATION, credential.header_value())
            }
            Self::Anthropic => request
                .header("x-api-key", credential.key.as_str())
                .header("anthropic-version", "2023-06-01"),
            Self::Gemini => request.header("x-goog-api-key", credential.key.as_str()),
        }
    }

    pub(super) fn body(self, model: &str, system: &str, input: &str, test: bool) -> Value {
        let limit = if test { 64 } else { ANALYZE_MAX_TOKENS };
        match self {
            Self::Chat => json!({
                "model":model,"stream":!test,"temperature":0,"max_tokens":if test {1} else {limit},
                "messages":[{"role":"system","content":system},{"role":"user","content":input}]
            }),
            Self::Responses => json!({
                "model":model,"store":false,"stream":false,"instructions":system,"input":input,"max_output_tokens":limit
            }),
            Self::Anthropic => json!({
                "model":model,"system":system,"max_tokens":limit,"messages":[{"role":"user","content":input}]
            }),
            Self::Gemini => json!({
                "systemInstruction":{"parts":[{"text":system}]},
                "contents":[{"role":"user","parts":[{"text":input}]}],
                "generationConfig":{"maxOutputTokens":limit,"responseMimeType":"application/json"}
            }),
        }
    }

    pub(super) fn read(self, value: &Value) -> AppResult<String> {
        if !value["error"].is_null() {
            return Err(bad());
        }
        let mut text = String::new();
        match self {
            Self::Chat => {
                super::check_completion(value)?;
                text.push_str(
                    value["choices"][0]["message"]["content"]
                        .as_str()
                        .ok_or_else(bad)?,
                );
            }
            Self::Responses => {
                if value["status"] != "completed" {
                    return Err(bad());
                }
                for item in value["output"].as_array().ok_or_else(bad)? {
                    if item["type"] == "reasoning" {
                        continue;
                    }
                    if item["type"] != "message"
                        || item["role"] != "assistant"
                        || item["status"] != "completed"
                    {
                        return Err(bad());
                    }
                    for part in item["content"].as_array().ok_or_else(bad)? {
                        if part["type"] != "output_text" {
                            return Err(bad());
                        }
                        text.push_str(part["text"].as_str().ok_or_else(bad)?);
                    }
                }
            }
            Self::Anthropic => {
                if value["stop_reason"] != "end_turn" || value["role"] != "assistant" {
                    return Err(bad());
                }
                for part in value["content"].as_array().ok_or_else(bad)? {
                    match part["type"].as_str() {
                        Some("text") => text.push_str(part["text"].as_str().ok_or_else(bad)?),
                        Some("thinking" | "redacted_thinking") => continue,
                        _ => return Err(bad()),
                    }
                }
            }
            Self::Gemini => {
                let answer = &value["candidates"][0];
                if answer["finishReason"] != "STOP" {
                    return Err(bad());
                }
                for part in answer["content"]["parts"].as_array().ok_or_else(bad)? {
                    if part["thought"] == true {
                        continue;
                    }
                    text.push_str(part["text"].as_str().ok_or_else(bad)?);
                }
            }
        }
        if text.trim().is_empty() {
            return Err(bad());
        }
        Ok(text)
    }
}
