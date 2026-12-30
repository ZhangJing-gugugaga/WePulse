//! 可选的本机通讯录权限。群名单与聊天发送人是两个不同的数据集。
use super::*;
use crate::store::message_repo::HISTORY_SCOPE;
use query::{bounds, flag, group, keyword, param};
use rusqlite::params;

fn page(mut items: Vec<Value>, offset: usize, limit: usize, total: usize, key: &str) -> Value {
    items.truncate(limit);
    let count = items.len();
    let next = offset + count;
    let more = next < total;
    let mut result = json!({"items":items,"count":count,"total":total,"hasMore":more,
        "source":"directory","nextOffset":more.then_some(next),
        "page":{"hasMore":more,"nextCursor":more.then_some(next.to_string())}});
    result[key] = Value::Array(items);
    result
}

pub(super) fn contacts(state: &AppState, api: &Service, args: &Value) -> ResultApi<Value> {
    if !api.directory {
        return Err(DENIED);
    }
    let (offset, limit) = bounds(args, 200)?;
    let id = group(args)?;
    let ids = query::usernames(args)?;
    if id.is_some() && !ids.is_empty() {
        return Err(INVALID);
    }
    let keyword = keyword(args)?.unwrap_or("");
    let flags = ["include_friends", "include_groups", "include_officials"]
        .map(|k| flag(args, k).map(|v| v.unwrap_or(true)));
    let [friends, groups, officials] = flags;
    let order = match param(args, &["order"])? {
        Some("desc") => "DESC",
        None | Some("asc") => "ASC",
        _ => return Err(INVALID),
    };
    let values = params![
        api.account,
        id,
        serde_json::to_string(&ids).map_err(|_| INVALID)?,
        keyword,
        friends?,
        groups?,
        officials?
    ];
    state.db.with(|db|{
        let scope = "FROM library_directory d WHERE account_id=?1 AND room=''
            AND (?2 IS NULL OR username=?2) AND (?3='[]' OR username IN (SELECT value FROM json_each(?3)))
            AND (?4='' OR instr(lower(display_name||' '||username||' '||nickname||' '||remark||' '||alias),lower(?4))>0)
            AND CASE kind WHEN '群聊' THEN ?6 WHEN '公众号' THEN ?7 ELSE ?5 END";
        let total:usize=db.query_row(&format!("SELECT count(*) {scope}"),values,|r|r.get(0))?;
        let mut stmt=db.prepare(&format!("SELECT username,display_name,kind,nickname,remark,alias,updated_at {scope}
            ORDER BY display_name {order},username {order} LIMIT {limit} OFFSET {offset}"))?;
        let mut rows=stmt.query(values)?;
        let mut items=Vec::new();
        while let Some(r)=rows.next()? {
            let username:String=r.get(0)?;
            let name:String=r.get(1)?;
            let kind:String=r.get(2)?;
            let category=match kind.as_str() {"群聊"=>"group","公众号"=>"official","曾经的好友"=>"former",_=>"private"};
            let mut item=json!({"username":username,"id":username,"displayName":name,"name":name,
                "type":category,"sessionType":category,"kind":kind,"updatedAt":r.get::<_,String>(6)?});
            for (i,key) in [(3,"nickname"),(4,"remark"),(5,"alias")] {
                let field:String=r.get(i)?;
                if !field.is_empty(){item[key]=json!(field);}
            }
            if id.is_some(){
                let active="FROM library_directory d JOIN chat_group g ON d.account_id=g.account_id AND d.room=g.id
                    WHERE d.account_id=?1 AND d.room<>'' AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')";
                if category=="group" {
                    let (count,owner):(usize,Option<String>)=db.query_row(&format!("SELECT count(*),max(CASE WHEN d.kind='群主' THEN d.username END) {active} AND d.room=?2"),
                        (&api.account,&username),|r|Ok((r.get(0)?,r.get(1)?)))?;
                    if count>0{item["memberCount"]=json!(count);}
                    if let Some(owner)=owner{item["owner"]=json!(owner);}
                }else{
                    let mut groups=db.prepare(&format!("SELECT d.room,g.name {active} AND d.username=?2 ORDER BY g.name,d.room"))?;
                    let common=groups.query_map((&api.account,&username),|r|Ok(json!({"username":r.get::<_,String>(0)?,"displayName":r.get::<_,String>(1)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    if !common.is_empty(){item["commonGroups"]=json!(common);}
                }
            }
            items.push(item);
        }
        Ok(page(items,offset,limit,total,"contacts"))
    }).map_err(|_|INVALID)
}

pub(super) fn members(state: &AppState, api: &Service, args: &Value) -> ResultApi<Value> {
    if !api.directory {
        return Err(DENIED);
    }
    let room = group(args)?
        .filter(|id| id.ends_with("@chatroom"))
        .ok_or(INVALID)?;
    let (offset, limit) = bounds(args, 200)?;
    let counts = flag(args, "includeMessageCounts")?.unwrap_or(false);
    let term = keyword(args)?.unwrap_or("");
    state.db.with(|db|{
        let visible:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM chat_group WHERE account_id=?1 AND id=?2
            AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly'))",(&api.account,room),|r|r.get(0))?;
        if !visible{return Ok(None)}
        let scope="FROM library_directory WHERE account_id=?1 AND room=?2
            AND (?3='' OR instr(lower(display_name||' '||username||' '||nickname||' '||remark||' '||room_name),lower(?3))>0)";
        let values=params![api.account,room,term];
        let total:usize=db.query_row(&format!("SELECT COUNT(*) {scope}"),values,|r|r.get(0))?;
        let mut stmt=db.prepare(&format!("SELECT username,display_name,kind,room_name,nickname,remark {scope}
            ORDER BY (kind='群主') DESC,(kind='管理员') DESC,display_name,username LIMIT {limit} OFFSET {offset}"))?;
        let mut rows=stmt.query(values)?;
        let mut items=Vec::new();
        let mut speakers=HashMap::<String,usize>::new();
        let mut truncated=false;
        if counts && total>offset {
            let mut stmt=db.prepare(&format!("SELECT sender_id FROM msg WHERE {HISTORY_SCOPE} AND group_id=?2
                AND withdraw_at IS NULL AND NOT is_system AND sender_id IS NOT NULL AND sender_id<>''
                ORDER BY sent_at_utc DESC,id DESC LIMIT 100001"))?;
            let mut messages=stmt.query((&api.account,room))?;
            let mut n=0;
            while let Some(r)=messages.next()?{
                if n==100_000 {truncated=true;break;}
                *speakers.entry(r.get(0)?).or_default()+=1;
                n+=1;
            }
        }
        while let Some(r)=rows.next()?{
            let username:String=r.get(0)?;
            let role:String=r.get(2)?;
            let mut item=json!({"username":username,"displayName":r.get::<_,String>(1)?,"chatroomId":room});
            if role=="群主"{item["isOwner"]=json!(true);}
            if role=="管理员"{item["isAdmin"]=json!(true);}
            for (i,key) in [(3,"roomNickname"),(4,"nickname"),(5,"remark")] {
                let field:String=r.get(i)?;
                if !field.is_empty(){item[key]=json!(field);}
            }
            if counts{item["messageCount"]=json!(speakers.get(&username).copied().unwrap_or_default());}
            items.push(item);
        }
        let mut result=page(items,offset,limit,total,"members");
        if counts{result["countsTruncated"]=json!(truncated);}
        Ok(Some(result))
    }).map_err(|_|INVALID)?.ok_or(DENIED)
}
