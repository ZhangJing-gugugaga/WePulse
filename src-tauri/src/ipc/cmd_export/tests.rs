use super::*;
use crate::{config::Preset, datasource::chat_file, store::Db};
use std::{fs, io::Read, path::PathBuf};

struct Home(PathBuf);
impl Home {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("wepulse-test-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fixture() -> (AppState, Home, Spec) {
    let folder = Home::new();
    let state = AppState::new(
        Db::in_memory().unwrap(),
        Preset::load().unwrap(),
        folder.0.clone(),
    );
    state.set_account("me");
    settings_repo::set_bool(&state.db, crate::config::keys::NOTICE_WX, true).unwrap();
    state.db.with(|conn| {
        conn.execute_batch(r#"
          INSERT INTO chat_group(id,account_id,name,first_seen_at,updated_at,selected,paused,policy)
          VALUES ('peer','me','../A:B *?<>','','',1,0,'all'),
                 ('g@chatroom','me','会议','','',1,0,'all'),
                 ('hidden','me','私密','','',0,0,'all'),
                 ('paused','me','暂停','','',1,1,'all'),
                 ('intel','me','资讯','','',1,0,'intelOnly'),
                 ('other','another','他人','','',1,0,'all');
          INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at,withdraw_at)
          VALUES ('me','peer','builtin','s:1','2026-12-01T10:00:00Z','2026-12-01T10:00:00Z','peer','小张',1,'=1+2, <script> "Hi" 你好','',NULL),
                 ('me','peer','builtin','s:2','2026-12-01T10:00:00Z','2026-12-01T10:00:00Z','me','我',1,'ok ''hello''','',NULL),
                 ('me','peer','builtin','s:3','2026-12-01T10:00:01Z','2026-12-01T10:00:01Z','me','我',1,'withdrawn-body','','2026-12-01T10:00:02Z'),
                 ('me','peer','builtin','s:4','2026-12-01T10:00:02Z','2026-12-01T10:00:02Z','me','我',49,'这条引用'||char(10)||'[引用] withdrawn-body','',NULL),
                 ('another','peer','builtin','s:1','2026-12-01T10:00:00Z','2026-12-01T10:00:00Z','peer','小张',1,'other-account','',NULL),
                 ('me','g@chatroom','builtin','s:5','2026-12-01T10:00:03Z','2026-12-01T10:00:03Z','peer','小张',1,'小组会议','',NULL);
          UPDATE msg SET type_full=(57 << 32) | 49,quote_msg_key='s:3' WHERE dedupe_key='s:4';
        "#)?;
        Ok(())
    }).unwrap();
    let spec = Spec {
        folder: folder.0.clone(),
        options: serde_json::from_value(json!({
            "groups":["peer"], "format":"json", "mode":"copy", "layout":"fixed"
        }))
        .unwrap(),
    };
    (state, folder, spec)
}
fn run(state: &AppState, spec: &Spec) -> Report {
    run_job(state, spec, &Task::new("me", spec, false))
}

#[test]
fn chatlab_group_keeps_the_owner_even_when_only_others_spoke() {
    let (state, home, mut spec) = fixture();
    let group = "g@chatroom";
    let check = |meta: &Value, members: &[Value], anonymous: bool| {
        let owner = meta["ownerId"].as_str().unwrap();
        assert_eq!(owner == "me", !anonymous);
        assert_eq!(meta["platform"], "weixin");
        assert_eq!(members.len(), 2);
        assert_eq!(members.iter().filter(|m| m["platformId"] == owner).count(), 1);
        if anonymous {
            assert!(!members.iter().any(|m| m["platformId"] == "peer" || m["accountName"] == "小张"));
        }
    };
    let sync = chatlab_sync(&state, "me", group, 0, None, 1).unwrap();
    check(&sync["meta"], sync["members"].as_array().unwrap(), false);
    assert_eq!(sync["messages"].as_array().unwrap().len(), 1);
    spec.options.groups = vec![group.into()];
    for format in [Format::ChatlabJson, Format::ChatlabJsonl] {
        spec.options.format = format;
        for names in [Names::Display, Names::Anonymous] {
            spec.options.names = names;
            let report = run(&state, &spec);
            assert!(report.errors.is_empty(), "{:?}", report.errors);
            let text = fs::read_to_string(home.0.join(&report.files[0])).unwrap();
            if format == Format::ChatlabJson {
                let doc: Value = serde_json::from_str(&text).unwrap();
                check(&doc["meta"], doc["members"].as_array().unwrap(), names == Names::Anonymous);
            } else {
                let rows: Vec<Value> = text.lines().map(|s| serde_json::from_str(s).unwrap()).collect();
                assert_eq!(rows.len(), 4);
                check(&rows[0]["meta"], &rows[1..3], names == Names::Anonymous);
                assert_eq!(rows[3]["_type"], "message");
            }
        }
    }
}

#[test]
fn applet_and_forward_preview_keep_their_export_types_with_legacy_type_codes() {
    let (state, _home, spec) = fixture();
    state.db.with(|db| {
        db.execute_batch("UPDATE msg SET type_code=49,type_full=49,
            text=CASE dedupe_key WHEN 's:1' THEN '[小程序] 选座'
                WHEN 's:2' THEN '[聊天记录] 小周：你好' ELSE '已分享' END
            WHERE account_id='me' AND group_id='peer';
            UPDATE msg SET type_full=(44 << 32)+49 WHERE dedupe_key='s:4';")?;
        Ok(())
    }).unwrap();
    let counts = serde_json::to_value(data::stats(&state.db, "me", &spec.options).unwrap()).unwrap();
    assert_eq!(counts["peer"]["categories"]["24"], 2);
    assert_eq!(counts["peer"]["categories"]["26"], 1);
}

#[test]
fn api_millisecond_range_limits_files_without_widening_partial_seconds() {
    let (state, _home, mut spec) = fixture();
    let t = chrono::DateTime::parse_from_rfc3339("2026-12-01T10:00:00Z")
        .unwrap()
        .timestamp_millis();
    for (start, end, expected) in [
        (None, None, 3),
        (Some(t), Some(t), 2),
        (None, Some(t - 1), 0),
        (Some(t + 1), Some(t + 999), 0),
        (Some(t + 1), Some(t + 1999), 0),
        (Some(t + 1), Some(t + 2000), 1),
        (Some(t + 2001), None, 0),
    ] {
        spec.options = api_options("peer", "json", false, start, end).unwrap();
        let report = run(&state, &spec);
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(report.rows, expected, "{start:?} {end:?}");
        if expected > 0 {
            let body =
                fs::read_to_string(PathBuf::from(&report.folder).join(&report.files[0])).unwrap();
            assert_eq!(body.contains("你好"), expected >= 2);
            assert_eq!(body.contains("这条引用"), expected == 1 || expected == 3);
            assert!(!body.contains("withdrawn-body") && !body.contains("other-account"));
        }
    }
}

#[test]
fn arkme_anonymous_export_keeps_only_visible_reply_ids_under_aliases() {
    let (state, _root, mut spec) = fixture();
    state
        .db
        .with(|conn| {
            conn.execute_batch(
                "UPDATE msg SET quote_msg_key='s:1',text='已确认'
            WHERE account_id='me' AND dedupe_key='s:4';",
            )?;
            Ok(())
        })
        .unwrap();
    spec.options = api_options("peer", "arkme-json", false, None, None).unwrap();
    spec.options.names = Names::Anonymous;
    let report = run(&state, &spec);
    assert_eq!(report.written, 1, "{:?}", report.errors);
    let body = fs::read_to_string(PathBuf::from(&report.folder).join(&report.files[0])).unwrap();
    let doc: Value = serde_json::from_str(&body).unwrap();
    let messages = &doc["messages"];
    assert!(messages[0]["platformMessageId"].is_string());
    assert_eq!(
        messages[2]["replyToMessageId"],
        messages[0]["platformMessageId"]
    );
    for hidden in ["peer", "小张", "s:1", "s:4", "withdrawn-body"] {
        assert!(!body.contains(hidden), "{hidden}");
    }
}

#[test]
fn ten_formats_roundtrip_private_and_never_export_withdrawn_or_other_accounts() {
    let (state, _root, mut spec) = fixture();
    for kind in [
        "chatlab-json",
        "chatlab-jsonl",
        "arkme-json",
        "html",
        "markdown",
        "txt",
        "json",
        "sql",
        "weclone",
        "xlsx",
    ] {
        spec.options.format = serde_json::from_value(json!(kind)).unwrap();
        let report = run(&state, &spec);
        assert_eq!(report.written, 1, "{kind} {:?}", report.errors);
        assert_eq!(report.rows, 3);
        let file = PathBuf::from(&report.folder).join(&report.files[0]);
        assert!(file.starts_with(&spec.folder));
        let body = if kind == "xlsx" {
            let mut zip = zip::ZipArchive::new(fs::File::open(&file).unwrap()).unwrap();
            let mut sheet = String::new();
            zip.by_name("xl/worksheets/sheet1.xml")
                .unwrap()
                .read_to_string(&mut sheet)
                .unwrap();
            assert!(!sheet.contains("<f>"));
            sheet
        } else {
            fs::read_to_string(&file).unwrap()
        };
        assert!(body.contains("你好"), "{kind}");
        for secret in ["withdrawn-body", "other-account"] {
            assert!(!body.contains(secret), "{kind}");
        }
        match kind {
            "chatlab-json" | "chatlab-jsonl" => {
                let chat = chat_file::read(&file).unwrap();
                assert!(chat.private_chat);
                assert_eq!(chat.messages.len(), 2);
                assert!(chat.messages.iter().any(|m| m.text == "ok 'hello'"));
            }
            "arkme-json" => {
                let doc: Value = serde_json::from_str(&body).unwrap();
                assert_eq!(doc["weflow"]["format"], "arkme-json");
                assert_eq!(doc["weflow"]["generator"], "WePulse");
                assert_eq!(doc["session"]["type"], "私聊");
                assert_eq!(doc["session"]["messageCount"], 3);
                assert_eq!(doc["senders"].as_array().unwrap().len(), 2);
                let messages = doc["messages"].as_array().unwrap();
                assert_eq!(messages.len(), 3);
                assert_eq!(messages[0]["isSend"], 0);
                assert_eq!(messages[1]["isSend"], 1);
                assert_eq!(messages[2]["localType"], (57_i64 << 32) | 49);
                assert_eq!(messages[2]["type"], "引用消息");
                assert!(messages[2].get("replyToMessageId").is_none());
                assert_eq!(doc["session"]["lastTimestamp"], messages[2]["createTime"]);
                for m in messages {
                    let sender = m["senderID"].as_u64().unwrap() as usize;
                    assert_eq!(
                        doc["senders"][sender - 1]["wxid"],
                        if m["isSend"] == 1 { "me" } else { "peer" }
                    );
                }
            }
            "weclone" => {
                assert!(body.contains("MsgSvrID"));
                assert!(body.contains("'=1+2"));
            }
            "json" => assert_eq!(
                serde_json::from_str::<Value>(&body).unwrap()["messages"]
                    .as_array()
                    .unwrap()
                    .len(),
                3
            ),
            "html" => assert!(body.contains("&lt;script&gt;")),
            "sql" => {
                let conn = rusqlite::Connection::open_in_memory().unwrap();
                conn.execute_batch(&body).unwrap();
                assert_eq!(
                    conn.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))
                        .unwrap(),
                    3
                );
            }
            _ => {}
        }
    }
}

#[test]
fn blocked_scopes_withdrawal_revocation_cancel_and_invalid_dates_leave_no_output() {
    let (state, folder, mut spec) = fixture();
    for id in ["paused", "hidden", "intel", "other", "unknown"] {
        spec.options.groups = vec![id.to_string()];
        assert_eq!(run(&state, &spec).written, 0);
    }
    spec.options.groups = vec!["peer".to_string()];
    let job = Task::new("me", &spec, false);
    job.canceled.store(true, Ordering::Relaxed);
    assert!(run_job(&state, &spec, &job).canceled);
    spec.options.from = Some("2026-02-30".into());
    assert!(spec.options.validate().is_err());
    spec.options.from = None;
    state.set_account("another");
    assert_eq!(run(&state, &spec).written, 0);
    state.set_account("me");
    settings_repo::set_bool(&state.db, crate::config::keys::NOTICE_WX, false).unwrap();
    assert_eq!(run(&state, &spec).written, 0);
    assert_eq!(fs::read_dir(&folder.0).unwrap().count(), 0);
}

#[test]
fn multichat_copy_incremental_and_filtered_output_are_independent() {
    let (state, root, mut spec) = fixture();
    spec.options.groups.push("g@chatroom".to_string());
    spec.options.types = vec![0];
    spec.options.mode = Mode::Incremental;
    let one = run(&state, &spec);
    assert_eq!((one.written, one.rows), (2, 3), "{:?}", one.errors);
    assert_eq!(run(&state, &spec).unchanged, 2);
    state
        .db
        .with(|c| {
            c.execute(
                "UPDATE msg SET text='',withdraw_at='now' WHERE dedupe_key='s:2'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    let changed = run(&state, &spec);
    assert_eq!((changed.written, changed.unchanged), (1, 1));
    let f = root.0.join(&changed.files[0]);
    let docs: Value = serde_json::from_str(&fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(docs["messages"].as_array().unwrap().len(), 1);
    spec.options.mode = Mode::Copy;
    let copied = run(&state, &spec);
    assert_eq!(copied.written, 2);
    assert!(copied.files.iter().all(|name| !one.files.contains(name)));
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 4);
}

#[test]
fn html_portraits_only_include_visible_speakers_and_refuse_invalid_types() {
    let (state, home, mut spec) = fixture();
    spec.options.format = Format::Html;
    spec.options.groups = vec!["g@chatroom".into()];
    spec.options.include_avatars = true;
    spec.options.include_media = true;
    state.db.with(|db| {
        db.execute_batch("INSERT INTO library_avatar VALUES
            ('me','g@chatroom','peer','face1','image/png',X'89504E470D0A1A0A'),
            ('me','g@chatroom','silent','face2','image/gif',X'474946383961'),
            ('me','peer','peer','face3','image/jpeg',X'FFD8FF');")?;
        Ok(())
    }).unwrap();
    let report = run(&state, &spec);
    assert_eq!(report.written, 1, "{:?}", report.errors);
    let file = fs::File::open(home.0.join(&report.files[0])).unwrap();
    let mut zip = zip::ZipArchive::new(file).unwrap();
    let mut body = String::new();
    zip.by_name("messages.html").unwrap().read_to_string(&mut body).unwrap();
    assert!(body.contains("img-src 'self' data:; media-src 'self'"));
    assert_eq!(body.matches("data:image/png;base64,").count(), 1);
    assert!(!body.contains("data:image/gif") && !body.contains("data:image/jpeg"));
    state.db.with(|db| {
        db.execute("UPDATE library_avatar SET mime='image/svg+xml' WHERE handle='face1'", [])?;
        Ok(())
    }).unwrap();
    let rejected = run(&state, &spec);
    assert_eq!(rejected.written, 0);
    assert!(!rejected.errors.is_empty());
    spec.options.include_avatars = false;
    assert_eq!(run(&state, &spec).written, 1);
}

#[test]
fn repeated_timestamps_over_multiple_pages_and_filtered_reply_ids() {
    let (state, root, mut spec) = fixture();
    state.db.with(|c| {
        c.execute_batch("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000)
         INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
         SELECT 'me','peer','builtin','page-'||i,'2026-12-01T10:00:00Z','2026-12-01T10:00:00Z','me',1,'row '||i,'' FROM n;
         UPDATE msg SET quote_msg_key='page-2' WHERE dedupe_key='s:4';")?;
        Ok(())
    }).unwrap();
    let stats = json!(data::stats(&state.db, "me", &spec.options).unwrap());
    assert_eq!(stats["peer"]["total"], 1003);
    assert_eq!(stats["peer"]["categories"]["0"], 1002);
    let report = run(&state, &spec);
    assert_eq!(report.rows, 1003, "{:?}", report.errors);
    let body: Value =
        serde_json::from_slice(&fs::read(root.0.join(&report.files[0])).unwrap()).unwrap();
    let messages = body["messages"].as_array().unwrap();
    let ids: std::collections::HashSet<_> =
        messages.iter().map(|v| v["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), 1003);
    assert_eq!(messages.last().unwrap()["replyTo"], "page-2");
    spec.options.types = vec![25];
    let replies = run(&state, &spec);
    let body = fs::read_to_string(root.0.join(&replies.files[0])).unwrap();
    assert!(!body.contains("page-2"));
    assert_eq!(replies.rows, 1);
    spec.options.format = Format::Html;
    spec.options.names = Names::Anonymous;
    let filtered = run(&state, &spec);
    let body = fs::read_to_string(root.0.join(&filtered.files[0])).unwrap();
    assert!(!body.contains("查看引用原话") && !body.contains("withdrawn-body"));
    spec.options.types.clear();
    let all = run(&state, &spec);
    let body = fs::read_to_string(root.0.join(&all.files[0])).unwrap();
    let anchor = body.split_once("href=\"#msg-").unwrap().1.split('"').next().unwrap();
    assert!(anchor.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(body.split_once(&format!("id=\"msg-{anchor}\"")).unwrap().1
        .split_once("</article>").unwrap().0.contains(">row 2</p>"));
    assert!(!body.contains("page-2") && !body.contains("withdrawn-body"));
}

#[test]
fn plan_recovery_history_redaction_and_locked_sessions() {
    let (state, root, spec) = fixture();
    let mut plan = Schedule {
        id: "demo".into(),
        spec: spec.clone(),
        hours: 6,
        next: 1000,
    };
    plan.advance(1000 + 6 * 3600 * 5 + 22);
    assert_eq!(plan.next, 1000 + 6 * 3600 * 6);
    let report = run(&state, &spec);
    let book = Book {
        folder: Some(root.0.clone()),
        schedules: vec![plan],
        history: vec![report],
    };
    save(&state, "me", &book).unwrap();
    assert!(load(&state, "another").unwrap().schedules.is_empty());
    state
        .db
        .with(|c| {
            c.execute("UPDATE chat_group SET selected=0 WHERE id='peer'", [])?;
            Ok(())
        })
        .unwrap();
    let result = view(&state, "me", load(&state, "me").unwrap(), None).unwrap();
    assert_eq!(result["history"][0]["files"], json!([]));
    assert_eq!(result["history"][0]["subject"], "聊天记录");
    assert!(result["history"][0].get("document").is_none());
    let mut old = result["history"][0].clone();
    old.as_object_mut().unwrap().remove("subject");
    let legacy: Report = serde_json::from_value(old).unwrap();
    assert!(legacy.subject.is_empty() && legacy.document.is_none());
    assert_eq!(
        result["schedules"][0]["spec"]["options"]["groups"],
        json!([""])
    );
    assert_eq!(
        load(&state, "me").unwrap().schedules[0].spec.options.groups,
        vec!["peer"]
    );
    state.locked.store(true, Ordering::Release);
    assert!(view(&state, "me", book, None).is_err());
    assert_eq!(run(&state, &spec).written, 0);
}

#[test]
fn prevents_incremental_replacement_of_edited_file_and_filters_linked_sources() {
    let (state, root, mut spec) = fixture();
    spec.options.linked_todos = true;
    spec.options.types = vec![0];
    state.db.with(|c|{
        c.execute_batch("INSERT INTO todo(id,account_id,group_id,title,origin,owner_kind,status,bucket,dedupe_hash,created_at,updated_at,last_action_at)
            VALUES('t1','me','peer','visible-title','manual','self','active','today','h1','','',''),
                  ('t2','me','peer','hidden-title','manual','self','active','today','h2','','','');
            INSERT INTO todo_source(todo_id,msg_dedupe_key,role,added_at) VALUES
             ('t1','s:1','main',''),('t2','s:1','main',''),('t2','s:3','original','');")?;
        Ok(())
    }).unwrap();
    let report = run(&state, &spec);
    assert_eq!(report.written, 1, "{:?}", report.errors);
    let file = root.0.join(&report.files[0]);
    let output = fs::read_to_string(&file).unwrap();
    assert!(output.contains("visible-title"));
    assert!(!output.contains("hidden-title"));
    spec.options.mode = Mode::Incremental;
    assert_eq!(run(&state, &spec).unchanged, 1);
    // 本机更新时间精确到秒，连续改名可以保留相同的 updated_at。
    state.db.with(|c| {
        c.execute("UPDATE todo SET title='revised-title' WHERE id='t1'", [])?;
        Ok(())
    }).unwrap();
    assert_eq!(run(&state, &spec).written, 1);
    assert!(fs::read_to_string(&file).unwrap().contains("revised-title"));
    state.db.with(|c| {
        c.execute("INSERT INTO todo_source(todo_id,msg_dedupe_key,role,added_at)
            VALUES('t1','s:3','original','')", [])?;
        Ok(())
    }).unwrap();
    assert_eq!(run(&state, &spec).written, 1);
    assert!(!fs::read_to_string(&file).unwrap().contains("revised-title"));
    assert_eq!(run(&state, &spec).unchanged, 1);
    fs::write(&file, b"user-edited").unwrap();
    assert_eq!(run(&state, &spec).errors.len(), 1);
    assert_eq!(fs::read_to_string(&file).unwrap(), "user-edited");
}

#[test]
fn contact_member_and_event_tables_respect_scope_and_share_spreadsheet_writer() {
    let (state, home, _) = fixture();
    let collect = |dataset: &str| {
        let q = serde_json::from_value(json!({"dataset":dataset})).unwrap();
        tables::collect(&state, "me", &q).unwrap()
    };
    let contacts = collect("contacts");
    let view = json!(&contacts);
    assert_eq!(view["rows"].as_array().unwrap().len(), 2);
    assert!(!view.to_string().contains("私密"));
    for format in ["csv", "xlsx", "html", "json", "vcf"] {
        let path = home.0.join(format!("test.{format}"));
        tables::write(
            &mut std::fs::File::create_new(&path).unwrap(),
            &contacts,
            format,
        )
        .unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(bytes.len() > 30);
        if format == "xlsx" {
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
            assert!(zip.by_name("xl/worksheets/sheet1.xml").is_ok());
        } else {
            let text = String::from_utf8(bytes).unwrap();
            assert!(text.contains("会议") && !text.contains("他人"));
            if format == "html" {
                assert!(!text.contains("*?<>"));
            }
        }
    }
    assert_eq!(
        json!(collect("members"))["rows"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        json!(collect("withdrawals"))["rows"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(!json!(collect("withdrawals"))
        .to_string()
        .contains("withdrawn-body"));
    for (dataset, code) in [("calls", 50), ("verifications", 37), ("payments", 49)] {
        state
            .db
            .with(|conn| {
                conn.execute(
                    "UPDATE msg SET type_code=?1,text='[转账] 记录' WHERE dedupe_key='s:1'",
                    [code],
                )?;
                Ok(())
            })
            .unwrap();
        assert_eq!(json!(collect(dataset))["rows"].as_array().unwrap().len(), 1);
    }
    let q = serde_json::from_value(json!({"dataset":"members","format":"vcf"})).unwrap();
    assert!(tables::collect(&state, "me", &q).is_err());
}

#[test]
fn searches_are_scoped_deduplicated_removable_and_bounded() {
    let (state, _, _) = fixture();
    let save = |keyword: &str, group: Option<&str>| {
        searches::apply(
            &state,
            "me",
            searches::Action::Save {
                keyword: keyword.into(),
                group_id: group.map(String::from),
            },
        )
    };
    let list = |account: &str| {
        tables::collect(
            &state,
            account,
            &serde_json::from_value(json!({"dataset":"searches","format":"json"})).unwrap(),
        )
        .unwrap()
    };
    for missing in ["hidden", "paused", "intel", "other"] {
        assert!(save("测试", Some(missing)).is_err());
    }
    assert!(save("  ", None).is_err());
    save("周会", Some("peer")).unwrap();
    save(" 周会 ", Some("peer")).unwrap();
    save("周会", None).unwrap();
    let data = list("me");
    assert_eq!(data.rows.len(), 2);
    assert_eq!(data.rows[0].values[2], "全部会话");
    let remove = || searches::Action::Remove {
        id: data.rows[0].message.unwrap(),
    };
    state.set_account("another");
    assert_eq!(searches::apply(&state, "another", remove()).unwrap(), 0);
    assert!(list("another").rows.is_empty());
    state.set_account("me");
    assert_eq!(searches::apply(&state, "me", remove()).unwrap(), 1);
    state
        .db
        .with(|c| {
            c.execute(
                "UPDATE chat_group SET selected=0 WHERE account_id='me' AND id='peer'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    assert!(list("me").rows.is_empty());
    for i in 0..202 {
        save(&format!("搜索 {i}"), None).unwrap();
    }
    assert_eq!(list("me").rows.len(), 200);
    assert_eq!(list("me").rows[0].values[1], "搜索 201");
    state.locked.store(true, Ordering::Release);
    assert!(save("不保存", None).is_err());
    state.locked.store(false, Ordering::Release);
    assert_eq!(
        searches::apply(&state, "me", searches::Action::Clear).unwrap(),
        200
    );
}

#[test]
fn directory_names_follow_selected_chat_and_refresh_incremental_exports() {
    let (state, home, mut spec) = fixture();
    state.db.with(|db|{
        db.execute_batch("INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at)
            VALUES ('me','g@chatroom','peer','同事','群主','张三','项目对接人','','群内称呼',''),
                   ('another','g@chatroom','peer','同事','群主','错误昵称','错误备注','','错误群昵称',''),
                   ('me','','peer','联系人','好友','私聊昵称','私聊备注','','','');")?;
        Ok(())
    }).unwrap();
    spec.options.groups = vec!["g@chatroom".to_owned()];
    spec.options.format = Format::ChatlabJson;
    let export = |spec: &Spec| {
        let report = run(&state, spec);
        assert_eq!(report.written, 1, "{:?}", report.errors);
        let bytes = fs::read(home.0.join(&report.files[0])).unwrap();
        serde_json::from_slice::<Value>(&bytes).unwrap()
    };
    for (kind, expected) in [
        (Names::Display, "小张"),
        (Names::Nickname, "张三"),
        (Names::Remark, "项目对接人"),
        (Names::RoomName, "群内称呼"),
    ] {
        spec.options.names = kind;
        let result = export(&spec);
        let members = result["members"].as_array().unwrap();
        assert_eq!(members.len(), 2);
        let peer = members.iter().find(|m| m["platformId"] == "peer").unwrap();
        assert_eq!(peer["accountName"], expected);
        assert_eq!(result["messages"][0]["sender"], peer["platformId"]);
        assert_eq!(result["messages"][0]["accountName"], expected);
        assert!(!result.to_string().contains("错误"));
    }
    spec.options.names = Names::Anonymous;
    let anonymous = export(&spec).to_string();
    for hint in ["小张", "张三", "项目对接人", "群内称呼"] {
        assert!(!anonymous.contains(hint));
    }
    spec.options.groups = vec!["peer".to_owned()];
    spec.options.names = Names::Remark;
    spec.options.mode = Mode::Incremental;
    assert_eq!(export(&spec)["messages"][0]["accountName"], "私聊备注");
    assert_eq!(run(&state, &spec).unchanged, 1);
    state
        .db
        .with(|db| {
            db.execute(
                "UPDATE library_directory SET remark='新称呼' WHERE room='' AND account_id='me'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(export(&spec)["messages"][0]["accountName"], "新称呼");
}

#[test]
fn mute_columns_are_optional_and_do_not_turn_unknown_values_into_decisions() {
    let (state, home, _) = fixture();
    let path = home.0.join("mute.db");
    let source = rusqlite::Connection::open(&path).unwrap();
    source.execute_batch("CREATE TABLE contact(username TEXT,local_type INTEGER,flag INTEGER,chat_room_notify INTEGER);
        INSERT INTO contact VALUES('g@chatroom',2,512,0),('peer',1,513,0),
        ('unknown@chatroom',2,512,7),('gh_test',1,512,1),('none',1,NULL,0);").unwrap();
    let refresh = || directory::replace(&state, "me", Some(std::slice::from_ref(&path))).unwrap();
    let flags = || state.db.with(|db| {
        let mut q = db.prepare("SELECT username,notice_flag FROM library_directory
            WHERE notice_flag IS NOT NULL ORDER BY username")?;
        let rows = q.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,bool>(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }).unwrap();
    refresh();
    assert_eq!(flags(), [("g@chatroom".into(), false), ("peer".into(), true)]);
    source.execute_batch("UPDATE contact SET flag=1,chat_room_notify=1 WHERE username IN ('peer','g@chatroom')").unwrap();
    refresh();
    assert_eq!(flags(), [("g@chatroom".into(), true), ("peer".into(), false)]);
    source.execute_batch("ALTER TABLE contact DROP COLUMN flag;
        ALTER TABLE contact DROP COLUMN chat_room_notify;").unwrap();
    refresh();
    assert!(flags().is_empty());
}

#[test]
fn group_pins_match_only_visible_originals_and_follow_snapshot_lifetime() {
    let (state, home, _) = fixture();
    let path = home.0.join("pins.db");
    let source = rusqlite::Connection::open(&path).unwrap();
    // 置顶 5、4、1。1 属于另一个会话，4 是含撤回引用的回复。
    source.execute_batch("CREATE TABLE contact(username TEXT,local_type INTEGER);
        INSERT INTO contact VALUES('g@chatroom',2);
        CREATE TABLE chat_room_info_detail(username_ TEXT,ext_buffer_ BLOB);
        INSERT INTO chat_room_info_detail VALUES('g@chatroom',X'0A0C0A0218050A0218040A021801'),
            ('hidden',X'0A040A021801');").unwrap();
    let apply = || directory::replace(&state, "me", Some(std::slice::from_ref(&path))).unwrap();
    let change = |sql: &str| state.db.with(|db| { db.execute_batch(sql)?; Ok(()) }).unwrap();
    let pins = || crate::ipc::cmd_library::room_pins(&state.db, "me", "g@chatroom").unwrap();
    let count = || state.db.with(|db| {
        Ok(db.query_row("SELECT count(*) FROM library_room_pin", [], |r| r.get::<_,usize>(0))?)
    }).unwrap();
    change("UPDATE msg SET server_id=substr(dedupe_key,3);
        UPDATE msg SET group_id='g@chatroom' WHERE dedupe_key='s:4';");
    assert!(pins().is_empty());
    apply();
    assert_eq!(count(), 3);
    let list = pins();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].text, "小组会议");
    assert_eq!(list[1].text, "这条引用");
    assert!(crate::ipc::cmd_library::room_pins(&state.db, "another", "g@chatroom").unwrap().is_empty());
    change("UPDATE msg SET withdraw_at='now' WHERE dedupe_key='s:5';
        UPDATE msg SET source='import' WHERE dedupe_key='s:4';");
    assert!(pins().is_empty());
    change("UPDATE chat_group SET paused=1 WHERE id='g@chatroom';
        UPDATE chat_group SET paused=0 WHERE id='g@chatroom';");
    assert_eq!(count(), 0);
    apply();
    assert_eq!(count(), 3);
    for blob in ["0A00", "FF", "0A080A0218050A021805", "0A040A021800"] {
        source.execute_batch(&format!("UPDATE chat_room_info_detail SET ext_buffer_=X'{blob}'")).unwrap();
        apply();
        assert_eq!(count(), 0);
    }
    source.execute_batch("UPDATE chat_room_info_detail SET ext_buffer_=X'0A040A021805'").unwrap();
    apply();
    assert_eq!(count(), 1);
    directory::replace(&state, "me", None).unwrap();
    assert_eq!(count(), 0);
}

#[test]
fn roster_roles_use_explicit_ids_and_flags_before_pagination_and_export() {
    let (state, home, _) = fixture();
    let path = home.0.join("roles.db");
    let source = rusqlite::Connection::open(&path).unwrap();
    // peer 同时出现在群主和管理员名单。quiet 的 flag 为 0x801，bob 仅在管理员名单，
    // ann 的普通状态为 9。缺席者 anna 不能匹配 ann。
    source.execute_batch("CREATE TABLE contact(username TEXT, local_type INTEGER);
        INSERT INTO contact VALUES('g@chatroom',2);
        CREATE TABLE chat_room(username TEXT, owner TEXT, ext_buffer BLOB);
        INSERT INTO chat_room VALUES('g@chatroom','peer',
            X'0A060A04706565720A0A0A0571756965741881100A050A03626F620A070A03616E6E18094A04706565724A03626F624A04616E6E61');").unwrap();
    directory::replace(&state, "me", Some(&[path])).unwrap();
    let roster = |q: Value| {
        tables::collect(&state, "me", &serde_json::from_value(q).unwrap()).unwrap().rows
    };
    let all = roster(json!({"dataset":"roster"}));
    let roles: Vec<_> = all.iter().map(|r| (r.values[1].as_str(), r.values[3].as_str())).collect();
    assert_eq!(roles, [("peer","群主"),("bob","管理员"),("quiet","管理员"),("ann","成员")]);
    assert_eq!(roster(json!({"dataset":"roster","kind":"管理员","offset":1})), all[2..3]);
    assert_eq!(roster(json!({"dataset":"roster","kind":"管理员","format":"json","offset":1})), all[1..3]);
    assert_eq!(roster(json!({"dataset":"roster","kind":"成员","keyword":"ann"})), all[3..]);
    assert!(roster(json!({"dataset":"roster","kind":"管理员","memberId":"ann"})).is_empty());
}

#[test]
fn directory_is_opt_in_and_keeps_silent_members_separate_from_speakers() {
    let (state, home, _) = fixture();
    let path = home.0.join("test-contacts.db");
    let external = rusqlite::Connection::open(&path).unwrap();
    external.execute_batch("CREATE TABLE contact(username TEXT, local_type INTEGER, delete_flag INTEGER, remark TEXT, nick_name TEXT, alias TEXT, verify_flag INTEGER);
        INSERT INTO contact VALUES
        ('peer',1,0,'同事','小张','zhang',0), ('g@chatroom',2,0,'','会议','',0),
        ('quiet',3,0,'','安静成员','',0), ('old',1,1,'','旧友','',0),
        ('gh_demo',1,0,'','简报','',8), ('filehelper',1,0,'','助手','',0);
        CREATE TABLE chat_room(username TEXT, owner TEXT, ext_buffer BLOB);
        INSERT INTO chat_room VALUES ('g@chatroom','peer',X'0A060A04706565720A0B0A05717569657412024142'),
                                     ('notselected@chatroom','quiet',X'FF');").unwrap();
    let query =
        |v: Value| tables::collect(&state, "me", &serde_json::from_value(v).unwrap()).unwrap();
    let read = |dataset: &str| query(json!({"dataset":dataset}));
    assert!(read("roster").rows.is_empty());
    assert!(read("directory").rows.is_empty());
    let update = || directory::replace(&state, "me", Some(std::slice::from_ref(&path)));
    assert_eq!(
        update().unwrap(),
        json!({"contacts":4,"groups":1,"members":2})
    );
    assert_eq!(read("members").rows.len(), 1);
    assert_eq!(read("contacts").rows.len(), 2);
    let roster = read("roster");
    assert_eq!(roster.rows[0].values[3], "群主");
    assert_eq!(roster.rows[1].values[4], "AB");
    assert_eq!(roster.rows[1].values[5], "安静成员");
    let shared = |id: &str| query(json!({"dataset":"roster","memberId":id})).rows;
    assert_eq!(shared("quiet"), roster.rows[1..]);
    assert_eq!(shared("peer"), roster.rows[..1]);
    assert!(shared("qui").is_empty());
    assert!(shared("AB").is_empty());
    assert!(!json!(read("directory")).to_string().contains("安静成员"));
    assert_eq!(
        query(json!({"dataset":"directory","kind":"曾经的好友"})).rows[0].values[1],
        "old"
    );
    assert_eq!(
        query(json!({"dataset":"directory","keyword":"ZHANG"})).rows[0].values[0],
        "同事"
    );
    for dataset in ["directory", "roster"] {
        for format in ["csv", "xlsx", "html", "json", "vcf"] {
            let request =
                serde_json::from_value(json!({"dataset":dataset,"format":format})).unwrap();
            let result = tables::collect(&state, "me", &request);
            if dataset == "roster" && format == "vcf" {
                assert!(result.is_err());
                continue;
            }
            let file = home.0.join(format!("{dataset}.{format}"));
            tables::write(
                &mut fs::File::create_new(&file).unwrap(),
                &result.unwrap(),
                format,
            )
            .unwrap();
            assert!(file.metadata().unwrap().len() > 30);
        }
    }
    external
        .execute("UPDATE chat_room SET ext_buffer=X'FF'", [])
        .unwrap();
    assert!(update().is_err());
    assert_eq!(read("roster"), roster);
    state.set_account("another");
    assert!(update().is_err());
    let q = serde_json::from_value(json!({"dataset":"directory"})).unwrap();
    assert!(tables::collect(&state, "another", &q)
        .unwrap()
        .rows
        .is_empty());
    state.set_account("me");
    state.locked.store(true, Ordering::Release);
    assert!(directory::replace(&state, "me", None).is_err());
    state.locked.store(false, Ordering::Release);
    state
        .db
        .with(|conn| {
            conn.execute("UPDATE chat_group SET paused=1 WHERE id='g@chatroom'", [])?;
            conn.execute("UPDATE chat_group SET paused=0 WHERE id='g@chatroom'", [])?;
            Ok(())
        })
        .unwrap();
    assert!(read("roster").rows.is_empty());
    assert!(shared("quiet").is_empty());
    assert_eq!(read("directory").rows.len(), 4);
    directory::replace(&state, "me", None).unwrap();
    assert!(read("directory").rows.is_empty());
    assert_eq!(read("members").rows.len(), 1);
}
