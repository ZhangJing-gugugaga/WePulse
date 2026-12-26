//! 用户自己选择的文件。与已登录微信和实时读取进度严格分开。
use crate::error::{AppError, AppResult, ErrCode};
use chrono::{DateTime, Datelike, Local, NaiveDateTime};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, HashSet}, fs, io::{Cursor, Read}, path::Path};

const LIMIT: u64 = 16 * 1024 * 1024;
pub fn invalid(message: &str) -> AppError {
    let mut e = AppError::new(ErrCode::InvalidArg);
    e.user_message = message.into();
    e
}

pub fn digest(data: &[u8]) -> String { format!("{:x}", Sha256::digest(data)) }

#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Message {
    pub sender: String,
    pub sent: String,
    pub text: String,
    pub id: String,
    #[serde(skip)]
    pub sender_key: String,
    #[serde(skip)]
    pub sent_ms: i64,
}

#[derive(Default, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Batch {
    pub group: String,
    pub private_chat: bool,
    pub messages: Vec<Message>,
    pub skipped: usize,
    pub plain: Option<String>,
    #[serde(skip)]
    pub scope: Option<String>,
    #[serde(skip)]
    pub hash: String,
}

fn malformed() -> AppError { invalid("无法识别记录。请从 Alpha 等工具导出单个微信会话的 ChatLab JSON 或 JSONL，也可选择群迹 JSON 或微信分享记录。") }

fn value(v: &Value, k: &str) -> AppResult<String> {
    v[k].as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 512)
        .map(str::to_owned).ok_or_else(malformed)
}

fn transcript(raw: &str, zipped: bool) -> AppResult<Batch> {
    let text = raw.replace("\r\n", "\n");
    let mut batch = Batch::default();
    // 对照 Speedboat 0aa5ae1a 的微信消息头格式，日期由 chrono 校验。
    let header = regex::Regex::new(r"(?m)^·([^\n]+)\n([0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日 [0-9]{2}:[0-9]{2})\n").unwrap();
    let hits: Vec<_> = header.captures_iter(&text).take(20001).collect();
    if hits.is_empty() && !zipped && !text.trim().is_empty() {
        if text.chars().count()>16000 { return Err(invalid("普通文本请按天拆分，每份最多 16000 字。")); }
        batch.plain = Some(text);
        return Ok(batch);
    }
    if hits.is_empty() || hits.len()>20000 || !text[..hits[0].get(0).unwrap().start()].trim().is_empty() {
        return Err(malformed());
    }
    for (i, m) in hits.iter().enumerate() {
        let end = hits.get(i+1).map(|h| h.get(0).unwrap().start()).unwrap_or(text.len());
        let body = text[m.get(0).unwrap().end()..end].trim();
        let date = NaiveDateTime::parse_from_str(&m[2], "%Y年%m月%d日 %H:%M").map_err(|_| malformed())?;
        if !(2000..=2100).contains(&date.year()) { return Err(malformed()); }
        if body.is_empty() || ["images/","videos/","files/","voices/","emojis/"].iter().any(|p| body.starts_with(p))
            || matches!(body, "[图片]"|"[语音]"|"[表情]"|"[视频]") { batch.skipped+=1; continue; }
        batch.messages.push(Message {sender:m[1].into(),sent:date.format("%Y-%m-%d %H:%M").to_string(),text:body.into(),id:String::new(), sender_key:String::new(), sent_ms:0});
    }
    Ok(batch)
}

fn json_batch(raw: &str, lines: bool) -> AppResult<Batch> {
    let parse = |s:&str| serde_json::from_str::<Value>(s).map_err(|_| malformed());
    let mut batch = Batch::default();
    let mut seen = HashSet::new();
    let mut input = raw.lines().filter(|s|!s.trim().is_empty());
    let mut root = parse(if lines { input.next().ok_or_else(malformed)? } else { raw })?;
    if lines && root["_type"] != "header" { return Err(malformed()); }
    // Chatlog returns a JSON array of Message objects, while TraceMemo's
    // local API wraps the same idea in {"messages": [...]}. These are wire
    // format adapters only; no upstream reader or sending capability is
    // embedded in WePulse.
    if !lines && (root.is_array() || (root["messages"].is_array()
        && root.get("metadata").is_none() && root.get("meta").is_none())) {
        return external_json_batch(&root);
    }
    let legacy = !lines && root.get("metadata").is_some() && root.get("meta").is_none();
    let (account, group) = if legacy {
        let meta=&root["metadata"];
        batch.group=value(meta,"groupName")?;
        (value(meta,"accountId").ok(),value(meta,"groupId").ok())
    } else {
        let meta=&root["meta"];
        batch.private_chat = meta["type"] == "private";
        if !(batch.private_chat || meta["type"]=="group") || !matches!(meta["platform"].as_str(),Some("wechat"|"weixin"|"wx"|"微信")) ||
            !root["chatlab"].is_object() { return Err(malformed()); }
        batch.group=value(meta,"name")?;
        // 私聊只能手动预览，不能生成后台文件跟踪凭据。
        if batch.private_chat { (None,None) } else { (value(meta,"ownerId").ok(),value(meta,"groupId").ok()) }
    };
    if let (Some(a),Some(g)) = (account,group) {
        batch.scope=Some(digest(&serde_json::to_vec(&(legacy,a,g)).map_err(|_| malformed())?));
    }
    let mut members = HashMap::new();
    let mut add = |m:Value, members:&HashMap<String,String>| -> AppResult<()> {
        let (id, who, at, body, sender) = if legacy {
            if m["isSystem"]==true || m["isPat"]==true || m.get("typeCode").is_some_and(|t| t!=1 && !t.is_null()) {
                batch.skipped+=1; return Ok(());
            }
            (value(&m,"localKey")?,value(&m,"senderId").unwrap_or_default(),
                DateTime::parse_from_rfc3339(&value(&m,"sentAt")?).map_err(|_|malformed())?.with_timezone(&Local),
                &m["text"],value(&m,"senderName").ok())
        } else {
            if m["type"].as_i64().ok_or_else(malformed)?!=0 {batch.skipped+=1;return Ok(());}
            (value(&m,"platformMessageId").unwrap_or_default(),value(&m,"sender")?,
                DateTime::from_timestamp(m["timestamp"].as_i64().ok_or_else(malformed)?,0)
                    .ok_or_else(malformed)?.with_timezone(&Local),
                &m["content"],value(&m,"groupNickname").or_else(|_|value(&m,"accountName")).ok())
        };
        if !(2000..=2100).contains(&at.year()) {return Err(malformed());}
        let text=body.as_str().ok_or_else(malformed)?.trim();
        if text.is_empty() {batch.skipped+=1;return Ok(());}
        let sender_key=who.clone();
        let sender=sender.or_else(||members.get(&who).cloned().filter(|s| !s.is_empty())).unwrap_or_else(||who.clone());
        let fingerprint=if id.is_empty() { serde_json::json!([who,at.timestamp_millis(),text]) }
            else { serde_json::json!([id]) };
        let key=digest(fingerprint.to_string().as_bytes());
        if !id.is_empty() && !seen.insert(key.clone()) {batch.skipped+=1;return Ok(());}
        batch.messages.push(Message {id:key,sender,sender_key,sent_ms:at.timestamp_millis(),text:text.into(),sent:at.format("%Y-%m-%d %H:%M").to_string()});
        if batch.messages.len()>20000 {return Err(invalid("请按时段导出，每份最多 2 万条文字消息。"));}
        Ok(())
    };
    if lines {
        for line in input {
            let item=parse(line)?;
            match item["_type"].as_str() {
                Some("member") => {
                    members.insert(value(&item,"platformId")?,value(&item,"accountName").unwrap_or_default());
                }
                Some("message") => add(item,&members)?,
                _=>return Err(malformed()),
            }
        }
    } else {
        if !legacy {
            for item in root["members"].as_array().into_iter().flatten() {
                members.insert(value(item,"platformId")?,value(item,"accountName").unwrap_or_default());
            }
        }
        for item in root["messages"].as_array_mut().ok_or_else(malformed)?.drain(..) {add(item,&members)?;}
    }
    if batch.private_chat && (members.len()!=2 || batch.messages.iter().any(|m| !members.contains_key(&m.sender_key))) {
        return Err(invalid("私聊记录需包含双方成员信息，请按单个会话重新导出 ChatLab 文件。"));
    }
    Ok(batch)
}

/// Convert a single-group Chatlog or TraceMemo JSON response into the common
/// import shape. Only text messages from one group are accepted.
fn external_json_batch(root: &Value) -> AppResult<Batch> {
    let rows = root.as_array().or_else(|| root["messages"].as_array()).ok_or_else(malformed)?;
    let mut batch = Batch::default();
    let mut group: Option<(String, String)> = None;
    let account = root["accountId"].as_str().or_else(|| root["account_id"].as_str())
        .map(str::trim).filter(|value| !value.is_empty());
    let mut seen = HashSet::new();

    for item in rows {
        let trace_memo = item.get("messageRef").is_some()
            || item.get("conversationId").is_some()
            || item.get("messageType").is_some();
        let is_group = if trace_memo {
            matches!(item["conversationType"].as_str(), Some("group"|"chatroom")) ||
                (item.get("conversationType").is_none() && item["conversationId"].as_str().is_some_and(|v|v.ends_with("@chatroom")))
        } else {
            item["isChatRoom"] == true || (item.get("isChatRoom").is_none() && item["talker"].as_str().is_some_and(|v|v.ends_with("@chatroom")))
        };
        if !is_group { return Err(malformed()); }
        if let Some(owner) = item.get("accountId").or_else(|| item.get("account_id")) {
            if owner.as_str().map(str::trim) != account || account.is_none() { return Err(malformed()); }
        }

        let group_id = if trace_memo { item["conversationId"].as_str() } else { item["talker"].as_str() }
            .map(str::trim).filter(|value| !value.is_empty()).ok_or_else(malformed)?;
        let group_name = if trace_memo {
            item["conversationName"].as_str().or_else(|| item["conversationNickname"].as_str())
        } else { item["talkerName"].as_str() }.unwrap_or(group_id).trim();
        if group_name.is_empty() { return Err(malformed()); }
        if let Some((existing_id, _)) = &group {
            if existing_id != group_id { return Err(invalid("请一次只导入一个群的 Chatlog 或 TraceMemo JSON。")); }
        } else { group = Some((group_id.to_owned(), group_name.to_owned())); }

        let type_is_text = if trace_memo {
            item["messageType"].as_str().is_none_or(|kind| kind == "text")
        } else { item["type"].as_i64().is_none_or(|kind| kind == 1) };
        let text = item["text"].as_str().or_else(|| item["content"].as_str())
            .map(str::trim).filter(|value| !value.is_empty());
        if !type_is_text || text.is_none() { batch.skipped += 1; continue; }

        let sent = if let Some(timestamp) = item["timestamp"].as_i64() {
            let millis = if timestamp.abs() < 100_000_000_000 { timestamp.saturating_mul(1000) } else { timestamp };
            DateTime::<chrono::Utc>::from_timestamp_millis(millis)
                .map(|value| value.with_timezone(&Local)).ok_or_else(malformed)?
        } else {
            let value = item["time"].as_str().ok_or_else(malformed)?;
            DateTime::parse_from_rfc3339(value).map_err(|_| malformed())?.with_timezone(&Local)
        };
        if !(2000..=2100).contains(&sent.year()) { return Err(malformed()); }

        let sender_id = item["senderId"].as_str().or_else(|| item["sender"].as_str()).unwrap_or("").trim();
        let sender_name = if trace_memo {
            item["sender"].as_str().or_else(|| item["senderName"].as_str())
        } else { item["senderName"].as_str().or_else(|| item["sender"].as_str()) }
            .map(str::trim).filter(|value| !value.is_empty()).unwrap_or(sender_id);
        let stable_id = if trace_memo {
            item["messageRef"].as_str().or_else(|| item["messageId"].as_str()).unwrap_or("").to_owned()
        } else { item["seq"].as_i64().map(|value| value.to_string()).unwrap_or_default() };
        let fingerprint = if stable_id.is_empty() {
            serde_json::json!([sender_id, sent.timestamp_millis(), text.unwrap_or("")])
        } else { serde_json::json!([stable_id]) };
        let key = digest(fingerprint.to_string().as_bytes());
        if !seen.insert(key.clone()) { batch.skipped += 1; continue; }
        batch.messages.push(Message { sender_key: sender_id.to_owned(), sent_ms: sent.timestamp_millis(), sender: sender_name.to_owned(), sent: sent.format("%Y-%m-%d %H:%M").to_string(), text: text.unwrap_or_default().to_owned(), id: key });
        if batch.messages.len() > 20_000 { return Err(invalid("请按时段导出，每份最多 2 万条文字消息。")); }
    }

    let Some((group_id, group_name)) = group else { return Err(malformed()); };
    if batch.messages.is_empty() { return Err(invalid("没有可导入的群文字消息。")); }
    batch.group = group_name;
    if let Some(account) = account {
        batch.scope = Some(digest(&serde_json::to_vec(&(account, group_id)).map_err(|_| malformed())?));
    }
    Ok(batch)
}

fn unpack(data:&[u8])->AppResult<Vec<u8>> {
    let mut zip=zip::ZipArchive::new(Cursor::new(data)).map_err(|_|malformed())?;
    if zip.len()>10000 {return Err(malformed());}
    let mut found=None;
    for i in 0..zip.len() {
        let entry=zip.by_index_raw(i).map_err(|_|malformed())?;
        if entry.name().rsplit(['/', '\\']).next()==Some("聊天记录.txt") {
            if entry.enclosed_name().is_none() || entry.size()>LIMIT || found.replace(i).is_some() {
                return Err(invalid("请只选择包含一份聊天记录.txt 的微信分享包。"));
            }
        }
    }
    let mut out=Vec::new();
    zip.by_index(found.ok_or_else(malformed)?).map_err(|_|malformed())?.take(LIMIT+1)
        .read_to_end(&mut out).map_err(|_|malformed())?;
    if out.len() as u64>LIMIT {return Err(malformed());}
    Ok(out)
}

pub fn read(path:&Path) -> AppResult<Batch> {
    changed(path,None)?.ok_or_else(malformed)
}

pub fn changed(path:&Path,previous:Option<&str>) -> AppResult<Option<Batch>> {
    let unavailable=||invalid("文件不可用，请检查本机文件是否已移动、被占用或还在写入。");
    if !super::wechat::probe::local_path(path) {return Err(unavailable());}
    #[cfg(windows)]
    for parent in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        use std::os::windows::fs::MetadataExt;
        if fs::symlink_metadata(parent).map_err(|_|unavailable())?.file_attributes() & 0x400 != 0 {return Err(unavailable());}
    }
    let ext=path.extension().and_then(|x|x.to_str()).unwrap_or("").to_ascii_lowercase();
    let limit=match ext.as_str() {"zip"=>128*1024*1024, "txt"|"json"|"jsonl"=>LIMIT, _=>return Err(malformed())};
    let mut file=fs::File::open(path).map_err(|_|unavailable())?;
    let info=file.metadata().map_err(|_|unavailable())?;
    if !info.is_file() || info.len()>limit {return Err(invalid("请选择 16 MB 以内的文本或 128 MB 以内的分享包。"));}
    let mut data=Vec::new();
    (&mut file).take(limit+1).read_to_end(&mut data).map_err(|_|unavailable())?;
    if info.len()!=data.len() as u64 || info.modified().ok()!=file.metadata().map_err(|_|unavailable())?.modified().ok() {
        return Err(unavailable());
    }
    if ext=="zip" {data=unpack(&data)?;}
    let hash=digest(&data);
    if Some(hash.as_str())==previous {return Ok(None);}
    let text=std::str::from_utf8(&data).map_err(|_| invalid("文件编码无法识别，请选择 UTF-8 文本。"))?.trim_start_matches('\u{feff}');
    let mut batch=match ext.as_str(){
        "zip"|"txt"=>transcript(text,ext=="zip")?,
        _=>json_batch(text,ext=="jsonl")?,
    };
    batch.messages.sort_by(|a,b|a.sent_ms.cmp(&b.sent_ms).then_with(||a.sent.cmp(&b.sent)));
    for (i,m) in batch.messages.iter_mut().enumerate() {
        m.id=match &batch.scope {
            Some(scope)=>digest(format!("{scope}:{}",m.id).as_bytes()),
            None=>digest(format!("{hash}:{i}").as_bytes()),
        };
    }
    batch.hash=hash;
    Ok(Some(batch))
}

#[cfg(test)]
mod tests {
    use super::json_batch;

    #[test]
    fn chatlog_json_is_normalized_to_one_group_and_text_only() {
        let raw = r#"[
          {"seq":1700000001000,"time":"2026-12-12T10:00:00+08:00","talker":"room@chatroom","talkerName":"项目群","isChatRoom":true,"sender":"wxid_a","senderName":"张三","type":1,"content":"明天上午十点前把周报发群里"},
          {"seq":1700000002000,"time":"2026-12-12T10:01:00+08:00","talker":"room@chatroom","talkerName":"项目群","isChatRoom":true,"sender":"wxid_a","senderName":"张三","type":3,"content":"图片"}
        ]"#;
        let batch = json_batch(raw, false).expect("chatlog JSON");
        assert_eq!(batch.group, "项目群");
        assert_eq!(batch.messages.len(), 1);
        assert_eq!(batch.skipped, 1);
        assert_eq!(batch.messages[0].sender, "张三");
        assert!(batch.scope.is_none());
    }

    #[test]
    fn tracememo_json_uses_message_ref_for_deduplication() {
        let raw = r#"{
          "accountId":"test-account",
          "messages": [
            {"messageRef":"m-1","conversationId":"room@chatroom","conversationName":"项目群","conversationType":"group","timestamp":1797033600000,"senderId":"wxid_a","sender":"张三","messageType":"text","text":"请在今天 18:00 前提交周报"},
            {"messageRef":"m-1","conversationId":"room@chatroom","conversationName":"项目群","conversationType":"group","timestamp":1797033600000,"senderId":"wxid_a","sender":"张三","messageType":"text","text":"请在今天 18:00 前提交周报"},
            {"messageRef":"m-2","conversationId":"room@chatroom","conversationName":"项目群","conversationType":"group","timestamp":1797033660000,"senderId":"wxid_a","sender":"张三","messageType":"image","text":"图片"}
          ]
        }"#;
        let batch = json_batch(raw, false).expect("TraceMemo JSON");
        assert_eq!(batch.messages.len(), 1);
        assert_eq!(batch.skipped, 2);
        assert!(batch.scope.is_some());
    }

    #[test]
    fn external_json_rejects_multiple_groups() {
        let raw = r#"[
          {"seq":1,"time":"2026-12-12T10:00:00+08:00","talker":"a@chatroom","talkerName":"甲群","isChatRoom":true,"sender":"a","type":1,"content":"事项一"},
          {"seq":2,"time":"2026-12-12T10:01:00+08:00","talker":"b@chatroom","talkerName":"乙群","isChatRoom":true,"sender":"b","type":1,"content":"事项二"}
        ]"#;
        assert!(json_batch(raw, false).is_err());
    }
}
