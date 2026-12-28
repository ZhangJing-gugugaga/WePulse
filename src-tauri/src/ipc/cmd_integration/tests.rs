use super::*;
use crate::{config::Preset, store::Db};

fn sample() -> (AppState, Service) {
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
        Ok(())
    }).unwrap();
    api.archives = true;
    let data = query::dispatch(&state, &api, path, "GET", &request).unwrap();
    assert_eq!(data["count"], 1);
    assert_eq!(data["items"][0]["author"], "alice");
    let file = &data["items"][0]["media"][0];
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
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    for (url, method, body) in [
        (format!("/api/v1/media/{id}"), "GET", json!({})),
        (
            "/api/v1/sns/export".into(),
            "POST",
            json!({"format":"json","username":"alice"}),
        ),
    ] {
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
        }
    }
}
