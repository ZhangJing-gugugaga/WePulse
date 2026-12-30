use super::*;
use crate::{
    domain::{attribution::is_account_sender, model::conversation_type},
    ipc::{cmd_analytics, cmd_export, cmd_library},
    store::message_repo::{self, HISTORY_COLUMNS, HISTORY_SCOPE},
    util::{parse_iso_utc, to_local_string},
};
use chrono::{DateTime, Local, NaiveDate, TimeZone, Utc};
use rusqlite::{params, types::Value as Sql};
use serde_json::json;

pub(super) fn param<'a>(args: &'a Value, names: &[&str]) -> ResultApi<Option<&'a str>> {
    let mut found = None;
    for &k in names {
        if let Some(value) = args.get(k) {
            if found.is_some() {
                return Err(INVALID);
            }
            let raw = value.as_str().ok_or(INVALID)?.trim();
            if raw.is_empty() || raw.len() > 4096 {
                return Err(INVALID);
            }
            found = Some(raw);
        }
    }
    Ok(found)
}
pub(super) fn integer(args: &Value, key: &str) -> ResultApi<Option<i64>> {
    args.get(key)
        .map(|v| {
            v.as_i64()
                .or_else(|| v.as_str()?.parse().ok())
                .ok_or(INVALID)
        })
        .transpose()
}
pub(super) fn stamp(args: &Value, key: &str, end: bool) -> ResultApi<Option<i64>> {
    integer(args, key)?
        .map(|n| {
            if (10_000_000..=99_999_999).contains(&n) {
                let d = NaiveDate::parse_from_str(&n.to_string(), "%Y%m%d").map_err(|_| INVALID)?;
                let date = if end { d.succ_opt().ok_or(INVALID)? } else { d };
                return Local
                    .from_local_datetime(&date.and_hms_opt(0, 0, 0).ok_or(INVALID)?)
                    .earliest()
                    .map(|d| d.timestamp() - i64::from(end))
                    .ok_or(INVALID);
            }
            let t = if n >= 1_000_000_000_000 { n / 1000 } else { n };
            if !(0..=253402300799).contains(&t) {
                return Err(INVALID);
            }
            Ok(t)
        })
        .transpose()
}
fn iso(sec: i64) -> String {
    DateTime::<Utc>::from_timestamp(sec, 0)
        .map(|v| v.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}
pub(super) fn bounds(args: &Value, cap: usize) -> ResultApi<(usize, usize)> {
    let limit = integer(args, "limit")?.unwrap_or(100.min(cap) as i64);
    let a = integer(args, "offset")?;
    let b = integer(args, "cursor")?;
    let offset = a.or(b).unwrap_or(0);
    if a.is_some() && b.is_some()
        || !(0..=10_000_000).contains(&offset)
        || !(1..=cap as i64).contains(&limit)
    {
        return Err(INVALID);
    }
    Ok((offset as usize, limit as usize))
}
pub(super) fn group(args: &Value) -> ResultApi<Option<&str>> {
    param(
        args,
        &[
            "username",
            "talker",
            "session_id",
            "conversation_id",
            "chatroomId",
            "groupId",
        ],
    )
}
pub(super) fn keyword(args: &Value) -> ResultApi<Option<&str>> {
    param(args, &["query", "keyword"])
}
pub(super) fn flag(args: &Value, key: &str) -> ResultApi<Option<bool>> {
    match args.get(key) {
        None => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(v) => match v.as_str() {
            Some("true" | "1") => Ok(Some(true)),
            Some("false" | "0") => Ok(Some(false)),
            _ => Err(INVALID),
        },
    }
}
pub(super) fn usernames(args: &Value) -> ResultApi<Vec<&str>> {
    let ids = match args.get("usernames") {
        Some(Value::Array(a)) => a
            .iter()
            .map(|v| v.as_str().ok_or(INVALID))
            .collect::<ResultApi<Vec<_>>>()?,
        Some(Value::String(s)) => s.split(',').collect(),
        None => vec![],
        _ => return Err(INVALID),
    };
    if ids.len() > 2000
        || (args.get("usernames").is_some() && ids.is_empty())
        || ids.iter().any(|s| s.trim().is_empty() || s.len() > 512)
    {
        return Err(INVALID);
    }
    Ok(ids.into_iter().map(str::trim).collect())
}
fn session_values(
    state: &AppState,
    api: &Service,
    args: &Value,
    contacts: bool,
) -> ResultApi<Value> {
    let chatlab = param(args, &["format"])? == Some("chatlab");
    let (offset, limit) = bounds(args, if chatlab { 10000 } else { 200 })?;
    let needle = keyword(args)?.unwrap_or_default().to_lowercase();
    let ids = usernames(args)?;
    let id = group(args)?;
    let friends = flag(args, "include_friends")?.unwrap_or(true);
    let groups = flag(args, "include_groups")?.unwrap_or(true);
    let officials = flag(args, "include_officials")?.unwrap_or(true);
    let mut rows = cmd_library::catalog(&state.db, &api.account).map_err(|_| DENIED)?;
    rows.retain(|g| {
        let allowed = if g.id.starts_with("gh_") {
            officials
        } else if g.id.ends_with("@chatroom") {
            groups
        } else {
            friends
        };
        allowed
            && id.is_none_or(|id| g.id == id)
            && (ids.is_empty() || ids.contains(&g.id.as_str()))
            && (g.name.to_lowercase().contains(&needle) || g.id.to_lowercase().contains(&needle))
    });
    match param(args, &["order"])? {
        Some("asc") => rows.reverse(),
        None | Some("desc") => {}
        _ => return Err(INVALID),
    }
    let total = rows.len();
    let items:Vec<_>=rows.into_iter().skip(offset).take(limit).map(|s|{
        let kind=if s.id.starts_with("gh_"){"official"}else{conversation_type(&s.id)};
        let timestamp=s.last_at.as_deref().and_then(parse_iso_utc).map(|d|d.timestamp());
        let mut item=json!({"id":s.id,"username":s.id,"session_id":s.id,"displayName":s.name,"name":s.name,"sessionType":kind,"type":kind,"memberCount":s.member_count});
        if api.chat_media {
            if let Some(handle)=s.avatar {item["avatarUrl"]=json!(archive::avatar_url(api,&handle));}
        }
        if !contacts{
            item["preview"]=json!(s.preview);
            item["lastTimestamp"]=json!(timestamp);
            item["unreadCount"]=Value::Null;
            item["isMuted"]=Value::Null;
        }
        item
    }).collect();
    let next = offset + items.len();
    let more = next < total;
    let mut result = json!({"items":items,"count":items.len(),"total":total,"hasMore":more,"nextOffset":more.then_some(next),
        "page":{"hasMore":more,"nextCursor":more.then_some(next.to_string())}});
    result[if contacts { "contacts" } else { "sessions" }] = Value::Array(items);
    Ok(result)
}

fn records(state: &AppState, api: &Service, args: &Value, dataset: &str) -> ResultApi<Value> {
    let id = group(args)?;
    let (offset, _) = bounds(args, 10000)?;
    if dataset == "members" && id.is_none() {
        return Err(INVALID);
    }
    cmd_export::records(
        state,
        &api.account,
        json!({"dataset":dataset,"groupId":id,"offset":offset,"keyword":keyword(args)?,
        "from":stamp(args,"start",false)?.map(iso),"to":stamp(args,"end",true)?.map(iso)}),
    )
    .map_err(|_| INVALID)
}
fn lookup(state: &AppState, api: &Service, args: &Value, kind: &str) -> ResultApi<Value> {
    let id = group(args)?;
    let needle = keyword(args)?;
    let sender = param(args, &["sender_id", "sender", "senderId"])?;
    let mut from = stamp(args, "start", false)?.map(iso);
    let mut to = stamp(args, "end", true)?.map(iso);
    let (offset, mut limit) = bounds(args, 10000)?;
    let include_media = flag(args, "media")?.unwrap_or(false);
    if include_media && !api.chat_media {
        return Err(DENIED);
    }
    if include_media && needle.is_some() && limit > 128 {
        return Err(INVALID);
    }
    let mut asc = match param(args, &["order"])? {
        Some("asc") => true,
        None | Some("desc") => false,
        _ => return Err(INVALID),
    };
    if kind == "messages" && id.is_none()
        || matches!(kind, "search" | "senders") && needle.is_none()
    {
        return Err(INVALID);
    }
    if kind == "anchor" {
        if id.is_none() {
            return Err(INVALID);
        }
        if param(args, &["kind"])? == Some("day") {
            let d = param(args, &["date", "day"])?
                .ok_or(INVALID)?
                .replace('-', "");
            let day = json!({"day":d});
            from = stamp(&day, "day", false)?.map(iso);
            to = stamp(&day, "day", true)?.map(iso);
        }
        asc = true;
        limit = 1;
    }
    if matches!((&from,&to),(Some(a),Some(b)) if a>b) {
        return Err(INVALID);
    }
    let mut filter = HISTORY_SCOPE.to_owned();
    filter.push_str(" AND withdraw_at IS NULL");
    if kind == "payment-notices" {
        filter.push_str(" AND substr(group_id,1,3)='gh_' AND EXISTS (
            SELECT 1 FROM chat_group g WHERE g.account_id=msg.account_id
              AND g.id=msg.group_id AND g.name='微信支付')
            AND text_decoded=1 AND is_system=0
            AND (type_full >> 32 IN (2000,2001,2003) OR instr(body,'转账')
              OR instr(body,'收款') OR instr(body,'付款') OR instr(body,'支付凭证')
              OR instr(body,'退款') OR instr(body,'到账'))");
    }
    let mut values: Vec<Sql> = vec![api.account.clone().into()];
    for (field, v) in [
        ("group_id=?", id),
        ("sender_id=?", sender),
        ("sent_at_utc>=?", from.as_deref()),
        ("sent_at_utc<=?", to.as_deref()),
        ("instr(lower(body),lower(?))>0", needle),
    ] {
        if let Some(v) = v {
            filter.push_str(" AND ");
            filter.push_str(field);
            values.push(v.to_string().into());
        }
    }
    if kind == "single" {
        let server = param(args, &["server_id"])?;
        if args.get("id").is_some() && args.get("message_id").is_some() {
            return Err(INVALID);
        }
        let mid = integer(args, "id")?.or(integer(args, "message_id")?);
        match (mid, server) {
            (Some(mid), None) => {
                filter.push_str(" AND id=?");
                values.push(mid.into());
            }
            (None, Some(s)) if id.is_some() && s != "0" => {
                filter.push_str(" AND server_id=?");
                values.push(s.to_owned().into());
            }
            _ => return Err(INVALID),
        }
    }
    if kind == "favorites" {
        filter.push_str(" AND EXISTS (SELECT 1 FROM library_star f WHERE f.account_id=msg.account_id AND f.msg_id=msg.id)");
    }
    match param(args, &["session_type", "sessionType"])? {
        Some("private") => filter.push_str(" AND group_id NOT LIKE '%@chatroom'"),
        Some("group") => filter.push_str(" AND group_id LIKE '%@chatroom'"),
        None => {}
        _ => return Err(INVALID),
    }
    let collapsed = flag(args, "group_by_conversation")?.unwrap_or(false);
    let order = if asc { "ASC" } else { "DESC" };
    let items=state.db.with(|conn|{
        let base=format!("SELECT {HISTORY_COLUMNS},account_id,server_id FROM msg");
        if kind=="senders"||kind=="days"{
            let field=if kind=="senders"{"sender_id"}else{"date(sent_at_utc,'localtime')"};
            let sql=format!("SELECT {field},COUNT(*) FROM ({base}) msg WHERE {filter} GROUP BY 1 ORDER BY 2 DESC,1 LIMIT {} OFFSET {offset}",limit+1);
            let mut stmt=conn.prepare(&sql)?;
            let key=if kind=="days"{"date"}else{"sender_id"};
            let entries=stmt.query_map(rusqlite::params_from_iter(values),|row|Ok(json!({(key):row.get::<_,Option<String>>(0)?,"count":row.get::<_,i64>(1)?})))?;
            return Ok(entries.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        let source=if collapsed{
            format!("SELECT * FROM (SELECT *,COUNT(*) OVER (PARTITION BY group_id),ROW_NUMBER() OVER (PARTITION BY group_id ORDER BY sent_at_utc DESC,id DESC) AS seq FROM ({base}) msg WHERE {filter}) WHERE seq=1")
        }else{format!("SELECT *,1 FROM ({base}) msg WHERE {filter}")};
        let sql=format!("{source} ORDER BY sent_at_utc {order},id {order} LIMIT {} OFFSET {offset}",limit+1);
        let mut stmt=conn.prepare(&sql)?;
        let mut rows=stmt.query(rusqlite::params_from_iter(values))?;
        let mut out=Vec::new();
        let mut size=0;
        while let Some(r)=rows.next()?{
            let m=message_repo::map_row(r)?;
            let timestamp=parse_iso_utc(&m.sent_at_utc).map(|t|t.timestamp_millis().to_string());
            let mine=is_account_sender(&api.account,m.sender_id.as_deref().unwrap_or(""));
            size+=m.text.len();
            if size>12*1024*1024{return Err(invalid("结果过大"));}
            // 旧库可能把整段 XML 标成已解码。文本消息允许用户原样讨论标签。
            let decoded=m.text_decoded && (m.type_code==1 || !m.text.trim_start().starts_with('<'));
            let mut item=json!({"id":m.id.to_string(),"conversation_id":m.group_id,"time":to_local_string(&m.sent_at),
                "sent_at_unix_ms":timestamp,"sender_id":m.sender_id,"sender":if mine{Some("我")}else{m.sender_name.as_deref()},
                "from_me":mine,"text":if decoded{m.text.as_str()}else{""},"source_type":m.type_code,"type":m.type_code});
            if let Some(server)=r.get::<_,Option<String>>(17)? {item["server_id"]=json!(server);}
            if kind=="single" {
                item["source"]=json!(m.source);
                item["type_full"]=json!(m.type_full.map(|v|v.to_string()));
                item["subtype"]=json!(m.type_full.map(|v|v>>32));
                item["text_decoded"]=json!(decoded);
                item["is_system"]=json!(m.is_system);
                if let Some(card)=cmd_library::cards::decode(&m){item["card"]=json!(card);}
            }
            if collapsed{item["match_count"]=json!(r.get::<_,i64>(18)?);}
            if include_media {
                if let Some(user) = if mine {Some(api.account.as_str())} else {m.sender_id.as_deref()} {
                    if let Some(handle) = cmd_export::archive::avatar::handle(conn,&api.account,&m.group_id,user)? {
                        item["avatarUrl"]=json!(archive::avatar_url(api,&handle));
                    }
                }
            }
            if include_media && matches!(m.type_code,3|34|43|47|62) {
                let files=cmd_export::archive::links::api_files(conn,&api.account,m.id,api.port)?;
                if let Some(first)=files.first(){ item["mediaUrl"]=first["url"].clone(); }
                item["media"]=Value::Array(files);
            }
            out.push(item);
        }
        Ok(out)
    }).map_err(|_|INVALID)?;
    let more = items.len() > limit;
    let mut items = items;
    items.truncate(limit);
    let next = more.then_some(offset + items.len());
    Ok(
        json!({"items":items,"count":items.len(),"hasMore":more,"nextOffset":next,"next_cursor":next.map(|i|i.to_string())}),
    )
}

pub(super) fn dispatch(
    state: &AppState,
    api: &Service,
    path: &str,
    method: &str,
    args: &Value,
) -> ResultApi<Value> {
    api.check(state)?;
    if param(args, &["account", "account_id", "accountId"])?.is_some_and(|s| s != api.account) {
        return Err(DENIED);
    }
    if !matches!(method, "GET" | "POST") {
        return Err(METHOD);
    }
    match path {
        "/api/v1/accounts" => Ok(
            json!({"accounts":[{"id":api.account,"accountId":api.account,"selected":true}],"current":api.account}),
        ),
        "/api/v1/sns/timeline"
        | "/api/v1/sns/usernames"
        | "/api/v1/sns/export/stats"
        | "/api/v1/sns/media-url"
        | "/api/v1/archive/favorites" => archive::list(state, api, path, args),
        "/api/v1/sessions" => session_values(state, api, args, false),
        "/api/v1/contacts" if api.directory => directory::contacts(state, api, args),
        "/api/v1/contacts" => {
            let mut result = session_values(state, api, args, true)?;
            result["source"] = json!("sessions");
            Ok(result)
        }
        "/api/v1/group-members" if api.directory => directory::members(state, api, args),
        "/api/v1/group-members" => {
            let mut result = records(state, api, args, "members")?;
            result["source"] = json!("speakers");
            Ok(result)
        }
        "/api/v1/messages" => lookup(state, api, args, "messages"),
        "/api/v1/search" => lookup(state, api, args, "search"),
        "/api/v1/push/status" => Ok(json!({"enabled":api.push})),
        "/api/v1/exports/formats" => Ok(
            json!({"formats":["html","xlsx","json","chatlab-json","chatlab-jsonl","weclone","sql","txt","markdown"]}),
        ),
        "/api/v1/exports" if method == "POST" => {
            let media = flag(args, "include_media")?.unwrap_or(false);
            if media && !api.chat_media {
                return Err(DENIED);
            }
            if args.get("destination_path").is_some() {
                return Err(INVALID);
            }
            let chat = group(args)?.ok_or(INVALID)?;
            if !group_repo::selected_for(&state.db, &api.account)
                .map_err(|_| DENIED)?
                .iter()
                .any(|g| g.id == chat)
            {
                return Err(DENIED);
            }
            cmd_export::api_export(
                state,
                &api.account,
                chat,
                param(args, &["format"])?.unwrap_or("json"),
                media,
            )
            .map_err(|_| (409, "EXPORT_UNAVAILABLE"))
        }
        "/api/v1/exports" => Err(METHOD),
        "/api/v1/analytics" => {
            let query: cmd_analytics::AnalyticsQuery = serde_json::from_value(
                json!({"scope":param(args,&["scope"])?.unwrap_or("footprint"),
                "groupId":group(args)?,"from":args.get("from"),"to":args.get("to")}),
            )
            .map_err(|_| INVALID)?;
            serde_json::to_value(cmd_analytics::current(state, &query).map_err(|_| DENIED)?)
                .map_err(|_| INVALID)
        }
        "/api/v1/context" => {
            let anchor = integer(args, "anchor_id")?
                .or(integer(args, "id")?)
                .ok_or(INVALID)?;
            let page = cmd_library::page(
                &state.db,
                &api.account,
                &cmd_library::PageQuery {
                    group_id: group(args)?.map(str::to_owned),
                    around: Some(anchor),
                    limit: Some(101),
                    ..Default::default()
                },
            )
            .map_err(|_| NOT_FOUND)?;
            serde_json::to_value(page).map_err(|_| INVALID)
        }
        "/api/v1/anchor" => lookup(state, api, args, "anchor"),
        "/api/v1/senders" => lookup(state, api, args, "senders"),
        "/api/v1/days" => lookup(state, api, args, "days"),
        "/api/v1/item" => lookup(state, api, args, "single"),
        "/api/v1/biz/payment-notices" => lookup(state,api,args,"payment-notices"),
        "/api/v1/favorites" => lookup(state, api, args, "favorites"),
        "/api/v1/records" => {
            let dataset = param(args, &["dataset", "kind"])?.unwrap_or("payments");
            if !matches!(
                dataset,
                "payments" | "calls" | "withdrawals" | "verifications"
            ) {
                return Err(INVALID);
            }
            records(state, api, args, dataset)
        }
        _ => {
            let raw = path
                .strip_prefix("/api/v1/sessions/")
                .and_then(|p| p.strip_suffix("/messages"))
                .ok_or(NOT_FOUND)?;
            if raw.contains(['/', '&', '?']) || raw.is_empty() {
                return Err(INVALID);
            }
            let arg = format!("id={raw}");
            let id = url::form_urlencoded::parse(arg.as_bytes())
                .next()
                .ok_or(INVALID)?
                .1
                .into_owned();
            let (_, limit) = bounds(args, 5000)?;
            cmd_export::chatlab_sync(
                state,
                &api.account,
                &id,
                integer(args, "since")?.unwrap_or(0),
                stamp(args, "end", true)?,
                limit,
            )
            .map_err(|_| INVALID)
        }
    }
}

pub(super) fn subscribe(
    api: &Service,
    state: &AppState,
    stream: &mut TcpStream,
    args: Value,
) -> ResultApi<()> {
    if param(&args, &["accountId", "account_id"])?.ok_or((400, "HTTP_API_PUSH_ACCOUNT_REQUIRED"))?
        != api.account
    {
        return Err(DENIED);
    }
    let selected = group(&args)?;
    let mut cursor = state
        .db
        .with(|c| {
            Ok(c.query_row("SELECT COALESCE(MAX(id),0) FROM msg", [], |r| {
                r.get::<_, i64>(0)
            })?)
        })
        .map_err(|_| DENIED)?;
    let mut since = crate::util::now_utc();
    let mut revoked = std::collections::HashSet::new();
    write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n: connected\n\n").map_err(|_|INVALID)?;
    let mut beat = Instant::now();
    while api.check(state).is_ok() {
        let new_since = crate::util::now_utc();
        let result=state.db.with(|c|{
            let mut st=c.prepare_cached(&format!("SELECT id,group_id,withdraw_at FROM msg WHERE {HISTORY_SCOPE} AND (?2 IS NULL OR group_id=?2)
                AND (id>?3 OR withdraw_at>=?4) ORDER BY id LIMIT 500"))?;
            let rows=st.query_map(params![api.account,selected,cursor,since],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<String>>(2)?)))?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        });
        let Ok(events) = result else { break };
        for (id, group, withdrawn) in events {
            if api.check(state).is_err() {
                return Ok(());
            }
            let (event, value) = if let Some(t) = withdrawn {
                if !revoked.insert((id, t)) {
                    continue;
                }
                (
                    "revoke",
                    json!({"id":id.to_string(),"conversation_id":group}),
                )
            } else {
                let Ok(data) = lookup(state, api, &json!({"id":id}), "single") else {
                    continue;
                };
                if data["count"] == 0 {
                    continue;
                }
                ("message", data["items"][0].clone())
            };
            cursor = cursor.max(id);
            if write!(stream, "event: {event}\ndata: {value}\n\n").is_err() {
                return Ok(());
            }
        }
        if since != new_since {
            revoked.retain(|(_, stamp)| stamp >= &new_since);
        }
        since = new_since;
        if beat.elapsed() > Duration::from_secs(15) {
            if write!(stream, ": alive\n\n").is_err() {
                break;
            }
            beat = Instant::now();
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    Ok(())
}
