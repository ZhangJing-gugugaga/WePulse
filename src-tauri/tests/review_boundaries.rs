//! Synthetic-only cases for the account boundary and reversible first-read review.
use wepulse_lib::{config::Preset,datasource::{MessageSource,playback::PlaybackSource},domain::model::{ReadRequest, TodoStatus},ipc::cmd_group::purge_group,state::AppState,store::{Db,first_read,group_repo,todo_repo}};

fn setup(db:&Db) {
    group_repo::upsert_discovered(db,"a",&[("g".into(),"合成群".into(),None)]).unwrap();
    group_repo::apply_selection(db,"a","g",Some(true),None,None,None).unwrap();
}

fn add(db:&Db,id:&str,account:&str,origin:&str,day:&str) {
    db.with(|c| {
        c.execute("INSERT INTO todo(id,account_id,group_id,title,origin,owner_kind,status,bucket,dedupe_hash,
                   model_confirmed,created_at,updated_at,last_action_at)
            VALUES(?1,?2,'g',?1,?3,'me','open','mine',?1,1,'now','now','now')",[id,account,origin])?;
        c.execute("INSERT INTO todo_source(todo_id,msg_dedupe_key,role,sent_at_utc,added_at)
            VALUES(?1,'s:demo','primary',?2,'now')",[id,day])?;
        Ok(())
    }).unwrap()
}

#[test]
fn first_read_review_requires_exact_scope_survives_restart_and_rolls_back() {
    let path=std::env::temp_dir().join(format!("wp-review-{}.db",uuid::Uuid::new_v4()));
    let db=Db::open(&path).unwrap();
    setup(&db);
    let day="2020-01-01T22:00:00Z";
    add(&db,"old","a","assigned",day);
    let start=first_read::watermark(&db).unwrap();
    for id in ["a1","a2","a3","done","future","overdue","pinned","urgent"] {
        add(&db,id,"a","assigned",day);
    }
    add(&db,"other","b","assigned",day);
    add(&db,"today","a","assigned",&wepulse_lib::util::now_utc());
    add(&db,"manual","local:manual","manual",day);
    add(&db,"rebuilt","a","rebuilt",day);
    db.with(|c| { c.execute_batch("UPDATE todo SET due_at_utc='2050-01-01T09:00:00Z' WHERE id='future';
        UPDATE todo SET due_at_utc='2020-01-01T12:00:00Z' WHERE id='overdue';
        UPDATE todo SET urgency='high' WHERE id='urgent';
        UPDATE todo SET pinned_note=1 WHERE id='pinned';")?; Ok(()) }).unwrap();
    todo_repo::set_status(&db,"done",TodoStatus::Done,Some("user")).unwrap();
    let mut msg=PlaybackSource::new().read(&ReadRequest::new(vec!["demo-s01".into()])).unwrap().messages.remove(0);
    msg.dedupe_key="s:demo".into();
    first_read::record(&db,"a","g","r1",start,&[msg]).unwrap();
    let original=first_read::review(&db,"a",Some("r1"),None).unwrap();
    assert_eq!(original.iter().map(|t|t.id.as_str()).collect::<Vec<_>>(),["a1","a2","a3"]);
    assert!(first_read::review(&db,"a",Some("r2"),Some(&original)).is_err());
    assert!(first_read::review(&db,"b",None,Some(&original)).is_err());
    assert!(first_read::review(&db,"a",None,Some(&[original[0].clone(),original[0].clone()])).is_err());
    drop(db);
    let db=Db::open(&path).unwrap();
    assert_eq!(first_read::review(&db,"a",None,None).unwrap(),original);
    todo_repo::set_status(&db,"a3",TodoStatus::Done,Some("user")).unwrap();
    assert!(first_read::review(&db,"a",None,Some(&original)).is_err());
    assert_eq!(todo_repo::require(&db,"a1").unwrap().status,TodoStatus::Open);
    db.with(|c| { c.execute_batch("CREATE TRIGGER interrupt BEFORE UPDATE ON todo WHEN NEW.id='a2'
            BEGIN SELECT RAISE(ABORT,'fail'); END;")?; Ok(()) }).unwrap();
    assert!(first_read::review(&db,"a",None,Some(&original[..2])).is_err());
    assert_eq!(todo_repo::require(&db,"a1").unwrap().status,TodoStatus::Open);
    let left=first_read::review(&db,"a",None,Some(&original[..1])).unwrap();
    assert_eq!(left.len(),1);
    assert_eq!(todo_repo::require(&db,"a1").unwrap().status,TodoStatus::Archived);
    assert!(todo_repo::require(&db,"a1").unwrap().done_at.is_none());
    assert!(first_read::review(&db,"a",None,Some(&original[..1])).is_err());
    todo_repo::set_status(&db,"a1",TodoStatus::Open,None).unwrap();
    todo_repo::add_event(&db,"a1","reopen",&serde_json::json!({})).unwrap();
    assert_eq!(first_read::review(&db,"a",None,None).unwrap(),left);
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn account_scope_filters_before_paging_and_purge_failure_is_atomic() {
    let db=Db::in_memory().unwrap();
    setup(&db);
    for (id,account) in [("a","a"),("b","b"),("m","local:manual")] {
        add(&db,id,account,if id=="m" {"manual"} else {"assigned"},"2020-01-02T00:00:00Z");
    }
    let (items,total)=todo_repo::list_for(&db,Some("b"),None,false,1,0).unwrap();
    assert_eq!((items[0].id.as_str(),total),("b",2));
    assert_eq!(todo_repo::counts_for(&db,Some("a")).unwrap().0["mine"],2);
    assert!(todo_repo::require_for(&db,"b","a").is_err());
    assert!(todo_repo::require_for(&db,"","m").is_ok());
    let state=AppState::new(db.clone(),Preset::load().unwrap(),std::env::temp_dir());
    state.set_account("b");
    assert!(purge_group(&state,"g","all").is_err());
    state.set_account("a");
    db.with(|c| { c.execute_batch("CREATE TRIGGER interrupt BEFORE DELETE ON todo
            BEGIN SELECT RAISE(ABORT,'fail'); END;")?; Ok(()) }).unwrap();
    assert!(purge_group(&state,"g","derived").is_err());
    assert_eq!(group_repo::selected_for(&db,"a").unwrap().len(),1);
    assert_eq!(todo_repo::sources_of(&db,"a").unwrap().len(),1);
    db.with(|c| { c.execute_batch("DROP TRIGGER interrupt;")?; Ok(()) }).unwrap();
    purge_group(&state,"g","derived").unwrap();
    assert!(todo_repo::require_for(&db,"b","b").is_ok());
    assert!(todo_repo::require_for(&db,"a","m").is_ok());
}
