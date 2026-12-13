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
    // 只供明文夹具使用。生产读取接口不接受空白名单。
    extract_inner(plain, &ReadRequest::new(Vec::new()), &Vec::new())
}

pub type Contacts = Vec<(i64, (String, String))>;

pub fn contacts_of(files: &[std::path::PathBuf]) -> AppResult<Contacts> {
    let mut contacts = Vec::new();
    for path in files {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        contacts.extend(contact_map(&db)?);
    }
    Ok(contacts)
}

pub fn extract_requested(plain: &Path, request: &ReadRequest, contacts: &Contacts) -> AppResult<SourceBatch> {
    if request.group_ids.is_empty() || request.group_ids.iter().any(|id| !id.ends_with("@chatroom")) {
        return Err(AppError::new(ErrCode::InvalidArg));
    }
    extract_inner(plain, request, contacts)
}

fn extract_inner(plain: &Path, request: &ReadRequest, contacts: &Contacts) -> AppResult<SourceBatch> {
    let conn = Connection::open_with_flags(plain, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?;

    let groups = match groups_with_contacts(&conn, contacts) {
        Ok(groups) => groups,
        Err(error) => {
            // 非消息库（没有 Msg_ 表）不算失败
            if error.code == ErrCode::WxNoLocalRecord {
                return Ok(SourceBatch::default());
            }
            return Err(error);
        }
    };

    let mut batch = SourceBatch::default();
    for (group_id, group_name, table) in groups {
        if !request.group_ids.is_empty() && !request.group_ids.contains(&group_id) { continue; }
        // 快照前缀会随文件列表变化，不能进入稳定标识。
        let stem = plain.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
        let shard = stem.split_once('-').filter(|(i, _)| i.bytes().all(|b| b.is_ascii_digit()))
            .map_or(stem, |(_, name)| name);
        let messages = read_group_messages(&conn, &table, &group_id, &group_name, request, shard)?;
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
    let local = contact_map(conn)?;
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
fn contact_map(conn: &Connection) -> AppResult<Contacts> {
    if !has_table(conn, "contact")? { return Ok(Vec::new()); }
    let columns = columns_of(conn, "contact")?;
    let username_col = if columns.contains(&"username".to_string()) {
        "username"
    } else if columns.contains(&"user_name".to_string()) {
        "user_name"
    } else {
        return Err(AppError::new(ErrCode::WxSchemaUnsupported));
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
        "SELECT {id_col}, {username_col}, COALESCE(NULLIF({name_col},''), {username_col})
         FROM contact WHERE {username_col} LIKE '%@chatroom'"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        let id: i64 = row.get(0)?;
        let username: String = row.get(1)?;
        let name: String = row.get(2)?;
        Ok((id, (username, name)))
    })?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|_| AppError::new(ErrCode::WxSchemaUnsupported))
}

/// 读取一个群的消息。
fn read_group_messages(
    conn: &Connection,
    table: &str,
    group_id: &str,
    group_name: &str,
    request: &ReadRequest,
    shard: &str,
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
    // real_sender_id 是分片内的行号。只有同一分片能提供稳定名称时才作为身份。
    let has_identity = has_sender && has_table(conn, "Name2Id")?
        && columns_of(conn, "Name2Id")?.iter().any(|name| name == "user_name");
    let has_type = columns.contains(&"local_type".to_string());
    let has_compress = columns.contains(&"compress_content".to_string());

    let sql = format!(
        "SELECT local_id, create_time, message_content,
                {server_id}, {type_code}, {compress}, {identity}
         FROM {table}
         WHERE (?1 IS NULL OR create_time >= ?1) AND (?2 IS NULL OR create_time <= ?2)
         ORDER BY create_time ASC, local_id ASC",
        server_id = if has_server_id { "CAST(server_id AS TEXT)" } else { "NULL" },
        identity = if has_identity { "(SELECT user_name FROM Name2Id WHERE rowid = real_sender_id)" } else { "NULL" },
        type_code = if has_type { "local_type" } else { "1" },
        compress = if has_compress { "compress_content" } else { "NULL" },
    );

    let parse = |value: &str| crate::util::parse_iso_utc(value)
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg));
    let from_ts = request.from_for(group_id).map(parse).transpose()?
        .map(|time| time.timestamp() + i64::from(time.timestamp_subsec_nanos() != 0));
    let to_ts = request.to_utc.as_deref().map(parse).transpose()?.map(|time| time.timestamp());

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params![from_ts, to_ts], |row| {
        let local_id: i64 = row.get(0)?;
        let create_time: i64 = row.get(1)?;
        let content: String = row.get(2)?;
        let server_id: Option<String> = row.get(3)?;
        let type_code: i64 = row.get(4)?;
        let compressed: Option<Vec<u8>> = row.get(5)?;
        let identity: Option<String> = row.get(6)?;
        Ok((local_id, create_time, content, server_id, type_code, compressed, identity))
    })?;

    let mut out = Vec::new();
    for row in rows {
        let (local_id, create_time, content, server_id, type_code, compressed, identity) =
            row.map_err(|_| AppError::new(ErrCode::WxSchemaUnsupported))?;

        // 压缩体先解压，再按类型解码（卡片取 <title>）
        let raw_text = match compressed.as_deref().and_then(text::try_decompress) {
            Some(bytes) => String::from_utf8_lossy(&bytes).to_string(),
            None => content,
        };
        let (body, decoded) = text::decode_content(&raw_text, type_code);

        // 群目录不能证明成员昵称，只采用分片中对应的稳定身份。
        let sent = chrono::DateTime::from_timestamp(create_time, 0)
            .ok_or_else(|| AppError::new(ErrCode::WxSchemaUnsupported))?.to_rfc3339();
        let sent_at_local = to_local_string(&sent);
        let sent_at_utc = to_utc_string(&sent);
        // 保留第一分片的历史键，其他分片同一行号需单独区分。
        let local_key = if shard == "message_0" {
            format!("{table}#{local_id}")
        } else {
            format!("{shard}:{table}#{local_id}")
        };
        let mut raw = RawMessage {
            server_id: server_id.clone(),
            group_id: group_id.to_string(),
            group_name: group_name.to_string(),
            sent_at: sent_at_local,
            sent_at_utc,
            sender_id: identity.filter(|id| !id.trim().is_empty() && !id.ends_with("@chatroom")),
            sender_name: None,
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

fn has_table(conn: &Connection, name: &str) -> AppResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1 COLLATE NOCASE)", [name], |r| r.get(0))?)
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
            "message_0",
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
    fn 空授权和私聊不能触发全量读取() {
        for ids in [Vec::new(), vec!["friend".into()]] {
            let err = extract_requested(Path::new("not-opened"), &ReadRequest::new(ids), &vec![]).unwrap_err();
            assert_eq!(err.code, ErrCode::InvalidArg);
        }
    }

    #[test]
    fn 分片行号不能冒充稳定身份或覆盖其他分片() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE Msg_x(local_id INTEGER,create_time INTEGER,message_content TEXT,real_sender_id INTEGER);
            INSERT INTO Msg_x VALUES(5,100,'same',3);
            CREATE TABLE contact(local_id INTEGER,username TEXT);
            INSERT INTO contact VALUES(3,'friend'),(5,'group@chatroom');").unwrap();
        let mut request = ReadRequest::new(vec!["group@chatroom".into()]);
        assert_eq!(contact_map(&conn).unwrap().len(), 1);
        let read = |shard: &str, request: &ReadRequest| read_group_messages(&conn, "Msg_x", "group@chatroom", "sample", request, shard);
        let first = read("message_0", &request).unwrap().remove(0);
        assert_eq!(first.sender_id, None);
        assert_eq!(first.sender_name, None);
        conn.execute_batch("CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id(rowid,user_name) VALUES(3,'stable_member');").unwrap();
        let second = read("message_1", &request).unwrap().remove(0);
        assert_eq!(second.sender_id.as_deref(), Some("stable_member"));
        assert_ne!(first.dedupe_key, second.dedupe_key);
        request.from_utc = Some("invalid".into());
        assert_eq!(read("message_0", &request).unwrap_err().code, ErrCode::InvalidArg);
        request.from_utc = Some("1970-01-01T00:00:00Z".into());
        request.group_from_utc.insert("group@chatroom".into(), "1970-01-01T00:01:40.1Z".into());
        assert!(read("message_0", &request).unwrap().is_empty());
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
