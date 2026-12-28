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

fn matches_media(item: &Entry, code: i64) -> bool {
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
        "SELECT id,type_code FROM msg WHERE {HISTORY_SCOPE}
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
    if !matches_media(item, row.get(1)?) || rows.next()?.is_some() {
        return Ok(None);
    }
    Ok(Some(id))
}

pub(in crate::ipc) fn attach(
    conn: &Connection,
    account: &str,
    rows: &mut [cmd_library::Entry],
) -> AppResult<()> {
    let mut lookup = conn.prepare_cached(
        "SELECT a.record FROM msg
        JOIN library_archive a ON a.account_id=msg.account_id AND a.section='media'
            AND a.stamp=unixepoch(msg.sent_at_utc) AND a.username=msg.group_id
        WHERE msg.id=?2 AND msg.account_id=?1 AND msg.server_id IS NOT NULL
            AND json_extract(a.record,'$.origin.message')=msg.server_id
            AND json_extract(a.record,'$.origin.sender')=msg.sender_id
        GROUP BY msg.id HAVING count(*)=1",
    )?;
    for row in rows {
        if row.item.withdrawn || !matches!(row.type_code, 3 | 34 | 43 | 47 | 62) {
            continue;
        }
        let raw: Option<String> = lookup
            .query_row((account, row.item.id), |r| r.get(0))
            .optional()?;
        let Some(raw) = raw else { continue };
        let item: Entry = serde_json::from_str(&raw)?;
        if message(conn, account, &item)? == Some(row.item.id) {
            row.attachment = Some(Attachment {
                entry_id: item.id,
                files: item.media,
            });
        }
    }
    Ok(())
}
