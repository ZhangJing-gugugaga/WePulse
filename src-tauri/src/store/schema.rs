//! 迁移 DDL：设计文档 4.1 全量落地。
//!
//! 纪律：`PRAGMA user_version` 只增不减；DDL 全部 `IF NOT EXISTS`，迁移可重复执行。

use rusqlite::Connection;

/// 当前迁移版本。
pub const SCHEMA_VERSION: i64 = 11;

// MD5 只用于兼容图片缓存的文件编号。权限和可见性始终通过原记录校验。
pub(crate) fn index_image(conn: &Connection, handle: &str, bytes: &[u8]) -> rusqlite::Result<()> {
    use md5::Digest;
    conn.prepare_cached("INSERT INTO library_image(handle,md5) VALUES(?1,?2)")?
        .execute((handle, format!("{:x}", md5::Md5::digest(bytes))))?;
    Ok(())
}

/// 执行迁移（幂等）。
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "foreign_keys", true)?;
    let tx = conn.unchecked_transaction()?;
    let current: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    // v3 的群、读取进度和文章各自只有全局主键。旧表、触发器与新表在同一事务内切换。
    let mut legacy = Vec::new();
    if current < 4 {
        for table in ["chat_group", "scan_coverage", "article_summary"] {
            let old: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name='account_id' AND pk=0)",
                [table], |r| r.get(0),
            )?;
            if old {
                if table == "article_summary" {
                    tx.execute_batch(
                        "DROP TRIGGER IF EXISTS article_message_deleted;
                         DROP TRIGGER IF EXISTS article_message_withdrawn;
                         DROP INDEX IF EXISTS idx_article_account_time;
                         DROP INDEX IF EXISTS idx_article_status;",
                    )?;
                }
                tx.execute_batch(&format!("ALTER TABLE {table} RENAME TO {table}_v3"))?;
                legacy.push(table);
            }
        }
    }

    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

         CREATE TABLE IF NOT EXISTS setting (
           key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

         CREATE TABLE IF NOT EXISTS account (
           id TEXT PRIMARY KEY, display_name TEXT NOT NULL, wx_version TEXT,
           storage_root TEXT, detected_at TEXT NOT NULL, last_ok_read_at TEXT);

         CREATE TABLE IF NOT EXISTS chat_group (
           id TEXT NOT NULL, account_id TEXT NOT NULL, name TEXT NOT NULL, remark TEXT,
           member_count INTEGER, selected INTEGER NOT NULL DEFAULT 0,
           paused INTEGER NOT NULL DEFAULT 0, policy TEXT NOT NULL DEFAULT 'all',
           my_aliases TEXT NOT NULL DEFAULT '[]',
           first_seen_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(account_id, id));

         CREATE TABLE IF NOT EXISTS msg (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           account_id TEXT NOT NULL, group_id TEXT NOT NULL,
           source TEXT NOT NULL,
           dedupe_key TEXT NOT NULL, server_id TEXT, local_key TEXT,
           sent_at TEXT NOT NULL,
           sent_at_utc TEXT NOT NULL,
           sender_id TEXT, sender_name TEXT,
           type_code INTEGER NOT NULL, type_full INTEGER,
           is_system INTEGER NOT NULL DEFAULT 0, is_pat INTEGER NOT NULL DEFAULT 0,
           text TEXT NOT NULL, text_decoded INTEGER NOT NULL DEFAULT 1,
           quote_msg_key TEXT, withdraw_at TEXT, raw_meta TEXT,
           inserted_at TEXT NOT NULL,
           UNIQUE(account_id, dedupe_key));
         CREATE INDEX IF NOT EXISTS idx_msg_group_time ON msg(group_id, sent_at_utc);
         CREATE INDEX IF NOT EXISTS idx_msg_time ON msg(sent_at_utc);
         CREATE INDEX IF NOT EXISTS idx_msg_account_time ON msg(account_id, sent_at_utc DESC, id DESC);
         CREATE INDEX IF NOT EXISTS idx_msg_account_group_time ON msg(account_id, group_id, sent_at_utc DESC, id DESC);

         CREATE TABLE IF NOT EXISTS library_search (
           id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL,
           group_id TEXT NOT NULL, keyword TEXT NOT NULL, searched_at TEXT NOT NULL,
           UNIQUE(account_id,group_id,keyword));
         CREATE TRIGGER IF NOT EXISTS clear_chat_searches AFTER DELETE ON chat_group
         BEGIN
           DELETE FROM library_search WHERE account_id=OLD.account_id AND group_id=OLD.id AND group_id<>'';
         END;
         CREATE TRIGGER IF NOT EXISTS revoke_chat_searches AFTER UPDATE OF selected,paused,policy ON chat_group
         WHEN NEW.selected=0 OR NEW.paused=1 OR NEW.policy IN ('paused','intelOnly')
         BEGIN
           DELETE FROM library_search WHERE account_id=OLD.account_id AND group_id=OLD.id AND group_id<>'';
         END;
         CREATE TABLE IF NOT EXISTS library_directory (
           account_id TEXT NOT NULL, room TEXT NOT NULL, username TEXT NOT NULL,
           display_name TEXT NOT NULL, kind TEXT NOT NULL, nickname TEXT NOT NULL,
           remark TEXT NOT NULL, alias TEXT NOT NULL, room_name TEXT NOT NULL, updated_at TEXT NOT NULL,
           PRIMARY KEY(account_id,room,username));
         CREATE TRIGGER IF NOT EXISTS clear_directory_members AFTER DELETE ON chat_group
         BEGIN
           DELETE FROM library_directory WHERE account_id=OLD.account_id AND room=OLD.id AND room<>'';
         END;
         CREATE TRIGGER IF NOT EXISTS revoke_directory_members AFTER UPDATE OF selected,paused,policy ON chat_group
         WHEN NEW.selected=0 OR NEW.paused=1 OR NEW.policy IN ('paused','intelOnly')
         BEGIN
           DELETE FROM library_directory WHERE account_id=OLD.account_id AND room=OLD.id AND room<>'';
         END;
         CREATE TABLE IF NOT EXISTS library_room_pin (
           account_id TEXT NOT NULL, room TEXT NOT NULL, server_id TEXT NOT NULL,
           position INTEGER NOT NULL, updated_at TEXT NOT NULL,
           PRIMARY KEY(account_id,room,server_id),
           FOREIGN KEY(account_id,room) REFERENCES chat_group(account_id,id) ON DELETE CASCADE);
         CREATE TRIGGER IF NOT EXISTS revoke_room_pins AFTER UPDATE OF selected,paused,policy ON chat_group
         WHEN NEW.selected=0 OR NEW.paused=1 OR NEW.policy IN ('paused','intelOnly')
         BEGIN
           DELETE FROM library_room_pin WHERE account_id=OLD.account_id AND room=OLD.id;
         END;
         CREATE TABLE IF NOT EXISTS library_archive (
           account_id TEXT NOT NULL, section TEXT NOT NULL, entry_id TEXT NOT NULL,
           stamp INTEGER NOT NULL, author TEXT NOT NULL, username TEXT NOT NULL,
           search TEXT NOT NULL, record TEXT NOT NULL,
           PRIMARY KEY(account_id,section,entry_id));
         CREATE INDEX IF NOT EXISTS idx_archive_time ON library_archive(account_id,section,stamp DESC,entry_id);
         CREATE TABLE IF NOT EXISTS library_media (
           account_id TEXT NOT NULL, section TEXT NOT NULL, entry_id TEXT NOT NULL,
           handle TEXT NOT NULL PRIMARY KEY, content BLOB NOT NULL,
           FOREIGN KEY(account_id,section,entry_id) REFERENCES library_archive(account_id,section,entry_id) ON DELETE CASCADE);
         CREATE INDEX IF NOT EXISTS idx_archive_media ON library_media(account_id,section,entry_id);
         CREATE TABLE IF NOT EXISTS library_image (
           handle TEXT PRIMARY KEY REFERENCES library_media(handle) ON DELETE CASCADE,
           md5 TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS idx_image_md5 ON library_image(md5);
         CREATE TABLE IF NOT EXISTS library_avatar (
           account_id TEXT NOT NULL, room TEXT NOT NULL, username TEXT NOT NULL,
           handle TEXT UNIQUE NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
           PRIMARY KEY(account_id,room,username),
           FOREIGN KEY(account_id,room) REFERENCES chat_group(account_id,id) ON DELETE CASCADE);
         CREATE TRIGGER IF NOT EXISTS revoke_chat_avatars AFTER UPDATE OF selected,paused,policy ON chat_group
         WHEN NEW.selected=0 OR NEW.paused=1 OR NEW.policy IN ('paused','intelOnly')
         BEGIN
           DELETE FROM library_avatar WHERE account_id=OLD.account_id AND room=OLD.id;
         END;
         CREATE TABLE IF NOT EXISTS library_star (
           account_id TEXT NOT NULL, msg_id INTEGER NOT NULL REFERENCES msg(id) ON DELETE CASCADE,
           created_at TEXT NOT NULL, PRIMARY KEY(account_id, msg_id));
         CREATE INDEX IF NOT EXISTS idx_library_star_msg ON library_star(msg_id);

         CREATE TABLE IF NOT EXISTS scan_run (
           id TEXT PRIMARY KEY, account_id TEXT, trigger TEXT NOT NULL,
           group_ids TEXT NOT NULL DEFAULT '[]', range_from TEXT, range_to TEXT,
           started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
           stats TEXT NOT NULL DEFAULT '{}');

         CREATE TABLE IF NOT EXISTS scan_coverage (
           group_id TEXT NOT NULL, account_id TEXT NOT NULL, source TEXT NOT NULL,
           covered_from TEXT, covered_to TEXT, last_ok_at TEXT,
           last_error_code TEXT, last_error_at TEXT,
           cursor_utc TEXT, cursor_server_id TEXT, gap_count INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY(account_id, group_id));

         CREATE TABLE IF NOT EXISTS coverage_gap (
           id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL,
           from_utc TEXT NOT NULL, to_utc TEXT NOT NULL, reason TEXT NOT NULL,
           detected_at TEXT NOT NULL, resolved_at TEXT, account_id TEXT NOT NULL);

         CREATE TABLE IF NOT EXISTS candidate (
           id INTEGER PRIMARY KEY AUTOINCREMENT, msg_id INTEGER NOT NULL,
           group_id TEXT NOT NULL, run_id TEXT, stage TEXT NOT NULL,
           attempt INTEGER NOT NULL DEFAULT 0, error_code TEXT, batch_key TEXT,
           created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(msg_id));
         CREATE INDEX IF NOT EXISTS idx_candidate_stage ON candidate(stage, created_at);

         CREATE TABLE IF NOT EXISTS todo (
           id TEXT PRIMARY KEY, account_id TEXT NOT NULL, group_id TEXT,
           title TEXT NOT NULL, action_text TEXT,
           origin TEXT NOT NULL,
           owner_kind TEXT NOT NULL,
           owner_name TEXT,
           status TEXT NOT NULL,
           bucket TEXT NOT NULL,
           due_at_utc TEXT, due_at_local TEXT,
           due_has_clock INTEGER NOT NULL DEFAULT 0, due_raw TEXT,
           remind_at_utc TEXT, postpone_until_utc TEXT,
           urgency TEXT NOT NULL DEFAULT 'normal',
           priority INTEGER NOT NULL DEFAULT 0, must_read INTEGER NOT NULL DEFAULT 0,
           model_confirmed INTEGER NOT NULL DEFAULT 0, confidence REAL,
           merge_key TEXT, dedupe_hash TEXT NOT NULL,
           pinned_note INTEGER NOT NULL DEFAULT 0, sort_key REAL NOT NULL DEFAULT 0,
           created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
           done_at TEXT, done_by TEXT, last_action_at TEXT NOT NULL,
           archive_before TEXT, merged_into TEXT, closed_reason TEXT);
         CREATE INDEX IF NOT EXISTS idx_todo_bucket ON todo(account_id, bucket, sort_key);
         CREATE INDEX IF NOT EXISTS idx_todo_due ON todo(due_at_utc);
         CREATE UNIQUE INDEX IF NOT EXISTS ux_todo_dedupe ON todo(account_id, dedupe_hash)
           WHERE status NOT IN ('done','closed','rejected','archived');

         CREATE TABLE IF NOT EXISTS todo_source (
           id INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL,
           msg_id INTEGER, msg_dedupe_key TEXT NOT NULL,
           role TEXT NOT NULL,
           quote_text TEXT, sent_at_utc TEXT, added_at TEXT NOT NULL,
           UNIQUE(todo_id, msg_dedupe_key, role));
         CREATE INDEX IF NOT EXISTS idx_todo_source_msg ON todo_source(msg_dedupe_key);

         CREATE TABLE IF NOT EXISTS todo_event (
           id INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL,
           kind TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', at TEXT NOT NULL);

         CREATE INDEX IF NOT EXISTS idx_todo_events ON todo_event(todo_id,id);
         CREATE INDEX IF NOT EXISTS idx_first_review ON todo_event(kind,todo_id) WHERE kind='initial';

         CREATE TABLE IF NOT EXISTS reject_rule (
           id TEXT PRIMARY KEY, account_id TEXT NOT NULL, group_id TEXT,
           kind TEXT NOT NULL,
           pattern TEXT, scope TEXT NOT NULL DEFAULT 'single',
           created_at TEXT NOT NULL, revoked_at TEXT);

         CREATE TABLE IF NOT EXISTS analysis_batch (
           id TEXT PRIMARY KEY, group_id TEXT NOT NULL, batch_key TEXT NOT NULL,
           msg_ids TEXT NOT NULL, status TEXT NOT NULL,
           attempt INTEGER NOT NULL DEFAULT 0, model TEXT, error_code TEXT,
           tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0,
           created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

         CREATE TABLE IF NOT EXISTS usage_counter (
           day TEXT PRIMARY KEY, calls INTEGER NOT NULL DEFAULT 0,
           tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
           est_cost_micro INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);

         CREATE TABLE IF NOT EXISTS notify_log (
           id INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL,
           event TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, fired_at TEXT NOT NULL);

         CREATE TABLE IF NOT EXISTS diag_snapshot (
           id TEXT PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT NOT NULL);",
    )?;

    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS article_summary (
        url TEXT NOT NULL, account_id TEXT NOT NULL, group_id TEXT, msg_id INTEGER,
        title TEXT NOT NULL, official_name TEXT, author TEXT, published_at TEXT,
        digest TEXT, content_excerpt TEXT, summary_json TEXT,
        fetch_status TEXT NOT NULL DEFAULT 'pending', error_note TEXT, fetched_at TEXT,
        summarized_at TEXT, created_at TEXT NOT NULL, PRIMARY KEY(account_id, url)
    );
    CREATE INDEX IF NOT EXISTS idx_article_account_time ON article_summary(account_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_revoke_target ON msg(account_id, group_id, source, quote_msg_key)
        WHERE is_system=1 AND withdraw_at IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS msg_late_revoked AFTER INSERT ON msg
        WHEN NEW.is_system=0 AND NEW.withdraw_at IS NULL AND EXISTS (
            SELECT 1 FROM msg WHERE account_id=NEW.account_id AND group_id=NEW.group_id
            AND source=NEW.source AND quote_msg_key=NEW.dedupe_key AND is_system=1 AND withdraw_at IS NOT NULL)
        BEGIN
            UPDATE msg SET text='',withdraw_at=(SELECT max(withdraw_at) FROM msg
                WHERE account_id=NEW.account_id AND group_id=NEW.group_id AND source=NEW.source
                AND quote_msg_key=NEW.dedupe_key AND is_system=1 AND withdraw_at IS NOT NULL)
                WHERE id=NEW.id;
        END;
    CREATE INDEX IF NOT EXISTS idx_article_status ON article_summary(fetch_status);
    CREATE TRIGGER IF NOT EXISTS article_message_deleted AFTER DELETE ON msg BEGIN
        DELETE FROM article_summary WHERE account_id=OLD.account_id AND msg_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS article_message_withdrawn AFTER UPDATE OF withdraw_at ON msg
    WHEN NEW.withdraw_at IS NOT NULL AND NEW.withdraw_at!='' BEGIN
        DELETE FROM article_summary WHERE account_id=NEW.account_id AND msg_id=NEW.id;
    END;",
    )?;
    for table in legacy {
        tx.execute_batch(&format!(
            "INSERT INTO {table} SELECT * FROM {table}_v3;
             DROP TABLE {table}_v3;"
        ))?;
    }
    if !tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('coverage_gap') WHERE name='account_id')", [], |r| r.get::<_,bool>(0))? {
        // 缺口本身无旧账号字段。仅在旧覆盖和群记录可唯一确定归属时关联，其余保留为未归属。
        tx.execute_batch(
            "ALTER TABLE coverage_gap ADD COLUMN account_id TEXT NOT NULL DEFAULT '';
             UPDATE coverage_gap SET account_id = COALESCE((
                 SELECT MIN(account_id) FROM (
                     SELECT account_id FROM scan_coverage WHERE group_id=coverage_gap.group_id
                     UNION SELECT account_id FROM chat_group WHERE id=coverage_gap.group_id
                 ) WHERE account_id<>'' HAVING COUNT(*)=1
             ), '');
             UPDATE scan_coverage SET gap_count=(
                 SELECT COUNT(*) FROM coverage_gap AS gap WHERE gap.account_id=scan_coverage.account_id
                 AND gap.group_id=scan_coverage.group_id AND gap.resolved_at IS NULL
             );",
        )?;
    }
    tx.execute_batch("CREATE INDEX IF NOT EXISTS idx_gap_account_group ON coverage_gap(account_id,group_id,resolved_at)")?;
    if !tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('msg') WHERE name='reply_ignored')", [], |r| r.get::<_,bool>(0))? {
        tx.execute_batch("ALTER TABLE msg ADD COLUMN reply_ignored INTEGER NOT NULL DEFAULT 0")?;
    }
    if !tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('library_directory') WHERE name='notice_flag')", [], |r| r.get::<_,bool>(0))? {
        tx.execute_batch("ALTER TABLE library_directory ADD COLUMN notice_flag INTEGER CHECK(notice_flag IN (0,1))")?;
    }
    if current < 8 {
        let mut images = tx.prepare(
            "SELECT m.handle,m.content FROM library_media m
             JOIN library_archive a USING(account_id,section,entry_id)
             WHERE NOT EXISTS (SELECT 1 FROM library_image i WHERE i.handle=m.handle)
               AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(a.record) THEN a.record END,'$.media') f
                 WHERE f.value->>'handle'=m.handle AND f.value->>'mime' LIKE 'image/%')",
        )?;
        let mut rows = images.query([])?;
        while let Some(row) = rows.next()? {
            index_image(&tx, &row.get::<_, String>(0)?, &row.get::<_, Vec<u8>>(1)?)?;
        }
    }
    if current < SCHEMA_VERSION {
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    tx.commit()
}

/// 表数量（测试断言用，sqlite 内部表不计）。
pub fn business_table_count(conn: &Connection) -> rusqlite::Result<i64> {
    const TABLES: [&str; 26] = [
        "meta",
        "setting",
        "account",
        "chat_group",
        "msg",
        "scan_run",
        "scan_coverage",
        "coverage_gap",
        "candidate",
        "todo",
        "todo_source",
        "todo_event",
        "reject_rule",
        "article_summary",
        "analysis_batch",
        "usage_counter",
        "notify_log",
        "diag_snapshot",
        "library_star",
        "library_archive",
        "library_media",
        "library_image",
        "library_avatar",
        "library_directory",
        "library_room_pin",
        "library_search",
    ];
    let mut count = 0;
    for table in TABLES {
        let found: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
            [table],
            |row| row.get(0),
        )?;
        count += found;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 迁移可重复执行且表齐全() {
        let conn = Connection::open_in_memory().expect("内存库");
        migrate(&conn).expect("第一次迁移");
        migrate(&conn).expect("第二次迁移（幂等）");
        assert_eq!(business_table_count(&conn).expect("统计表数"), 26);
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("读版本");
        assert_eq!(version, SCHEMA_VERSION);
    }
}
