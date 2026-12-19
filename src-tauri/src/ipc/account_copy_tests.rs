use super::*;
use crate::{
    config::Preset,
    domain::model::TodoStatus,
    runtime::flow_watch,
    store::{todo_repo, Db},
};
use md5::{Digest, Md5};
use serde_json::Value;
use std::fs;

const ONE: &str = "wxid_directory_a_0001";
const TWO: &str = "wxid_directory_b_0002";
const GROUP: &str = "team00001@chatroom";
const OTHER: &str = "team00002@chatroom";

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let f = Self(std::env::temp_dir().join(format!("wepulse-copy-{}", uuid::Uuid::new_v4())));
        for name in [ONE, TWO] {
            fs::create_dir_all(f.root().join(name).join("db_storage")).unwrap();
        }
        fs::create_dir_all(f.copy().join("db_storage")).unwrap();
        let conn = rusqlite::Connection::open(f.file()).unwrap();
        conn.execute_batch(
            "CREATE TABLE contact(username TEXT, nick_name TEXT);
            CREATE TABLE Name2Id(user_name TEXT);
            INSERT INTO Name2Id VALUES ('sender'),('other');",
        )
        .unwrap();
        for name in [GROUP, OTHER, "private"] {
            conn.execute("INSERT INTO contact VALUES (?1, '同名测试群')", [name])
                .unwrap();
            conn.execute_batch(&format!("CREATE TABLE Msg_{:x} (local_id INTEGER PRIMARY KEY, server_id INTEGER, create_time INTEGER,real_sender_id INTEGER, message_content TEXT);",Md5::digest(name))).unwrap();
        }
        f
    }
    fn root(&self) -> PathBuf {
        self.0.join("xwechat_files")
    }
    fn copy(&self) -> PathBuf {
        self.0.join("export").join(ONE)
    }
    fn file(&self) -> PathBuf {
        self.copy().join("db_storage/message_0.db")
    }
    fn state(&self) -> AppState {
        AppState::new(
            Db::open(&self.0.join("wepulse.db")).unwrap(),
            Preset::load().unwrap(),
            self.0.join("work"),
        )
    }
    fn append(&self, group: &str, msg: &str, offset: i64) {
        let c = rusqlite::Connection::open(self.file()).unwrap();
        c.execute(
            &format!(
                "INSERT INTO Msg_{:x}(create_time,real_sender_id,message_content) VALUES(?1,1,?2)",
                Md5::digest(group)
            ),
            rusqlite::params![chrono::Utc::now().timestamp() + offset, msg],
        )
        .unwrap();
    }
    fn choose(&self, s: &AppState) -> String {
        save_location(s, Some(&self.root()), Some(&self.root().join(ONE))).unwrap();
        account_choices(s, None).unwrap().selected.unwrap()
    }
    fn ticket(&self, s: &AppState, id: &str) -> String {
        let v =
            serde_json::to_value(flow_watch::discover_copy(s, id, self.copy()).unwrap()).unwrap();
        assert_eq!(v["groups"].as_array().unwrap().len(), 2);
        assert_eq!(v["groups"][0]["suffix"], "00001");
        assert!(!v.to_string().contains("wxid_"));
        assert!(!v.to_string().contains("报价"));
        v["groups"][0]["ticket"].as_str().unwrap().to_owned()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run(s: &AppState, op: &str, ticket: Option<&str>) -> AppResult<Value> {
    Ok(serde_json::to_value(flow_watch::run(
        s,
        op,
        None,
        None,
        Some("小林"),
        ticket,
    )?)?)
}

#[test]
fn choice_is_explicit_masked_persistent_and_never_a_login() {
    let f = Fixture::new();
    let s = f.state();
    save_location(&s, Some(&f.root()), None).unwrap();
    let a = account_choices(&s, None).unwrap();
    assert!(a.selected.is_none() && a.entries.len() == 2);
    assert!(!serde_json::to_string(&a).unwrap().contains(ONE));
    assert!(account_choices(&s, Some("../bad")).is_err());
    let id = &a.entries[1].id;
    account_choices(&s, Some(id)).unwrap();
    assert_eq!(selected_directory(&s, id).unwrap(), f.root().join(TWO));
    assert!(!probe_of(&s).account_verified());
    assert!(flow_watch::discover_copy(&s, id, f.copy()).is_err());
    assert!(flow_watch::discover_copy(&s, id, f.root().join(TWO)).is_err());
    drop(s);
    let s = f.state();
    assert_eq!(
        account_choices(&s, None).unwrap().selected.as_ref(),
        Some(id)
    );
    fs::rename(f.root().join(TWO), f.0.join("removed")).unwrap();
    let missing = account_choices(&s, None).unwrap();
    assert!(missing.stale && missing.selected.is_none());
    assert!(selected_directory(&s, id).is_err());
    assert!(!detect_view(&s).unwrap().available);
}

#[test]
fn copy_scopes_history_revisions_retries_and_restart() {
    let f = Fixture::new();
    let s = f.state();
    let id = f.choose(&s);
    f.append(GROUP, "@小林 请提交历史文件", -4 * 86400);
    f.append(GROUP, "@小林，明天上午十点前发新版报价", -90);
    f.append(GROUP, "可以延到中午", -60);
    f.append(OTHER, "@小林 请提交别的群的文件", -50);
    f.append("private", "@小林 请提交私聊文件", -40);
    let expired = f.ticket(&s, &id);
    run(&s, "cancel", None).unwrap();
    assert!(run(&s, "enableCopyHistory", Some(&expired)).is_err());
    let ticket = f.ticket(&s, &id);
    let view = run(&s, "enableCopyHistory", Some(&ticket)).unwrap();
    assert_eq!(view["added"], 1, "{view}");
    assert_eq!(view["lastCount"], 2);
    assert_eq!(view["copy"], true);
    assert_eq!(view["suffix"], "账号目录 …0001 · 群 …00001");
    assert!(account_choices(&s, Some("")).is_err());
    let item = todo_repo::list(&s.db, None, false, 10, 0)
        .unwrap()
        .0
        .remove(0);
    assert!(item.due_at_local.unwrap().contains("T12:00"));
    assert_eq!(
        todo_repo::require(&s.db, &item.id).unwrap().sources.len(),
        2
    );
    todo_repo::set_status(&s.db, &item.id, TodoStatus::Done, Some("user")).unwrap();
    run(&s, "pause", None).unwrap();
    f.append(GROUP, "@小林 请核对清单", -10);
    assert_eq!(run(&s, "check", None).unwrap()["added"], 1);
    drop(s);
    let s = f.state();
    assert_eq!(run(&s, "status", None).unwrap()["paused"], true);
    let old = run(&s, "status", None).unwrap()["through"].clone();
    fs::write(f.file().with_file_name("message_0.db-journal"), b"writing").unwrap();
    let failed = run(&s, "resume", None).unwrap();
    assert!(failed["problem"].is_string());
    assert_eq!(failed["through"], old);
    fs::remove_file(f.file().with_file_name("message_0.db-journal")).unwrap();
    for _ in 0..2 {
        assert_eq!(run(&s, "check", None).unwrap()["added"], 2);
    }
    assert_eq!(
        todo_repo::require(&s.db, &item.id).unwrap().status,
        TodoStatus::Done
    );
    assert_eq!(todo_repo::list(&s.db, None, false, 10, 0).unwrap().1, 1);
    fs::write(f.file().with_file_name("message_1.db"), b"replacement").unwrap();
    assert!(run(&s, "check", None).unwrap()["problem"].is_string());
    run(&s, "stop", None).unwrap();
    assert!(run(&s, "status", None).unwrap()["alias"].is_null());
    assert_eq!(todo_repo::list(&s.db, None, false, 10, 0).unwrap().1, 1);
}

#[test]
fn encrypted_fixture_requires_matching_authorization_and_recovers() {
    use crate::datasource::wechat::page_cipher::{encrypt_database_for_fixture, RESERVE};
    use rusqlite::ffi;

    let f = Fixture::new();
    let s = f.state();
    let id = f.choose(&s);
    f.append(GROUP, "@小林 请核对清单", -30);
    f.append(OTHER, "@小林 请提交其他群的文件", -20);
    {
        let db = rusqlite::Connection::open(f.file()).unwrap();
        let mut reserve = RESERVE as i32;
        // Only the isolated fixture is open here. SQLite copies this integer synchronously.
        let rc = unsafe {
            ffi::sqlite3_file_control(
                db.handle(),
                c"main".as_ptr(),
                ffi::SQLITE_FCNTL_RESERVE_BYTES,
                std::ptr::addr_of_mut!(reserve).cast(),
            )
        };
        assert_eq!(rc, ffi::SQLITE_OK);
        db.execute_batch("VACUUM").unwrap();
    }
    let plain = fs::read(f.file()).unwrap();
    assert_eq!(plain[20], RESERVE as u8);
    let encrypted = encrypt_database_for_fixture(&[0x31; 32], &plain).unwrap();
    fs::write(f.file(), &encrypted).unwrap();
    fs::create_dir_all(&s.work_dir).unwrap();
    let map = s.work_dir.join("wx_keys.json");
    let grant = |byte: &str| {
        let value = serde_json::json!({"message_0.db": byte.repeat(32)});
        fs::write(&map, value.to_string()).unwrap();
    };
    fs::write(&map, "{}").unwrap();
    assert!(flow_watch::discover_copy(&s, &id, f.copy()).is_err());
    grant("32");
    assert!(flow_watch::discover_copy(&s, &id, f.copy()).is_err());
    assert!(run(&s, "status", None).unwrap()["alias"].is_null());
    grant("31");
    let ticket = f.ticket(&s, &id);
    let view = run(&s, "enableCopyHistory", Some(&ticket)).unwrap();
    assert_eq!(view["lastCount"], 1);
    assert_eq!(view["added"], 1);
    fs::write(&map, "{}").unwrap();
    let failed = run(&s, "check", None).unwrap();
    assert!(failed["problem"].is_string());
    assert_eq!(failed["through"], view["through"]);
    grant("31");
    assert!(run(&s, "check", None).unwrap()["problem"].is_null());
    assert_eq!(todo_repo::list(&s.db, None, false, 10, 0).unwrap().1, 1);
    assert_eq!(fs::read(f.file()).unwrap(), encrypted);
    assert_eq!(
        fs::read_dir(s.work_dir.join("snapshot")).unwrap().count(),
        0
    );
}

#[test]
fn no_history_without_opt_in_and_choice_invalidates_preview() {
    let f = Fixture::new();
    let s = f.state();
    let id = f.choose(&s);
    f.append(GROUP, "@小林 请提交昨天记录", -3600);
    let old = f.ticket(&s, &id);
    account_choices(&s, Some("")).unwrap();
    assert!(run(&s, "enableCopy", Some(&old)).is_err());
    let id = f.choose(&s);
    let ticket = f.ticket(&s, &id);
    let v = run(&s, "enableCopy", Some(&ticket)).unwrap();
    assert_eq!(v["added"], 0);
    assert_eq!(v["lastCount"], 0);
    assert!(v["problem"].is_null());
    run(&s, "stop", None).unwrap();
    fs::write(f.file(), vec![42u8; 4096]).unwrap();
    assert!(flow_watch::discover_copy(&s, &id, f.copy()).is_err());
    assert!(run(&s, "status", None).unwrap()["alias"].is_null());
}
