//! 存储迁移与关键约束的集成测试。
//!
//! 覆盖：迁移幂等、业务表齐全、覆盖游标纪律（失败不前移）、去重双体系。

use wepulse_lib::domain::model::{OwnerKind, RawMessage, SourceKind};
use wepulse_lib::store::{coverage_repo, db::Db, message_repo, schema, todo_repo};
use wepulse_lib::domain::merge;

#[test]
fn 迁移可重复执行且表齐全() {
    let db = Db::in_memory().expect("建库");
    // 第二次打开同一个库不会重复建表也不会报错
    db.with(|conn| {
        schema::migrate(conn)?;
        schema::migrate(conn)?;
        let tables = schema::business_table_count(conn)?;
        assert_eq!(tables, 26, "业务表应为 26 张");
        Ok(())
    })
    .expect("迁移");
}

#[test]
fn v10_directory_keeps_contacts_without_guessing_notification_flags() {
    let db = Db::in_memory().unwrap();
    db.with(|conn| {
        conn.execute_batch("ALTER TABLE library_directory DROP COLUMN notice_flag;
            PRAGMA user_version=10;
            INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at)
            VALUES ('me','','peer','示例好友','好友','','','','','now');")?;
        schema::migrate(conn)?;
        schema::migrate(conn)?;
        let contact: (String, Option<bool>) = conn.query_row(
            "SELECT display_name, notice_flag FROM library_directory WHERE username='peer'",
            [], |r| Ok((r.get(0)?, r.get(1)?)))?;
        assert_eq!(contact, ("示例好友".to_string(), None));
        Ok(())
    }).unwrap();
}

#[test]
fn reply_ignore_survives_migration_restart_and_replay() {
    let path = std::env::temp_dir().join(format!("wepulse-review-{}.db", uuid::Uuid::new_v4()));
    {
        let db = Db::open(&path).unwrap();
        db.with(|c| {
            c.execute_batch("ALTER TABLE msg DROP COLUMN reply_ignored; PRAGMA user_version=2;
            INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at) VALUES('p','a','test',1,'now','now');
            INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,type_code,text,inserted_at)
            VALUES('a','p','builtin','k','now','now',1,'排期呢？','now');")?;
            schema::migrate(c)?;
            Ok(())
        }).unwrap();
        message_repo::ignore_reply(&db, "a", 1).unwrap();
    }
    {
        let db = Db::open(&path).unwrap();
        db.with(|c| {
            c.execute_batch("INSERT OR IGNORE INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,type_code,text,inserted_at)
            VALUES('a','p','builtin','k','now','now',1,'排期呢？','now');")?;
            assert_eq!(c.query_row("SELECT reply_ignored FROM msg WHERE id=1",[],|r|r.get::<_,i64>(0))?,1);
            Ok(())
        }).unwrap();
    }
    std::fs::remove_file(path).unwrap();
}

#[test]
fn 覆盖失败不前移游标() {
    let db = Db::in_memory().expect("建库");
    coverage_repo::advance(
        &db,
        "acc",
        "builtin",
        "g1",
        Some("2026-12-01T00:00:00Z"),
        "2026-12-05T00:00:00Z",
    )
    .expect("首次推进");
    coverage_repo::mark_read_error(&db, "acc", "g1", wepulse_lib::error::ErrCode::WxDbLocked).expect("记录失败");
    let row = coverage_repo::get(&db, "acc", "g1").expect("查询").expect("存在");
    assert_eq!(row.covered_to.as_deref(), Some("2026-12-05T00:00:00Z"), "失败不得前移游标");
    assert_eq!(row.last_error_code.as_deref(), Some("WX_DB_LOCKED"));
}

fn message(key: &str, text: &str) -> RawMessage {
    RawMessage {
        server_id: Some(key.to_string()),
        group_id: "g1".to_string(),
        group_name: "项目群".to_string(),
        sent_at: "2026-12-11T18:00:00+08:00".to_string(),
        sent_at_utc: "2026-12-11T10:00:00Z".to_string(),
        sender_id: None,
        sender_name: Some("张三".to_string()),
        type_code: 1,
        type_full: None,
        is_system: false,
        is_pat: false,
        text: text.to_string(),
        text_decoded: true,
        quote_key: None,
        withdraw_at: None,
        dedupe_key: format!("s:{key}"),
        source: SourceKind::Builtin,
        local_key: None,
    }
}

#[test]
fn 消息按去重键幂等落库() {
    let db = Db::in_memory().expect("建库");
    let first = message("100", "小寇，明天十点前发周报");
    let (inserted, skipped) = message_repo::insert_batch(&db, "acc", std::slice::from_ref(&first)).expect("落库");
    assert_eq!((inserted, skipped), (1, 0));
    let (inserted, skipped) = message_repo::insert_batch(&db, "acc", std::slice::from_ref(&first)).expect("重复落库");
    assert_eq!((inserted, skipped), (0, 1), "同一 dedupe_key 第二次必须被忽略");
}

#[test]
fn 待办级去重哈希按群与归属区分() {
    let a = merge::dedupe_hash(Some("g1"), OwnerKind::Me, "交周报");
    let b = merge::dedupe_hash(Some("g1"), OwnerKind::Me, "交周报");
    let c = merge::dedupe_hash(Some("g2"), OwnerKind::Me, "交周报");
    let d = merge::dedupe_hash(Some("g1"), OwnerKind::Other, "交周报");
    assert_eq!(a, b, "同群同归属同标题必须同哈希");
    assert_ne!(a, c, "跨群不同哈希（由跨群候选逻辑单独合并）");
    assert_ne!(a, d, "归属不同不同哈希");
    let found = todo_repo::find_active_by_hash(&db_of(), "acc", &a).expect("查询");
    assert!(found.is_none());
}

fn db_of() -> Db {
    Db::in_memory().expect("建库")
}
