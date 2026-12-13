//! 内置合成回放（`fixtures/playback/*.json`）：用于演示与自动化验证，界面标「回放」。
//!
//! 夹具字段与 `RawMessage` 对齐；**不含任何真实聊天内容**，全部为合成文本。

use serde::Deserialize;

use crate::datasource::{playback_status, MessageSource};
use crate::domain::model::{GroupBatch, RawMessage, ReadRequest, SourceBatch, SourceKind, SourceStatus};
use crate::error::{AppError, AppResult, ErrCode};

/// 夹具文件（编译期编入，安装后无需外部文件）。
const FIXTURES: [(&str, &str); 5] = [
    ("quote", r#"{
      "scenario":"跨夜报价、改期",
      "groupId":"demo-quote","groupName":"报价项目（回放）",
      "messages":[
        {"localKey":"quote-1","serverId":"4101","sentAt":"2026-12-11T20:30:00+08:00","senderName":"小陈","text":"@小寇，明天上午十点前发新版报价"},
        {"localKey":"quote-2","serverId":"4102","sentAt":"2026-12-12T08:30:00+08:00","senderName":"小陈","text":"报价改中午再交"}
      ]}"#),
    ("archive", r#"{
      "scenario":"首读旧事项",
      "groupId":"demo-archive","groupName":"旧事项（回放）",
      "messages":[
        {"localKey":"past-1","serverId":"4201","sentAt":"2026-12-11T19:30:00+08:00","senderName":"小陈","text":"@小寇，整理交接清单"}
      ]}"#),
    ("s01", include_str!("../../fixtures/playback/s01.json")),
    ("s03", include_str!("../../fixtures/playback/s03.json")),
    ("s11", include_str!("../../fixtures/playback/s11.json")),
];

/// 单个夹具的结构。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fixture {
    #[allow(dead_code)]
    scenario: String,
    group_id: String,
    group_name: String,
    messages: Vec<FixtureMessage>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureMessage {
    local_key: String,
    #[serde(default)]
    server_id: Option<String>,
    sent_at: String,
    sender_name: String,
    text: String,
    #[serde(default)]
    is_system: bool,
    #[serde(default)]
    is_pat: bool,
    #[serde(default = "default_type_code")]
    type_code: i64,
    #[serde(default)]
    withdraw_at: Option<String>,
}

fn default_type_code() -> i64 {
    1
}

/// 回放数据源。
#[derive(Debug, Default, Clone)]
pub struct PlaybackSource;

impl PlaybackSource {
    pub fn new() -> Self {
        Self
    }

    /// 全部夹具（校验用）。
    pub fn load_all() -> AppResult<Vec<Fixture>> {
        let mut out = Vec::new();
        for (_, raw) in FIXTURES {
            let fixture: Fixture = serde_json::from_str(raw)?;
            out.push(fixture);
        }
        Ok(out)
    }

    /// 转成 `RawMessage`（`sentAtUtc` 由本地偏移换算）。
    fn to_raw(fixture: &Fixture, message: &FixtureMessage) -> RawMessage {
        let mut raw = RawMessage {
            server_id: message.server_id.clone(),
            group_id: fixture.group_id.clone(),
            group_name: fixture.group_name.clone(),
            sent_at: message.sent_at.clone(),
            sent_at_utc: String::new(),
            // 固定夹具明确指定合成本人的发言，避免根据昵称猜测身份。
            sender_id: (message.server_id.as_deref() == Some("1003")).then(|| "playback".into()),
            sender_name: Some(message.sender_name.clone()),
            type_code: message.type_code,
            type_full: None,
            is_system: message.is_system,
            is_pat: message.is_pat,
            text: message.text.clone(),
            text_decoded: true,
            quote_key: None,
            withdraw_at: message.withdraw_at.clone(),
            dedupe_key: String::new(),
            source: SourceKind::Playback,
            local_key: Some(message.local_key.clone()),
        };
        raw.normalize_times();
        raw.dedupe_key = RawMessage::build_dedupe_key(
            raw.server_id.as_deref(),
            SourceKind::Playback,
            &raw.group_id,
            raw.local_key.as_deref(),
        );
        raw
    }
}

impl MessageSource for PlaybackSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Playback
    }

    fn detect(&self) -> SourceStatus {
        playback_status()
    }

    fn read(&self, request: &ReadRequest) -> AppResult<SourceBatch> {
        let bound = |stamp: &str| crate::util::parse_iso_utc(stamp)
            .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("回放时间无效"));
        let from = request.from_utc.as_deref().map(bound).transpose()?;
        let to = request.to_utc.as_deref().map(bound).transpose()?;
        if matches!((from, to), (Some(a), Some(b)) if a > b) {
            return Err(AppError::new(ErrCode::InvalidArg).detail("回放时间顺序有误"));
        }
        let fixtures = Self::load_all()?;
        let mut batch = SourceBatch::default();
        for fixture in fixtures {
            if !request.group_ids.is_empty() && !request.group_ids.contains(&fixture.group_id) {
                continue;
            }
            let from = request.from_for(&fixture.group_id).map(bound).transpose()?;
            if matches!((from, to), (Some(a), Some(b)) if a > b) {
                return Err(AppError::new(ErrCode::InvalidArg));
            }
            let messages: Vec<RawMessage> = fixture
                .messages
                .iter()
                .map(|message| Self::to_raw(&fixture, message))
                .filter(|m| crate::util::parse_iso_utc(&m.sent_at_utc).is_some_and(|t|
                    from.map_or(true, |a| t >= a) && to.map_or(true, |b| t <= b)))
                .collect();
            let read_to = messages
                .iter()
                .map(|message| message.sent_at_utc.clone())
                .max();
            batch.per_group.push(GroupBatch {
                group_id: fixture.group_id.clone(),
                group_name: fixture.group_name.clone(),
                read_to,
                inserted: 0,
                skipped: 0,
                error: None,
            });
            batch.messages.extend(messages);
        }
        Ok(batch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::SourceKind;

    #[test]
    fn 回放夹具可解析且去重键稳定() {
        let fixtures = PlaybackSource::load_all().expect("夹具应可解析");
        assert!(fixtures.len() >= 3);
        let source = PlaybackSource::new();
        let batch = source.read(&ReadRequest::new(Vec::new())).expect("读取");
        assert!(!batch.messages.is_empty());
        for message in &batch.messages {
            assert_eq!(message.source, SourceKind::Playback);
            assert!(message.dedupe_key.starts_with("s:") || message.dedupe_key.starts_with("l:playback:"));
            assert!(!message.sent_at_utc.is_empty(), "sentAtUtc 必须换算出来");
        }
        // 同一夹具两次读取，键集合一致（可重复）
        let again = source.read(&ReadRequest::new(Vec::new())).expect("再读");
        let mut left: Vec<String> = batch.messages.iter().map(|m| m.dedupe_key.clone()).collect();
        let mut right: Vec<String> = again.messages.iter().map(|m| m.dedupe_key.clone()).collect();
        left.sort();
        right.sort();
        assert_eq!(left, right);
    }
}
