//! 提取：群发现（`Msg_<md5>` 分片）、列校验、类型解析、`RawMessage` 组装。
//!
//! 对齐上游数据组织：每个群一张 `Msg_<md5(username)>` 表，联系人信息在 `contact` 表。
//! 这里做**列名探测**：缺列直接报 `WX_SCHEMA_UNSUPPORTED` 并列出缺的列名，
//! 绝不做「猜列名 + 静默读空」。
//!
//! 只读边界：调用方传入的必须是**明文副本**路径（`page_cipher::decrypt_database` 的产物
//! 或原本就是明文的快照文件），本模块只以 `SQLITE_OPEN_READ_ONLY` 打开。

use std::path::Path;

use rusqlite::Connection;

use crate::datasource::wechat::probe::WeChatProbe;
use crate::datasource::wechat::text;
use crate::domain::model::{GroupBatch, RawMessage, ReadRequest, SourceBatch, SourceKind};
use crate::error::{AppError, AppResult, ErrCode};
use crate::util::{to_local_string, to_utc_string};

/// 单库提取：打开明文副本，发现群并读取消息。
///
/// 没有群表（例如联系人库）时返回空批次而不是报错，由调用方跨库汇总。
pub fn extract_database(plain: &Path, _probe: &WeChatProbe) -> AppResult<SourceBatch> {
    extract_requested(plain, &ReadRequest::new(Vec::new()), &Vec::new())
}

pub type Contacts = Vec<(i64, (String, String))>;

pub fn contacts_of(files: &[std::path::PathBuf]) -> AppResult<Contacts> {
    let mut contacts = Vec::new();
    for path in files {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        contacts.extend(contact_map(&db));
    }
    Ok(contacts)
}

pub fn extract_requested(plain: &Path, request: &ReadRequest, contacts: &Contacts) -> AppResult<SourceBatch> {
    let conn = Connection::open_with_flags(plain, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| AppError::new(ErrCode::WxSnapshotFailed).detail(error.to_string()))?;

    let groups = match groups_with_contacts(&conn, contacts) {
        Ok(groups) => groups,
        Err(error) => {
            // 非消息库（没有 Msg_ 表）不算失败
            if error.code == ErrCode::WxSchemaUnsupported || error.code == ErrCode::WxNoLocalRecord {
                return Ok(SourceBatch::default());
            }
            return Err(error);
        }
    };

    let mut batch = SourceBatch::default();
    for (group_id, group_name, table) in groups {
        if !request.group_ids.is_empty() && !request.group_ids.contains(&group_id) { continue; }
        let messages = read_group_messages(&conn, &table, &group_id, &group_name, request)?;
        let read_to = messages.iter().map(|message| message.sent_at_utc.clone()).max();
        batch.per_group.push(GroupBatch {
            group_id: group_id.clone(),
            group_name: group_name.clone(),
            read_to,
            inserted: 0,
            skipped: 0,
            error: None,
        });
        batch.messages.extend(messages);
    }
    Ok(batch)
}

/// 按请求过滤（跨库汇总后由调用方调用，避免重复读库）。
pub fn filter_request(batch: &mut SourceBatch, request: &ReadRequest) {
    if request.group_ids.is_empty() {
        return;
    }
    batch
        .messages
        .retain(|message| request.group_ids.contains(&message.group_id));
    batch
        .per_group
        .retain(|group| request.group_ids.contains(&group.group_id));
}

/// 群发现：`Msg_<md5(username)>` + `contact` 名称映射。
pub fn discover_groups(conn: &Connection) -> AppResult<Vec<(String, String, String)>> {
    groups_with_contacts(conn, &Vec::new())
}

pub fn groups_with_contacts(conn: &Connection, external: &Contacts) -> AppResult<Vec<(String, String, String)>> {
    use md5::Digest;

    let tables = table_names(conn, "Msg_")?;
    if tables.is_empty() {
        return Err(AppError::new(ErrCode::WxNoLocalRecord).detail("库里没有 Msg_ 开头的群表"));
    }
    let local = contact_map(conn);
    let names: std::collections::HashMap<_, _> = external.iter().chain(&local)
        .filter(|(_, (username, _))| username.ends_with("@chatroom"))
        .map(|(_, pair)| (format!("Msg_{:x}", md5::Md5::digest(pair.0.as_bytes())), pair))
        .collect();
    let mut out = Vec::new();
    for table in tables {
        if let Some((id, name)) = names.get(&table) {
            out.push((id.clone(), name.clone(), table));
        }
    }
    Ok(out)
}

/// `contact` 表映射：`local_id -> (username, 显示名)`。
fn contact_map(conn: &Connection) -> Vec<(i64, (String, String))> {
    let columns = columns_of(conn, "contact").unwrap_or_default();
    if columns.is_empty() {
        return Vec::new();
    }
    let username_col = if columns.contains(&"username".to_string()) {
        "username"
    } else if columns.contains(&"user_name".to_string()) {
        "user_name"
    } else {
        return Vec::new();
    };
    let name_col = if columns.contains(&"remark".to_string()) {
        "remark"
    } else if columns.contains(&"nick_name".to_string()) {
        "nick_name"
    } else {
        username_col
    };
    let id_col = if columns.contains(&"local_id".to_string()) {
        "local_id"
    } else {
        "rowid"
    };

    let sql = format!(
        "SELECT {id_col}, {username_col}, COALESCE(NULLIF({name_col},''), {username_col}) FROM contact"
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let rows = stmt.query_map([], |row| {
        let id: i64 = row.get(0)?;
        let username: String = row.get(1)?;
        let name: String = row.get(2)?;
        Ok((id, (username, name)))
    });
    match rows {
        Ok(rows) => rows.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

/// 读取一个群的消息。
fn read_group_messages(
    conn: &Connection,
    table: &str,
    group_id: &str,
    group_name: &str,
    request: &ReadRequest,
) -> AppResult<Vec<RawMessage>> {
    let columns = columns_of(conn, table)?;
    let required = ["local_id", "create_time", "message_content"];
    let missing: Vec<&str> = required
        .iter()
        .copied()
        .filter(|column| !columns.contains(&(*column).to_string()))
        .collect();
    if !missing.is_empty() {
        return Err(AppError::new(ErrCode::WxSchemaUnsupported)
            .detail(format!("表 {table} 缺列：{}", missing.join(","))));
    }

    let has_server_id = columns.contains(&"server_id".to_string());
    let has_sender = columns.contains(&"real_sender_id".to_string());
    let has_type = columns.contains(&"local_type".to_string());
    let has_compress = columns.contains(&"compress_content".to_string());

    let sql = format!(
        "SELECT local_id, create_time, message_content,
                {server_id}, {sender_id}, {type_code}, {compress}
         FROM {table}
         WHERE (?1 IS NULL OR create_time >= ?1) AND (?2 IS NULL OR create_time <= ?2)
         ORDER BY create_time ASC, local_id ASC",
        server_id = if has_server_id { "CAST(server_id AS TEXT)" } else { "NULL" },
        sender_id = if has_sender { "real_sender_id" } else { "NULL" },
        type_code = if has_type { "local_type" } else { "1" },
        compress = if has_compress { "compress_content" } else { "NULL" },
    );

    let from_ts = request
        .from_utc
        .as_deref()
        .and_then(crate::util::parse_iso_utc)
        .map(|value| value.timestamp());
    let to_ts = request
        .to_utc
        .as_deref()
        .and_then(crate::util::parse_iso_utc)
        .map(|value| value.timestamp());

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params![from_ts, to_ts], |row| {
        let local_id: i64 = row.get(0)?;
        let create_time: i64 = row.get(1)?;
        let content: String = row.get(2)?;
        let server_id: Option<String> = row.get(3)?;
        let sender_id: Option<i64> = row.get(4)?;
        let type_code: i64 = row.get(5)?;
        let compressed: Option<Vec<u8>> = row.get(6)?;
        Ok((local_id, create_time, content, server_id, sender_id, type_code, compressed))
    })?;

    let contacts = contact_map(conn);
    let mut out = Vec::new();
    for row in rows {
        let (local_id, create_time, content, server_id, sender_id, type_code, compressed) = row?;

        // 压缩体先解压，再按类型解码（卡片取 <title>）
        let raw_text = match compressed.as_deref().and_then(text::try_decompress) {
            Some(bytes) => String::from_utf8_lossy(&bytes).to_string(),
            None => content,
        };
        let (body, decoded) = text::decode_content(&raw_text, type_code);

        let sender_name = sender_id.and_then(|id| {
            contacts
                .iter()
                .find(|(local, _)| *local == id)
                .map(|(_, (_, name))| name.clone())
        });

        let sent_at_local = chrono::DateTime::from_timestamp(create_time, 0)
            .map(|value| to_local_string(&value.to_rfc3339()))
            .unwrap_or_else(|| to_local_string(&format!("{create_time}")));
        let sent_at_utc = chrono::DateTime::from_timestamp(create_time, 0)
            .map(|value| to_utc_string(&value.to_rfc3339()))
            .unwrap_or_else(crate::util::now_utc);

        let local_key = format!("{table}#{local_id}");
        let mut raw = RawMessage {
            server_id: server_id.clone(),
            group_id: group_id.to_string(),
            group_name: group_name.to_string(),
            sent_at: sent_at_local,
            sent_at_utc,
            sender_id: sender_id.map(|value| value.to_string()),
            sender_name,
            type_code,
            type_full: None,
            is_system: type_code == 10_000,
            is_pat: false,
            text: body,
            text_decoded: decoded,
            quote_key: None,
            withdraw_at: None,
            dedupe_key: String::new(),
            source: SourceKind::Builtin,
            local_key: Some(local_key),
        };
        raw.normalize_times();
        raw.dedupe_key = RawMessage::build_dedupe_key(
            raw.server_id.as_deref(),
            SourceKind::Builtin,
            &raw.group_id,
            raw.local_key.as_deref(),
        );
        out.push(raw);
    }
    Ok(out)
}

/// 列出指定前缀的表。
fn table_names(conn: &Connection, prefix: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?1 ORDER BY name",
    )?;
    let rows = stmt.query_map([format!("{prefix}%")], |row| row.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 列名列表。
fn columns_of(conn: &Connection, table: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    if out.is_empty() {
        return Err(AppError::new(ErrCode::WxSchemaUnsupported)
            .detail(format!("表 {table} 不存在或没有列")));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use md5::Digest;

    #[test]
    fn 缺列时报出列名() {
        let conn = Connection::open_in_memory().expect("内存库");
        conn.execute_batch("CREATE TABLE Msg_deadbeef (local_id INTEGER PRIMARY KEY, create_time INTEGER);")
            .expect("建表");
        let error = read_group_messages(
            &conn,
            "Msg_deadbeef",
            "g1",
            "群",
            &ReadRequest::new(Vec::new()),
        )
        .expect_err("应报缺列");
        assert_eq!(error.code, ErrCode::WxSchemaUnsupported);
        assert!(error.detail.unwrap_or_default().contains("message_content"));
    }

    #[test]
    fn 群发现使用md5映射() {
        let conn = Connection::open_in_memory().expect("内存库");
        let username = "12345678@chatroom";
        let digest = md5::Md5::digest(username.as_bytes());
        let table = format!("Msg_{digest:x}");
        conn.execute_batch(&format!(
            "CREATE TABLE {table} (local_id INTEGER PRIMARY KEY, create_time INTEGER, message_content TEXT);
             CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT, nick_name TEXT, remark TEXT);
             INSERT INTO contact(local_id, username, nick_name, remark) VALUES (1, '{username}', '项目群', '项目群');"
        ))
        .expect("建表");
        let groups = discover_groups(&conn).expect("发现");
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].0, username);
        assert_eq!(groups[0].1, "项目群");
    }

    #[test]
    fn 没有群表时报无本地记录() {
        let conn = Connection::open_in_memory().expect("内存库");
        conn.execute_batch("CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT);")
            .expect("建表");
        let error = discover_groups(&conn).expect_err("应报无记录");
        assert_eq!(error.code, ErrCode::WxNoLocalRecord);
    }
}
