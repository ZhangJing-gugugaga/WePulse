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
         CREATE TABLE Name2Id(user_name TEXT);
         INSERT INTO Name2Id(rowid,user_name) VALUES(7,'synthetic_sender');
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
    assert_eq!(first.sender_id.as_deref(), Some("synthetic_sender"));
    assert_eq!(
        first.sender_name.as_deref(),
        Some("synthetic_sender"),
        "群名与发送人行号相同时不得把群名当作成员身份，应回退稳定句柄"
    );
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
         INSERT INTO contact VALUES(1, '1@chatroom');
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

// ---------------------------------------------------------------------------
// 合成期望表对照（`fixtures/wechat/expected.json`）
// ---------------------------------------------------------------------------

/// 期望表（编译期编入，安装后无需外部文件）。
const EXPECTED_JSON: &str = include_str!("../fixtures/wechat/expected.json");

fn expected() -> serde_json::Value {
    serde_json::from_str(EXPECTED_JSON).expect("期望表应是合法 JSON")
}

/// 十六进制串 → 字节（用于比对 SQLite 明文头）。
fn from_hex(text: &str) -> Vec<u8> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::with_capacity(chars.len() / 2);
    let mut index = 0;
    while index + 1 < chars.len() {
        let pair: String = chars[index..index + 2].iter().collect();
        out.push(u8::from_str_radix(&pair, 16).expect("十六进制"));
        index += 2;
    }
    out
}

#[test]
fn 合成期望表与提取结果逐条一致() {
    let spec = expected();

    // 1) WAL 段：明文库的文件头必须与期望表声明的头一致（`looks_encrypted` 就是拿它判定的）
    let header = from_hex(
        spec["wal"]["plainHeaderHex"]
            .as_str()
            .expect("plainHeaderHex"),
    );
    assert_eq!(header.len(), 16, "SQLite 明文头是 16 字节");
    assert_eq!(&header[..15], b"SQLite format 3", "头文本应固定");
    assert_eq!(header[15], 0, "末位是 0 字节");

    let dir = temp_dir("expected");
    let (path, username) = build_fixture(&dir);
    let bytes = std::fs::read(&path).expect("读文件");
    assert!(bytes.len() >= header.len());
    assert_eq!(&bytes[..header.len()], header.as_slice(), "合成库应是明文头");
    assert!(
        !snapshot::looks_encrypted(&path).expect("判定加密"),
        "明文库不能判成加密"
    );

    // 2) 解密段：页参数只做口径断言（真解密靠 `page_cipher` 往返单测）
    let wal = &spec["wal"];
    let reserved = wal["reservedBytesPerPage"].as_i64().expect("reserved");
    let hmac = wal["hmacBytes"].as_i64().expect("hmac");
    let iv = wal["ivBytes"].as_i64().expect("iv");
    assert_eq!(hmac + iv, reserved, "保留区 = HMAC + IV");
    assert_eq!(wal["pageSizeBytes"].as_i64(), Some(4096));
    assert_eq!(wal["saltBytes"].as_i64(), Some(16));
    assert_eq!(spec["decrypt"]["iterations"].as_i64(), Some(256000));
    assert_eq!(spec["decrypt"]["cipher"].as_str(), Some("AES-256-CBC"));
    assert_eq!(spec["decrypt"]["pagesPerDatabase"].as_i64(), Some(4096));

    // 3) 提取段：群与逐条消息对照
    let extract_spec = &spec["extract"];
    assert_eq!(extract_spec["username"].as_str(), Some(username.as_str()));
    let batch = extract::extract_database(&path, &WeChatProbe::default()).expect("提取");
    assert_eq!(
        batch.messages.len() as i64,
        extract_spec["messageCount"].as_i64().expect("messageCount"),
        "条数应与期望表一致"
    );
    assert_eq!(batch.per_group.len(), 1);
    assert_eq!(
        batch.per_group[0].group_name,
        extract_spec["groupName"].as_str().expect("groupName")
    );

    let messages = extract_spec["messages"].as_array().expect("messages");
    assert_eq!(messages.len(), batch.messages.len());
    for (spec_item, actual) in messages.iter().zip(batch.messages.iter()) {
        match spec_item["dedupeKey"].as_str() {
            Some(expected_key) => {
                assert_eq!(actual.dedupe_key, expected_key, "有 serverId 的消息用 s: 口径")
            }
            None => {
                // 无 serverId 的消息走本地键，只对前缀与页码后缀
                assert!(actual
                    .dedupe_key
                    .starts_with(spec_item["dedupeKeyPrefix"].as_str().expect("prefix")));
                assert!(actual
                    .dedupe_key
                    .ends_with(spec_item["dedupeKeySuffix"].as_str().expect("suffix")));
            }
        }
        assert_eq!(
            actual.sent_at_utc,
            spec_item["sentAtUtc"].as_str().expect("sentAtUtc")
        );
        let text = spec_item["textSample"].as_str().expect("textSample");
        assert!(actual.text.contains(text), "文本应能对上：{}", actual.text);
    }

    // 4) 负例：非消息库 + 缺列报错码
    let non_message = dir.join("contact.db");
    let conn = Connection::open(&non_message).expect("建库");
    conn.execute_batch("CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT);")
        .expect("建表");
    drop(conn);
    let empty = extract::extract_database(&non_message, &WeChatProbe::default()).expect("不应报错");
    assert_eq!(
        empty.messages.len() as i64,
        spec["negativeCases"]["nonMessageDatabase"]["messageCount"]
            .as_i64()
            .expect("messageCount")
    );
    assert_eq!(
        empty.per_group.len() as i64,
        spec["negativeCases"]["nonMessageDatabase"]["groupCount"]
            .as_i64()
            .expect("groupCount")
    );

    let broken = dir.join("broken.db");
    {
        use md5::Digest;
        let digest = md5::Md5::digest(b"1@chatroom");
        let table = format!("Msg_{digest:x}");
        let conn = Connection::open(&broken).expect("建库");
        conn.execute_batch(&format!(
            "CREATE TABLE contact (local_id INTEGER PRIMARY KEY, username TEXT);
         INSERT INTO contact VALUES(1, '1@chatroom');
             CREATE TABLE {table} (local_id INTEGER PRIMARY KEY, create_time INTEGER);"
        ))
        .expect("建表");
    }
    let error = extract::extract_database(&broken, &WeChatProbe::default()).expect_err("应报缺列");
    assert_eq!(
        error.code.as_text(),
        spec["negativeCases"]["missingColumn"]["code"]
            .as_str()
            .expect("code")
    );
    assert!(error
        .detail
        .unwrap_or_default()
        .contains(spec["negativeCases"]["missingColumn"]["detailMentionsColumn"]
            .as_str()
            .expect("column")));

    // 5) 红线：期望表本身不含任何密钥字样
    let text = EXPECTED_JSON.to_lowercase();
    assert!(!text.contains("sk-"), "夹具不得含密钥");
    assert!(!text.contains("api_key"), "夹具不得含密钥");
    assert!(!text.contains("bearer"), "夹具不得含鉴权字样");

    let _ = std::fs::remove_dir_all(&dir);
}


#[test]
fn 分库读取按授权与时间筛选并覆盖五千条之后() {
    use md5::Digest;
    use wepulse_lib::domain::model::ReadRequest;
    let dir = temp_dir("selection");
    let (path, id) = build_fixture(&dir);
    let table = format!("Msg_{:x}", md5::Md5::digest(id.as_bytes()));
    let other = format!("Msg_{:x}", md5::Md5::digest(b"2@chatroom"));
    let direct = format!("Msg_{:x}", md5::Md5::digest(b"friend"));
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(&format!("DROP TABLE contact;
        CREATE TABLE {other}(irrelevant TEXT);
        CREATE TABLE {direct}(local_id INTEGER PRIMARY KEY,create_time INTEGER,message_content TEXT);
        INSERT INTO {direct} VALUES(1,1234,'friend:'||char(10)||'明天发我');
        CREATE TABLE Msg_unresolved(irrelevant TEXT);
        WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<5001)
        INSERT INTO {table}(local_id,create_time,message_content,local_type)
        SELECT 200+n,unixepoch('2026-12-12')+n,'样本',1 FROM ids;")).unwrap();
    drop(conn);
    let contact = dir.join("contact.db");
    let conn = Connection::open(&contact).unwrap();
    conn.execute_batch(&format!("CREATE TABLE contact(username TEXT);
        INSERT INTO contact VALUES('{id}'),('2@chatroom'),('friend');")).unwrap();
    drop(conn);
    let contacts = extract::contacts_of(&[contact]).unwrap();
    let discovered = extract::groups_with_contacts(&Connection::open(&path).unwrap(), &contacts).unwrap();
    assert_eq!(discovered.len(), 3);
    let peer = extract::extract_requested(&path, &ReadRequest::new(vec!["friend".into()]), &contacts).unwrap();
    assert_eq!(peer.messages.len(), 1);
    assert_eq!(peer.messages[0].text, "friend:\n明天发我");
    let mut request = ReadRequest::new(vec![id]);
    request.from_utc = Some("2026-12-12T00:00:00Z".into());
    let all = extract::extract_requested(&path, &request, &contacts).unwrap();
    assert_eq!(all.messages.len(), 5001);
    request.to_utc = Some("2026-12-12T00:00:01Z".into());
    assert_eq!(extract::extract_requested(&path, &request, &contacts).unwrap().messages.len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}
