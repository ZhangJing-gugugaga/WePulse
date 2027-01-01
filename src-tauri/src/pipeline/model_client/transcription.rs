use super::*;
use reqwest::blocking::multipart::{Form, Part};
use std::io::Read;

impl OpenAiCompatClient {
    pub(crate) fn transcription_url(&self) -> AppResult<String> {
        if !matches!(self.protocol, Protocol::Chat | Protocol::Responses) {
            return Err(crate::datasource::chat_file::invalid(
                "语音转写需要兼容 OpenAI 的接口，请在「AI 与密钥」中核对服务。",
            ));
        }
        self.protocol.endpoint(&self.base_url, &self.model)?;
        Ok(format!("{}/audio/transcriptions", self.base_url))
    }

    pub(crate) fn transcribe_audio(&self, data: Vec<u8>, mime: &str) -> AppResult<String> {
        use crate::datasource::chat_file::invalid;
        let name = match mime {
            "audio/wav" => "voice.wav",
            "audio/ogg" => "voice.ogg",
            "audio/mp4" => "voice.m4a",
            "audio/mpeg" => "voice.mp3",
            _ => return Err(invalid("此附件不是可转写的语音。")),
        };
        let file = Part::bytes(data)
            .file_name(name)
            .mime_str(mime)
            .map_err(|_| invalid("无法打包语音。"))?;
        let form = Form::new()
            .text("model", self.model.clone())
            .part("file", file);
        let request = self.client()?.post(self.transcription_url()?);
        let response = self
            .protocol
            .authenticate(request, self.require_credential()?)
            .multipart(form)
            .send()
            .map_err(|_| invalid("转写服务连接失败或超时，未自动重试。"))?;
        let status = response.status().as_u16();
        match status {
            200..=299 => {}
            400 | 404 | 405 | 415 | 422 => {
                return Err(invalid(
                    "中转站未接受语音，请核对 /audio/transcriptions 接口、转写模型和音频格式。",
                ))
            }
            413 => return Err(invalid("语音超过中转站的大小限制。")),
            _ => return Err(Self::map_status(status, "")),
        }
        let mut data = Vec::new();
        response
            .take(65537)
            .read_to_end(&mut data)
            .map_err(|_| invalid("读取转写结果失败。"))?;
        parse_transcription(&data)
    }
}

fn parse_transcription(data: &[u8]) -> AppResult<String> {
    #[derive(Deserialize)]
    struct Transcript {
        text: String,
    }
    let bad = || {
        crate::datasource::chat_file::invalid(
            "未收到有效的转写文字，请核对中转站是否支持语音转写。",
        )
    };
    if data.len() > 65536 {
        return Err(bad());
    }
    let result: Transcript = serde_json::from_slice(data).map_err(|_| bad())?;
    let text = result.text.trim();
    if text.is_empty() || text.chars().count() > 4000 || text.contains('\0') {
        return Err(bad());
    }
    Ok(text.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transcript_is_bounded_and_only_accepts_text() {
        assert_eq!(
            parse_transcription(br#"{"text":" meeting ","duration":3}"#).unwrap(),
            "meeting"
        );
        for invalid in [
            r#"{"text":""}"#,
            r#"{"error":"no"}"#,
            r#"{"text":["1"]}"#,
            r#"{"text":"\u0000"}"#,
            "invalid",
        ] {
            assert!(parse_transcription(invalid.as_bytes()).is_err());
        }
        assert!(parse_transcription(
            serde_json::json!({"text":"声".repeat(4001)})
                .to_string()
                .as_bytes()
        )
        .is_err());
        assert!(parse_transcription(&vec![b' '; 65537]).is_err());
        let client = |base, protocol| {
            OpenAiCompatClient::new(base, "whisper-1", 1000, None).with_protocol(protocol)
        };
        assert_eq!(
            client("https://relay.example/v1/", Protocol::Responses)
                .transcription_url()
                .unwrap(),
            "https://relay.example/v1/audio/transcriptions"
        );
        assert!(client("https://relay.example/v1", Protocol::Gemini)
            .transcription_url()
            .is_err());
        assert!(client("http://relay.example/v1", Protocol::Chat)
            .transcription_url()
            .is_err());
    }
}
