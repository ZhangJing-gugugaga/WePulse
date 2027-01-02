//! 仅在主窗口为带明确微信来源的 ChatLab 附件提供双向定位。每次展示重新核验原话。
use super::*;
use crate::ipc::cmd_library;
use crate::store::message_repo::HISTORY_SCOPE;
use rusqlite::{Connection, OptionalExtension};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(super) struct Origin {
    message: String,
    sender: String,
}

impl Origin {
    pub(super) fn new(message: String, sender: String) -> Option<Self> {
        if message.is_empty() || message == "0" || sender.is_empty() || sender == "unknown" {
            return None;
        }
        Some(Self { message, sender })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    entry_id: String,
    files: Vec<Media>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(in crate::ipc::cmd_export) struct Asset {
    pub path: String,
    pub mime: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub live: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub transcription: String,
    // 本机句柄仅供写包和增量比较，不能写进文档。
    #[serde(skip)]
    handle: String,
}

pub(in crate::ipc::cmd_export) type Bundle = BTreeMap<i64, Vec<Asset>>;

pub(in crate::ipc::cmd_export) fn bundle(
    conn: &Connection,
    account: &str,
    group: &str,
    options: &Options,
    mut message_type: impl FnMut(i64) -> AppResult<Option<i64>>,
) -> AppResult<Bundle> {
    let mut stmt = conn.prepare_cached(
        "SELECT record FROM library_archive WHERE account_id=?1 AND section='media' AND username=?2
         AND json_extract(record,'$.origin.message') IS NOT NULL ORDER BY stamp,entry_id",
    )?;
    let mut rows = stmt.query((account, group))?;
    let mut result = Bundle::new();
    let mut seen = HashSet::new();
    let mut size = 0;
    while let Some(row) = rows.next()? {
        let entry: Entry =
            serde_json::from_str(row.get_ref(0)?.as_str().map_err(|_| invalid_archive())?)?;
        let Some(id) = message(conn, account, &entry)? else {
            continue;
        };
        let Some(code) = message_type(id)? else {
            continue;
        };
        if !seen.insert(id) {
            result.remove(&id);
            continue;
        }
        let mut files = Vec::new();
        for (j, file) in entry.media.into_iter().enumerate() {
            // 实况照片与视频缩略图可以出现在同一条消息里，按实际文件逐件筛选。
            let kind = match file.mime.split_once('/').map(|(kind, _)| kind) {
                Some("image") if code == 47 => 5,
                Some("image") => 1,
                Some("audio") => 2,
                Some("video") => 3,
                _ if code == 49 && office::extension(&file.mime).is_some() => 6,
                _ if file.is_document() && code == 49 => 4,
                _ => continue,
            };
            if !options.media_types.contains(&kind) {
                continue;
            }
            size += file.size;
            if size > 512 * 1024 * 1024 {
                return Err(invalid("单个会话的媒体超过 512 MB，请缩小导出时段。"));
            }
            files.push(Asset {
                path: output::filename(seen.len() - 1, j, &file),
                live: file.live && options.media_types.contains(&3),
                mime: file.mime,
                transcription: if options.include_transcripts {
                    file.transcript
                } else {
                    String::new()
                },
                handle: file.handle,
            });
        }
        if !files.is_empty() {
            result.insert(id, files);
        }
    }
    Ok(result)
}

pub(in crate::ipc::cmd_export) fn handles(files: &Bundle) -> Vec<&str> {
    files
        .values()
        .flatten()
        .map(|m| m.handle.as_str())
        .collect()
}

pub(in crate::ipc::cmd_export) fn pack(
    state: &AppState,
    task: &Task,
    file: &mut std::fs::File,
    name: &str,
    files: &Bundle,
    document: impl FnOnce(&mut dyn Write) -> AppResult<()>,
) -> AppResult<()> {
    use zip::{write::SimpleFileOptions, ZipWriter};
    let failed = || invalid("写入媒体压缩包失败，请检查磁盘空间。");
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    zip.start_file(name, opts).map_err(|_| failed())?;
    document(&mut zip)?;
    for asset in files.values().flatten() {
        task.check(state)?;
        zip.start_file(&asset.path, opts).map_err(|_| failed())?;
        zip.write_all(&media_bytes(state, &task.account, &asset.handle)?)?;
    }
    zip.finish().map_err(|_| failed())?;
    Ok(())
}

fn matches_media(item: &Entry, code: i64, file_card: bool) -> bool {
    if item.media.iter().any(Media::is_document) {
        return file_card && item.media.iter().all(Media::is_document);
    }
    let kind = match code {
        3 | 47 => "image/",
        34 => "audio/",
        43 | 62 => "video/",
        _ => return false,
    };
    item.media.iter().any(|m| m.mime.starts_with(kind))
}

// 先按联合索引找同会话同秒的候选，再核验服务端编号和发送者。歧义时不自动关联。
pub(super) fn message(conn: &Connection, account: &str, item: &Entry) -> AppResult<Option<i64>> {
    let Some(origin) = item.origin.as_ref() else {
        return Ok(None);
    };
    let sql = format!(
        "SELECT id,type_code,type_code=49 AND (COALESCE(type_full >> 32,0)=6
            OR (COALESCE(type_full >> 32,0)=0 AND text LIKE '[文件]%')) FROM msg WHERE {HISTORY_SCOPE}
        AND group_id=?2 AND sent_at_utc=strftime('%Y-%m-%dT%H:%M:%SZ',?3,'unixepoch')
        AND source='builtin' AND withdraw_at IS NULL AND is_system=0
        AND server_id=?4 AND sender_id=?5 LIMIT 2"
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params![
        account,
        item.username,
        item.timestamp,
        origin.message,
        origin.sender
    ])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let id = row.get(0)?;
    if !matches_media(item, row.get(1)?, row.get(2)?) || rows.next()?.is_some() {
        return Ok(None);
    }
    Ok(Some(id))
}

pub(super) fn linked(conn: &Connection, account: &str, id: i64) -> AppResult<Option<Entry>> {
    let mut lookup = conn.prepare_cached(
        "SELECT a.record FROM msg
        JOIN library_archive a ON a.account_id=msg.account_id AND a.section='media'
            AND a.stamp=unixepoch(msg.sent_at_utc) AND a.username=msg.group_id
        WHERE msg.id=?2 AND msg.account_id=?1 AND msg.server_id IS NOT NULL
            AND json_extract(a.record,'$.origin.message')=msg.server_id
            AND json_extract(a.record,'$.origin.sender')=msg.sender_id
        GROUP BY msg.id HAVING count(*)=1",
    )?;
    let raw: Option<String> = lookup.query_row((account, id), |r| r.get(0)).optional()?;
    let Some(raw) = raw else { return Ok(None) };
    let item: Entry = serde_json::from_str(&raw)?;
    Ok((message(conn, account, &item)? == Some(id)).then_some(item))
}

// 档案搜索列也包含作者、会话名等。只让真实音频转写命中，且双向定位必须唯一。
pub(in crate::ipc) fn transcript_hits(
    conn: &Connection,
    account: &str,
    group: Option<&str>,
    keyword: &str,
) -> AppResult<Vec<i64>> {
    let needle = keyword.to_lowercase();
    let mut stmt = conn.prepare_cached(
        "SELECT record FROM library_archive WHERE account_id=?1 AND section='media'
         AND (?2 IS NULL OR username=?2) AND instr(search,?3)>0
         AND json_extract(record,'$.origin.message') IS NOT NULL",
    )?;
    let mut rows = stmt.query(params![account, group, needle])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        let entry: Entry = serde_json::from_str(row.get_ref(0)?.as_str().map_err(|_| invalid_archive())?)?;
        if !entry.media.iter().any(|file| {
            file.mime.starts_with("audio/") && file.transcript.to_lowercase().contains(&needle)
        }) {
            continue;
        }
        if let Some(id) = message(conn, account, &entry)? {
            if linked(conn, account, id)?.is_some_and(|item| item.id == entry.id) {
                ids.push(id);
            }
        }
    }
    Ok(ids)
}

// 聊天里的预览、转写与另存都要核验同一条仍可见的原话，档案入口独立按账号和类别查找。
pub(super) fn resolve_entry(
    conn: &Connection,
    account: &str,
    section: Section,
    handle: &str,
    message_id: Option<i64>,
) -> AppResult<Entry> {
    if let Some(id) = message_id {
        if section != Section::Media {
            return Err(invalid_archive());
        }
        return linked(conn, account, id)?
            .filter(|entry| entry.media.iter().any(|file| file.handle == handle))
            .ok_or_else(|| invalid("原话或附件已不可用。"));
    }
    let raw: Option<String> = conn.query_row(
        "SELECT a.record FROM library_media m JOIN library_archive a USING(account_id,section,entry_id)
         WHERE m.account_id=?1 AND m.section=?2 AND m.handle=?3",
        params![account, section.key(), handle], |row| row.get(0),
    ).optional()?;
    Ok(serde_json::from_str(
        &raw.ok_or_else(|| invalid("附件已变更，请重新打开"))?,
    )?)
}

pub(in crate::ipc) fn attach(
    conn: &Connection,
    account: &str,
    rows: &mut [cmd_library::Entry],
) -> AppResult<()> {
    for row in rows {
        if !row.item.withdrawn {
            let sender = if row.mine { Some(account) } else { row.sender_id.as_deref() };
            if let Some(user) = sender {
                row.avatar = avatar::handle(conn, account, &row.item.group_id, user)?;
            }
        }
        if row.item.withdrawn
            || !(matches!(row.type_code, 3 | 34 | 43 | 47 | 62)
                || (row.type_code == 49
                    && (row.subtype == Some(6) || row.item.text.starts_with("[文件]"))))
        {
            continue;
        }
        if let Some(item) = linked(conn, account, row.item.id)? {
            row.attachment = Some(Attachment {
                entry_id: item.id,
                files: item.media,
            });
        }
    }
    Ok(())
}

pub(in crate::ipc) fn api_image_id(
    conn: &Connection,
    handle: &str,
    file: &mut Value,
) -> AppResult<()> {
    if file["type"]
        .as_str()
        .is_some_and(|s| s.starts_with("image/"))
    {
        let md5: Option<String> = conn
            .prepare_cached("SELECT md5 FROM library_image WHERE handle=?1")?
            .query_row([handle], |r| r.get(0))
            .optional()?;
        if let Some(md5) = md5 {
            file["md5"] = json!(md5);
        }
    }
    Ok(())
}

// 重复图片可能同时来自已撤回的消息和可见记录。逐条核对，返回绑定具体附件的地址。
pub(in crate::ipc) fn image_by_md5(
    conn: &Connection,
    account: &str,
    md5: &str,
    chat: bool,
    archives: bool,
) -> AppResult<Option<(String, String)>> {
    let mut stmt = conn.prepare_cached(
        "SELECT i.handle,m.section,a.record FROM library_image i
         JOIN library_media m USING(handle) JOIN library_archive a USING(account_id,section,entry_id)
         WHERE i.md5=?1 AND m.account_id=?2
           AND ((?3 AND m.section='media') OR (?4 AND m.section IN ('moments','favorites')))",
    )?;
    let mut rows = stmt.query(params![md5, account, chat, archives])?;
    while let Some(row) = rows.next()? {
        let handle: String = row.get(0)?;
        let section: String = row.get(1)?;
        let entry: Entry = serde_json::from_str(&row.get::<_, String>(2)?)?;
        let Some(file) = entry
            .media
            .iter()
            .find(|f| f.handle == handle && f.mime.starts_with("image/"))
        else {
            continue;
        };
        let id = if section == "media" {
            let Some(id) = message(conn, account, &entry)? else {
                continue;
            };
            if !linked(conn, account, id)?.is_some_and(|e| e.id == entry.id) {
                continue;
            }
            format!("chat-{handle}")
        } else {
            handle
        };
        return Ok(Some((id, file.mime.clone())));
    }
    Ok(None)
}

pub(in crate::ipc) fn api_files(
    conn: &Connection,
    account: &str,
    id: i64,
    origin: &str,
) -> AppResult<Vec<Value>> {
    let Some(entry) = linked(conn, account, id)? else {
        return Ok(Vec::new());
    };
    entry
        .media
        .iter()
        .filter(|f| !f.is_document())
        .enumerate()
        .map(|(index, file)| {
            let mut data = json!({
                "idx":index,"type":file.mime,"size":file.size,
                "url":format!("{origin}/api/v1/media/chat-{}",file.handle)
            });
            api_image_id(conn, &file.handle, &mut data)?;
            if file.live {data["live"] = json!(true);}
            Ok(data)
        })
        .collect()
}

// 下载时再次检查原话、账号、会话和归档关联，旧链接不得穿透撤回或范围变化。
pub(in crate::ipc) fn api_bytes(
    conn: &Connection,
    account: &str,
    handle: &str,
) -> AppResult<(String, Vec<u8>)> {
    let raw:String=conn.query_row("SELECT a.record FROM library_media m JOIN library_archive a
        USING(account_id,section,entry_id) WHERE m.account_id=?1 AND m.section='media' AND m.handle=?2",
        (account,handle),|r|r.get(0))?;
    let entry: Entry = serde_json::from_str(&raw)?;
    let id = message(conn, account, &entry)?.ok_or_else(invalid_archive)?;
    let visible = linked(conn, account, id)?.ok_or_else(invalid_archive)?;
    let file = visible
        .media
        .iter()
        .find(|f| f.handle == handle && !f.is_document())
        .ok_or_else(invalid_archive)?;
    let bytes = conn.query_row(
        "SELECT content FROM library_media WHERE account_id=?1 AND section='media' AND handle=?2",
        (account, handle),
        |r| r.get(0),
    )?;
    Ok((file.mime.clone(), bytes))
}
