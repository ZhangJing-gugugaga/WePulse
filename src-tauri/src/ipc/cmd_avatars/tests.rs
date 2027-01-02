use super::*;
use crate::{
    config::{keys, Preset},
    store::{settings_repo, Db},
};
use std::sync::atomic::Ordering;

const ROOM: &str = "room@chatroom";
const SRC: &str = "http://wx.qlogo.cn/mmhead/Example_1/132";
fn sample() -> AppState {
    let state = AppState::new(
        Db::in_memory().unwrap(),
        Preset::load().unwrap(),
        std::env::temp_dir(),
    );
    state.set_account("self_1234");
    settings_repo::set_bool(&state.db, keys::NOTICE_WX, true).unwrap();
    state.db.with(|db|{
        db.execute_batch("INSERT INTO chat_group(account_id,id,name,selected,first_seen_at,updated_at)
          VALUES ('self_1234','room@chatroom','Group',1,'',''),('self_1234','private','Peer',1,'','');
          INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at,withdraw_at)
          VALUES ('self_1234','room@chatroom','builtin','1','','','peer',1,'','',NULL),
                 ('self_1234','room@chatroom','builtin','2','','','self',1,'','',NULL),
                 ('self_1234','room@chatroom','builtin','3','','','gone',1,'','','now'),
                 ('self_1234','room@chatroom','import','4','','','not-native',1,'','',NULL),
                 ('self_1234','private','builtin','5','','','private',1,'','',NULL),
                 ('other','room@chatroom','builtin','6','','','hidden',1,'','',NULL);")?;
        Ok(())
    }).unwrap();
    state
}
fn image() -> Vec<u8> {
    Connection::open_in_memory().unwrap().query_row("SELECT X'89504E470D0A1A0A0000000D4948445200000001000000010804000000B51C0C020000000B4944415478DA6364F80F00010501012718E3660000000049454E44AE426082'",[],|r|r.get(0)).unwrap()
}
fn ticket(state: &AppState) -> String {
    let plan = preview(state, "self_1234", ROOM, |_| {
        Ok(BTreeMap::from([("peer".into(), SRC.into())]))
    })
    .unwrap();
    plan["ticket"].as_str().unwrap().into()
}
#[test]
fn only_verified_avatar_paths_and_decodable_small_images() {
    assert_eq!(
        address(SRC).unwrap(),
        "https://wx.qlogo.cn/mmhead/Example_1/132"
    );
    for other in [
        "https://wx.qlogo.cn.attacker.example/mmhead/x",
        "https://wx.qlogo.cn@other.example/mmhead/x",
        "https://wx.qlogo.cn/mmhead/../x",
        "https://wx.qlogo.cn/mmhead/p?text=x",
        "https://wx.qlogo.cn/mmhead/a%0Ab",
        "https://wx.qlogo.cn/mmhead/",
        "file://wx.qlogo.cn/mmhead/x",
        "https://wx.qlogo.cn/other/a",
    ] {
        assert!(address(other).is_none());
    }
    assert_eq!(valid_image(&image()), Some("image/png"));
    assert!(valid_image(&image()[..16]).is_none());
    assert!(valid_image(&vec![0; LIMIT + 1]).is_none());
}
#[test]
fn snapshot_filters_sources_and_plan_never_exposes_urls() {
    let state = sample();
    let file = std::env::temp_dir().join(format!("wp-avatar-{}.db", Uuid::new_v4()));
    let db = Connection::open(&file).unwrap();
    db.execute_batch(
        "CREATE TABLE contact(username TEXT,small_head_url TEXT,delete_flag INTEGER);
        INSERT INTO contact VALUES ('peer','https://wx.qlogo.cn/mmhead/peer/132',0),
               ('room@chatroom','https://wx.qlogo.cn/mmhead/r/132',1),
               ('self','http://wx.qlogo.cn/mmhead/self/132',0),
               ('hidden','https://wx.qlogo.cn/mmhead/hidden/132',0)",
    )
    .unwrap();
    let p = preview(&state, "self_1234", ROOM, |wanted| {
        assert_eq!(
            wanted,
            &HashSet::from(["peer".into(), ROOM.into(), "self".into()])
        );
        directory::small_avatars(std::slice::from_ref(&file), wanted)
    })
    .unwrap();
    drop(db);
    std::fs::remove_file(file).unwrap();
    assert_eq!(p["missing"], 3);
    assert_eq!(p["count"], 2);
    assert!(!p.to_string().contains("mmhead"));
    let id = p["ticket"].as_str().unwrap();
    for _ in 0..2 {
        assert_eq!(
            next(&state, id, |_, url, check| {
                assert!(check()?);
                assert!(url.starts_with("https://wx.qlogo.cn/mmhead/"));
                Ok(Some(image()))
            })
            .unwrap()["saved"],
            true
        );
    }
    assert!(next(&state, id, |_, _, _| panic!()).is_err());
    state
        .db
        .with(|db| {
            assert_eq!(
                missing(db, "self_1234", ROOM)?
                    .into_keys()
                    .collect::<HashSet<_>>(),
                HashSet::from([ROOM.into()])
            );
            assert_eq!(
                missing(db, "self_1234", "private")?
                    .into_keys()
                    .collect::<HashSet<_>>(),
                HashSet::from(["private".into()])
            );
            for name in ["peer", "self_1234"] {
                let h = archive::avatar::handle(db, "self_1234", ROOM, name)?.unwrap();
                assert_eq!(archive::avatar::bytes(db, "self_1234", &h)?.1, image());
                assert!(archive::avatar::bytes(db, "other", &h).is_err());
            }
            db.execute("UPDATE chat_group SET paused=1", [])?;
            assert!(archive::avatar::handle(db, "self_1234", ROOM, "peer")?.is_none());
            Ok(())
        })
        .unwrap();
    assert!(preview(&state, "self_1234", ROOM, |_| panic!()).is_err());
}
#[test]
fn a_late_snapshot_cannot_replace_a_newer_preview_or_undo_clear() {
    let state = sample();
    let mut latest = String::new();
    let stale = preview(&state, "self_1234", ROOM, |_| {
        latest = ticket(&state);
        Ok(BTreeMap::from([("peer".into(), SRC.into())]))
    });
    assert!(stale.is_err());
    assert_eq!(state.avatars.lock().unwrap().as_ref().unwrap().id, latest);
    assert!(preview(&state, "self_1234", ROOM, |_| {
        clear(&state);
        Ok(BTreeMap::from([("peer".into(), SRC.into())]))
    })
    .is_err());
    assert!(state.avatars.lock().unwrap().is_none());
}
#[test]
fn expired_locked_cancelled_and_switched_plans_do_not_send() {
    let state = sample();
    let id = ticket(&state);
    state.avatars.lock().unwrap().as_mut().unwrap().touched -= Duration::from_secs(301);
    assert!(next(&state, &id, |_, _, _| panic!()).is_err());
    let id = ticket(&state);
    state.locked.store(true, Ordering::Release);
    assert!(next(&state, &id, |_, _, _| panic!()).is_err());
    state.locked.store(false, Ordering::Release);
    let id = ticket(&state);
    clear(&state);
    assert!(next(&state, &id, |_, _, _| panic!()).is_err());
    let id = ticket(&state);
    state.set_account("other");
    state.set_account("self_1234");
    assert!(next(&state, &id, |_, _, _| panic!()).is_err());
    let id = ticket(&state);
    state
        .db
        .with(|db| Ok(db.execute("UPDATE msg SET withdraw_at='now' WHERE id=1", [])?))
        .unwrap();
    assert_eq!(
        next(&state, &id, |_, _, _| panic!()).unwrap()["saved"],
        false
    );
}
#[test]
fn cancelling_or_revoking_while_downloading_discards_response() {
    for mode in ["clear", "switch", "pause", "withdraw", "existing", "lock"] {
        let state = sample();
        let id = ticket(&state);
        let res = next(&state, &id, |_, _, _| {
            match mode{
                "clear"=>clear(&state),
                "switch"=>state.set_account("other"),
                "lock"=>state.locked.store(true,Ordering::Release),
                _=>state.db.with(|db|{
                    db.execute(match mode{
                        "pause"=>"UPDATE chat_group SET paused=1",
                        "existing"=>"INSERT INTO library_avatar VALUES('self_1234','room@chatroom','peer','old','image/png',X'0102')",
                        _=>"UPDATE msg SET withdraw_at='now' WHERE id=1"
                    },[])?;
                    Ok(())
                })?
            }
            Ok(Some(image()))
        });
        assert!(res.is_err() || res.unwrap()["saved"] == false);
        let handle = state
            .db
            .with(|db| archive::avatar::handle(db, "self_1234", ROOM, "peer"))
            .unwrap();
        assert_eq!(handle.as_deref(), (mode == "existing").then_some("old"));
    }
}
