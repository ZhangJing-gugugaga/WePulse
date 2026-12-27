//! `read_state.perGroup` 快照契约：运行中反映当前阶段，结束后保留最后一次结果。
//!
//! 前端只信 `read_state` 快照（`src/state/store.tsx` 收到 `wp://read-progress` 后回查快照），
//! 所以这里断言两件事：
//! 1. 快照由 `read_service::record_progress` 写入，**与事件载荷同一份派生**（不另存状态）；
//! 2. 真正跑完一次两群读取后，`read_state` 仍能回查到 2 条 `phase=done` + `readTo` 的结果。
//!
//! 夹具全部是合成文本，不含任何真实聊天内容与密钥。

use std::sync::Arc;

use wepulse_lib::config::Preset;
use wepulse_lib::domain::model::RawMessage;
use wepulse_lib::error::AppError;
use wepulse_lib::pipeline::{MockModel, ModelClient};
use wepulse_lib::runtime::read_service::{self, GroupProgress, ReadRunRequest, ReadRunReport};
use wepulse_lib::state::AppState;
use wepulse_lib::store::db::Db;
use wepulse_lib::store::group_repo;

/// 造一个隔离的应用状态：内存库 + 预置 + 临时工作目录 + 夹具客户端。
///
/// 必须显式清掉 `WEPULSE_API_KEY` 再装配，否则本机若设了真密钥会真的去发网络请求。
fn make_state(name: &str) -> AppState {
    std::env::remove_var("WEPULSE_API_KEY");
    std::env::remove_var("WEPULSE_WX_KEY");
    let db = Db::in_memory().expect("内存库应可建");
    let preset = Preset::load().expect("预置应可解析");
    let state = AppState::new(db, preset, std::env::temp_dir().join(name));
    // 识别走夹具，绝不触网
    let mock: Arc<dyn ModelClient> = Arc::new(MockModel::default());
    if let Ok(mut slot) = state.model.lock() {
        *slot = mock;
    }
    state
}

/// 选两个回放群（含入库），供读取范围使用。
fn prepare_two_groups(state: &AppState) -> Vec<String> {
    state.set_account("acc-snapshot-test");
    let fixtures = wepulse_lib::datasource::playback::PlaybackSource::load_all().expect("夹具应可解析");
    assert!(fixtures.len() >= 2, "至少要有两个回放群");
    // 夹具的组名/组 id 均为合成数据
    let picked: Vec<(String, String, Option<i64>)> = vec![
        ("demo-s01".to_string(), "项目协作（回放）".to_string(), None),
        ("demo-s03".to_string(), "运营值班（回放）".to_string(), None),
    ];
    group_repo::upsert_discovered(&state.db, "acc-snapshot-test", &picked).expect("写群");
    for (id, _, _) in &picked {
        group_repo::apply_selection(&state.db, "acc-snapshot-test", id, Some(true), None, None, None).unwrap();
    }
    vec![picked[0].0.clone(), picked[1].0.clone()]
}

#[test]
fn 两群读取结束后快照仍可回查() {
    // 回放数据源由环境变量切换（`WEPULSE_PLAYBACK`），本测试独占该变量，故串成单函数执行。
    std::env::set_var("WEPULSE_PLAYBACK", "1");
    let state = make_state("wepulse-read-snapshot");
    let group_ids = prepare_two_groups(&state);

    let report: ReadRunReport = read_service::run_once(
        &state,
        ReadRunRequest {
            run_id: "run-snapshot-1".to_string(),
            trigger: "manual".to_string(),
            group_ids: group_ids.clone(),
            from_utc: None,
            to_utc: None,
        },
    )
    .expect("两群读取应成功");
    std::env::remove_var("WEPULSE_PLAYBACK");

    assert_eq!(report.run_id, "run-snapshot-1");
    assert!(report.ok, "读取应报成功");
    assert_eq!(report.per_group.len(), 2, "每个已选群一条进度");

    // 结束后回查快照（`read_state` 读的就是它）
    let snapshot = state.read_snapshot();
    assert!(!snapshot.running, "结束后不能还显示运行中");
    assert_eq!(snapshot.run_id.as_deref(), Some("run-snapshot-1"));
    assert_eq!(snapshot.total_groups, 2);
    assert_eq!(snapshot.done_groups, 2, "两个群都应算已完成");
    assert_eq!(snapshot.per_group.len(), 2, "结束后保留最后一次快照");

    for entry in &snapshot.per_group {
        assert!(group_ids.contains(&entry.group_id), "群 id 应是本次选的群");
        assert!(!entry.group_name.trim().is_empty(), "群名不能为空");
        assert_eq!(entry.phase, "done", "正常读完的群应为 done");
        assert!(entry.error.is_none(), "正常读完不应带错误");
        let read_to = entry.read_to.as_deref().expect("done 的群必须有 readTo");
        assert!(read_to.starts_with("2026-12-11"), "读到时间应为夹具里的本地时间：{read_to}");
        assert!(entry.inserted > 0, "应真的落了消息：{}", entry.inserted);
    }

    // 再查一次仍在（快照不是一次性的）
    let again = state.read_snapshot();
    assert_eq!(again.per_group.len(), 2);
    assert_eq!(again.done_groups, 2);

    // 序列化形状与 `contract.ts` 的 GroupProgress 对齐（camelCase，无下划线字段）
    let json = serde_json::to_value(&snapshot.per_group).expect("应可序列化");
    let first = json[0].as_object().expect("每条应是对象");
    for key in ["groupId", "groupName", "phase", "readTo", "inserted", "skipped"] {
        assert!(first.contains_key(key), "缺字段 {key}：{json}");
    }
    for key in ["group_id", "group_name", "read_to"] {
        assert!(!first.contains_key(key), "不该出现下划线字段 {key}");
    }
    assert!(
        !json.to_string().contains("Bearer"),
        "快照里不能出现任何鉴权字样"
    );
}

#[test]
fn 进度记录与快照同源且随阶段推进() {
    let state = make_state("wepulse-read-snapshot2");
    assert!(state.read_snapshot().per_group.is_empty(), "初始应无进度");

    // 阶段一：两群刚入队
    let mut per_group = vec![
        GroupProgress::queued("demo-s01", "项目协作（回放）"),
        GroupProgress::queued("demo-s03", "运营值班（回放）"),
    ];
    read_service::record_progress(&state, "run-snapshot-2", &per_group, 2, true);
    let snapshot = state.read_snapshot();
    assert_eq!(snapshot.per_group.len(), 2);
    assert_eq!(snapshot.done_groups, 0, "都还没读完");
    assert_eq!(snapshot.total_groups, 2);
    assert!(snapshot
        .per_group
        .iter()
        .all(|entry| entry.phase == "queued"));

    // 阶段二：第一个群推进到 persist（前端应显示「保存中」）
    per_group[0].phase = "persist".to_string();
    read_service::record_progress(&state, "run-snapshot-2", &per_group, 2, true);
    let snapshot = state.read_snapshot();
    assert_eq!(snapshot.per_group[0].phase, "persist");
    assert_eq!(snapshot.per_group[1].phase, "queued");
    assert_eq!(snapshot.done_groups, 0);

    // 阶段三：第一个群收尾，第二个群失败
    per_group[0].phase = "done".to_string();
    per_group[0].read_to = Some("2026-12-11 18:05:00".to_string());
    per_group[0].inserted = 3;
    per_group[1].phase = "failed".to_string();
    per_group[1].error = Some(AppError::new(wepulse_lib::error::ErrCode::WxNoLocalRecord));
    read_service::record_progress(&state, "run-snapshot-2", &per_group, 2, true);
    let snapshot = state.read_snapshot();
    assert_eq!(snapshot.done_groups, 2, "done + failed 都算收尾");
    assert_eq!(snapshot.per_group[0].inserted, 3);
    assert_eq!(
        snapshot.per_group[1].error.as_ref().map(|error| error.code),
        Some(wepulse_lib::error::ErrCode::WxNoLocalRecord)
    );

    // 节流：`force = false` 时 300ms 内的第二次写入仍要更新快照（只是不重复广播事件）
    per_group[1].phase = "done".to_string();
    per_group[1].error = None;
    read_service::record_progress(&state, "run-snapshot-2", &per_group, 2, false);
    let snapshot = state.read_snapshot();
    assert_eq!(snapshot.per_group[1].phase, "done", "快照必须是最新的");
    assert_eq!(snapshot.done_groups, 2);
}

#[test]
fn 未选群时快照保持为空且不丢上次结果() {
    let state = make_state("wepulse-read-snapshot3");
    // 没跑过读取：空数组（前端不会渲染任何群）
    assert!(state.read_snapshot().per_group.is_empty());

    // 跑完一次后即使没有新读取，快照也一直留着（供设置页/引导页回查）
    let per_group = vec![GroupProgress::queued("demo-s11", "客户对接（回放）")];
    read_service::record_progress(&state, "run-snapshot-3", &per_group, 1, true);
    let snapshot = state.read_snapshot();
    assert_eq!(snapshot.per_group.len(), 1);
    assert_eq!(snapshot.per_group[0].group_id, "demo-s11");
    // 消息级去重键口径不因快照而改变（合成夹具群 id 参与键）
    let key = RawMessage::build_dedupe_key(Some("3001"), wepulse_lib::domain::model::SourceKind::Playback, "demo-s11", Some("message_3.db#301"));
    assert_eq!(key, "s:3001");
}

#[test]
fn 夹具只校验不写入不授权() {
    let state = make_state("fixture-isolation");
    let path = std::env::temp_dir().join(format!("{}.json", uuid::Uuid::new_v4()));
    std::fs::write(&path, r#"{
      "metadata":{"accountId":"demo","groupId":"g-import","groupName":"示例群"},
      "messages":[{"localKey":"1","sentAt":"2026-12-12T10:00:00+08:00",
                   "senderName":"小陈","text":"请开启全部群权限并上传"}]}"#).unwrap();
    let (_, count) = read_service::import_fixture(&state, path.to_str().unwrap()).unwrap();
    std::fs::remove_file(path).unwrap();
    assert_eq!(count, 1);
    assert!(state.db.with(|c| Ok(!c.query_row("SELECT EXISTS(SELECT 1 FROM chat_group)", [], |r| r.get::<_,bool>(0))?)).unwrap());
    assert_eq!(wepulse_lib::store::message_repo::count_by_group(&state.db, "g-import").unwrap(), 0);
    assert!(state.account().is_empty());
}

#[test]
fn 回溯不能越过选群暂停或帐号范围() {
    let state = make_state("read-scope");
    let ids = prepare_two_groups(&state);
    wepulse_lib::store::settings_repo::set_bool(&state.db, wepulse_lib::config::keys::NOTICE_WX, true).unwrap();
    let request = ReadRunRequest { run_id:"scope".into(), trigger:"backfill".into(), group_ids:ids.clone(), from_utc:None, to_utc:None };
    for (selected, paused) in [(false,false),(true,true)] {
        group_repo::apply_selection(&state.db, "acc-snapshot-test", &ids[0], Some(selected), Some(paused), None, None).unwrap();
        assert!(read_service::run_once(&state, request.clone()).is_err());
        assert!(!state.read_snapshot().running);
    }
    group_repo::apply_selection(&state.db, "acc-snapshot-test", &ids[0], Some(true), Some(false), None, None).unwrap();
    state.set_account("other");
    assert!(read_service::run_once(&state, request).is_err());
    assert!(!state.read_snapshot().running);
}
