//! MCP 组合查询只调用已授权的查询入口。年度卡片和主窗口共用统计与分组。
use super::*;
use crate::store::message_repo::HISTORY_SCOPE;
use chrono::{Datelike, Local};
use query::{flag, group, integer, param};

const CARDS: &[(&str, &str, &[&str])] = &[
    (
        "overview",
        "收发消息",
        &["sent", "received", "unknown", "mentions", "mentionAll"],
    ),
    ("calendar", "联络日历", &["days", "hours", "weekdays"]),
    ("types", "消息类型", &["types"]),
    ("people", "常联系的人和群", &["people"]),
    ("members", "发言成员", &["members", "memberTotal"]),
    ("phrases", "常用语", &["phrases", "phraseTruncated"]),
    (
        "response",
        "回复与发起",
        &["myWait", "peerWait", "openedMine", "openedPeer"],
    ),
];

pub(super) fn wrapped(
    state: &AppState,
    api: &Service,
    path: &str,
    args: &Value,
) -> ResultApi<Value> {
    let id = group(args)?;
    let scope = param(args, &["scope"])?.unwrap_or("footprint");
    let kind = match scope {
        "footprint" | "work" => "",
        "group" => " AND group_id LIKE '%@chatroom'",
        "private" => " AND group_id NOT LIKE '%@chatroom'",
        _ => return Err(INVALID),
    };
    let year = integer(args, "year")?.unwrap_or(Local::now().year() as i64);
    if !(1..=9998).contains(&year) {
        return Err(INVALID);
    }
    let card = param(args, &["card_id"])?;
    if path == "wrapped/meta" {
        let years = state
            .db
            .with(|db| {
                let mut stmt = db.prepare(&format!(
                    "SELECT DISTINCT CAST(strftime('%Y',sent_at_utc,'localtime') AS INTEGER) AS y
                FROM msg WHERE {HISTORY_SCOPE} AND withdraw_at IS NULL AND is_system=0 AND is_pat=0
                AND (?2 IS NULL OR group_id=?2) {kind} AND y BETWEEN 1 AND 9998 ORDER BY y DESC"
                ))?;
                let result = stmt
                    .query_map(rusqlite::params![api.account, id], |r| r.get::<_, i64>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(result)
            })
            .map_err(|_| INVALID)?;
        let cards = CARDS
            .iter()
            .map(|(key, title, _)| json!({"card_id":key,"title":title}))
            .collect::<Vec<_>>();
        let mut meta = json!({"years":years,"cards":cards,"year":year});
        if args.get("from").is_some() || args.get("to").is_some() {
            let range = query::dispatch(state, api, "/api/v1/analytics", "GET", args)?;
            meta.as_object_mut()
                .ok_or(INVALID)?
                .extend(range.as_object().ok_or(INVALID)?.clone());
        }
        return Ok(meta);
    }
    let chosen = if path == "wrapped/card" {
        Some(
            CARDS
                .iter()
                .find(|(key, _, _)| Some(*key) == card)
                .ok_or(INVALID)?,
        )
    } else {
        None
    };
    let mut q =
        json!({"from":format!("{year:04}-01-01"),"to":format!("{year:04}-12-31"),"scope":scope});
    if let Some(id) = id {
        q["username"] = json!(id);
    }
    let mut report = query::dispatch(state, api, "/api/v1/analytics", "GET", &q)?;
    if let Some((key, title, fields)) = chosen {
        let mut data = json!({});
        for &field in *fields {
            data[field] = report[field].take();
        }
        return Ok(json!({"year":year,"card_id":key,"title":title,"data":data}));
    }
    report["year"] = json!(year);
    Ok(report)
}

pub(super) fn bundle(
    state: &AppState,
    api: &Service,
    path: &str,
    args: &Value,
) -> ResultApi<Value> {
    let get =
        |name: &str, q: &Value| query::dispatch(state, api, &format!("/api/v1/{name}"), "GET", q);
    let (offset, limit) = query::bounds(args, 200)?;
    let mut q = args.clone();
    q["limit"] = json!(if args.get("limit").is_none() {
        20
    } else {
        limit
    });
    match path {
        "biz/accounts" => {
            q["include_friends"] = json!(false);
            q["include_groups"] = json!(false);
            get("contacts", &q)
        }
        "biz/messages" => {
            if !group(&q)?.is_some_and(|v| v.starts_with("gh_")) {
                return Err(INVALID);
            }
            get("messages", &q)
        }
        "biz/payment-notices" => {
            let mut data = get("biz/payment-notices", &q)?;
            data["source"] = json!("notification");
            Ok(data)
        }
        "mobile/home" => {
            let sessions = get("sessions", &q)?;
            let contacts = get("contacts", &q)?;
            Ok(
                json!({"account":api.account,"sessions":sessions["items"],"contacts":contacts["items"],
                "contactSource":contacts["source"],"hasMore":sessions["hasMore"],"nextOffset":sessions["nextOffset"],
                "contactsNextOffset":contacts["nextOffset"]}),
            )
        }
        "mobile/search" => {
            let mut result = get("search", &q)?;
            let groups = result["items"]
                .as_array()
                .ok_or(INVALID)?
                .iter()
                .filter_map(|v| v["conversation_id"].as_str())
                .collect::<std::collections::BTreeSet<_>>();
            if groups.is_empty() {
                return Ok(
                    json!({"items":[],"sessions":[],"contacts":[],"count":0,"hasMore":false}),
                );
            }
            let ids = json!({"usernames":groups,"limit":200});
            let sessions = get("sessions", &ids)?;
            let contacts = get("contacts", &ids)?;
            result["sessions"] = sessions["items"].clone();
            result["contacts"] = contacts["items"].clone();
            Ok(result)
        }
        "mobile/session" => {
            let username = group(&q)?.ok_or(INVALID)?;
            let one = json!({"username":username});
            let sessions = get("sessions", &one)?;
            let session = sessions["items"].get(0).ok_or(NOT_FOUND)?;
            let data = get("messages", &q)?;
            let mut result = json!({"session":session,"messages":data["items"],"offset":offset,
                "hasMore":data["hasMore"],"nextOffset":data["nextOffset"]});
            if flag(&q, "include_analytics")? == Some(true) {
                result["analytics"] = get("analytics", &one)?;
            }
            Ok(result)
        }
        _ => Err(NOT_FOUND),
    }
}
