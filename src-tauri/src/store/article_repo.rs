use crate::{
    error::{AppError, AppResult, ErrCode},
    ipc::dto::{ArticleSummaryContent, ArticleView},
    store::db::{Db, QueryDb},
    util::now_utc,
};
use rusqlite::{params, OptionalExtension};

#[cfg(test)]
#[test]
fn cache_and_account_scope() {
    let db = Db::in_memory().unwrap();
    let url = "https://mp.weixin.qq.com/s/a";
    assert!(upsert_discovered(&db, "a", "g", 1, url, "", "", "").unwrap());
    assert!(!upsert_discovered(&db, "a", "g", 2, url, "标题", "公众号", "摘要").unwrap());
    assert!(get(&db, "b", url).is_err());
    let mut v = pending_for_account(&db, "a", 8).unwrap().remove(0);
    assert_eq!(v.msg_id, Some(1));
    assert_eq!(v.title, "标题");
    v.fetch_status = "blocked".into();
    save_fetch(&db, "a", &v, "").unwrap();
    let summary = ArticleSummaryContent {
        one_liner: "概要".into(),
        key_points: vec![],
        action_items: vec![],
        tags: vec![],
    };
    save_summary(&db, "a", url, &summary).unwrap();
    assert!(!upsert_discovered(&db, "a", "g", 3, url, "其他", "", "").unwrap());
    let (rows, n) = list(&db, "a", Some("g"), Some("blocked"), Some("标题"), 10, 0).unwrap();
    assert_eq!(n, 1);
    assert_eq!(rows[0].summary.as_ref(), Some(&summary));
    assert!(pending_for_account(&db, "a", 8).unwrap().is_empty());
}

pub fn upsert_discovered(
    db: &impl QueryDb,
    account: &str,
    group: &str,
    msg: i64,
    url: &str,
    title: &str,
    official: &str,
    digest: &str,
) -> AppResult<bool> {
    db.with(|c|{
 let inserted=c.execute("INSERT OR IGNORE INTO article_summary(url,account_id,group_id,msg_id,title,official_name,digest,created_at)
 VALUES(?1,?2,?3,?4,?5,nullif(?6,''),nullif(?7,''),?8)",params![url,account,group,msg,title,official,digest,now_utc()])?;
 if inserted==0 && !title.is_empty(){
 c.execute("UPDATE article_summary SET title=coalesce(nullif(title,''),?3),official_name=coalesce(nullif(official_name,''),nullif(?4,'')),digest=coalesce(nullif(digest,''),nullif(?5,'')) WHERE url=?1 AND account_id=?2",params![url,account,title,official,digest])?;
 }
 Ok(inserted>0)
 })
}

const SELECT:&str="SELECT a.url,a.group_id,g.name,a.msg_id,a.title,a.official_name,a.author,a.published_at,a.digest,a.summary_json,a.fetch_status,a.error_note,a.fetched_at,a.summarized_at,a.created_at FROM article_summary a LEFT JOIN chat_group g ON g.id=a.group_id AND g.account_id=a.account_id";
fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ArticleView> {
    Ok(ArticleView {
        url: r.get(0)?,
        group_id: r.get(1)?,
        group_name: r.get(2)?,
        msg_id: r.get(3)?,
        title: r.get(4)?,
        official_name: r.get(5)?,
        author: r.get(6)?,
        published_at: r.get(7)?,
        digest: r.get(8)?,
        summary: r
            .get::<_, Option<String>>(9)?
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(|e| rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, Box::new(e)))?,
        fetch_status: r.get(10)?,
        error_note: r.get(11)?,
        fetched_at: r.get(12)?,
        summarized_at: r.get(13)?,
        created_at: r.get(14)?,
    })
}
pub fn list(
    db: &Db,
    account: &str,
    group: Option<&str>,
    status: Option<&str>,
    keyword: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<(Vec<ArticleView>, i64)> {
    db.with(|c|{
 let filter="WHERE a.account_id=?1 AND (?2 IS NULL OR a.group_id=?2) AND (?3 IS NULL OR a.fetch_status=?3) AND (?4 IS NULL OR instr(lower(a.title||coalesce(a.official_name,'')||coalesce(a.digest,'')),lower(?4))>0)";
 let total=c.query_row(&format!("SELECT count(*) FROM article_summary a {filter}"),params![account,group,status,keyword],|r|r.get(0))?;
 let mut st=c.prepare(&format!("{SELECT} {filter} ORDER BY a.created_at DESC,a.rowid DESC LIMIT ?5 OFFSET ?6"))?;
 let rows=st.query_map(params![account,group,status,keyword,limit.clamp(1,200),offset.max(0)],row)?;
 Ok((rows.collect::<rusqlite::Result<_>>()?,total))
 })
}
pub fn get(db: &Db, account: &str, url: &str) -> AppResult<ArticleView> {
    db.with(|c| {
        c.query_row(
            &format!("{SELECT} WHERE a.account_id=?1 AND a.url=?2"),
            [account, url],
            row,
        )
        .optional()?
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail("文章不存在"))
    })
}
pub fn pending_for_account(db: &Db, account: &str, limit: i64) -> AppResult<Vec<ArticleView>> {
    Ok(list(db, account, None, Some("pending"), None, limit, 0)?.0)
}
pub fn save_fetch(db: &Db, account: &str, a: &ArticleView, body: &str) -> AppResult<()> {
    db.with(|c|{
 c.execute("UPDATE article_summary SET title=?3,official_name=?4,author=?5,published_at=?6,digest=?7,content_excerpt=?8,fetch_status=?9,error_note=?10,fetched_at=?11,summary_json=NULL,summarized_at=NULL WHERE account_id=?1 AND url=?2",params![account,a.url,a.title,a.official_name,a.author,a.published_at,a.digest,body,a.fetch_status,a.error_note,now_utc()])?;
 Ok(())
 })
}
pub fn save_summary(db: &Db, account: &str, url: &str, summary: &ArticleSummaryContent) -> AppResult<()> {
    db.with(|c|{
 c.execute("UPDATE article_summary SET summary_json=?3,summarized_at=?4,fetch_status=CASE WHEN fetch_status='fetched' THEN 'summarized' ELSE fetch_status END WHERE account_id=?1 AND url=?2",params![account,url,serde_json::to_string(summary)?,now_utc()])?;
 Ok(())
 })
}

pub(crate) fn excerpt(db: &Db, account: &str, url: &str) -> AppResult<String> {
    db.with(|c| {
        Ok(c.query_row(
            "SELECT coalesce(content_excerpt,'') FROM article_summary WHERE account_id=?1 AND url=?2",
            [account, url],
            |r| r.get(0),
        )?)
    })
}
