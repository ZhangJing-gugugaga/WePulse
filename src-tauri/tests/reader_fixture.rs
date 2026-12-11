//! 读取器夹具集成测试：用**合成明文库**跑通「群发现 → 列探测 → 消息归一」全链路。
//!
//! 为什么不用真实微信库：真库在用户机器上、加密且结构可能变化；本测试只验证
//! 我方解析逻辑与去重口径，不验证上游加密参数（那部分靠 `page_cipher` 往返单测）。

use std::path::PathBuf;

use rusqlite::Connection;
use wepulse_lib::datasource::wechat::extract;
use wepulse_lib::datasource::wechat::probe::WeChatProbe;
use wepulse_lib::datasource::wechat::snapshot;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wepulse-reader-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("建目录");
    dir
}

/// 建一个「微信风格」的明文库：`contact` + 一个 `Msg_<md5(username)>` 表。
fn build_fixture(dir: &PathBuf) -> (PathBuf, String) {
    use md5::Digest;
    let username = "88886666@chatroom";
    let digest = md5::Md5::digest(username.as_bytes());
    let table = format!("Msg_{digest:x}");
    let path = dir.join("message_0.db");

    let conn = Connection::open(&path).expect("建库");
    conn.execute_batch(&format!(
        "CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT, nick_name TEXT, remark TEXT);
         CREATE TABLE {table} (
            local_id INTEGER PRIMARY KEY,
            server_id TEXT,
            create_time INTEGER,
            message_content TEXT,
            real_sender_id INTEGER,
            local_type INTEGER,
            compress_content BLOB
         );"
    ))
    .expect("建表");

    conn.execute(
        "INSERT INTO contact(local_id, username, nick_name, remark) VALUES (7, ?1, '项目群', '项目群（正式）')",
        [username],
    )
    .expect("写联系人");

    let base = chrono::DateTime::parse_from_rfc3339("2026-12-11T10:00:00Z")
        .expect("时间")
        .timestamp();
    conn.execute(
        &format!(
            "INSERT INTO {table}(local_id, server_id, create_time, message_content, real_sender_id, local_type)
             VALUES (101, '9001', ?1, '小寇，明天上午十点前把周报发群里', 7, 1)"
        ),
        [base],
    )
    .expect("写消息 1");
    // 无 server_id 的消息走本地键
    conn.execute(
        &format!(
            "INSERT INTO {table}(local_id, server_id, create_time, message_content, real_sender_id, local_type)
             VALUES (102, NULL, ?1, '十点前把口径确认一下', 7, 1)"
        ),
        [base + 60],
    )
    .expect("写消息 2");

    (path, username.to_string())
}

#[test]
fn 明文库可提取且去重键口径正确() {
    let dir = temp_dir("plain");
    let (path, username) = build_fixture(&dir);

    assert!(
        !snapshot::looks_encrypted(&path).expect("判定加密"),
        "合成库是明文库"
    );

    let probe = WeChatProbe::default();
    let batch = extract::extract_database(&path, &probe).expect("提取");

    assert_eq!(batch.messages.len(), 2, "两条消息都应读到");
    assert_eq!(batch.per_group.len(), 1, "应发现一个群");
    assert_eq!(batch.per_group[0].group_id, username);
    assert_eq!(batch.per_group[0].group_name, "项目群（正式）");

    let first = &batch.messages[0];
    assert_eq!(first.dedupe_key, "s:9001", "有 server_id 用 s: 口径");
    assert_eq!(first.sender_name.as_deref(), Some("项目群（正式）"));
    assert!(first.text.contains("周报"));
    assert_eq!(first.sent_at_utc, "2026-12-11T10:00:00Z");

    let second = &batch.messages[1];
    assert!(
        second.dedupe_key.starts_with("l:builtin:"),
        "无 server_id 必须用本地键：{}",
        second.dedupe_key
    );
    assert!(second.dedupe_key.contains("#102"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn 非消息库不报错只返回空批次() {
    let dir = temp_dir("contact-only");
    let path = dir.join("contact.db");
    let conn = Connection::open(&path).expect("建库");
    conn.execute_batch("CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT);")
        .expect("建表");
    drop(conn);

    let batch = extract::extract_database(&path, &WeChatProbe::default()).expect("不应报错");
    assert!(batch.messages.is_empty());
    assert!(batch.per_group.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn 缺列时明确报出列名() {
    use md5::Digest;
    let dir = temp_dir("missing-col");
    let path = dir.join("broken.db");
    let digest = md5::Md5::digest(b"1@chatroom");
    let table = format!("Msg_{digest:x}");
    let conn = Connection::open(&path).expect("建库");
    conn.execute_batch(&format!(
        "CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT);
         CREATE TABLE {table} (local_id INTEGER PRIMARY KEY, create_time INTEGER);"
    ))
    .expect("建表");
    drop(conn);

    let error = extract::extract_database(&path, &WeChatProbe::default()).expect_err("应报缺列");
    assert_eq!(
        error.code,
        wepulse_lib::error::ErrCode::WxSchemaUnsupported
    );
    assert!(error.detail.unwrap_or_default().contains("message_content"));

    let _ = std::fs::remove_dir_all(&dir);
}
