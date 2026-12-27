//! 两个账号可以同时登记同一群。用共享群和 URL 验证切号不会改写另一方的数据。

use wepulse_lib::store::{article_repo, coverage_repo, db::Db, group_repo};

const GROUP: &str = "shared@chatroom";
const URL: &str = "https://mp.weixin.qq.com/s/test";
const START: &str = "2026-12-01T01:00:00Z";
const END: &str = "2026-12-02T01:00:00Z";

#[test]
fn shared_chat_keeps_names_and_selection_per_account() {
    let db = Db::in_memory().unwrap();
    group_repo::upsert_discovered(&db, "a", &[(GROUP.into(), "A 群名".into(), None)]).unwrap();
    group_repo::apply_selection(&db, "a", GROUP, Some(true), None, None, Some(&["Alice".into()])).unwrap();
    group_repo::upsert_discovered(&db, "b", &[(GROUP.into(), "B 群名".into(), None)]).unwrap();
    let a = group_repo::selected_for(&db, "a").unwrap();
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].my_aliases, ["Alice"]);
    assert_eq!(a[0].name, "A 群名");
    assert!(group_repo::selected_for(&db, "b").unwrap().is_empty());
    let b = group_repo::list_for(&db, "b").unwrap();
    assert_eq!(b[0].name, "B 群名");
    assert!(b[0].my_aliases.is_empty());
}

#[test]
fn article_cache_is_independent_for_the_same_url() {
    let db = Db::in_memory().unwrap();
    for (i, account) in ["a", "b"].into_iter().enumerate() {
        assert!(article_repo::upsert_discovered(&db, account, GROUP, i as i64 + 1, URL, account, "", "").unwrap());
    }
    assert_eq!(article_repo::get(&db, "a", URL).unwrap().title, "a");
    assert_eq!(article_repo::get(&db, "b", URL).unwrap().title, "b");
}

#[test]
fn shared_chat_preserves_both_read_cursors() {
    let db = Db::in_memory().unwrap();
    coverage_repo::advance(&db, "a", "builtin", GROUP, None, START).unwrap();
    coverage_repo::advance(&db, "b", "builtin", GROUP, None, END).unwrap();
    for (account, expected) in [("a", START), ("b", END)] {
        assert_eq!(coverage_repo::get(&db, account, GROUP).unwrap().unwrap().cursor_utc.as_deref(), Some(expected));
    }
}
