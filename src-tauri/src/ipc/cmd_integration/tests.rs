use super::*;
use crate::{config::Preset, ipc::cmd_library, store::Db};

pub(super) fn sample() -> (AppState, Service) {
    let s = AppState::new(
        Db::in_memory().unwrap(),
        Preset::load().unwrap(),
        std::env::temp_dir(),
    );
    s.set_account("acct");
    settings_repo::set_bool(&s.db, keys::NOTICE_WX, true).unwrap();
    s.db.with(|conn|{
        conn.execute_batch("INSERT INTO chat_group(account_id,id,name,selected,first_seen_at,updated_at)
          VALUES('acct','a@chatroom','甲',1,'',''),('acct','b','乙',0,'',''),('other','a@chatroom','丙',1,'','');
          INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at)
          SELECT 'acct','a@chatroom','builtin','test'||value,'2026-11-04T10:00:00Z','2026-11-04T10:00:00Z','user','小周',1,'会议 '||value,'' FROM json_each('[1,2,3,4,5,6]');
          UPDATE msg SET sent_at_utc='2026-11-04T10:00:01Z' WHERE id=3;
          UPDATE msg SET account_id='other' WHERE id=4;
          UPDATE msg SET group_id='b' WHERE id=5;
          UPDATE msg SET withdraw_at='2026-11-04T10:00:01Z' WHERE id=6;")?;Ok(())
    }).unwrap();
    (s, Service::new("acct".into(), 5031, false))
}

#[test]
fn invalid_export_limits_are_rejected_before_starting_the_job() {
    let (state, api) = sample();
    for fields in [
        json!({"start_time_unix_ms":"1234","end_time_unix_ms":"1233"}),
        json!({"start_time_unix_ms":"not-a-number"}),
        json!({"end_time_unix_ms":-1}),
        json!({"end_time_unix_ms":"9223372036854775807"}),
        json!({"start_time_unix_ms":null}),
        json!({"start_time_unix_ms":1.5}),
        json!({"start_time":1234}),
        json!({"destination_path":"other.json"}),
        json!({"unknown_filter":true}),
    ] {
        let mut args = fields;
        args["conversation_id"] = json!("a@chatroom");
        assert_eq!(
            query::dispatch(&state, &api, "/api/v1/exports", "POST", &args),
            Err(INVALID)
        );
    }
}

#[test]
fn pages_close_on_seconds_and_match_local_visibility() {
    let (state, api) = sample();
    let run =
        |key: &str, v: Value| query::dispatch(&state, &api, &format!("/api/v1/{key}"), "GET", &v);
    let chat = "sessions/a%40chatroom/messages";
    let first = run(chat, json!({"limit":1})).unwrap();
    assert_eq!(first["messages"].as_array().unwrap().len(), 2);
    assert_eq!(first["sync"]["hasMore"], true);
    let next = run(chat, json!({"limit":1,"since":first["sync"]["nextSince"]})).unwrap();
    assert_eq!(next["messages"].as_array().unwrap().len(), 1);
    assert_eq!(next["sync"]["hasMore"], false);
    let results = run("search", json!({"query":"会议"})).unwrap();
    assert_eq!(results["count"], 3);
    assert_eq!(
        run(
            "search",
            json!({"keyword":"会议","group_by_conversation":true})
        )
        .unwrap()["items"][0]["match_count"],
        3
    );
    assert_eq!(run("sessions", json!({})).unwrap()["count"], 1);
    assert_eq!(
        run("group-members", json!({"chatroomId":"a@chatroom"})).unwrap()["count"],
        1
    );
    assert_eq!(
        run("search", json!({"keyword":"会议","account":"other"})),
        Err(DENIED)
    );
    assert_eq!(
        run("messages", json!({"username":"b","talker":"b"})),
        Err(INVALID)
    );
    assert!(run("unknown", json!({})).is_err());
    state.locked.store(true, Ordering::Release);
    assert_eq!(run("sessions", json!({})), Err(PAUSED));
}

#[test]
fn mcp_has_no_writes_and_rejects_undeclared_arguments() {
    let (state, api) = sample();
    let call = |name: &str, args: Value| {
        mcp::dispatch(&state,&api,json!({"id":5,"jsonrpc":"2.0","method":"tools/call","params":{"name":name,"arguments":args}})).unwrap()
    };
    assert_eq!(
        call("wechat.chat.search_messages", json!({"query":"会议"}))["result"]["structuredContent"]
            ["count"],
        3
    );
    assert_eq!(
        call(
            "wechat.chat.search_messages",
            json!({"query":"会议","unknown":true})
        )["result"]["isError"],
        true
    );
    assert_eq!(
        call("wechat.chat.send_text", json!({}))["result"]["isError"],
        true
    );
}

#[test]
fn app_cards_and_raw_message_obey_visibility_and_preserve_display_fields() {
    let (state, api) = sample();
    let call = |name: &str, args: Value| {
        mcp::dispatch(&state,&api,json!({"id":1,"jsonrpc":"2.0","method":"tools/call","params":{"name":name,"arguments":args}})).unwrap()["result"].clone()
    };
    let set_card = |sub: i64, text: &str| {
        state.db.with(|db|{
        db.execute("UPDATE msg SET type_code=49,type_full=?1,server_id='9007199254740993',text=?2 WHERE id=1",
            rusqlite::params![(sub<<32)+49,text])?;
        Ok(())
    }).unwrap()
    };
    let args = json!({"session_id":"a@chatroom","server_id":"9007199254740993"});
    let card = "wechat.chat.resolve_app_message";
    let history = "wechat.chat.resolve_chat_history";
    let raw = "wechat.chat.get_message_raw";
    set_card(19, "[聊天记录] 小叶：校对样书\n小宋：已收到");
    let result = call(history, args.clone());
    assert_eq!(
        result["structuredContent"]["lines"],
        json!(["小叶：校对样书", "小宋：已收到"])
    );
    assert_eq!(result["structuredContent"]["preview"], true);
    let item = call(raw, json!({"username":"a@chatroom","message_id":"1"}));
    assert_eq!(item["structuredContent"]["server_id"], "9007199254740993");
    assert_eq!(item["structuredContent"]["subtype"], 19);
    assert_eq!(
        call(raw, json!({"username":"a@chatroom","id":1,"message_id":2}))["isError"],
        true
    );
    for id in [4, 5, 6] {
        assert_eq!(
            call(
                raw,
                json!({"username":if id==5{"b"}else{"a@chatroom"},"id":id})
            )["isError"],
            true
        );
    }
    set_card(6, "[文件] 归档 (第二版).pdf (256 B)");
    assert_eq!(call(history, args.clone())["isError"], true);
    let file = call(card, args.clone());
    assert_eq!(file["structuredContent"]["bytes"], 256);
    assert_eq!(file["structuredContent"]["title"], "归档 (第二版).pdf");
    set_card(5, "[文章] 样书 — 出版社 https://example.org/book");
    assert_eq!(
        call(card, args.clone())["structuredContent"]["url"],
        "https://example.org/book"
    );
    set_card(5, "[文章] 异常目标 javascript:alert(1)");
    assert!(call(card, args.clone())["structuredContent"]
        .get("url")
        .is_none());
    set_card(33, "选择到店日期");
    assert_eq!(
        call(card, args.clone())["structuredContent"]["kind"],
        "applet"
    );
    set_card(5, "  <msg><appmsg><title>内部字段</title></appmsg></msg>");
    let unparsed = call(raw, args.clone());
    assert_eq!(unparsed["structuredContent"]["text_decoded"], false);
    assert!(!unparsed.to_string().contains("内部字段"));
    assert_eq!(call(card, args.clone())["isError"], true);
    let (applet, _) = crate::datasource::wechat::text::decode_content(
        "<appmsg><type>36</type><title>选择到店日期</title></appmsg>", 49,
    );
    set_card(0, &applet);
    let parsed = call(card, args.clone());
    assert_eq!(parsed["structuredContent"]["kind"], "applet");
    assert_eq!(parsed["structuredContent"]["title"], "选择到店日期");
    let page = cmd_library::page(&state.db, "acct", &cmd_library::PageQuery {
        category: Some("applet".into()), ..Default::default()
    }).unwrap();
    assert_eq!(page.items.len(), 1);
    assert!(page.items[0].card.is_some());
    state
        .db
        .with(|db| {
            db.execute("UPDATE msg SET withdraw_at='now' WHERE id=1", [])?;
            Ok(())
        })
        .unwrap();
    for name in [raw, card, history] {
        let result = call(name, args.clone());
        assert_eq!(result["isError"], true);
        assert!(!result.to_string().contains("到店日期"));
    }
}

#[test]
fn payment_notices_only_include_visible_payment_account_messages() {
    let (state, api) = sample();
    state
        .db
        .with(|db| {
            db.execute_batch(
                "INSERT INTO chat_group(account_id,id,name,selected,first_seen_at,updated_at)
          VALUES ('acct','gh_pay','微信支付',1,'',''),('acct','gh_shop','商店',1,'','');
          UPDATE msg SET text='收款提示', group_id=CASE id WHEN 3 THEN 'gh_shop' ELSE 'gh_pay' END;
          UPDATE msg SET text='服务条款更新' WHERE id=2;
          UPDATE msg SET group_id='a@chatroom' WHERE id=5;",
            )?;
            Ok(())
        })
        .unwrap();
    let call = || {
        mcp::dispatch(
            &state,
            &api,
            json!({"jsonrpc":"2.0","method":"tools/call","id":1,
        "params":{"name":"wechat.biz.get_pay_records","arguments":{}}}),
        )
        .unwrap()["result"]["structuredContent"]
            .clone()
    };
    let notices = call();
    assert_eq!(notices["source"], "notification");
    assert_eq!(notices["count"], 1);
    assert_eq!(notices["items"][0]["id"], "1");
    state
        .db
        .with(|db| {
            db.execute("UPDATE chat_group SET paused=1 WHERE id='gh_pay'", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(call()["count"], 0);
}

#[test]
fn loopback_denies_missing_auth_cross_origin_and_untrusted_host() {
    let (state, mut api) = sample();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    api.port = listener.local_addr().unwrap().port();
    let check = |host: &str, authenticated: bool, cross_origin: bool| {
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        write!(
            client,
            "GET /api/v1/sessions HTTP/1.1\r\nHost: {host}:{}\r\n",
            api.port
        )
        .unwrap();
        if authenticated {
            write!(
                client,
                "Authorization: Bearer {}\r\n",
                api.token.lock().unwrap()
            )
            .unwrap();
        }
        if cross_origin {
            write!(client, "Origin: http://localhost\r\n").unwrap();
        }
        write!(client, "\r\n").unwrap();
        let res = api.serve(&mut server, &state);
        drop(server);
        if res.is_ok() {
            let mut out = String::new();
            client.read_to_string(&mut out).unwrap();
            assert!(out.starts_with("HTTP/1.1 200") && out.contains("甲"));
            assert!(
                !out.contains("乙")
                    && !out.contains("丙")
                    && !out.contains(api.token.lock().unwrap().as_str())
            );
        }
        res
    };
    assert_eq!(check("localhost", false, false), Err(AUTH));
    assert_eq!(check("localhost", true, true).unwrap_err().0, 403);
    assert_eq!(check("example.com", true, false).unwrap_err().0, 403);
    assert!(check("127.0.0.1", true, false).is_ok());
}

#[test]
fn mcp_wrapped_and_combined_queries_keep_scope_and_honor_aliases() {
    let (state, api) = sample();
    let call = |tool: &str, args: Value| {
        mcp::dispatch(
            &state,
            &api,
            json!({"jsonrpc":"2.0","id":2,
        "method":"tools/call","params":{"name":tool,"arguments":args}}),
        )
        .unwrap()["result"]
            .clone()
    };
    let meta = call("wechat.analytics.get_wrapped_meta", json!({}));
    assert_eq!(meta["structuredContent"]["years"], json!([2026]));
    assert_eq!(meta["structuredContent"]["cards"][0]["card_id"], "overview");
    let card = call(
        "wechat.analytics.get_wrapped_card",
        json!({"year":2026,"card_id":"overview"}),
    );
    assert_eq!(card["structuredContent"]["data"]["received"], 3);
    let report = call(
        "wechat.analytics.get_wrapped_annual",
        json!({"year":"2025"}),
    );
    assert_eq!(report["structuredContent"]["received"], 0);
    let messages = call(
        "wechat.mobile.get_session_bundle",
        json!({"session_id":"a@chatroom","limit":2,"include_analytics":true}),
    );
    assert_eq!(messages["structuredContent"]["nextOffset"], 2);
    assert_eq!(messages["structuredContent"]["analytics"]["received"], 3);
    assert_eq!(
        call(
            "wechat.mobile.get_session_bundle",
            json!({"session_id":"b"})
        )["isError"],
        true
    );
    let hits = call(
        "wechat.mobile.search_context",
        json!({"query":"会议","start_time":20261104}),
    );
    assert_eq!(hits["structuredContent"]["count"], 3);
    assert_eq!(
        hits["structuredContent"]["sessions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        call(
            "wechat.mobile.search_context",
            json!({"query":"会议","start_time":20261105})
        )["structuredContent"]["count"],
        0
    );
    assert_eq!(
        call(
            "wechat.mobile.search_context",
            json!({"query":"会议","start":0,"start_time":0})
        )["isError"],
        true
    );
    assert_eq!(
        call("wechat.biz.list_accounts", json!({}))["structuredContent"]["count"],
        0
    );
    assert_eq!(
        call("wechat.biz.get_messages", json!({"username":"a@chatroom"}))["isError"],
        true
    );
    assert_eq!(
        call("wechat.mobile.get_home_snapshot", json!({}))["structuredContent"]["sessions"][0]
            ["username"],
        "a@chatroom"
    );
}

#[test]
fn directory_permission_distinguishes_roster_from_speakers_and_scopes_counts() {
    let (state, mut api) = sample();
    state
        .db
        .with(|db| {
            db.execute_batch(
                "INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at) VALUES
            ('acct','','quiet','未发言','好友','同学','项目组','example','',''),
            ('acct','','a@chatroom','甲','群聊','','','','',''),
            ('acct','','gh_demo','示例资讯','公众号','','','','',''),
            ('other','','quiet','另一个账号','好友','','','','',''),
            ('acct','a@chatroom','quiet','未发言','群主','','','','静静',''),
            ('acct','a@chatroom','user','小周','成员','','','','','');",
            )?;
            Ok(())
        })
        .unwrap();
    let run = |api: &Service, path: &str, args: Value| {
        query::dispatch(&state, api, &format!("/api/v1/{path}"), "GET", &args)
    };
    let query = json!({"chatroomId":"a@chatroom","includeMessageCounts":true,"limit":1});
    let speakers = run(&api, "group-members", query.clone()).unwrap();
    assert_eq!(speakers["source"], "speakers");
    assert!(!speakers.to_string().contains("quiet"));
    assert_eq!(
        run(&api, "contacts", json!({"keyword":"同学"})).unwrap()["count"],
        0
    );
    api.directory = true;
    let first = run(&api, "group-members", query.clone()).unwrap();
    assert_eq!(first["total"], 2);
    assert_eq!(first["nextOffset"], 1);
    assert_eq!(first["members"][0]["isOwner"], true);
    assert_eq!(first["members"][0]["messageCount"], 0);
    let mut second = query.clone();
    second["offset"] = json!(1);
    let speaker = run(&api, "group-members", second).unwrap();
    assert_eq!(speaker["items"][0]["messageCount"], 3);
    assert!(speaker["items"][0].get("isAdmin").is_none());
    state.db.with(|db| {
        db.execute("INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at) VALUES('acct','a@chatroom','mod','高同学','管理员','','','','','')", [])?;
        Ok(())
    }).unwrap();
    let admins = run(&api, "group-members", json!({"chatroomId":"a@chatroom","offset":1})).unwrap();
    assert_eq!(admins["items"][0]["username"], "mod");
    assert_eq!(admins["items"][0]["isAdmin"], true);
    assert!(admins["items"][0].get("isOwner").is_none());
    let find = run(
        &api,
        "contacts",
        json!({"usernames":"quiet,gh_demo","include_officials":false}),
    )
    .unwrap();
    assert_eq!(find["count"], 1);
    assert_eq!(find["items"][0]["nickname"], "同学");
    let profile = run(&api, "contacts", json!({"username":"quiet"})).unwrap();
    assert_eq!(
        profile["items"][0]["commonGroups"][0]["username"],
        "a@chatroom"
    );
    let owner = run(&api, "contacts", json!({"username":"a@chatroom"})).unwrap();
    assert_eq!(owner["items"][0]["owner"], "quiet");
    assert_eq!(run(&api, "contacts", json!({"usernames":[]})), Err(INVALID));
    let result=mcp::dispatch(&state,&api,json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{
        "name":"wechat.contacts.get_group_members","arguments":{"chatroomId":"a@chatroom","keyword":"静静"}}})).unwrap();
    let item = &result["result"]["structuredContent"]["items"][0];
    assert_eq!(item["username"], "quiet");
    assert!(item.get("messageCount").is_none());
    state
        .db
        .with(|db| {
            db.execute("UPDATE chat_group SET paused=1 WHERE account_id='acct'", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(run(&api, "group-members", query), Err(DENIED));
    assert!(!run(&api, "contacts", json!({"username":"quiet"}))
        .unwrap()
        .to_string()
        .contains("a@chatroom"));
}

fn get_media(state: &AppState, api: &Service, path: &str) -> ResultApi<Vec<u8>> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (mut server, _) = listener.accept().unwrap();
    archive::download(
        state,
        api,
        &mut server,
        Request {
            method: "GET".into(),
            path: path.into(),
            args: json!({}),
        },
    )?;
    drop(server);
    let mut bytes = vec![];
    client.read_to_end(&mut bytes).unwrap();
    Ok(bytes)
}

#[test]
fn avatar_links_require_media_grant_and_visible_member_on_each_download() {
    let (state, mut api) = sample();
    let id = Uuid::new_v4().to_string();
    let path = format!("/api/v1/media/avatar-{id}");
    state.db.with(|db|{
        db.execute("INSERT INTO library_avatar VALUES('acct','a@chatroom','user',?1,'image/png',X'010203')",[&id])?;
        Ok(())
    }).unwrap();
    let avatar = |api: &Service, args: Value| {
        mcp::dispatch(
            &state,
            api,
            json!({"id":1,"jsonrpc":"2.0","method":"tools/call",
            "params":{"name":"wechat.media.get_avatar_url","arguments":args}}),
        )
        .unwrap()["result"]
            .clone()
    };
    let user = json!({"username":"user"});
    api.archives = true;
    assert_eq!(get_media(&state, &api, &path), Err(DENIED));
    assert_eq!(avatar(&api, user.clone())["isError"], true);
    api.chat_media = true;
    assert!(avatar(&api, user.clone())["structuredContent"]["url"]
        .as_str()
        .unwrap()
        .ends_with(&path));
    assert!(get_media(&state, &api, &path)
        .unwrap()
        .ends_with(&[1, 2, 3]));
    for args in [
        json!({"username":"user","group_id":"b"}),
        json!({"username":"user","account":"other"}),
    ] {
        assert_eq!(avatar(&api, args)["isError"], true);
    }
    state.db.with(|db|{
        db.execute("UPDATE msg SET withdraw_at='now' WHERE account_id='acct'",[])?;
        db.execute("INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at) VALUES('acct','a@chatroom','user','小周','成员','','','','','')",[])?;
        Ok(())
    }).unwrap();
    assert_eq!(get_media(&state, &api, &path), Err(NOT_FOUND));
    assert_eq!(avatar(&api, user.clone())["isError"], true);
    api.directory = true;
    assert!(get_media(&state, &api, &path)
        .unwrap()
        .ends_with(&[1, 2, 3]));
    state.locked.store(true, Ordering::Release);
    assert_eq!(get_media(&state, &api, &path), Err(PAUSED));
    state.locked.store(false, Ordering::Release);
    state
        .db
        .with(|db| {
            db.execute("DELETE FROM chat_group WHERE account_id='acct'", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(get_media(&state, &api, &path), Err(NOT_FOUND));
}

#[test]
fn media_permissions_and_message_recheck_cover_http_and_mcp() {
    let (state, mut api) = sample();
    let handle = Uuid::new_v4().to_string();
    state.db.with(|db|{
        db.execute("UPDATE msg SET server_id='71001',type_code=3,text='[图片]' WHERE id=1",[])?;
        let stamp:i64=db.query_row("SELECT unixepoch(sent_at_utc) FROM msg WHERE id=1",[],|r|r.get(0))?;
        let entry=json!({"id":"photo","username":"a@chatroom","author":"小周","timestamp":stamp,"day":"2026-11-04",
            "text":"图片","kind":"image","comments":[],"likes":[],"missing":0,"origin":{"message":"71001","sender":"user"},
            "media":[{"handle":handle,"size":3,"mime":"image/png"}]});
        db.execute("INSERT INTO library_archive VALUES('acct','media','photo',?1,'小周','a@chatroom','图片',?2)",rusqlite::params![stamp,entry.to_string()])?;
        db.execute("INSERT INTO library_media VALUES('acct','media','photo',?1,X'010203')",[&handle])?;
        crate::store::schema::index_image(db, &handle, &[1, 2, 3])?;
        Ok(())
    }).unwrap();
    let q = json!({"username":"a@chatroom","media":true});
    let load = |api: &Service| query::dispatch(&state, api, "/api/v1/messages", "GET", &q);
    let download = |api: &Service, path: &str| get_media(&state,api,path);
    let path = format!("/api/v1/media/chat-{handle}");
    let md5 = "5289df737df57326fcdd22597afb1fac";
    let by_md5 = format!("/api/v1/media/by-md5/{}", md5.to_ascii_uppercase());
    let image_tool = "wechat.media.get_decrypted_resource_url";
    let tools = |api: &Service| {
        mcp::dispatch(
            &state,
            api,
            json!({"id":1,"jsonrpc":"2.0","method":"tools/list"}),
        )
        .unwrap()
        .to_string()
    };
    assert!(!tools(&api).contains(image_tool));
    assert_eq!(download(&api, &by_md5), Err(DENIED));
    api.archives = true;
    assert!(tools(&api).contains(image_tool));
    assert_eq!(download(&api, &by_md5), Err(NOT_FOUND));
    assert_eq!(load(&api), Err(DENIED));
    assert_eq!(download(&api, &path), Err(DENIED));
    assert!(!tools(&api).contains("wechat.media.get_chat_image_url"));
    api.archives = false;
    api.chat_media = true;
    assert!(tools(&api).contains("wechat.media.get_chat_image_url"));
    let data = load(&api).unwrap();
    assert!(data.to_string().contains(&path));
    assert!(data.to_string().contains(md5));
    assert!(download(&api, &by_md5).unwrap().ends_with(&[1, 2, 3]));
    assert_eq!(download(&api, &format!("{by_md5}/x")), Err(INVALID));
    assert!(download(&api, &path).unwrap().ends_with(&[1, 2, 3]));
    let get = |tool: &str, args: Value| {
        mcp::dispatch(
            &state,
            &api,
            json!({"id":1,"jsonrpc":"2.0","method":"tools/call",
        "params":{"name":tool,"arguments":args}}),
        )
        .unwrap()["result"]
            .clone()
    };
    let params = json!({"username":"a@chatroom","server_id":"71001"});
    let tool = "wechat.media.get_chat_image_url";
    let resolved = get(image_tool, json!({"md5":md5.to_ascii_uppercase()}));
    assert!(resolved["structuredContent"]["url"]
        .as_str()
        .unwrap()
        .ends_with(&path));
    for args in [
        json!({"md5":md5,"account":"other"}),
        json!({"md5":"G".repeat(32)}),
        json!({"md5":0}),
        json!({}),
    ] {
        assert_eq!(get(image_tool, args)["isError"], true);
    }
    for paused in [true, false] {
        state
            .db
            .with(|db| {
                db.execute(
                    "UPDATE chat_group SET paused=?1 WHERE account_id='acct'",
                    [paused],
                )?;
                Ok(())
            })
            .unwrap();
        assert_eq!(download(&api, &by_md5).is_err(), paused);
    }
    let links = get("wechat.mobile.get_media_links", params.clone());
    assert!(links["structuredContent"]["media"][0]["url"]
        .as_str()
        .unwrap()
        .ends_with(&path));
    assert_eq!(
        get(
            "wechat.mobile.get_media_links",
            json!({"post_id":"another"})
        )["isError"],
        true
    );
    assert!(get(tool, params.clone())["structuredContent"]["url"]
        .as_str()
        .unwrap()
        .ends_with(&path));
    assert_eq!(
        get("wechat.media.get_chat_voice_url", params.clone())["isError"],
        true
    );
    assert_eq!(
        get(tool, json!({"username":"b","message_id":"1"}))["isError"],
        true
    );
    let thumb = "wechat.media.get_chat_video_thumb_url";
    assert_eq!(get(thumb, params.clone())["isError"], true);
    state.db.with(|db|{
        db.execute("UPDATE msg SET type_code=43 WHERE id=1",[])?;
        db.execute("UPDATE library_archive SET record=json_insert(record,'$.media[#]',json_object('handle',?1,'mime','video/mp4','size',4)) WHERE entry_id='photo'",[Uuid::new_v4().to_string()])?;
        Ok(())
    }).unwrap();
    assert!(get(thumb, params.clone())["structuredContent"]["url"]
        .as_str()
        .unwrap()
        .ends_with(&path));
    assert_eq!(get(tool, params.clone())["isError"], true);
    state
        .db
        .with(|db| {
            db.execute("UPDATE msg SET withdraw_at='now' WHERE id=1", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(download(&api, &path), Err(NOT_FOUND));
    assert_eq!(download(&api, &by_md5), Err(NOT_FOUND));
    assert_eq!(get(image_tool, json!({"md5":md5}))["isError"], true);
    assert!(!load(&api).unwrap().to_string().contains(&path));
    assert_eq!(get(thumb, params.clone())["isError"], true);
    state
        .db
        .with(|db| {
            db.execute("UPDATE msg SET type_code=3 WHERE id=1", [])?;
            Ok(())
        })
        .unwrap();
    assert_eq!(get(tool, params)["isError"], true);
}

#[test]
fn duplicate_image_respects_account_and_section_after_a_copy_is_removed() {
    let (state, mut api) = sample();
    let digest = "5289df737df57326fcdd22597afb1fac";
    state.db.with(|db| {
        for (owner, section) in [("other","favorites"), ("acct","moments"), ("acct","favorites")] {
            let id = Uuid::new_v4().to_string();
            let record = json!({"id":"photo","username":"alice","author":"A","timestamp":1700000000,
                "day":"2023-11-15","text":"","kind":"image","comments":[],"likes":[],"missing":0,
                "media":[{"handle":id,"size":3,"mime":"image/png"}]});
            db.execute("INSERT INTO library_archive VALUES(?1,?2,'photo',1700000000,'A','alice','',?3)",
                (owner,section,record.to_string()))?;
            db.execute("INSERT INTO library_media VALUES(?1,?2,'photo',?3,X'010203')",(owner,section,&id))?;
            crate::store::schema::index_image(db,&id,&[1,2,3])?;
        }
        Ok(())
    }).unwrap();
    api.chat_media = true;
    assert_eq!(archive::image(&state, &api, digest), Err(NOT_FOUND));
    api.archives = true;
    for _ in 0..2 {
        let (id, _) = archive::image(&state, &api, digest).unwrap();
        state
            .db
            .with(|db| {
                assert_eq!(
                    db.execute(
                        "DELETE FROM library_media WHERE account_id='acct' AND handle=?1",
                        [&id]
                    )?,
                    1
                );
                Ok(())
            })
            .unwrap();
    }
    assert_eq!(archive::image(&state, &api, digest), Err(NOT_FOUND));
}

#[test]
fn archived_moments_require_explicit_scope_and_filter_by_author_time_and_content() {
    let (state, mut api) = sample();
    let path = "/api/v1/sns/timeline";
    let request = json!({"usernames":"alice","start":1700000000,"end":1700000000,"keyword":"样书","media":true});
    assert_eq!(
        query::dispatch(&state, &api, path, "GET", &request),
        Err(DENIED)
    );
    let id = Uuid::new_v4().to_string();
    state.db.with(|db|{
        for (owner,author) in [("acct","alice"),("acct","bob"),("other","alice")]{
            let record=json!({"id":author,"username":author,"author":author,"timestamp":1700000000,"day":"2023-11-15","text":"样书","kind":"text","comments":[],"likes":[],"missing":0,
              "media":[{"handle":id,"size":3,"mime":"image/png"}]});
            db.execute("INSERT INTO library_archive(account_id,section,entry_id,stamp,author,username,search,record) VALUES(?1,'moments',?2,1700000000,?2,?2,'样书',?3)",rusqlite::params![owner,author,record.to_string()])?;
        }
        db.execute("INSERT INTO library_media VALUES('acct','moments','alice',?1,X'010203')",[&id])?;
        db.execute_batch("PRAGMA user_version=7")?;
        crate::store::schema::migrate(db)?;
        Ok(())
    }).unwrap();
    api.archives = true;
    let data = query::dispatch(&state, &api, path, "GET", &request).unwrap();
    assert_eq!(data["count"], 1);
    assert_eq!(data["items"][0]["author"], "alice");
    let file = &data["items"][0]["media"][0];
    let digest = "5289df737df57326fcdd22597afb1fac";
    assert_eq!(file["md5"], digest);
    assert!(file["url"].as_str().unwrap().ends_with(&id));
    assert!(file.get("handle").is_none());
    assert_eq!(
        query::dispatch(&state, &api, "/api/v1/sns/export/stats", "GET", &json!({})).unwrap()
            ["total"],
        2
    );
    assert_eq!(
        query::dispatch(&state, &api, path, "GET", &json!({"account":"other"})),
        Err(DENIED)
    );
    let output=mcp::dispatch(&state,&api,json!({"id":3,"jsonrpc":"2.0","method":"tools/call","params":{"name":"wechat.moments.list_timeline","arguments":{"usernames":"alice"}}})).unwrap();
    assert_eq!(output["result"]["structuredContent"]["count"], 1);
    assert!(!output.to_string().contains(&id));
    let resolve = |name: &str, args: Value| {
        mcp::dispatch(&state,&api,json!({"id":1,"jsonrpc":"2.0","method":"tools/call","params":{"name":name,"arguments":args}})).unwrap()["result"].clone()
    };
    let links = "wechat.mobile.get_media_links";
    let video = "wechat.moments.get_local_video_url";
    let owner = "wechat.moments.get_self_info";
    let thumb = "wechat.moments.get_article_thumb_url";
    assert_eq!(resolve(thumb, json!({"post_id":"alice"}))["isError"], true);
    state.db.with(|db|{
        db.execute("UPDATE library_archive SET record=json_set(record,'$.kind','article') WHERE account_id='acct' AND entry_id='alice'",[])?;
        Ok(())
    }).unwrap();
    assert_eq!(
        resolve(thumb, json!({"post_id":"alice"}))["structuredContent"]["type"],
        "image/png"
    );
    assert_eq!(
        resolve(thumb, json!({"post_id":"alice","idx":2}))["isError"],
        true
    );
    assert!(resolve(owner, json!({}))["structuredContent"]["profile"].is_null());
    assert!(
        resolve(links, json!({"post_id":"alice"}))["structuredContent"]["media"][0]["url"]
            .as_str()
            .unwrap()
            .ends_with(&id)
    );
    assert_eq!(
        resolve(video, json!({"post_id":"alice","idx":0}))["isError"],
        true
    );
    assert_eq!(
        resolve(links, json!({"post_id":"alice","message_id":"1"}))["isError"],
        true
    );
    state.db.with(|db|{
        db.execute("UPDATE library_archive SET username='acct',record=json_set(record,'$.media[0].mime','video/mp4','$.username','acct') WHERE account_id='acct' AND entry_id='bob'",[])?;
        Ok(())
    }).unwrap();
    assert_eq!(
        resolve(owner, json!({}))["structuredContent"]["profile"]["nickname"],
        "bob"
    );
    assert_eq!(
        resolve(video, json!({"post_id":"bob","idx":0}))["structuredContent"]["type"],
        "video/mp4"
    );
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    for args in [
        json!({"usernames":[]}),
        json!({"author":"alice"}),
        json!({"start_time_unix_ms":"1700000000000"}),
        json!({"offset":10}),
        json!({"outputDir":"other"}),
    ] {
        let _client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        let request = Request {
            method: "POST".into(),
            path: "/api/v1/sns/export".into(),
            args,
        };
        assert_eq!(archive::download(&state, &api, &mut server, request), Err(INVALID));
    }
    for (url, method, body) in [
        (format!("/api/v1/media/{id}"), "GET", json!({})),
        (format!("/api/v1/media/by-md5/{digest}"), "GET", json!({})),
        (
            "/api/v1/sns/export".into(),
            "POST",
            json!({"format":"json","username":"alice"}),
        ),
        (
            "/api/v1/sns/export".into(),
            "POST",
            json!({"format":"arkme-json","username":"alice"}),
        ),
    ] {
        let arkme = body["format"] == "arkme-json";
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        archive::download(
            &state,
            &api,
            &mut server,
            Request {
                method: method.into(),
                path: url,
                args: body,
            },
        )
        .unwrap();
        drop(server);
        let mut bytes = vec![];
        client.read_to_end(&mut bytes).unwrap();
        if method == "GET" {
            assert!(bytes.ends_with(&[1, 2, 3]));
        } else {
            let data = String::from_utf8(bytes).unwrap();
            assert!(data.contains("样书") && !data.contains("bob") && !data.contains(&id));
            if arkme {
                let (head, raw) = data.split_once("\r\n\r\n").unwrap();
                assert!(head.contains("application/json"));
                let doc: Value = serde_json::from_str(raw).unwrap();
                assert_eq!(doc["totalPosts"], 1);
                assert_eq!(doc["posts"][0]["username"], "alice");
                assert_eq!(doc["posts"][0]["media"], json!([]));
                assert_eq!(doc["posts"][0]["missing"], 1);
            }
        }
    }
    state
        .db
        .with(|db| {
            db.execute("DELETE FROM library_archive WHERE account_id='acct'", [])?;
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM library_image", [], |row| row
                    .get::<_, usize>(0))?,
                0
            );
            Ok(())
        })
        .unwrap();
    assert_eq!(archive::image(&state, &api, digest), Err(NOT_FOUND));
}

// 可选的真实客户端验收。测试只向临时回环端口提供合成资料，不读取系统剪贴板。
#[test]
#[ignore = "需要 Python 和官方 MCP SDK，运行方法见 docs/LOCAL-API.md"]
fn official_python_mcp_client() {
    let (state, mut api) = sample();
    state.db.with(|db| {
        let id = Uuid::new_v4().to_string();
        db.execute("INSERT INTO library_avatar VALUES('acct','a@chatroom','user',?1,'image/png',X'89504E470D0A1A0A0000000D4948445200000001000000010804000000B51C0C020000000B4944415478DA6364F80F00010501012718E3660000000049454E44AE426082')", [&id])?;
        db.execute_batch("INSERT INTO chat_group(account_id,id,name,selected,first_seen_at,updated_at)
            VALUES('acct','gh_pay','微信支付',1,'','');
            UPDATE msg SET type_code=49,type_full=(19 << 32)+49,server_id='802',text='[聊天记录] 会议纪要' WHERE id=2;
            INSERT INTO library_star VALUES('acct',3,'now');
            INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at,notice_flag)
              VALUES ('acct','','a@chatroom','甲','群聊','','','','','',1),
                ('acct','','gh_pay','微信支付','公众号','','','','','',NULL),
                ('acct','a@chatroom','user','小周','成员','','','','','',NULL);")?;
        let stamp: i64 = db.query_row("SELECT unixepoch('2025-11-04T10:00:00Z')", [], |r| r.get(0))?;
        for (key, code, types) in [
            ("901", 3, &["image/png"][..]),
            ("902", 47, &["image/gif"]),
            ("903", 34, &["audio/wav"]),
            ("904", 43, &["video/mp4", "image/png"]),
            ("post", 0, &["image/png", "video/mp4"]),
            ("saved", 0, &[]),
        ] {
            let (section, owner) = match key {
                "post" => ("moments", "acct"),
                "saved" => ("favorites", "user"),
                _ => ("media", "gh_pay"),
            };
            let attachments: Vec<_> = types.iter().map(|mime|
                json!({"handle":Uuid::new_v4().to_string(),"mime":mime,"size":3})
            ).collect();
            let mut entry = json!({"id":key,"username":owner,"author":"示例","timestamp":stamp,
                "day":"2025-11-04","text":"样书","kind":"article","comments":[],"likes":[],
                "missing":0,"media":attachments});
            if code != 0 {
                db.execute("INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,
                    sender_id,sender_name,type_code,text,inserted_at,server_id)
                    VALUES('acct','gh_pay','builtin',?1,'2025-11-04T10:00:00Z','2025-11-04T10:00:00Z',
                    'user','示例',?2,'收款通知','',?1)", (key,code))?;
                entry["origin"] = json!({"message":key,"sender":"user"});
            }
            db.execute("INSERT INTO library_archive VALUES('acct',?1,?2,?3,'示例',?4,'样书',?5)",
                (section,key,stamp,owner,entry.to_string()))?;
            for file in attachments {
                let handle = file["handle"].as_str().unwrap();
                db.execute("INSERT INTO library_media VALUES('acct',?1,?2,?3,X'010203')",
                    (section,key,handle))?;
                if key == "901" {
                    crate::store::schema::index_image(db,handle,&[1,2,3])?;
                }
            }
        }
        Ok(())
    }).unwrap();
    let sessions = |api: &Service| query::dispatch(&state, api, "/api/v1/sessions", "GET", &json!({"keyword":"甲"})).unwrap();
    api.directory = true;
    assert_eq!(sessions(&api)["items"][0]["isMuted"], Value::Null);
    api.directory = false;
    let key = format!("message.alert.{}", crate::ipc::cmd_preferences::token("acct"));
    let preferences = json!({"enabled":false,"only":false,"groups":[],
        "mute":{"groupValue":true,"pushExceptions":["a@chatroom"]}});
    settings_repo::set(&state.db, &key, &preferences.to_string()).unwrap();
    probe_official_client(&state, &mut api, "default");
    api.chat_media = true;
    api.archives = true;
    api.directory = true;
    probe_official_client(&state, &mut api, "granted");
    api.remote = remote::Remote::new(vec!["cdn.example".into()]).unwrap();
    probe_official_client(&state, &mut api, "remote");
    api.lan = Some(lan::loopback_fixture());
    probe_official_client(&state, &mut api, "https");
}

fn probe_official_client(state: &AppState, api: &mut Service, mode: &str) {
    use std::process::{Command, Stdio};
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    api.port = listener.local_addr().unwrap().port();
    listener.set_nonblocking(true).unwrap();
    let client = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/interop/mcp_client.py");
    let mut process = Command::new("python")
        .args(["-I", "-X", "utf8", "-B"])
        .arg(client)
        .arg(api.port.to_string())
        .arg(mode)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut stdin = process.stdin.take().unwrap();
        writeln!(stdin, "{}", api.token.lock().unwrap()).unwrap();
        if let Some(session) = &api.lan {
            stdin.write_all(session.certificate.as_bytes()).unwrap();
        }
    }
    let started = Instant::now();
    while process.try_wait().unwrap().is_none() {
        if started.elapsed() > Duration::from_secs(120) {
            let _ = process.kill();
            let _ = process.wait();
            panic!("MCP 客户端未按时退出");
        }
        match listener.accept() {
            Ok((stream, peer)) => {
                assert!(peer.ip().is_loopback() && api.allows(peer.ip()));
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                stream.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
                api.connection(stream, state);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => panic!("本机测试端口不可用: {e}"),
        }
    }
    assert!(process.wait().unwrap().success(), "MCP 客户端互通失败");
}
