//! S16「移除群」三态与预览取数口径（`purge=none/derived/all`）。
//!
//! 为什么必须单独锁：这是**数据安全**路径 —— 选错一档就是用户的待办被删掉。
//! 契约（设计文档 5.1）：
//! - `none`：只停止后续读取与处理，**保留**已有待办与原文；
//! - `derived`：清原文 + 覆盖/缺口 + 排队，删机器生成的待办，**保留手工待办**；
//! - `all`：在 derived 之上再删剩下的（含手工）待办。
//!
//! 全部为合成数据，不含真实聊天内容与密钥。

use wepulse_lib::config::Preset;
use wepulse_lib::domain::model::{RawMessage, SourceKind};
use wepulse_lib::ipc::cmd_group::purge_group;
use wepulse_lib::state::AppState;
use wepulse_lib::store::db::Db;
use wepulse_lib::store::{coverage_repo, group_repo, message_repo};

const ACCOUNT: &str = "acc-purge-test";
const GROUP: &str = "g-purge";

fn state(name: &str) -> AppState {
    std::env::remove_var("WEPULSE_API_KEY");
    let db = Db::in_memory().expect("内存库应可建");
    let preset = Preset::load().expect("预置应可解析");
    AppState::new(db, preset, std::env::temp_dir().join(name))
}

fn message() -> RawMessage {
    RawMessage {
        server_id: Some("7001".to_string()),
        group_id: GROUP.to_string(),
        group_name: "项目群".to_string(),
        sent_at: "2026-12-11T18:00:00+08:00".to_string(),
        sent_at_utc: "2026-12-11T10:00:00Z".to_string(),
        sender_id: None,
        sender_name: Some("张三".to_string()),
        type_code: 1,
        type_full: None,
        is_system: false,
        is_pat: false,
        text: "小寇，明天上午十点前把周报发群里".to_string(),
        text_decoded: true,
        quote_key: None,
        withdraw_at: None,
        dedupe_key: "s:7001".to_string(),
        source: SourceKind::Builtin,
        local_key: None,
    }
}

/// 直接写一条待办（只填必填列，够断言 origin 差异即可）。
fn insert_todo(state: &AppState, id: &str, origin: &str) {
    state
        .db
        .with(|conn| {
            conn.execute(
                "INSERT INTO todo(id, account_id, group_id, title, origin, owner_kind, status,
                                  bucket, dedupe_hash, sort_key, created_at, updated_at, last_action_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'me', 'open', 'mine', ?6, 1.0,
                         '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z')",
                rusqlite::params![id, ACCOUNT, GROUP, format!("任务{id}"), origin, format!("hash-{id}")],
            )?;
            Ok(())
        })
        .expect("写待办");
}

/// 造一个带「1 条消息 + 2 条待办（机器 + 手工）+ 1 条未解决缺口」的群。
fn seed(name: &str) -> AppState {
    let state = state(name);
    state.set_account(ACCOUNT);
    group_repo::upsert_discovered(
        &state.db,
        ACCOUNT,
        &[(GROUP.to_string(), "项目群".to_string(), Some(12))],
    )
    .expect("写群");
    message_repo::insert_batch(&state.db, ACCOUNT, &[message()]).expect("写消息");
    insert_todo(&state, "todo-machine", "assigned");
    insert_todo(&state, "todo-manual", "manual");
    coverage_repo::add_gap(
        &state.db, ACCOUNT,
        GROUP,
        "2026-12-10T00:00:00Z",
        "2026-12-11T00:00:00Z",
        "WX_DB_LOCKED",
    )
    .expect("写缺口");
    state
}

fn todo_ids(state: &AppState) -> Vec<String> {
    state
        .db
        .with(|conn| {
            let mut stmt = conn.prepare("SELECT id FROM todo ORDER BY id")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
        .expect("列待办")
}

fn message_count(state: &AppState) -> i64 {
    state
        .db
        .with(|conn| {
            Ok(conn.query_row("SELECT COUNT(*) FROM msg", [], |row| row.get::<_, i64>(0))?)
        })
        .expect("数消息")
}

#[test]
fn purge_none只停处理不动数据() {
    let state = seed("wepulse-purge-none");
    let result = purge_group(&state, GROUP, "none").expect("移除");

    assert_eq!(result.purged.todos, 0, "none 不该删待办");
    assert_eq!(result.purged.messages, 0, "none 不该删原文");
    assert_eq!(todo_ids(&state), vec!["todo-machine", "todo-manual"]);
    assert_eq!(message_count(&state), 1);
}

#[test]
fn purge_derived清原文与机器待办但留手工() {
    let state = seed("wepulse-purge-derived");
    let result = purge_group(&state, GROUP, "derived").expect("移除");

    assert_eq!(result.purged.todos, 1, "只删机器生成的那 1 条");
    assert_eq!(result.purged.messages, 1, "derived 必须清原文");
    assert_eq!(todo_ids(&state), vec!["todo-manual"], "手工待办必须留着");
    assert_eq!(message_count(&state), 0, "原文应已清空");
}

#[test]
fn purge_all连手工待办一起删() {
    let state = seed("wepulse-purge-all");
    let result = purge_group(&state, GROUP, "all").expect("移除");

    assert_eq!(result.purged.todos, 2);
    assert_eq!(result.purged.messages, 1);
    assert!(todo_ids(&state).is_empty());
    assert_eq!(message_count(&state), 0);
}

#[test]
fn 移除后群不再出现在列表里() {
    let state = seed("wepulse-purge-gone");
    purge_group(&state, GROUP, "none").expect("移除");
    assert!(group_repo::get(&state.db, ACCOUNT, GROUP).expect("查群").is_none(), "群行应删除");
    // 再删一次应报 NOT_FOUND，而不是静默成功
    let error = purge_group(&state, GROUP, "none").expect_err("应报找不到");
    assert_eq!(error.code, wepulse_lib::error::ErrCode::NotFound);
}

#[test]
fn purge取值非法要报参数错误() {
    let state = seed("wepulse-purge-invalid");
    let error = purge_group(&state, GROUP, "everything").expect_err("应报参数不合法");
    assert_eq!(error.code, wepulse_lib::error::ErrCode::InvalidArg);
    assert_eq!(todo_ids(&state).len(), 2, "非法参数不能动数据");
}

#[test]
fn 缺口预览只统计本群() {
    let state = seed("wepulse-purge-gap-scope");
    // 另一个群也有一条未解决缺口：不许算进本群预览
    group_repo::upsert_discovered(
        &state.db,
        ACCOUNT,
        &[("g-other".to_string(), "别的群".to_string(), None)],
    )
    .expect("写第二个群");
    coverage_repo::add_gap(
        &state.db, ACCOUNT,
        "g-other",
        "2026-12-09T00:00:00Z",
        "2026-12-10T00:00:00Z",
        "WX_DB_LOCKED",
    )
    .expect("写别的群缺口");

    assert_eq!(
        coverage_repo::gap_total_of_group(&state.db, ACCOUNT, GROUP).expect("本群缺口"),
        1,
        "只算本群未解决缺口"
    );
    assert_eq!(
        coverage_repo::gap_total_of_group(&state.db, ACCOUNT, "g-other").expect("别的群缺口"),
        1
    );
    assert_eq!(
        coverage_repo::gap_total(&state.db, ACCOUNT).expect("全域缺口"),
        2,
        "全域统计仍是两条（设置页总览用）"
    );
}
