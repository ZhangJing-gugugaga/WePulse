//! 档案、本机媒体与临时链接各自校验授权，外部媒体由 remote 模块处理。
use super::*;
use crate::ipc::cmd_export;
use query::{bounds, flag, integer, keyword, param, stamp};
use rusqlite::params;

fn authorize(state: &AppState, api: &Service, args: &Value) -> ResultApi<()> {
    api.check(state)?;
    if !api.archives
        || param(args, &["account", "accountId", "account_id"])?.is_some_and(|a| a != api.account)
    {
        return Err(DENIED);
    }
    Ok(())
}
pub(super) fn self_info(state: &AppState, api: &Service) -> ResultApi<Value> {
    authorize(state, api, &json!({}))?;
    let mut ids = vec![api.account.as_str()];
    if let Some((base, _)) = api.account.rsplit_once('_') {
        if crate::domain::attribution::is_account_sender(&api.account, base) {
            ids.push(base);
        }
    }
    let authors = rows(
        state,
        api,
        "/api/v1/sns/usernames",
        &json!({"usernames":ids}),
    )?;
    let owner = authors["items"]
        .as_array()
        .and_then(|users| users.iter().max_by_key(|u| u["lastAt"].as_i64()));
    Ok(json!({"account":api.account,"profile":owner,"source":"archive"}))
}

pub(super) fn post_with_media(state: &AppState, api: &Service, args: &Value) -> ResultApi<Value> {
    let id = param(args, &["post_id"])?.ok_or(INVALID)?;
    let mut data = rows(
        state,
        api,
        "/api/v1/sns/timeline",
        &json!({"post_id":id,"media":true}),
    )?;
    data["items"]
        .as_array_mut()
        .and_then(Vec::pop)
        .ok_or(NOT_FOUND)
}

fn users(args: &Value) -> ResultApi<Vec<String>> {
    let values = if let Some(list) = args["usernames"].as_array() {
        if args.get("username").is_some() {
            return Err(INVALID);
        }
        list.iter()
            .map(|v| v.as_str().map(str::trim).map(str::to_owned).ok_or(INVALID))
            .collect::<ResultApi<Vec<_>>>()?
    } else {
        param(args, &["usernames", "username"])?
            .map(|s| s.split(',').map(|v| v.trim().to_string()).collect())
            .unwrap_or_default()
    };
    if values.len() > 100 || values.iter().any(|v| v.is_empty() || v.len() > 512) {
        return Err(INVALID);
    }
    Ok(values)
}

fn rows(state: &AppState, api: &Service, path: &str, args: &Value) -> ResultApi<Value> {
    authorize(state, api, args)?;
    let section = if path.ends_with("/favorites") {
        "favorites"
    } else {
        "moments"
    };
    let people = users(args)?;
    let start = stamp(args, "start", false)?;
    let end = stamp(args, "end", true)?;
    if matches!((start,end),(Some(a),Some(b)) if a>b) {
        return Err(INVALID);
    }
    let term = keyword(args)?.unwrap_or("").to_lowercase();
    let post = param(args, &["post_id"])?;
    let export = path == "/api/v1/sns/export";
    let (offset, limit) = if export {
        (0, 100_000)
    } else {
        bounds(args, 200)?
    };
    let names = path.ends_with("/usernames");
    let stats = path.ends_with("/stats");
    let idx = if path.ends_with("/media-url") {
        if post.is_none() {
            return Err(INVALID);
        }
        Some(usize::try_from(integer(args, "idx")?.ok_or(INVALID)?).map_err(|_| INVALID)?)
    } else {
        None
    };
    let media = flag(args, "media")?.unwrap_or(false) || idx.is_some();
    let data=state.db.with(|db|{
        let scope="FROM library_archive WHERE account_id=?1 AND section=?2
          AND (?3 IS NULL OR stamp>=?3) AND (?4 IS NULL OR stamp<=?4)
          AND (?5='' OR instr(search,?5)>0)
          AND (?6='[]' OR username IN (SELECT value FROM json_each(?6))) AND (?7 IS NULL OR entry_id=?7)";
        let sql=if names{
            format!("SELECT json_object('username',username,'nickname',author,'count',COUNT(*),'lastAt',MAX(stamp)) {scope}
              GROUP BY username ORDER BY COUNT(*) DESC,username LIMIT ?8 OFFSET ?9")
        }else if stats{
            format!("SELECT json_object('total',COUNT(*),'mediaCount',COALESCE(SUM(json_array_length(record,'$.media')),0),
            'userCount',COUNT(DISTINCT username),'firstAt',MIN(stamp),'lastAt',MAX(stamp)) {scope} LIMIT ?8 OFFSET ?9")
        }else{
            format!("SELECT record {scope} ORDER BY stamp DESC,entry_id LIMIT ?8 OFFSET ?9")
        };
        let mut st=db.prepare(&sql)?;
        let mut cursor=st.query(params![api.account,section,start,end,term,serde_json::to_string(&people)?,post,limit+1,if stats{0}else{offset}])?;
        let mut items=Vec::new();
        let mut bytes=0usize;
        while let Some(row)=cursor.next()?{
            let raw:String=row.get(0)?;
            bytes+=raw.len();
            if bytes>16*1024*1024{return Err(invalid("请缩小查询范围"));}
            let mut v:Value=serde_json::from_str(&raw)?;
            if !export {
                if let Some(files)=v["media"].as_array_mut(){
                    for (i,f) in files.iter_mut().enumerate(){
                        let id=f["handle"].as_str().unwrap_or_default().to_owned();
                        let live=f["live"]==true;
                        *f=json!({"idx":i,"type":f["mime"],"size":f["size"]});
                        if live { f["live"]=json!(true); }
                        if media{
                            f["url"]=json!(format!("http://127.0.0.1:{}/api/v1/media/{id}",api.port));
                            cmd_export::archive::links::api_image_id(db,&id,f)?;
                        }
                    }
                }
            }
            items.push(v);
        }
        Ok(items)
    }).map_err(|_|INVALID)?;
    api.check(state)?;
    let mut data = data;
    if stats {
        return data.pop().ok_or(INVALID);
    }
    if let Some(index) = idx {
        return data
            .first()
            .and_then(|v| v["media"].get(index))
            .cloned()
            .ok_or(NOT_FOUND);
    }
    if export {
        if data.len() > limit {
            return Err(LARGE);
        }
        return Ok(Value::Array(data));
    }
    let more = data.len() > limit;
    data.truncate(limit);
    Ok(
        json!({"items":data,"count":data.len(),"total":null,"hasMore":more,"nextOffset":more.then_some(offset+limit)}),
    )
}
pub(super) fn list(state: &AppState, api: &Service, path: &str, args: &Value) -> ResultApi<Value> {
    if path == "/api/v1/sns/export" {
        return Err(METHOD);
    }
    rows(state, api, path, args)
}
pub(super) fn image(state: &AppState, api: &Service, md5: &str) -> ResultApi<(String, String)> {
    api.check(state)?;
    if !api.archives && !api.chat_media {
        return Err(DENIED);
    }
    if md5.len() != 32 || !md5.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(INVALID);
    }
    let file = state
        .db
        .with(|db| {
            cmd_export::archive::links::image_by_md5(
                db,
                &api.account,
                &md5.to_ascii_lowercase(),
                api.chat_media,
                api.archives,
            )
        })
        .map_err(|_| NOT_FOUND)?;
    api.check(state)?;
    file.ok_or(NOT_FOUND)
}

pub(super) fn avatar_url(api: &Service, handle: &str) -> String {
    format!("http://127.0.0.1:{}/api/v1/media/avatar-{handle}", api.port)
}

// 只有发过可见消息的群成员或另行授权的群名单成员才可由接口定位。
const VISIBLE_AVATAR: &str = "FROM library_avatar a JOIN chat_group g ON a.account_id=g.account_id AND a.room=g.id
    WHERE a.account_id=?1 AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')
    AND (a.username IN (a.room,a.account_id)
        OR (?2 AND EXISTS (SELECT 1 FROM library_directory d WHERE d.account_id=a.account_id AND d.room=a.room AND d.username=a.username))
        OR EXISTS (SELECT 1 FROM msg WHERE account_id=a.account_id AND group_id=a.room AND sender_id=a.username
                   AND withdraw_at IS NULL AND is_system=0))";

pub(super) fn avatar(state: &AppState, api: &Service, args: &Value) -> ResultApi<Value> {
    api.check(state)?;
    if !api.chat_media {
        return Err(DENIED);
    }
    let user = param(args, &["username"])?.ok_or(INVALID)?;
    let room = param(args, &["group_id"])?;
    let (id, mime): (String, String) = state
        .db
        .with(|db| {
            let mut stmt = db.prepare(&format!(
                "SELECT a.handle,a.mime,a.room {VISIBLE_AVATAR} AND a.username=?3
             AND (?4 IS NULL OR a.room=?4) ORDER BY (a.room=?3) DESC LIMIT 2"
            ))?;
            let mut rows = stmt.query(params![api.account, api.directory, user, room])?;
            let row = rows.next()?.ok_or_else(|| invalid("没有对应头像"))?;
            let direct = row.get::<_, String>(2)? == user;
            let result = (row.get(0)?, row.get(1)?);
            if !direct && rows.next()?.is_some() {
                return Err(invalid("请指定头像来源会话"));
            }
            Ok(result)
        })
        .map_err(|_| NOT_FOUND)?;
    api.check(state)?;
    Ok(json!({"type":mime,"url":avatar_url(api,&id)}))
}

pub(super) fn attachment(state: &AppState, api: &Service, id: &str) -> ResultApi<(String, Vec<u8>)> {
    api.check(state)?;
    if let Some(handle) = id.strip_prefix("avatar-") {
        if !api.chat_media {
            return Err(DENIED);
        }
        return state
            .db
            .with(|db| {
                Ok(db.query_row(
                    &format!("SELECT a.mime,a.content {VISIBLE_AVATAR} AND a.handle=?3"),
                    params![api.account, api.directory, handle],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?)
            })
            .map_err(|_| NOT_FOUND);
    }
    if let Some(handle) = id.strip_prefix("chat-") {
        if !api.chat_media {
            return Err(DENIED);
        }
        if Uuid::parse_str(handle).is_err() {
            return Err(NOT_FOUND);
        }
        return state
            .db
            .with(|db| cmd_export::archive::links::api_bytes(db, &api.account, handle))
            .map_err(|_| NOT_FOUND);
    }
    if !api.archives {
        return Err(DENIED);
    }
    if Uuid::parse_str(id).is_err() {
        return Err(NOT_FOUND);
    }
    state.db.with(|db|{
        Ok(db.query_row("SELECT json_extract(file.value,'$.mime'),m.content FROM library_media m
            JOIN library_archive a USING(account_id,section,entry_id), json_each(a.record,'$.media') file
            WHERE m.account_id=?1 AND m.handle=?2 AND m.section IN ('favorites','moments') AND json_extract(file.value,'$.handle')=?2",
             (&api.account,id),|row|Ok((row.get(0)?,row.get(1)?)))?)
    }).map_err(|_|NOT_FOUND)
}
pub(super) fn download(
    state: &AppState,
    api: &Service,
    stream: &mut TcpStream,
    req: Request,
) -> ResultApi<()> {
    api.check(state)?;
    if param(&req.args, &["account", "accountId", "account_id"])?.is_some_and(|a| a != api.account)
    {
        return Err(DENIED);
    }
    let (mime, content) = if let Some(id) = req.path.strip_prefix("/api/v1/media/proxy/") {
        if req.method != "GET" {
            return Err(METHOD);
        }
        api.remote.download(state, api, id)?
    } else if let Some(id) = req.path.strip_prefix("/api/v1/media/") {
        if req.method != "GET" {
            return Err(METHOD);
        }
        let bound;
        let id = if let Some(md5) = id.strip_prefix("by-md5/") {
            bound = image(state, api, md5)?.0;
            &bound
        } else {
            id
        };
        let (mime, data) = attachment(state, api, id)?;
        if !matches!(
            mime.as_str(),
            "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "audio/ogg"
                | "audio/wav"
                | "audio/mpeg"
                | "audio/mp4"
                | "video/mp4"
        ) {
            return Err(INVALID);
        }
        (mime, data)
    } else {
        authorize(state, api, &req.args)?;
        if req.method != "POST" {
            return Err(METHOD);
        }
        for key in [
            "outputDir",
            "output_dir",
            "limit",
            "offset",
            "cursor",
            "exportMedia",
            "exportImages",
            "exportLivePhotos",
            "exportVideos",
        ] {
            if req.args.get(key).is_some() {
                return Err(INVALID);
            }
        }
        let format = param(&req.args, &["format"])?.unwrap_or("json");
        let mime = match format {
            "json" => "application/json",
            "html" => "text/html",
            "markdown" => "text/markdown",
            "txt" => "text/plain",
            _ => return Err(INVALID),
        };
        let data = rows(state, api, &req.path, &req.args)?;
        let content = cmd_export::archive::document(data, format).map_err(|_| INVALID)?;
        (format!("{mime}; charset=utf-8"), content)
    };
    if content.len() > 32 * 1024 * 1024 {
        return Err(LARGE);
    }
    api.check(state)?;
    write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Disposition: attachment\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",content.len()).and_then(|_|stream.write_all(&content)).map_err(|_|INVALID)
}
