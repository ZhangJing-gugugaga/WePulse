//! 本机接口与桌面复用导出器。只允许保存到用户在导出中心选过的目录，每次新建。
use super::*;

fn options(group: &str, format: &str) -> AppResult<Options> {
    let value: Options = serde_json::from_value(
        json!({"groups":[group],"format":format,"mode":"copy","layout":"job"}),
    )?;
    value.validate()?;
    Ok(value)
}
pub(in crate::ipc) fn chatlab_sync(
    state: &AppState,
    account: &str,
    group: &str,
    since: i64,
    end: Option<i64>,
    limit: usize,
) -> AppResult<Value> {
    authorize(state, account)?;
    let options = options(group, "chatlab-json")?;
    let after = |ts: i64| {
        ts.checked_add(1)
            .and_then(|t| chrono::DateTime::<Utc>::from_timestamp(t, 0))
            .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
            .ok_or_else(|| invalid("时间越界"))
    };
    let range = (
        after(since)?,
        end.map(after)
            .transpose()?
            .unwrap_or_else(|| "9999-12-31T23:59:59Z".into()),
    );
    if range.0 > range.1 || !(1..=5000).contains(&limit) {
        return Err(invalid("同步范围无效"));
    }
    let chat = data::Chat::new(account, group, &options, &range);
    let result=state.db.with(|conn|{
        let version=chat.version(conn,i64::MAX)?;
        let mut cursor=(String::new(),0);
        let mut last=since;
        let mut more=false;
        let mut messages=Vec::new();
        let mut bytes=0;
        let mut members=std::collections::BTreeMap::new();
        if version.identity.private{members=chat.members(conn,&version)?;}
        // since 为秒级游标，分页边界必须保留同一秒内的所有消息。
        'pages:loop{
            let page=chat.page(conn,&version,&cursor)?;
            if page.is_empty(){break;}
            for item in page{
                if messages.len()>=limit&&item.timestamp!=last{more=true;break 'pages;}
                bytes+=item.content.len()+item.name.len()+item.sender.len();
                if bytes>16*1024*1024||messages.len()>=50000{return Err(invalid("同一时间段的同步资料过大"));}
                members.entry(item.sender.clone()).or_insert_with(||item.name.clone());
                messages.push(formats::chatlab_message(&item));
                last=item.timestamp;
                cursor=item.cursor;
            }
        }
        let identity=&version.identity;
        let mut meta=json!({"name":identity.name,"platform":"wechat","ownerId":identity.owner,
            "type":if identity.private{"private"}else{"group"}});
        if !identity.private{meta["groupId"]=json!(identity.group);}
        let members:Vec<_>=members.into_iter().map(|(id,name)|json!({"platformId":id,"accountName":name})).collect();
        Ok(json!({"chatlab":{"version":"0.0.2","generator":"WePulse","exportedAt":Utc::now().timestamp()},
            "meta":meta,"members":members,"messages":messages,"sync":{"hasMore":more,"nextSince":last}}))
    })?;
    authorize(state, account)?;
    Ok(result)
}

pub(in crate::ipc) fn records(state: &AppState, account: &str, q: Value) -> AppResult<Value> {
    let args: tables::Query = serde_json::from_value(q)?;
    if args.format.is_some() {
        return Err(invalid("只读查询不接受导出格式"));
    }
    let data = tables::collect(state, account, &args)?;
    let rows:Vec<_>=data.rows.into_iter().map(|row|{
        if args.dataset==tables::Dataset::Members{
            json!({"username":row.values[1],"displayName":row.values[0],"chatroomId":row.group,
                "messageCount":row.values[3].parse::<usize>().ok(),"lastAt":row.values[4]})
        }else{json!({"id":row.message.map(|i|i.to_string()),"conversation_id":row.group,"values":row.values})}
    }).collect();
    Ok(json!({"items":rows,"count":rows.len(),"hasMore":data.more}))
}

pub(in crate::ipc) fn api_options(
    group: &str,
    format: &str,
    include_media: bool,
    start_ms: Option<i64>,
    end_ms: Option<i64>,
) -> AppResult<Options> {
    let mut options = options(group, format)?;
    options.include_media = include_media;
    if start_ms.is_some() || end_ms.is_some() {
        let bad = || invalid("请检查导出的起止时间。");
        // 结束边界必须仍能表示为四位年份的 UTC 时间。
        const MAX_MS: i64 = 253_402_300_798_999;
        let first = start_ms.unwrap_or(0);
        let last = end_ms.unwrap_or(MAX_MS);
        if first < 0 || first > last || last > MAX_MS {
            return Err(bad());
        }
        // 本机消息时间为整秒。起点向上取整，终点包含所在秒。两个边界相等表示没有命中。
        let utc = |sec: i64| {
            chrono::DateTime::<Utc>::from_timestamp(sec, 0)
                .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
                .ok_or_else(bad)
        };
        let start = utc((first + 999) / 1000)?;
        let end = utc(last / 1000 + 1)?;
        options.api_range = Some((start, end));
    }
    options.validate()?;
    Ok(options)
}

pub(in crate::ipc) fn api_export(
    state: &AppState,
    account: &str,
    options: Options,
) -> AppResult<Value> {
    authorize(state, account)?;
    let app = state.app().ok_or_else(|| invalid("导出中心不可用"))?;
    let coord = app.state::<Coordinator>();
    let mut active = coord.0.lock().map_err(|_| invalid("导出忙"))?;
    let folder = load(state, account)?
        .folder
        .ok_or_else(|| invalid("请先选择导出目录"))?;
    let spec = Spec { folder, options };
    launch(&app, &mut active, account, spec, false)?;
    let report = active
        .as_ref()
        .ok_or_else(|| invalid("任务未创建"))?
        .report();
    Ok(json!({"id":report.id,"status":"queued"}))
}
