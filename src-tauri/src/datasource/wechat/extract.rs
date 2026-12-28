//! 提取：群发现（`Msg_<md5>` 分片）、列校验、类型解析、`RawMessage` 组装。
//!
//! 对齐上游数据组织：每个群一张 `Msg_<md5(username)>` 表，联系人信息在 `contact` 表。
//! 这里做**列名探测**：缺列直接报 `WX_SCHEMA_UNSUPPORTED` 并列出缺的列名，
//! 绝不做「猜列名 + 静默读空」。
//!
//! 只读边界：调用方传入的必须是**明文副本**路径（`page_cipher::decrypt_database` 的产物
//! 或原本就是明文的快照文件），本模块只以 `SQLITE_OPEN_READ_ONLY` 打开。

use std::path::Path;

use rusqlite::types::ValueRef;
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
    extract_inner(
        plain,
        &ReadRequest::new(Vec::new()),
        &contacts_of(&[plain.into()])?,
        None,
    )
}

pub(crate) const SELF_MARKER: &str = "\0wcdb:is_sender";

pub type Contacts = Vec<(i64, (String, String))>;

pub(crate) mod directory;

pub fn contacts_of(files: &[std::path::PathBuf]) -> AppResult<Contacts> {
    let mut contacts = Vec::new();
    for path in files {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        contacts.extend(contact_map(&db)?);
    }
    Ok(contacts)
}

pub fn extract_requested(plain: &Path, request: &ReadRequest, contacts: &Contacts) -> AppResult<SourceBatch> {
    if request.group_ids.is_empty() || contacts.is_empty() {
        return Err(AppError::new(ErrCode::InvalidArg));
    }
    extract_inner(plain, request, contacts, None)
}

pub(crate) type PageSink<'a> =
    dyn FnMut(&[RawMessage], &std::collections::HashMap<String, String>) -> AppResult<()> + 'a;

pub(crate) fn extract_inner(
    plain: &Path,
    request: &ReadRequest,
    contacts: &Contacts,
    mut sink: Option<&mut PageSink<'_>>,
) -> AppResult<SourceBatch> {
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
    // 群消息只保存发送者句柄；显示名从联系人表解析，不根据目录或昵称猜测身份。
    let display_names: std::collections::HashMap<_, _> = contacts
        .iter()
        .map(|(_, (username, name))| (username.clone(), name.clone()))
        .collect();
    for (group_id, group_name, table) in groups {
        if !request.group_ids.is_empty() && !request.group_ids.contains(&group_id) { continue; }
        // 快照前缀会随文件列表变化，不能进入稳定标识。
        let stem = plain.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
        let shard = stem.split_once('-').filter(|(i, _)| i.bytes().all(|b| b.is_ascii_digit()))
            .map_or(stem, |(_, name)| name);
        let messages = read_group_messages_with_names(
            &conn,
            &table,
            &group_id,
            &group_name,
            request,
            shard,
            &display_names,
            &mut sink,
        )?;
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
    groups_with_contacts(conn, &contact_map(conn)?)
}

pub fn groups_with_contacts(conn: &Connection, external: &Contacts) -> AppResult<Vec<(String, String, String)>> {
    use md5::Digest;

    let tables = table_names(conn, "Msg_")?;
    if tables.is_empty() {
        return Err(AppError::new(ErrCode::WxNoLocalRecord).detail("库里没有 Msg_ 开头的群表"));
    }
    let names: std::collections::HashMap<_, _> = external
        .iter()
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

/// `contact` 表映射：`local_id -> (username, 显示名)`，既包含群也包含个人联系人。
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
    let has = |key: &str| columns.iter().any(|c| c == key);
    let mut names: Vec<_> = ["remark", "nick_name", "alias"]
        .into_iter()
        .filter(|n| has(n))
        .map(|n| format!("NULLIF({n},'')"))
        .collect();
    names.push(username_col.into());
    let name_expr = if names.len() == 1 {
        username_col.into()
    } else {
        format!("COALESCE({})", names.join(","))
    };
    let flag = |col: &str, default: i64| {
        if has(col) {
            format!("coalesce({col},{default})")
        } else {
            default.to_string()
        }
    };
    let (deleted, verified, local) = (flag("delete_flag", 0), flag("verify_flag", 0), flag("local_type", 1));
    let id_col = if columns.contains(&"local_id".to_string()) {
        "local_id"
    } else {
        "rowid"
    };

    let sql = format!(
        "SELECT {id_col}, {username_col}, {name_expr}
         FROM contact
         WHERE {username_col} IS NOT NULL AND {username_col} != '' AND {deleted} != 1
           AND (substr({username_col},-9)='@chatroom' OR (
               ({verified} & 8)=0 AND ({local} & 1)=1
               AND lower({username_col}) NOT GLOB 'gh_*'
               AND {username_col} NOT LIKE '%@im.chatroom'
               AND lower({username_col}) NOT IN ('filehelper','weixin','fmessage','newsapp','medianote','floatbottle','qmessage','tmessage','qqmail','notifymessage','brandsessionholder','brandservicesessionholder','mphelper')))"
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
#[cfg(test)]
fn read_group_messages(
    conn: &Connection,
    table: &str,
    group_id: &str,
    group_name: &str,
    request: &ReadRequest,
    shard: &str,
) -> AppResult<Vec<RawMessage>> {
    read_group_messages_with_names(
        conn,
        table,
        group_id,
        group_name,
        request,
        shard,
        &std::collections::HashMap::new(),
        &mut None,
    )
}

fn read_group_messages_with_names(
    conn: &Connection,
    table: &str,
    group_id: &str,
    group_name: &str,
    request: &ReadRequest,
    shard: &str,
    display_names: &std::collections::HashMap<String, String>,
    sink: &mut Option<&mut PageSink<'_>>,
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
                {server_id}, {type_code}, {compress}, {identity}, {is_sender}
         FROM {table}
         WHERE (?1 IS NULL OR create_time >= ?1) AND (?2 IS NULL OR create_time <= ?2)
         AND (create_time,local_id) > (?3,?4)
         ORDER BY create_time ASC, local_id ASC LIMIT 500",
        is_sender = if columns.iter().any(|c| c == "is_sender") {
            "coalesce(is_sender,0)"
        } else {
            "0"
        },
        server_id = if has_server_id {
            "CAST(server_id AS TEXT)"
        } else {
            "NULL"
        },
        identity = if has_identity {
            "(SELECT user_name FROM Name2Id WHERE rowid = real_sender_id)"
        } else {
            "NULL"
        },
        type_code = if has_type { "local_type" } else { "1" },
        compress = if has_compress { "compress_content" } else { "NULL" },
    );

    let parse = |value: &str| crate::util::parse_iso_utc(value)
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg));
    let from_ts = request.from_for(group_id).map(parse).transpose()?
        .map(|time| time.timestamp() + i64::from(time.timestamp_subsec_nanos() != 0));
    let to_ts = request.to_utc.as_deref().map(parse).transpose()?.map(|time| time.timestamp());

    let mut stmt = conn.prepare(&sql)?;
    let mut out = Vec::new();
    let mut cursor = (i64::MIN, i64::MIN);
    let mut revokes = std::collections::HashMap::new();
    loop {
        let mut digests = std::collections::HashMap::new();
        let start = out.len();
        let rows = stmt.query_map(rusqlite::params![from_ts, to_ts, cursor.0, cursor.1], |row| {
            let local_id: i64 = row.get(0)?;
            let create_time: i64 = row.get(1)?;
            // 真机 WCDB 把 message_content 存为 BLOB；夹具与旧库里也可能是 TEXT。
            let content = match row.get_ref(2)? {
                ValueRef::Text(bytes) | ValueRef::Blob(bytes) => bytes.to_vec(),
                ValueRef::Null => Vec::new(),
                other => {
                    return Err(rusqlite::Error::InvalidColumnType(
                        2,
                        "message_content".into(),
                        other.data_type(),
                    ))
                }
            };
            let server_id: Option<String> = row.get(3)?;
            let type_code: i64 = row.get(4)?;
            let compressed = match row.get_ref(5)? {
                ValueRef::Text(bytes) | ValueRef::Blob(bytes) => Some(bytes.to_vec()),
                ValueRef::Null => None,
                other => {
                    return Err(rusqlite::Error::InvalidColumnType(
                        5,
                        "compress_content".into(),
                        other.data_type(),
                    ))
                }
            };
            let identity: Option<String> = row.get(6)?;
            Ok((
                local_id,
                create_time,
                content,
                server_id,
                type_code,
                compressed,
                identity,
                row.get::<_, bool>(7)?,
            ))
        })?;

        for row in rows {
            let (local_id, create_time, content, server_id, raw_type, compressed, identity, is_sender) = row
                .map_err(|error| {
                    AppError::new(ErrCode::WxSchemaUnsupported)
                        .detail(format!("读取群消息表 {table} 的行失败：{error}"))
                })?;

            cursor = (create_time, local_id);
            let type_code = raw_type & 0xffff_ffff;
            // 真机有两种压缩落点：独立的 compress_content，或 message_content 自身的 zstd 帧。
            let raw_text = decode_stored_content(&content, compressed.as_deref());
            let stripped = if group_id.ends_with("@chatroom") {
                strip_group_sender_prefix(&raw_text, identity.as_deref())
            } else {
                &raw_text
            };
            let quote_key = text::extract_quote_server_id(stripped).map(|id| format!("s:{id}"));
            let revoked_id = text::extract_revoke_server_id(stripped);
            let (body, decoded) = text::decode_content(stripped, raw_type);

            // 群目录不能证明成员昵称，只采用分片中对应的稳定身份。
            let sent = chrono::DateTime::from_timestamp(create_time, 0)
                .ok_or_else(|| AppError::new(ErrCode::WxSchemaUnsupported))?
                .to_rfc3339();
            let sent_at_local = to_local_string(&sent);
            let sent_at_utc = to_utc_string(&sent);
            // 保留第一分片的历史键，其他分片同一行号需单独区分。
            let local_key = if shard == "message_0" {
                format!("{table}#{local_id}")
            } else {
                format!("{shard}:{table}#{local_id}")
            };
            let sender_id = identity.filter(|id| !id.trim().is_empty() && !id.ends_with("@chatroom"));
            // 显示名取联系人表的备注/昵称；联系人缺失时保留稳定句柄，便于回微信核对。
            let sender_name = sender_id.as_deref().map(|id| {
                display_names
                    .get(id.trim())
                    .cloned()
                    .unwrap_or_else(|| id.trim().to_string())
            });
            let is_revoke = revoked_id.is_some();
            let (msg_quote_key, msg_withdraw_at) = if let Some(ref target_id) = revoked_id {
                revokes.insert(target_id.clone(), sent_at_utc.clone());
                (Some(format!("s:{target_id}")), Some(sent_at_utc.clone()))
            } else {
                (quote_key, None)
            };
            let mut raw = RawMessage {
                server_id: server_id.clone(),
                group_id: group_id.to_string(),
                group_name: group_name.to_string(),
                sent_at: sent_at_local,
                sent_at_utc,
                sender_id: if is_sender { Some(SELF_MARKER.into()) } else { sender_id },
                sender_name,
                type_code,
                type_full: Some(raw_type),
                is_system: type_code == 10_000 || type_code == 10_002 || is_revoke,
                is_pat: matches!(type_code, 10000 | 10002)
                    && (stripped.contains("<pat") || stripped.contains("拍了拍")),
                text: body,
                text_decoded: decoded,
                quote_key: msg_quote_key,
                withdraw_at: msg_withdraw_at,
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
            if raw.text.starts_with("[文章]") {
                if let Some(d) = text::extract_tag_text(stripped, "des") {
                    digests.insert(raw.dedupe_key.clone(), d);
                }
            }
            out.push(raw);
        }
        let count = out.len() - start;
        if let Some(save) = sink {
            mark_revoked(&mut out, &revokes);
            if count > 0 {
                save(&out, &digests)?;
            }
            out.clear();
            revokes.clear();
        }
        if count < 500 {
            break;
        }
    }
    mark_revoked(&mut out, &revokes);
    Ok(out)
}

fn mark_revoked(messages: &mut [RawMessage], revokes: &std::collections::HashMap<String, String>) {
    for message in messages {
        if !message.is_system {
            if let Some(t) = message.server_id.as_ref().and_then(|id| revokes.get(id)) {
                message.withdraw_at = Some(t.clone());
            }
        }
    }
}

/// 解码 WCDB 消息正文：优先解压独立压缩列，其次识别正文列里的 zstd 帧。
fn decode_stored_content(content: &[u8], compressed: Option<&[u8]>) -> String {
    if let Some(bytes) = compressed.and_then(text::try_decompress) {
        return String::from_utf8_lossy(&bytes).to_string();
    }
    const ZSTD_MAGIC: [u8; 4] = [0x28, 0xB5, 0x2F, 0xFD];
    if content.starts_with(&ZSTD_MAGIC) {
        if let Some(bytes) = text::try_decompress(content) {
            return String::from_utf8_lossy(&bytes).to_string();
        }
    }
    String::from_utf8_lossy(content).to_string()
}

/// 群消息正文在库里带一行发送者句柄（wxid 或自定义微信号）前缀；身份已由
/// real_sender_id 解析，正文不保留它。
fn strip_group_sender_prefix<'a>(raw: &'a str, identity: Option<&str>) -> &'a str {
    let Some(newline) = raw.find('\n') else { return raw };
    let first = raw[..newline].trim_end_matches('\r');
    let Some(handle) = first.strip_suffix(':') else { return raw };
    if handle.is_empty() || handle.len() > 80 || handle.contains(':') {
        return raw;
    }
    let matches_identity = identity.is_some_and(|id| id.trim() == handle.trim());
    if !matches_identity && handle.contains(' ') {
        return raw;
    }
    if matches_identity
        || handle.starts_with("wxid_")
        || handle.ends_with("@chatroom")
        || handle.ends_with("@openim")
        || handle.ends_with("@im.chatroom")
    {
        &raw[newline + 1..]
    } else {
        raw
    }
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
    fn 正文为blob时按字节解码而不是报类型不匹配() {
        let conn = Connection::open_in_memory().expect("内存库");
        conn.execute_batch(
            "CREATE TABLE Msg_x (local_id INTEGER PRIMARY KEY, create_time INTEGER,
             message_content BLOB, local_type INTEGER);",
        )
        .expect("建表");
        conn.execute(
            "INSERT INTO Msg_x VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![7i64, 1_700_000_000i64, "群消息正文".as_bytes(), 1i64],
        )
        .expect("写入 BLOB 行");
        let rows = read_group_messages(
            &conn,
            "Msg_x",
            "g1@chatroom",
            "测试群",
            &ReadRequest::new(vec!["g1@chatroom".into()]),
            "message_0",
        )
        .expect("BLOB 正文应能读取");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].text, "群消息正文");
    }

    #[test]
    fn 正文列自带zstd帧时解压并去掉发送者前缀() {
        let conn = Connection::open_in_memory().expect("内存库");
        conn.execute_batch(
            "CREATE TABLE Msg_x (local_id INTEGER PRIMARY KEY, create_time INTEGER,
             message_content BLOB, local_type INTEGER);",
        )
        .expect("建表");
        let payload = "wxid_member123:\n压缩后的消息正文";
        let compressed = zstd::encode_all(payload.as_bytes(), 0).expect("zstd 压缩");
        conn.execute(
            "INSERT INTO Msg_x VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![8i64, 1_700_000_000i64, compressed, 1i64],
        )
        .expect("写入 zstd 行");
        let rows = read_group_messages(
            &conn,
            "Msg_x",
            "g1@chatroom",
            "测试群",
            &ReadRequest::new(vec!["g1@chatroom".into()]),
            "message_0",
        )
        .expect("zstd 正文应能读取");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].text, "压缩后的消息正文");
        assert!(!rows[0].text.contains("wxid_"));
    }

    #[test]
    fn 自定义微信号前缀按分片身份去掉而正文里的冒号保留() {
        let conn = Connection::open_in_memory().expect("内存库");
        conn.execute_batch(
            "CREATE TABLE Msg_x (local_id INTEGER PRIMARY KEY, create_time INTEGER,
             message_content BLOB, local_type INTEGER, real_sender_id INTEGER);
             CREATE TABLE Name2Id (user_name TEXT);
             INSERT INTO Name2Id (rowid, user_name) VALUES (1, 'Lsl-lai');",
        )
        .expect("建表");
        conn.execute(
            "INSERT INTO Msg_x VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![9i64, 1_700_000_000i64, "Lsl-lai:\n注意：周五前交付".as_bytes(), 1i64, 1i64],
        )
        .expect("写入行");
        let rows = read_group_messages(
            &conn, "Msg_x", "g1@chatroom", "测试群",
            &ReadRequest::new(vec!["g1@chatroom".into()]), "message_0",
        )
        .expect("应能读取");
        assert_eq!(rows[0].text, "注意：周五前交付");
        assert_eq!(rows[0].sender_id.as_deref(), Some("Lsl-lai"));
    }

    #[test]
    fn 发送者显示名从联系人解析而未知身份只回退到稳定句柄() {
        let conn = Connection::open_in_memory().expect("内存库");
        conn.execute_batch(
            "CREATE TABLE Msg_x (local_id INTEGER PRIMARY KEY, create_time INTEGER,
             message_content BLOB, local_type INTEGER, real_sender_id INTEGER);
             CREATE TABLE Name2Id (user_name TEXT);
             INSERT INTO Name2Id (rowid, user_name) VALUES (1, 'Lsl-lai');",
        )
        .expect("建表");
        conn.execute(
            "INSERT INTO Msg_x VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![10i64, 1_700_000_000i64, "Lsl-lai:\n周五前交付".as_bytes(), 1i64, 1i64],
        )
        .expect("写入行");
        let mut names = std::collections::HashMap::new();
        names.insert("Lsl-lai".to_string(), "星橙 帅来哥".to_string());
        let rows = read_group_messages_with_names(
            &conn,
            "Msg_x",
            "g1@chatroom",
            "测试群",
            &ReadRequest::new(vec!["g1@chatroom".into()]),
            "message_0",
            &names,
            &mut None,
        )
        .expect("应能读取");
        assert_eq!(rows[0].sender_id.as_deref(), Some("Lsl-lai"));
        assert_eq!(rows[0].sender_name.as_deref(), Some("星橙 帅来哥"));
        let rows = read_group_messages(
            &conn, "Msg_x", "g1@chatroom", "测试群",
            &ReadRequest::new(vec!["g1@chatroom".into()]), "message_0",
        )
        .expect("无联系人映射仍可读取");
        assert_eq!(rows[0].sender_name.as_deref(), Some("Lsl-lai"));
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
    fn 群无备注时使用群昵称而不是原始id() {
        let conn = Connection::open_in_memory().expect("内存库");
        let username = "23456789@chatroom";
        let digest = md5::Md5::digest(username.as_bytes());
        let table = format!("Msg_{digest:x}");
        conn.execute_batch(&format!(
            "CREATE TABLE {table} (local_id INTEGER PRIMARY KEY, create_time INTEGER, message_content TEXT);
             CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT, nick_name TEXT, remark TEXT);
             INSERT INTO contact(local_id, username, nick_name, remark) VALUES (1, '{username}', '真实群昵称', '');"
        ))
        .expect("建表");
        let groups = discover_groups(&conn).expect("发现");
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].1, "真实群昵称");
    }

    #[test]
    fn 空授权和无联系人记录的私聊不能触发全量读取() {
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
        assert_eq!(contact_map(&conn).unwrap().len(), 2);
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

    #[test]
    fn 引用回复与同批撤回正确提取标记() {
        let conn = Connection::open_in_memory().unwrap();
        let quote_xml = r#"<msg><appmsg><title>好的收到明天交</title><type>57</type><refermsg><svrid>5001</svrid><content>请明天交报价</content></refermsg></appmsg></msg>"#;
        let revoke_xml = r#"<sysmsg type="revokemsg"><revokemsg><session>g@chatroom</session><newmsgid>5001</newmsgid></revokemsg></sysmsg>"#;
        conn.execute_batch(&format!(
            "CREATE TABLE Msg_x(local_id INTEGER, create_time INTEGER, server_id INTEGER, message_content TEXT, local_type INTEGER);
             INSERT INTO Msg_x VALUES(1, 1700000000, 5001, '请明天交报价', 1);
             INSERT INTO Msg_x VALUES(2, 1700000060, 5002, '{}', 244813135921);
             INSERT INTO Msg_x VALUES(3, 1700000120, 5003, '{}', 10002);",
            quote_xml.replace('\'', "''"),
            revoke_xml.replace('\'', "''")
        ))
        .unwrap();
        let request = ReadRequest::new(vec!["g@chatroom".into()]);
        let rows = read_group_messages(&conn, "Msg_x", "g@chatroom", "项目群", &request, "message_0").unwrap();
        assert_eq!(rows.len(), 3);
        assert!(rows[0].withdraw_at.is_some(), "同批撤回必须标到原消息");
        assert_eq!(rows[1].quote_key.as_deref(), Some("s:5001"));
        assert!(rows[2].is_system);
        assert_eq!(rows[2].quote_key.as_deref(), Some("s:5001"));
        assert!(rows[2].withdraw_at.is_some());
    }
}

#[cfg(test)]
#[test]
fn private_contacts_and_paging() {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE contact(user_name,alias,local_type,delete_flag,verify_flag);
 INSERT INTO contact VALUES ('peer','朋友',1,0,0),('a@chatroom','群',2,0,0),('gh_bad','',1,0,0),('filehelper','',1,0,0),('gone','',1,1,0),('biz','',1,0,8),('stranger','',2,0,0);
 CREATE TABLE Msg_test(local_id,create_time,message_content,local_type,is_sender);
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<501)
 INSERT INTO Msg_test SELECT i,1234,'peer:'||char(10)||'正文',1,1 FROM n;
 INSERT INTO Msg_test VALUES(502,1234,'拍了拍',10000,0),(503,1234,'x',8589934592049,0)").unwrap();
    assert_eq!(contact_map(&c).unwrap().len(), 2);
    let m = read_group_messages(
        &c,
        "Msg_test",
        "peer",
        "朋友",
        &ReadRequest::new(vec!["peer".into()]),
        "test",
    )
    .unwrap();
    assert_eq!(m.len(), 503);
    assert_eq!(m[0].text, "peer:\n正文");
    assert!(m[501].is_pat);
    assert_eq!(m[502].type_code, 49);
    assert_eq!(m[502].type_full, Some(8589934592049));
}
