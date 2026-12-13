//! 用户自己选择的文件。与已登录微信和实时读取进度严格分开。
use crate::error::{AppError, AppResult, ErrCode};
use chrono::{DateTime, Datelike, Local, NaiveDateTime};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io::{Cursor, Read}, path::Path};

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
}

#[derive(Default, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Batch {
    pub group: String,
    pub messages: Vec<Message>,
    pub skipped: usize,
    pub plain: Option<String>,
    #[serde(skip)]
    pub scope: Option<String>,
    #[serde(skip)]
    pub hash: String,
}

fn malformed() -> AppError { invalid("无法识别记录。请选择单个群的 ChatLab、群迹 JSON 或微信分享的聊天记录。") }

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
        batch.messages.push(Message {sender:m[1].into(),sent:date.format("%Y-%m-%d %H:%M").to_string(),text:body.into(),id:String::new()});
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
    let legacy = !lines && root.get("metadata").is_some() && root.get("meta").is_none();
    let (account, group) = if legacy {
        let meta=&root["metadata"];
        batch.group=value(meta,"groupName")?;
        (value(meta,"accountId").ok(),value(meta,"groupId").ok())
    } else {
        let meta=&root["meta"];
        if meta["type"]!="group" || !matches!(meta["platform"].as_str(),Some("wechat"|"weixin"|"wx"|"微信")) ||
            !root["chatlab"].is_object() { return Err(malformed()); }
        batch.group=value(meta,"name")?;
        (value(meta,"ownerId").ok(),value(meta,"groupId").ok())
    };
    if let (Some(a),Some(g)) = (account,group) {
        batch.scope=Some(digest(&serde_json::to_vec(&(legacy,a,g)).map_err(|_| malformed())?));
    }
    let mut add = |m:Value| -> AppResult<()> {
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
        let sender=sender.unwrap_or_else(||who.clone());
        let fingerprint=if id.is_empty() { serde_json::json!([who,at.timestamp_millis(),text]) }
            else { serde_json::json!([id]) };
        let key=digest(fingerprint.to_string().as_bytes());
        if !id.is_empty() && !seen.insert(key.clone()) {batch.skipped+=1;return Ok(());}
        batch.messages.push(Message {id:key,sender,text:text.into(),sent:at.format("%Y-%m-%d %H:%M").to_string()});
        if batch.messages.len()>20000 {return Err(invalid("请按时段导出，每份最多 2 万条文字消息。"));}
        Ok(())
    };
    if lines {
        for line in input {
            let item=parse(line)?;
            match item["_type"].as_str() {
                Some("member")=>continue,
                Some("message")=>add(item)?,
                _=>return Err(malformed()),
            }
        }
    } else {
        for item in root["messages"].as_array_mut().ok_or_else(malformed)?.drain(..) {add(item)?;}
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
    batch.messages.sort_by(|a,b|a.sent.cmp(&b.sent));
    for (i,m) in batch.messages.iter_mut().enumerate() {
        m.id=match &batch.scope {
            Some(scope)=>digest(format!("{scope}:{}",m.id).as_bytes()),
            None=>digest(format!("{hash}:{i}").as_bytes()),
        };
    }
    batch.hash=hash;
    Ok(Some(batch))
}
