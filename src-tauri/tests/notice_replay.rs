//! 只在空库中生成合成手记和暂停群。导出选项供隔离的 Windows 桌面复验。
use wepulse_lib::config::keys;
use wepulse_lib::domain::model::TodoStatus;
use wepulse_lib::runtime::notify_service;
use wepulse_lib::store::{account_repo, group_repo, settings_repo, todo_repo, Db};
use wepulse_lib::util::now_utc;

#[test]
fn desktop_notice_seed() {
    let db = Db::in_memory().unwrap();
    account_repo::upsert(&db, "qa", "合成验证", None, None).unwrap();
    group_repo::upsert_discovered(&db, "qa", &[("paused".into(), "测试已暂停".into(), None)]).unwrap();
    group_repo::apply_selection(&db, "qa", "paused", Some(true), Some(true), Some("all"), None).unwrap();
    for key in [keys::ONBOARD_DONE, keys::REMIND_ENABLED, keys::REMIND_CARD] {
        settings_repo::set_bool(&db, key, true).unwrap();
    }
    for key in [keys::NOTICE_WX, keys::NOTICE_MODEL] {
        settings_repo::set_bool(&db, key, false).unwrap();
    }
    settings_repo::set(&db, keys::READ_MODE, "manual").unwrap();
    settings_repo::set(&db, keys::LIST_BOUNDS,
        r#"{"screen":"","x":23,"y":79,"width":380,"height":440}"#).unwrap();
    db.transaction(|c| {
        c.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(-2) UNION ALL SELECT n+1 FROM seq WHERE n<999),
              rows AS (SELECT n,CASE n WHEN -2 THEN 'restricted' WHEN -1 THEN 'local'
                        ELSE 'bulk-'||n END AS ident FROM seq)
             INSERT INTO todo(id,account_id,group_id,title,origin,owner_kind,status,bucket,
                       urgency,pinned_note,sort_key,dedupe_hash,created_at,updated_at,last_action_at)
             SELECT ident,CASE WHEN n=-2 THEN 'qa' ELSE 'local:manual' END,
                    CASE WHEN n=-2 THEN 'paused' END,
                    CASE WHEN n=-2 THEN '隔离验证 · 暂停群'
                         WHEN n IN (-1,0,2,3) THEN '隔离验证 · '||ident
                         ELSE printf('临时手记 %04d', n) END,
                    CASE WHEN n=-2 THEN 'assigned' ELSE 'manual' END,
                    'me','open','mine',CASE WHEN n<=3 AND n!=1 THEN 'high' ELSE 'normal' END,
                    n=1,n+2,ident,?1,?1,?1 FROM rows",
            [now_utc()],
        )?;
        c.execute_batch(
            "CREATE TRIGGER faildone BEFORE UPDATE OF status ON todo
               WHEN old.id='bulk-2' AND new.status='done'
               BEGIN SELECT RAISE(ABORT,'synthetic write refused'); END;
             CREATE TRIGGER failsnooze BEFORE UPDATE OF postpone_until_utc ON todo
               WHEN old.id='bulk-3' AND new.postpone_until_utc IS NOT NULL
               BEGIN SELECT RAISE(ABORT,'synthetic write refused'); END;",
        )?;
        Ok(())
    }).unwrap();
    for id in ["local", "bulk-0"] {
        notify_service::mark_fired(&db, id, "remind", &format!("todo:{id}:urgent")).unwrap();
    }
    assert_eq!(todo_repo::list_for(&db, Some("qa"), None, false, 5, 0).unwrap().1, 1002);

    // SQLite 只向新目录导出，禁止覆盖既有资料。
    if let Some(output) = std::env::var_os("WEPULSE_NOTICE_DIR") {
        let output = std::path::PathBuf::from(output);
        assert!(output.is_absolute() && !output.exists());
        let parent = output.parent().unwrap().canonicalize().unwrap();
        assert!(!parent.components().chain(output.components()).any(|part|
            part.as_os_str().to_string_lossy().eq_ignore_ascii_case("com.wepulse.desktop")));
        std::fs::create_dir(&output).unwrap();
        db.with(|c| {
            c.execute("VACUUM INTO ?1", [output.join("wepulse.db").to_str().unwrap()])?;
            Ok(())
        }).unwrap();
    }
    let done = || todo_repo::set_status(&db, "bulk-2", TodoStatus::Done, Some("user"));
    let snooze = || todo_repo::apply_patch(&db, "bulk-3", todo_repo::Patch {
        postpone_until_utc: Some(Some("2099-09-03T08:30:00Z")), ..Default::default()
    });
    assert!(done().is_err() && snooze().is_err());
    let read = |id| todo_repo::require_for(&db, "qa", id).unwrap();
    assert_eq!(read("bulk-2").status, TodoStatus::Open);
    assert_eq!(read("bulk-3").postpone_until_utc, None);
    db.with(|c| {
        c.execute_batch("DROP TRIGGER faildone; DROP TRIGGER failsnooze;")?;
        Ok(())
    }).unwrap();
    done().unwrap();
    snooze().unwrap();
    assert_eq!(read("bulk-2").status, TodoStatus::Done);
    assert!(read("bulk-3").postpone_until_utc.is_some());
    assert_eq!(read("bulk-3").due_at_utc, None);
}
