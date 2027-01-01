use super::*;
use crate::pipeline::model_client::{KeySource, OpenAiCompatClient};
use crate::pipeline::ModelClient;
use std::io::{BufRead, BufReader, Read, Write};

fn response(protocol: Protocol, text: &str) -> Value {
    match protocol {
        Protocol::Chat => json!({"choices":[{"finish_reason":"stop","message":{"content":text}}]}),
        Protocol::Responses => {
            json!({"status":"completed","output":[{"type":"reasoning"},{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":text}]}]})
        }
        Protocol::Anthropic => {
            json!({"role":"assistant","stop_reason":"end_turn","content":[{"type":"thinking","thinking":"ignore"},{"type":"text","text":text}]})
        }
        Protocol::Gemini => {
            json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"thought":true,"text":"ignore"},{"text":text}]}}]})
        }
    }
}

#[test]
fn go_session_is_stable_for_a_thread_and_never_forwarded_to_other_providers() {
    let build = |base: &str, history: &mut Option<String>| {
        OpenAiCompatClient::new(base, "kimi-k3", 5000, None)
            .with_assistant_session(history)
            .request().unwrap().build().unwrap()
    };
    let base = "https://opencode.ai/inference/go/openai/v1";
    let mut history = None;
    let first = build(base, &mut history);
    assert_eq!(first.url().as_str(), format!("{base}/chat/completions"));
    assert!(first.headers()["user-agent"].to_str().unwrap().starts_with("WePulse/"));
    let session = &first.headers()["x-opencode-session"];
    assert_eq!(session, history.as_deref().unwrap());
    assert_eq!(session, &build(base, &mut history).headers()["x-opencode-session"]);
    assert_ne!(session, &build(base, &mut None).headers()["x-opencode-session"]);
    for other in ["https://opencode.ai.example.org/inference/go/openai/v1", "http://127.0.0.1:8317/v1"] {
        assert!(!build(other, &mut history).headers().contains_key("x-opencode-session"));
    }
}

#[test]
fn loopback_verification_and_assistant_transport() {
    for (protocol, path, header) in [
        (Protocol::Chat, "chat/completions", "authorization"),
        (Protocol::Responses, "responses", "authorization"),
        (Protocol::Anthropic, "messages", "x-api-key"),
        (
            Protocol::Gemini,
            "models/trial:generateContent",
            "x-goog-api-key",
        ),
    ] {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1/", listener.local_addr().unwrap());
        let secret = uuid::Uuid::new_v4().to_string();
        let credential = Credential::new(secret.clone(), KeySource::Dpapi);
        let client =
            OpenAiCompatClient::new(base, "trial", 5000, credential).with_protocol(protocol);
        let server = std::thread::spawn(move || {
            for test in [true, false] {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert_eq!(line.trim(), format!("POST /v1/{path} HTTP/1.1"));
                let mut length = 0;
                let mut authenticated = false;
                let mut version = false;
                loop {
                    line.clear();
                    assert!(reader.read_line(&mut line).unwrap() > 0);
                    if line.trim().is_empty() {
                        break;
                    }
                    let (key, value) = line.split_once(':').unwrap();
                    match key.to_ascii_lowercase().as_str() {
                        "content-length" => length = value.trim().parse::<usize>().unwrap(),
                        "anthropic-version" => version = value.trim() == "2023-06-01",
                        k @ ("x-api-key" | "authorization" | "x-goog-api-key") => {
                            assert!(k == header && !authenticated);
                            let expected = if k == "authorization" {
                                format!("Bearer {secret}")
                            } else {
                                secret.clone()
                            };
                            authenticated = value.trim() == expected;
                        }
                        _ => {}
                    }
                }
                assert!(authenticated);
                assert_eq!(version, protocol == Protocol::Anthropic);
                assert!((1..8192).contains(&length));
                let mut bytes = vec![0; length];
                reader.read_exact(&mut bytes).unwrap();
                let body: Value = serde_json::from_slice(&bytes).unwrap();
                assert!(!body.to_string().contains(&secret));
                let input = if test { "ping" } else { "synthetic question" };
                match protocol {
                    Protocol::Chat => {
                        assert_eq!(body["stream"], !test);
                        assert_eq!(body["messages"][1]["content"], input);
                    }
                    Protocol::Responses => {
                        assert_eq!(body["store"], false);
                        assert_eq!(body["input"], input);
                    }
                    Protocol::Anthropic => assert_eq!(body["messages"][0]["content"], input),
                    Protocol::Gemini => assert_eq!(body["contents"][0]["parts"][0]["text"], input),
                }
                let payload = response(protocol, if test { "{}" } else { r#"{"answer":"确认"}"# })
                    .to_string();
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",payload.len()).unwrap();
            }
        });
        assert!(client.test().ok, "{protocol:?}");
        let result = client
            .assistant_json("system", "synthetic question")
            .unwrap();
        assert_eq!(result, r#"{"answer":"确认"}"#);
        server.join().unwrap();
    }
}

#[test]
fn reject_truncated_or_unsafe_response() {
    for (protocol, field, value) in [
        (Protocol::Chat, "/choices/0/finish_reason", "length"),
        (Protocol::Responses, "/status", "incomplete"),
        (Protocol::Responses, "/output/1/content/0/type", "refusal"),
        (Protocol::Gemini, "/candidates/0/finishReason", "SAFETY"),
        (Protocol::Anthropic, "/stop_reason", "max_tokens"),
        (Protocol::Anthropic, "/content/1/type", "tool_use"),
    ] {
        let mut body = response(protocol, "{}");
        *body.pointer_mut(field).unwrap() = json!(value);
        assert!(protocol.read(&body).is_err());
        assert!(protocol.read(&response(protocol, " ")).is_err());
        assert!(protocol
            .read(&json!({"error":{"message":"failure"}}))
            .is_err());
    }
}

#[test]
fn validate_destinations() {
    for base in [
        "http://127.0.0.1:4000/v1",
        "http://localhost:443",
        "http://[::1]",
        "https://example.invalid/v1",
    ] {
        assert!(validate_base(base).is_ok());
    }
    for base in [
        "http://example.invalid",
        "http://localhost.invalid",
        "https://user@host",
        "https://host?q=1",
        "https://host#fragment",
        "https://a b",
        "ftp://localhost",
        "https:\\host",
    ] {
        assert!(validate_base(base).is_err());
    }
    assert!(Protocol::Gemini.endpoint("https://host", "../foo").is_err());
    assert_eq!(
        Protocol::Gemini
            .endpoint("https://host/v1beta", "models/example")
            .unwrap(),
        "https://host/v1beta/models/example:generateContent"
    );
}
