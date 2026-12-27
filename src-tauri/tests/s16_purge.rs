//! S16「移除群」的**独立断言**（QA 侧资产，与 `tests/group_purge.rs` 互补而非重复）。
//!
//! `group_purge.rs`（工程师侧）已经锁了「三档删什么」的正面结论；本文件锁它**没覆盖**的四件事：
//! 1. **隔离性**：移除一个群不得动到别的群的待办/原文/缺口/排队；
//! 2. **派生数据清理链路**：`derived` 必须把覆盖行、未解决缺口、排队外发一起清掉；
//! 3. **关联数据一致性**：删机器待办时 `todo_source` / `todo_event` 一并清；手工待办的来源与事件保留；
//! 4. **预览与执行同源**：`groups_purge_preview` 的四项取数与实际执行范围一致（含 `runs` 的 LIKE 边界）。
//!
//! 另记录一条**口径待产品确认**：`derived` 目前把 `origin='rebuilt'`（从原话补建）当机器衍生一起删，
//! 见 `purge_derived把补建待办当衍生一起删_口径待确认`。
//!
//! 全部为合成数据，不含真实聊天内容与密钥。

use wepulse_lib::config::Preset;
use wepulse_lib::domain::model::{RawMessage, SourceKind};
use wepulse_lib::ipc::cmd_group::purge_group;
use wepulse_lib::state::AppState;
use wepulse_lib::store::db::Db;
use wepulse_lib::store::{coverage_repo, group_repo, message_repo, queue_repo, todo_repo};

const ACCOUNT: &str = "acc-s16";
const G1: &str = "g-s16-1";
const G2: &str = "g-s16-2";

fn state(name: &str) -> AppState {
    // 避免测试环境里残留的密钥影响客户端构造（不读取、不回显任何密钥值）
    std::env::remove_var("WEPULSE_API_KEY");
    let db = Db::in_memory().expect("内存库应可建");
    let preset = Preset::load().expect("预置应可解析");
    AppState::new(db, preset, std::env::temp_dir().join(name))
}

fn message(group: &str, key: &str, text: &str) -> RawMessage {
    RawMessage {
        server_id: Some(key.to_string()),
        group_id: group.to_string(),
        group_name: format!("群{group}"),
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

/// 直接写一条待办（只填必填列，够断言 origin 差异即可）。
fn insert_todo(state: &AppState, id: &str, group: &str, origin: &str) {
    state
        .db
        .with(|conn| {
            conn.execute(
                "INSERT INTO todo(id, account_id, group_id, title, origin, owner_kind, status,
                                  bucket, dedupe_hash, sort_key, created_at, updated_at, last_action_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'me', 'open', 'mine', ?6, 1.0,
                         '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z')",
                rusqlite::params![
                    id,
                    ACCOUNT,
                    group,
                    format!("任务{id}"),
                    origin,
                    format!("hash-{id}")
                ],
            )?;
            Ok(())
        })
        .expect("写待办");
}

/// 给待办挂一条来源与一条事件（用于验证删除时是否留下孤儿行）。
fn attach_source_and_event(state: &AppState, todo_id: &str, msg_key: &str) {
    state
        .db
        .with(|conn| {
            conn.execute(
                "INSERT INTO todo_source(todo_id, msg_id, msg_dedupe_key, role, added_at)
                 VALUES (?1, NULL, ?2, 'primary', '2026-12-11T10:00:00Z')",
                rusqlite::params![todo_id, msg_key],
            )?;
            conn.execute(
                "INSERT INTO todo_event(todo_id, kind, at, payload)
                 VALUES (?1, 'created', '2026-12-11T10:00:00Z', '{}')",
                [todo_id],
            )?;
            Ok(())
        })
        .expect("挂来源与事件");
}

fn orphan_sources(state: &AppState, todo_id: &str) -> i64 {
    state
        .db
        .with(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM todo_source WHERE todo_id = ?1",
                [todo_id],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .expect("数来源")
}

fn orphan_events(state: &AppState, todo_id: &str) -> i64 {
    state
        .db
        .with(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM todo_event WHERE todo_id = ?1",
                [todo_id],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .expect("数事件")
}

/// 两个群各有一套数据（消息 / 机器待办 / 手工待办 / 缺口 / 覆盖 / 排队）。
fn seed_two_groups(name: &str) -> AppState {
    let state = state(name);
    state.set_account(ACCOUNT);
    group_repo::upsert_discovered(
        &state.db,
        ACCOUNT,
        &[
            (G1.to_string(), "项目群".to_string(), Some(12)),
            (G2.to_string(), "另一个群".to_string(), Some(8)),
        ],
    )
    .expect("写群");
    group_repo::apply_selection(&state.db, ACCOUNT, G1, Some(true), None, None, None).expect("选 g1");
    group_repo::apply_selection(&state.db, ACCOUNT, G2, Some(true), None, None, None).expect("选 g2");

    message_repo::insert_batch(
        &state.db,
        ACCOUNT,
        &[
            message(G1, "1001", "小寇，明天上午十点前把周报发群里"),
            message(G2, "2001", "小寇，下午三点前把预算表发群里"),
        ],
    )
    .expect("写消息");

    insert_todo(&state, "t1-machine", G1, "assigned");
    insert_todo(&state, "t1-manual", G1, "manual");
    insert_todo(&state, "t2-manual", G2, "manual");
    attach_source_and_event(&state, "t1-machine", "s:1001");
    attach_source_and_event(&state, "t1-manual", "s:1001");
    attach_source_and_event(&state, "t2-manual", "s:2001");

    coverage_repo::advance(
        &state.db,
        ACCOUNT,
        "builtin",
        G1,
        Some("2026-12-01T00:00:00Z"),
        "2026-12-11T00:00:00Z",
    )
    .expect("写 g1 覆盖");
    coverage_repo::advance(
        &state.db,
        ACCOUNT,
        "builtin",
        G2,
        Some("2026-12-01T00:00:00Z"),
        "2026-12-11T00:00:00Z",
    )
    .expect("写 g2 覆盖");
    coverage_repo::add_gap(&state.db, ACCOUNT, G1, "2026-12-05T00:00:00Z", "2026-12-06T00:00:00Z", "WX_DB_LOCKED")
        .expect("写 g1 缺口");
    coverage_repo::add_gap(&state.db, ACCOUNT, G2, "2026-12-05T00:00:00Z", "2026-12-06T00:00:00Z", "WX_DB_LOCKED")
        .expect("写 g2 缺口");

    let msg1 = message_repo::id_of_key(&state.db, "s:1001").expect("查消息").expect("存在");
    queue_repo::enqueue(&state.db, msg1, G1, Some("run-1")).expect("入队");
    state
}

/// S16 隔离性：移除 g1 不得动 g2 的任何数据。
#[test]
fn 移除一个群不影响另一个群的数据() {
    let state = seed_two_groups("wepulse-s16-isolation");
    let result = purge_group(&state, G1, "derived").expect("移除 g1");
    assert_eq!(result.purged.todos, 1, "只删 g1 的机器待办");
    assert_eq!(result.purged.messages, 1, "只删 g1 的 1 条原文");

    // g1：群行没了，机器待办没了，手工待办还在
    assert!(group_repo::get(&state.db, ACCOUNT, G1).expect("查 g1").is_none());
    assert_eq!(todo_repo::count_by_group(&state.db, G1).expect("数 g1 待办"), 1);
    // g2：待办 / 原文 / 缺口 / 覆盖 / 排队全部原样
    assert_eq!(todo_repo::count_by_group(&state.db, G2).expect("数 g2 待办"), 1);
    assert_eq!(message_repo::count_by_group(&state.db, G2).expect("数 g2 原文"), 1);
    assert_eq!(
        coverage_repo::gap_total_of_group(&state.db, ACCOUNT, G2).expect("g2 缺口"),
        1,
        "别的群的缺口不能被顺手清掉"
    );
    assert!(
        coverage_repo::get(&state.db, ACCOUNT, G2).expect("查 g2 覆盖").is_some(),
        "别的群的覆盖要留着"
    );
    assert!(
        group_repo::get(&state.db, ACCOUNT, G2).expect("查 g2").is_some(),
        "别的群不能被一起移除"
    );
}

/// `derived` 必须把「派生数据」清干净：覆盖行、未解决缺口、排队外发。
#[test]
fn derived把覆盖缺口与排队外发一起清掉() {
    let state = seed_two_groups("wepulse-s16-derived-dataclean");
    assert_eq!(queue_repo::pending_count(&state.db).expect("排队前"), 1);
    assert!(coverage_repo::get(&state.db, ACCOUNT, G1).expect("查覆盖").is_some());

    purge_group(&state, G1, "derived").expect("移除 g1");

    assert!(
        coverage_repo::get(&state.db, ACCOUNT, G1).expect("查 g1 覆盖").is_none(),
        "derived 应清掉该群覆盖行"
    );
    assert_eq!(
        coverage_repo::gap_total_of_group(&state.db, ACCOUNT, G1).expect("g1 缺口"),
        0,
        "derived 应清掉该群未解决缺口"
    );
    assert_eq!(
        queue_repo::pending_count(&state.db).expect("排队后"),
        0,
        "derived 应清掉该群排队中的外发"
    );
}

/// 关联一致性：删机器待办时不许留 `todo_source` / `todo_event` 孤儿行；手工待办的来源与事件保留。
#[test]
fn derived删待办不留来源与事件孤儿行() {
    let state = seed_two_groups("wepulse-s16-orphan");
    assert_eq!(orphan_sources(&state, "t1-machine"), 1);
    assert_eq!(orphan_events(&state, "t1-machine"), 1);

    purge_group(&state, G1, "derived").expect("移除 g1");

    assert_eq!(orphan_sources(&state, "t1-machine"), 0, "机器待办删了，来源不能留孤儿");
    assert_eq!(orphan_events(&state, "t1-machine"), 0, "机器待办删了，事件不能留孤儿");
    assert_eq!(orphan_sources(&state, "t1-manual"), 1, "手工待办的来源必须留着");
    assert_eq!(orphan_events(&state, "t1-manual"), 1, "手工待办的事件必须留着");
}

/// 预览与执行同源：`groups_purge_preview` 的四项取数口径。
///
/// 预览是「会处理的范围」，`todos` 含手工待办（执行 `derived` 时只删机器待办），
/// 所以这里断言 **预览 ≥ 实际删除**，并要求 `messages` 精确相等、`gaps` 只算本群。
#[test]
fn 预览四项取数与执行范围同源() {
    let state = seed_two_groups("wepulse-s16-preview");
    coverage_repo::start_run(&state.db, "run-9", Some(ACCOUNT), "manual", &[G1.to_string()])
        .expect("写 run");

    let preview_todos = todo_repo::count_by_group(&state.db, G1).expect("预览待办");
    let preview_messages = message_repo::count_by_group(&state.db, G1).expect("预览原文");
    let preview_gaps = coverage_repo::gap_total_of_group(&state.db, ACCOUNT, G1).expect("预览缺口");
    let preview_runs =
        coverage_repo::run_count_for_groups(&state.db, ACCOUNT, &[G1.to_string()]).expect("预览 runs");

    assert_eq!(preview_todos, 2, "预览里的待办含手工与机器各 1 条");
    assert_eq!(preview_messages, 1);
    assert_eq!(preview_gaps, 1, "缺口只算本群（g2 也有一条，不能算进来）");
    assert_eq!(preview_runs, 1, "只算包含该群的读取运行");

    let result = purge_group(&state, G1, "derived").expect("移除 g1");
    assert_eq!(result.purged.messages, preview_messages, "原文删除数应与预览一致");
    assert!(
        result.purged.todos <= preview_todos,
        "实际删待办数不能超过预览范围：删 {} > 预览 {}",
        result.purged.todos,
        preview_todos
    );
}

/// `none` 之后该群不再进入读取目标（群行删除），但待办/原文/覆盖按契约保留。
#[test]
fn none之后不再进读取目标但数据保留() {
    let state = seed_two_groups("wepulse-s16-none");
    purge_group(&state, G1, "none").expect("移除 g1");

    let listed: Vec<String> = group_repo::list_for(&state.db, ACCOUNT)
        .expect("列群")
        .into_iter()
        .map(|row| row.id)
        .collect();
    assert!(!listed.contains(&G1.to_string()), "移除的群不能再出现在列表里");
    let selected: Vec<String> = group_repo::selected_for(&state.db, ACCOUNT)
        .expect("列已选")
        .into_iter()
        .map(|row| row.id)
        .collect();
    assert!(
        !selected.contains(&G1.to_string()),
        "移除的群不能再进读取目标（selected 列表）"
    );

    assert_eq!(todo_repo::count_by_group(&state.db, G1).expect("数待办"), 2, "none 保留待办");
    assert_eq!(message_repo::count_by_group(&state.db, G1).expect("数原文"), 1, "none 保留原文");
}

/// `derived` 把 `origin='rebuilt'`（从原话补建）按**机器衍生**一起删 —— **口径已定稿**。
///
/// 定稿理由（工程师 `7b81dd3` 回述，QA 复核后接受）：`rebuilt` 来源是 `todo_rebuild_from_message`
/// （从某条消息原文重建），不是用户手写内容；而 `derived` 恰恰要删原文，留着 rebuilt 待办会变成
/// 「点开原话已被清掉」的孤儿。**用户手工只有 `origin='manual'`**（`todo_create_manual`），
/// 所以过滤条件是 `origin <> 'manual'`。若产品后续改主意要保 rebuilt，改一处 SQL 常量即可。
#[test]
fn purge_derived把补建待办当机器衍生一起删() {
    let state = seed_two_groups("wepulse-s16-rebuilt");
    insert_todo(&state, "t1-rebuilt", G1, "rebuilt");

    let result = purge_group(&state, G1, "derived").expect("移除 g1");
    assert_eq!(result.purged.todos, 2, "机器生成的 1 条 + 补建的 1 条，一起删");

    let left: Vec<String> = todo_repo::list(&state.db, None, true, 50, 0)
        .expect("列待办")
        .0
        .into_iter()
        .map(|item| item.id)
        .collect();
    assert!(left.contains(&"t1-manual".to_string()), "手工待办必须留着");
    assert!(!left.contains(&"t1-rebuilt".to_string()), "补建待办按机器衍生一并删除");
}
