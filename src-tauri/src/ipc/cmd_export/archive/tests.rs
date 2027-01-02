use super::*;
use crate::{config::Preset, store::Db};
use std::fs;
use zip::{write::SimpleFileOptions, ZipWriter};

#[test]
fn interactions_filter_by_post_time_and_open_the_exact_entry() {
    let (_home, state, path) = fixture();
    input::save_batch(&state, "a", SNS, input::read(&path, SNS, "a").unwrap()).unwrap();
    let load =
        |v: Value| tables::collect(&state, "a", &serde_json::from_value(v).unwrap()).unwrap();
    let all = load(json!({"dataset":"interactions"}));
    assert_eq!(all.rows.len(), 2);
    assert_eq!(all.rows[0].values[3], "乙");
    let comment = load(
        json!({"dataset":"interactions","kind":"评论","keyword":"有空","from":"2026-12-01T00:00:00Z","format":"csv"}),
    );
    assert_eq!(comment.rows.len(), 1);
    assert_eq!(comment.rows[0].values[3], "小明：有空吗");
    assert!(
        load(json!({"dataset":"interactions","to":"2026-11-01T00:00:00Z"}))
            .rows
            .is_empty()
    );
    let q = Query {
        entry_id: Some(comment.rows[0].group.clone()),
        ..Default::default()
    };
    let feed = read_feed(&state, "a", SNS, &q, false).unwrap();
    assert_eq!(feed.items.len(), 1);
    assert_eq!(feed.items[0].id, "one");
    state.set_account("b");
    assert!(read_feed(&state, "b", SNS, &q, false)
        .unwrap()
        .items
        .is_empty());
}

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn fixture() -> (Tmp, AppState, PathBuf) {
    let dir = Tmp(std::env::temp_dir().join(format!("wepulse-archive-{}", Uuid::new_v4())));
    fs::create_dir(&dir.0).unwrap();
    let state = AppState::new(
        Db::in_memory().unwrap(),
        Preset::load().unwrap(),
        dir.0.clone(),
    );
    state.set_account("a");
    settings_repo::set_bool(&state.db, keys::NOTICE_WX, true).unwrap();
    let path = dir.0.join("archive.zip");
    let mut z = ZipWriter::new(File::create(&path).unwrap());
    let opt = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    z.start_file("feed.json", opt).unwrap();
    serde_json::to_writer(&mut z,&json!({"accountId":"a","items":[
        {"snsId":"one","username":"a1","nickName":"甲","createTime":1797926300i64,"content":"<script>假设</script>","media":[{"localPath":"assets/pic.png","liveVideoPath":"assets/film.mp4"}],"likes":[{"name":"乙"}],"comments":[{"author":"小明","content":"有空吗"}]},
        {"id":"two","username":"b","timestamp":1797926300000i64,"text":"第二条","media":["../outside.jpg","https://example.invalid","fake.png"]}
    ]})).unwrap();
    for (file, data) in [
        ("assets/pic.png", b"\x89PNG\r\n\x1a\n123".as_slice()),
        ("assets/film.mp4", b"1234ftypisom"),
        ("fake.png", b"<svg onload>"),
        ("../outside.jpg", &[255, 216, 255]),
    ] {
        z.start_file(file, opt).unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
    (dir, state, path)
}
const SNS: Section = Section::Moments;

#[test]
fn chatlab_line_import_rejects_mixed_headers_and_record_types() {
    let (dir, _, _) = fixture();
    let file = dir.0.join("mixed.jsonl");
    let header = json!({"_type":"header","chatlab":{"version":"0.0.2"},
        "meta":{"ownerId":"a","platform":"wechat","groupId":"room@chatroom","type":"group"}});
    for extra in [
        header.clone(),
        json!({"_type":"other"}),
        json!({"sender":"peer"}),
    ] {
        fs::write(&file, format!("{header}\n{extra}\n")).unwrap();
        assert!(input::read(&file, Section::Media, "a").is_err());
    }
    let mut two = header;
    two["meta"]["peerId"] = json!("peer");
    fs::write(&file, format!("{two}\n")).unwrap();
    assert!(input::read(&file, Section::Media, "a").is_err());
}

#[test]
fn chatlab_inline_avatars_follow_contact_scope_and_export_choice() {
    let (dir, state, _) = fixture();
    state.db.with(|db| {
        db.execute_batch("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at)
            VALUES ('peer','a','同名联系人',1,'','');
            INSERT INTO msg (account_id,group_id,source,dedupe_key,server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
            VALUES ('a','peer','builtin','one','501','2023-11-14T22:13:20Z','2023-11-14T22:13:20Z','peer',1,'测试','');")?;
        Ok(())
    }).unwrap();
    let path = dir.0.join("people.json");
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    let mut doc = json!({"chatlab":{"version":"0.0.2"},
        "meta":{"ownerId":"a","platform":"wechat","peerId":"peer","type":"private"},
        "members":[{"platformId":"a","avatar":"https://example.invalid/avatar.png"},
                   {"platformId":"peer","avatar":png},{"platformId":"other","avatar":png},
                   {"platformId":"invalid","avatar":"data:image/jpeg;base64,iVBORw0KGgo="}],
        "messages":[{"sender":"peer","timestamp":1700000000,"content":"测试"}]});
    let load = |value: &Value| {
        fs::write(&path, value.to_string()).unwrap();
        let batch = input::read(&path, Section::Media, "a")?;
        input::save_batch(&state, "a", Section::Media, batch)
    };
    let result = load(&doc).unwrap();
    assert_eq!(result["avatars"], 1);
    assert_eq!(result["skippedAvatars"], 3);
    assert_eq!(result["count"], 0);
    let handles = || {
        state
            .db
            .with(|db| avatar::handle(db, "a", "peer", "peer"))
            .unwrap()
    };
    let id = handles().unwrap();
    assert!(media_bytes(&state, "a", &format!("avatar-{id}"))
        .unwrap()
        .starts_with(b"\x89PNG"));
    assert!(state.db.with(|db| avatar::bytes(db, "b", &id)).is_err());
    load(&doc).unwrap();
    assert_eq!(handles().as_deref(), Some(id.as_str()));
    assert_eq!(
        read_feed(&state, "a", Section::Media, &Query::default(), false)
            .unwrap()
            .avatars,
        1
    );
    let contacts = tables::collect(
        &state,
        "a",
        &serde_json::from_value(json!({"dataset":"contacts"})).unwrap(),
    )
    .unwrap();
    assert_eq!(contacts.rows[0].avatar.as_deref(), Some(id.as_str()));
    let run = |format: &str, include: bool| {
        let spec=Spec{folder:dir.0.clone(),options:serde_json::from_value(json!({
            "groups":["peer"],"format":format,"mode":"incremental","layout":"fixed","includeAvatars":include
        })).unwrap()};
        let report = run_job(&state, &spec, &Task::new("a", &spec, false));
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        fs::read_to_string(dir.0.join(&report.files[0])).unwrap()
    };
    for format in ["chatlab-json", "chatlab-jsonl"] {
        let data = run(format, true);
        assert!(data.contains(png) && !data.contains("example.invalid") && !data.contains(&id));
        let exported = dir.0.join(if format == "chatlab-json" {
            "copy.json"
        } else {
            "copy.jsonl"
        });
        fs::write(&exported, data).unwrap();
        let again = input::read(&exported, Section::Media, "a").unwrap();
        assert_eq!(
            input::save_batch(&state, "a", Section::Media, again).unwrap()["avatars"],
            1
        );
        assert!(!run(format, false).contains("avatar"));
    }
    let html = run("html", true);
    assert_eq!(html.matches(png).count(), 1);
    assert!(html.contains("img-src data:") && !html.contains("example.invalid"));
    assert!(!run("html", false).contains(png));
    for (names, format) in [("anonymous", "chatlab-json"), ("anonymous","html"), ("display", "json")] {
        let options: Options = serde_json::from_value(json!({"groups":["peer"],"format":format,
            "mode":"copy","layout":"fixed","includeAvatars":true,"names":names}))
        .unwrap();
        assert!(options.validate().is_err());
    }
    doc["members"][0]["platformId"] = json!("peer");
    assert!(load(&doc).is_err());
    doc["members"][0]["platformId"] = json!("a");
    doc["meta"]["ownerId"] = json!("b");
    assert!(load(&doc).is_err());
    doc["meta"]["ownerId"] = json!("a");
    state
        .db
        .with(|db| {
            db.execute("UPDATE chat_group SET paused=1 WHERE account_id='a'", [])?;
            Ok(())
        })
        .unwrap();
    assert!(handles().is_none());
    assert!(load(&doc).is_err());
    assert!(media_bytes(&state, "a", &format!("avatar-{id}")).is_err());
}

fn office_package(main: &str, kind: &str, extra: Option<&str>) -> Vec<u8> {
    let mut zip = ZipWriter::new(std::io::Cursor::new(vec![]));
    let opt = SimpleFileOptions::default();
    zip.start_file("[Content_Types].xml", opt).unwrap();
    write!(zip, r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override ContentType="application/vnd.openxmlformats-officedocument.{kind}.main+xml" PartName="/{main}"/></Types>"#).unwrap();
    for name in ["_rels/.rels", main].into_iter().chain(extra) {
        zip.start_file(name, opt).unwrap();
        zip.write_all(b"<test/>").unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn office_file_type_checks_the_package_and_rejects_active_parts() {
    for (ext, main, kind) in [
        ("docx", "word/document.xml", "wordprocessingml.document"),
        ("xlsx", "xl/workbook.xml", "spreadsheetml.sheet"),
        ("pptx", "ppt/presentation.xml", "presentationml.presentation"),
    ] {
        let bytes = office_package(main, kind, None);
        let mime = office::identify(ext, &bytes).unwrap();
        assert_eq!(office::extension(mime), Some(ext));
        assert!(office::identify("xlsm", &bytes).is_none());
        assert!(office::identify(ext, &bytes[..bytes.len()/2]).is_none());
        assert!(office::identify(ext, &office_package(main, "wrong", None)).is_none());
        for name in ["word/vbaProject.bin", "xl/macrosheets/sheet1.xml", "ppt/embeddings/test.bin", "xl/activeX/control.bin"] {
            assert!(office::identify(ext, &office_package(main, kind, Some(name))).is_none());
        }
    }
}

#[test]
fn choose_attachments_without_dropping_messages_or_extending_api_access() {
    let (dir, state, _) = fixture();
    let path = dir.0.join("mixed.zip");
    let mut z = ZipWriter::new(File::create(&path).unwrap());
    let opt = SimpleFileOptions::default();
    z.start_file("chat.json", opt).unwrap();
    let descriptions = [
        (1, "still.png", 3, "[图片]"),
        (5, "face.png", 47, "[表情]"),
        (2, "voice.wav", 34, "[语音]"),
        (3, "movie.mp4", 43, "[视频]"),
        (4, "document.pdf", 49, "[文件] 资料.pdf"),
        (4, "coffee.txt", 49, "[文件] 笔记.txt"),
        (4, "fake.pdf", 49, "[文件] 未识别.pdf"),
        (4, "script.exe", 49, "[文件] 不支持"),
        (4, "schedule.XLSX", 49, "[文件] 交付计划.xlsx"),
        (4, "spoof.docx", 49, "[文件] 改名的工作簿.docx"),
    ];
    let mut messages = vec![];
    state.db.with(|db| {
        db.execute("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at) VALUES('peer','a','联系人',1,'','')", [])?;
        for (index,(kind, path, code, text)) in descriptions.iter().enumerate() {
            let id = (500 + index).to_string();
            let mut item = json!({"type":kind,"platformMessageId":id,"sender":"peer",
                "timestamp":1700000000,"mediaPath":path,"content":text});
            if *kind == 2 { item["transcription"] = json!("校对文字"); }
            messages.push(item);
            db.execute("INSERT INTO msg(account_id,group_id,source,dedupe_key,server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
                VALUES ('a','peer','builtin',?1,?1,'2023-11-14T22:13:20Z','2023-11-14T22:13:20Z','peer',?2,?3,'')",params![id,code,text])?;
        }
        Ok(())
    }).unwrap();
    serde_json::to_writer(&mut z,&json!({"chatlab":{"version":"0.0.2"},
        "meta":{"ownerId":"a","platform":"wechat","peerId":"peer","type":"private","name":"联系人"},
        "messages":messages
    })).unwrap();
    for (name, body) in [
        ("still.png", &b"\x89PNG\r\n\x1a\nstill"[..]), ("face.png", b"\x89PNG\r\n\x1a\nface"),
        ("voice.wav", b"RIFF1234WAVEdata"), ("movie.mp4", b"0000ftypmp42"),
        ("document.pdf", b"%PDF-1.4\n%%EOF"), ("coffee.txt", b"milk"),
        ("fake.pdf", b"plain"), ("script.exe", b"MZ"),
    ] {
        z.start_file(name, opt).unwrap();
        z.write_all(body).unwrap();
    }
    let workbook = office_package("xl/workbook.xml", "spreadsheetml.sheet", None);
    for name in ["schedule.XLSX", "spoof.docx"] {
        z.start_file(name, opt).unwrap();
        z.write_all(&workbook).unwrap();
    }
    z.finish().unwrap();
    input::save_batch(&state, "a", Section::Media, input::read(&path, Section::Media, "a").unwrap()).unwrap();
    let (id, handle) = state.db.with(|db| {
        assert_eq!(db.query_row("SELECT COUNT(*) FROM library_image", [], |r|r.get::<_,usize>(0))?, 2);
        let (id, handle):(i64,String) = db.query_row(
            "SELECT msg.id,m.handle FROM msg,library_media m WHERE msg.server_id='504' AND substr(content,1,4)=X'25504446'",
            [],|r| Ok((r.get(0)?,r.get(1)?)))?;
        assert!(links::api_files(db, "a", id, "http://127.0.0.1:8888")?.is_empty());
        assert!(links::api_bytes(db, "a", &handle).is_err());
        Ok((id,handle))
    }).unwrap();
    let q = Query { media_handle: Some(handle), message_id: Some(id), ..Default::default() };
    let save = || output::save_attachment(&state, "a", Section::Media, &q, &dir.0);
    let name = save().unwrap()["name"].as_str().unwrap().to_owned();
    assert!(name.ends_with(".pdf") && !name.contains("document"));
    assert_eq!(fs::read(dir.0.join(name)).unwrap(), b"%PDF-1.4\n%%EOF");
    let mut spec = Spec{folder:dir.0.clone(),options:serde_json::from_value(json!({
        "groups":["peer"],"format":"html","mode":"incremental","layout":"fixed","includeMedia":true
    })).unwrap()};
    let run = |s: &Spec, expected: usize| {
        let r = run_job(&state, s, &Task::new("a", s, false));
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert_eq!(r.rows, 10);
        let mut zip = zip::ZipArchive::new(File::open(dir.0.join(&r.files[0])).unwrap()).unwrap();
        assert_eq!(zip.len(), expected + 1);
        let mut html = String::new();
        zip.by_index(0).unwrap().read_to_string(&mut html).unwrap();
        html
    };
    let legacy = run(&spec, 4);
    assert!(legacy.contains("校对文字") && !legacy.contains("download href"));
    spec.options.media_types = vec![2, 4];
    spec.options.include_transcripts = false;
    let docs = run(&spec, 3);
    assert_eq!(docs.matches("download href").count(), 2);
    assert!(docs.contains(".wav") && !docs.contains("校对文字") && !docs.contains(".png"));
    spec.options.include_transcripts = true;
    assert!(run(&spec, 3).contains("校对文字"));
    spec.options.media_types = vec![5];
    assert!(run(&spec, 1).contains(".png"));
    spec.options.media_types = vec![6];
    let office = run(&spec, 1);
    assert_eq!(office.matches("download href").count(), 1);
    assert!(office.contains(".xlsx\">保存附件"));
    state.db.with(|db| {
        let (id, handle): (i64, String) = db.query_row(
            "SELECT msg.id,m.handle FROM msg,library_media m WHERE msg.server_id='508' AND content=?1",
            [&workbook], |r| Ok((r.get(0)?,r.get(1)?)))?;
        assert!(links::api_files(db, "a", id, "http://127.0.0.1:8888")?.is_empty());
        assert!(links::api_bytes(db, "a", &handle).is_err());
        Ok(())
    }).unwrap();
    spec.options.media_types.clear();
    assert!(spec.options.validate().is_err());
    spec.options.media_types = vec![7];
    assert!(spec.options.validate().is_err());
    state.db.with(|db| {
        db.execute("UPDATE msg SET withdraw_at='now' WHERE id=?1", [id])?;
        Ok(())
    }).unwrap();
    assert!(save().is_err());
}

fn linked_voice_fixture() -> (Tmp, AppState) {
    let (dir, state, _) = fixture();
    let path = dir.0.join("voice-linked.zip");
    let mut z = ZipWriter::new(File::create(&path).unwrap());
    let opt = SimpleFileOptions::default();
    z.start_file("chat.json", opt).unwrap();
    serde_json::to_writer(&mut z,&json!({"chatlab":{"version":"0.0.2"},
        "meta":{"ownerId":"a","platform":"wechat","peerId":"peer","type":"private","name":"同名联系人"},
        "messages":[{"platformMessageId":"501","sender":"peer","timestamp":1700000000,
           "mediaPath":"sample.wav","transcription":"测试语音 <script>"}]
    })).unwrap();
    z.start_file("sample.wav", opt).unwrap();
    z.write_all(b"RIFF1234WAVEdata").unwrap();
    z.finish().unwrap();
    input::save_batch(
        &state,
        "a",
        Section::Media,
        input::read(&path, Section::Media, "a").unwrap(),
    )
    .unwrap();
    state.db.with(|db| {
        db.execute_batch("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at) VALUES ('peer','a','同名联系人',1,'','');
        INSERT INTO msg (account_id,group_id,source,dedupe_key,server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
        VALUES ('a','peer','builtin','one','501','2023-11-14T22:13:20Z','2023-11-14T22:13:20Z','peer',34,'[语音]','');")?;
        Ok(())
    }).unwrap();
    (dir, state)
}

#[test]
fn main_window_search_includes_only_visible_linked_voice_transcripts() {
    use crate::ipc::cmd_library::{page, PageQuery};
    let (_dir, state) = linked_voice_fixture();
    let mut q = PageQuery { keyword: Some("测试语音".into()), ..Default::default() };
    assert!(page(&state.db, "a", &q).unwrap().items.is_empty());
    assert!(serde_json::from_value::<PageQuery>(json!({"localMedia":true})).is_err());
    q.local_media = true;
    let result = page(&state.db, "a", &q).unwrap();
    assert_eq!(result.items.len(), 1);
    assert_eq!(result.items[0].item.text, "[语音]");
    assert!(result.items[0].attachment.is_some());
    let id = result.items[0].item.id;
    let search = |account: &str, q: &PageQuery| {
        page(&state.db, account, q).unwrap().items.into_iter()
            .map(|entry| entry.item.id).collect::<Vec<_>>()
    };
    assert!(search("b", &q).is_empty());
    q.keyword = Some("同名联系人".into());
    assert!(search("a", &q).is_empty());
    q.keyword = Some("SCRIPT".into());
    q.category = Some("text".into());
    assert!(search("a", &q).is_empty());
    q.category = Some("voice".into());
    q.group_id = Some("peer".into());
    assert_eq!(search("a", &q), [id]);
    q.sender_id = Some("someone-else".into());
    assert!(search("a", &q).is_empty());
    q.sender_id = None;
    q.from = Some("2024-01-01T00:00:00Z".into());
    assert!(search("a", &q).is_empty());
    q.from = None;
    q.starred = Some(true);
    assert!(search("a", &q).is_empty());
    q.starred = None;
    let sql = |s: &str| state.db.with(|db| { db.execute_batch(s)?; Ok(()) }).unwrap();
    sql("UPDATE chat_group SET paused=1");
    assert!(search("a", &q).is_empty());
    sql("UPDATE chat_group SET paused=0;
         INSERT INTO msg(account_id,group_id,source,dedupe_key,server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
         SELECT account_id,group_id,source,'duplicate',server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at FROM msg");
    assert!(search("a", &q).is_empty());
    sql("UPDATE msg SET server_id='502' WHERE dedupe_key='duplicate'");
    assert_eq!(search("a", &q), [id]);
    let handle = state.db.with(|db| Ok(links::linked(db,"a",id)?.unwrap().media[0].handle.clone())).unwrap();
    voice::save(&state, "a", Section::Media, &handle, "重新校对", Some(id)).unwrap();
    assert!(search("a", &q).is_empty());
    q.keyword = Some("重新校对".into());
    assert_eq!(search("a", &q), [id]);
    sql("UPDATE msg SET withdraw_at='2026' WHERE server_id='501'");
    assert!(search("a", &q).is_empty());
}

#[test]
fn packed_exports_apply_filters_and_refresh_after_withdrawal() {
    let (dir, state) = linked_voice_fixture();
    let run = |format: &str, types: Vec<i32>| {
        let spec=Spec{folder:dir.0.clone(),options:serde_json::from_value(json!({
            "groups":["peer"],"format":format,"mode":"incremental","layout":"fixed","types":types,"includeMedia":true
        })).unwrap()};
        let r = run_job(&state, &spec, &Task::new("a", &spec, false));
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        r
    };
    for kind in [
        "html",
        "markdown",
        "txt",
        "json",
        "chatlab-jsonl",
        "chatlab-json",
        "arkme-json",
    ] {
        let r = run(kind, vec![]);
        assert_eq!(r.attachments, Some(1));
        let file = dir.0.join(&r.files[0]);
        assert_eq!(file.extension().unwrap(), "zip");
        let mut zip = zip::ZipArchive::new(File::open(&file).unwrap()).unwrap();
        assert_eq!(zip.len(), 2);
        let mut body = String::new();
        zip.by_index(0).unwrap().read_to_string(&mut body).unwrap();
        assert!(
            body.contains("media/1-1.wav") && body.contains("测试语音") && !body.contains("handle"),
            "{kind}"
        );
        if kind == "html" {
            assert!(body.contains("audio preload") && !body.contains("<script>"));
        }
        if kind.starts_with("chatlab-") {
            assert!(input::read(&file, Section::Media, "a").is_ok());
        }
        assert_eq!(run(kind, vec![]).unchanged, 1);
    }
    let check_no_media = |r: Report| {
        let file = dir.0.join(&r.files[0]);
        let zip = zip::ZipArchive::new(File::open(file).unwrap()).unwrap();
        assert_eq!(zip.len(), 1);
        assert_eq!(r.rows, 0);
    };
    check_no_media(run("json", vec![1]));
    let (id, handle) = state.db.with(|db| {
        let id: i64 = db.query_row("SELECT id FROM msg WHERE server_id='501'", [], |r| r.get(0))?;
        let entry = links::linked(db, "a", id)?.unwrap();
        Ok((id, entry.media[0].handle.clone()))
    }).unwrap();
    let correct = |msg| voice::save(&state, "a", Section::Media, &handle, "校对后", Some(msg));
    use crate::pipeline::model_client::{Credential, KeySource};
    let preview = |msg: i64| {
        let request = serde_json::from_value(json!({"section":"media","handle":handle,"messageId":msg})).unwrap();
        relay::relay(&state, &request)
    };
    assert!(preview(id).is_err());
    settings_repo::set_bool(&state.db, keys::NOTICE_MODEL, true).unwrap();
    settings_repo::set(&state.db, keys::BASE_URL, "http://127.0.0.1:1/v1").unwrap();
    *state.credential.lock().unwrap() = Credential::new(Uuid::new_v4().to_string(), KeySource::Dpapi);
    assert!(preview(id).is_err());
    settings_repo::set_json(&state.db, keys::KEY_LAST_TEST, &json!({"ok":true})).unwrap();
    let plan=preview(id).unwrap();
    assert_eq!(plan["endpoint"],"http://127.0.0.1:1/v1/audio/transcriptions");
    assert!(preview(id+1).is_err());
    let confirm=|consent:bool| {
        let req=serde_json::from_value(json!({"section":"media","handle":handle,"messageId":id,
            "send":{"consent":consent,"ticket":plan["ticket"],"model":"whisper-1"}})).unwrap();
        relay::relay(&state,&req)
    };
    assert!(confirm(false).is_err());
    *state.key_test_generation.lock().unwrap()+=1;
    assert_ne!(preview(id).unwrap()["ticket"],plan["ticket"]);
    assert!(confirm(true).is_err());
    state.locked.store(true, Ordering::Release);
    assert!(preview(id).is_err());
    state.locked.store(false, Ordering::Release);
    assert_eq!(crate::runtime::usage::summary(&state.db).unwrap().today_calls,0);
    assert!(read_media(&state, "a", &handle, Some(id)).is_ok());
    assert!(read_media(&state, "a", &handle, Some(id + 1)).is_err());
    assert!(correct(id + 1).is_err());
    correct(id).unwrap();
    assert_eq!(run("html", vec![]).attachments, Some(1));
    state
        .db
        .with(|db| {
            db.execute("UPDATE msg SET withdraw_at='2026'", [])?;
            Ok(())
        })
        .unwrap();
    assert!(read_media(&state, "a", &handle, Some(id)).is_err());
    assert!(preview(id).is_err());
    assert!(correct(id).is_err());
    check_no_media(run("html", vec![]));
}
#[test]
fn chatlab_attachments_require_an_unambiguous_visible_wechat_message() {
    use crate::ipc::cmd_library;
    let (dir, state, _) = fixture();
    let path = dir.0.join("photos.zip");
    let make = |owner: &str, sender: &str, platform: &str| {
        let mut z = ZipWriter::new(File::create(&path).unwrap());
        let opt = SimpleFileOptions::default();
        z.start_file("chat.json", opt).unwrap();
        serde_json::to_writer(&mut z,&json!({"chatlab":{"version":"0.0.2"},
            "meta":{"ownerId":owner,"platform":platform,"name":"同名联系人","type":"private"},
            "members":[{"platformId":"a"},{"platformId":"peer"}],
            "messages":[{"platformMessageId":"6789","sender":sender,"timestamp":1700000000,"mediaPath":"a.png"}]
        })).unwrap();
        z.start_file("a.png", opt).unwrap();
        z.write_all(b"\x89PNG\r\n\x1a\n123").unwrap();
        z.finish().unwrap();
        input::save_batch(
            &state,
            "a",
            Section::Media,
            input::read(&path, Section::Media, "a").unwrap(),
        )
        .unwrap();
    };
    let sql = |s: &str| {
        state
            .db
            .with(|db| {
                db.execute_batch(s)?;
                Ok(())
            })
            .unwrap()
    };
    sql("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at) VALUES ('peer','a','同名联系人',1,'','');
        INSERT INTO msg (account_id,group_id,source,dedupe_key,server_id,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
        VALUES ('a','peer','builtin','one','6789','2023-11-14T22:13:20Z','2023-11-14T22:13:20Z','peer',3,'[图片]',''),
               ('a','peer','builtin','two','6790','2023-11-14T22:13:20Z','2023-11-14T22:13:20Z','peer',3,'[图片]','');");
    let check = |expected: bool| {
        let mut page = cmd_library::page(&state.db, "a", &Default::default()).unwrap();
        assert!(page.items.iter().all(|m| m.attachment.is_none()));
        state
            .db
            .with(|c| links::attach(c, "a", &mut page.items))
            .unwrap();
        let ids: Vec<_> = page
            .items
            .iter()
            .filter(|m| m.attachment.is_some())
            .map(|m| m.item.id)
            .collect();
        let feed = read_feed(&state, "a", Section::Media, &Query::default(), false).unwrap();
        assert_eq!(ids, if expected { vec![1] } else { vec![] });
        assert_eq!(ids, feed.links.values().copied().collect::<Vec<_>>());
        assert!(feed.items[0].origin.is_none());
    };
    for (owner, sender, service) in [
        ("", "peer", "wechat"),
        ("a", "other", "wechat"),
        ("a", "peer", "other"),
    ] {
        make(owner, sender, service);
        check(false);
    }
    make("a", "peer", "wechat");
    check(true);
    make("a", "peer", "weixin");
    check(true);
    sql("UPDATE msg SET server_id='6789' WHERE id=2");
    check(false);
    sql("UPDATE msg SET server_id='6790' WHERE id=2; UPDATE msg SET type_code=34 WHERE id=1");
    check(false);
    sql("UPDATE msg SET type_code=3,withdraw_at='2026' WHERE id=1");
    check(false);
    sql("UPDATE msg SET withdraw_at=NULL WHERE id=1; UPDATE chat_group SET paused=1");
    check(false);
    sql("UPDATE chat_group SET paused=0; UPDATE msg SET sent_at_utc='2023-11-14T22:13:21Z' WHERE id=1");
    check(false);
}

#[test]
fn voice_review_is_scoped_persistent_and_searchable_in_all_exports() {
    let (dir, state, _) = fixture();
    let path = dir.0.join("voice.zip");
    let make = |order: [&str; 2]| {
        let mut z = ZipWriter::new(File::create(&path).unwrap());
        let opt = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        z.start_file("media.json", opt).unwrap();
        serde_json::to_writer(
            &mut z,
            &json!({"section":"media","items":[{
                "id":"1","username":"user","timestamp":1797926300,"media":order
            }]}),
        )
        .unwrap();
        for name in ["a.wav", "b.wav", "c.wav"] {
            z.start_file(name, opt).unwrap();
            z.write_all(format!("RIFF1234WAVE{name}").as_bytes())
                .unwrap();
        }
        z.finish().unwrap();
    };
    let section = Section::Media;
    let add = || {
        input::save_batch(
            &state,
            "a",
            section,
            input::read(&path, section, "a").unwrap(),
        )
    };
    make(["a.wav", "b.wav"]);
    add().unwrap();
    let list = |q: &Query| read_feed(&state, "a", section, q, true).unwrap().items;
    let id = list(&Query::default())[0].media[0].handle.clone();
    state.locked.store(true, Ordering::Release);
    assert!(voice::save(&state, "a", section, &id, "不能保存", None).is_err());
    state.locked.store(false, Ordering::Release);
    assert!(voice::save(&state, "b", section, &id, "不能跨账号", None).is_err());
    assert!(voice::save(&state, "a", SNS, &id, "不能跨类别", None).is_err());
    assert!(voice::save(&state, "a", section, &id, &"甲".repeat(4001), None).is_err());
    voice::save(&state, "a", section, &id, "下午三点开会 <script>", None).unwrap();
    let query = Query {
        keyword: Some("三点开会".into()),
        ..Default::default()
    };
    make(["b.wav", "a.wav"]);
    add().unwrap();
    assert!(voice::save(&state, "a", section, &id, "旧句柄无效", None).is_err());
    make(["b.wav", "c.wav"]);
    assert!(add().is_err());
    let rows = list(&query);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].media[1].transcript, "下午三点开会 <script>");
    assert!(rows[0].media[0].transcript.is_empty());
    for format in ["txt", "html", "md", "json"] {
        for attachments in [true, false] {
            let mut bytes = Vec::new();
            output::render(&mut bytes, section, &rows, format, attachments).unwrap();
            let s = String::from_utf8(bytes).unwrap();
            assert!(s.contains("三点开会"));
            if format == "html" {
                assert!(!s.contains("<script>"));
            }
            if format == "json" && attachments {
                let v: Value = serde_json::from_str(&s).unwrap();
                assert_eq!(
                    v["items"][0]["media"][1]["transcription"],
                    "下午三点开会 <script>"
                );
            }
        }
    }
    voice::save(&state, "a", section, &rows[0].media[1].handle, "", None).unwrap();
    assert!(list(&query).is_empty());
}
#[test]
fn favorite_parts_keep_source_order_search_export_and_author_boundaries() {
    let (dir, state, _) = fixture();
    let path = dir.0.join("stars.json");
    let section = Section::Favorites;
    let load = |data: Value| {
        fs::write(&path, serde_json::to_vec(&data).unwrap()).unwrap();
        let batch = input::read(&path, section, "a")?;
        input::save_batch(&state, "a", section, batch)
    };
    let record = json!({"id":"f","time":"2026-10-01 10:30","from":"小林","type":"聊天记录",
        "summary":"讨论纪要","source_chat":"样书组","messages":[
           {"senderName":"小田","content":"请确认纸张 <script>"},
           {"senderName":"小吴","text":"撤回原话","withdrawn":true},
           {"author":"小周","text":"周三回复"}]});
    load(json!({"favorites":[record]})).unwrap();
    let find = |term:&str| read_feed(&state, "a", section, &Query{
        keyword:Some(term.into()), ..Default::default()
    }, true).unwrap();
    assert_eq!(find("样书组").count, 1);
    assert_eq!(find("撤回原话").count, 0);
    let feed = find("纸张");
    assert_eq!(feed.count, 1);
    let row = json!(feed.items[0]);
    assert_eq!(row["author"], "小林");
    assert_eq!(row["sourceChat"], "样书组");
    assert_eq!(row["parts"][1]["author"], "小周");
    assert_eq!(row["parts"].as_array().unwrap().len(), 2);
    for format in ["html","txt","md","json"] {
        let mut out = vec![];
        output::render(&mut out,section,&feed.items,format,false).unwrap();
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("样书组") && text.contains("小田") && text.contains("周三回复"));
        assert!(!text.contains("撤回原话"));
        if format == "html" { assert!(text.contains("&lt;script&gt;")); }
        if format == "json" {
            let data = serde_json::from_str(&text).unwrap();
            assert_eq!(load(data).unwrap()["added"], 0);
            assert_eq!(json!(find("纸张").items[0]), row);
        }
    }
    let mut less = record.clone();
    less["messages"] = json!([]);
    assert!(load(json!([less])).is_err());
    assert_eq!(find("纸张").count, 1);
    state.set_account("b");
    assert_eq!(read_feed(&state,"b",section,&Query::default(),false).unwrap().count,0);
}

#[test]
fn archive_is_scoped_searchable_and_deduplicated() {
    let (_dir, state, path) = fixture();
    assert!(input::read(&path, SNS, "b").is_err());
    for expected in [2, 0] {
        let r = input::save_batch(&state, "a", SNS, input::read(&path, SNS, "a").unwrap()).unwrap();
        assert_eq!(r["added"], expected);
        assert_eq!(r["missing"], 3);
    }
    let q = Query {
        keyword: Some("有空吗".into()),
        ..Default::default()
    };
    let f = read_feed(&state, "a", SNS, &q, false).unwrap();
    assert_eq!((f.count, f.total, f.authors.len()), (1, 2, 2));
    assert_eq!(f.days.values().sum::<usize>(), 1);
    let entry = &f.items[0];
    assert_eq!(entry.media.len(), 2);
    assert!(entry.media[0].live && !entry.media[1].live);
    assert_eq!(entry.likes, ["乙"]);
    let h = &entry.media[0].handle;
    assert!(media_bytes(&state, "a", h).unwrap().starts_with(b"\x89PNG"));
    state.locked.store(true, Ordering::Release);
    assert!(media_bytes(&state, "a", h).is_err());
    state.locked.store(false, Ordering::Release);
    state.set_account("b");
    assert!(media_bytes(&state, "b", h).is_err());
    assert!(read_feed(&state, "b", SNS, &q, false)
        .unwrap()
        .items
        .is_empty());
    assert!(read_feed(&state, "a", SNS, &q, false).is_err());
    state
        .db
        .with(|db| {
            db.execute("DELETE FROM library_archive", [])?;
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM library_media", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            Ok(())
        })
        .unwrap();
}
#[test]
fn live_pairs_require_an_explicit_source_and_both_files() {
    let (dir, state, _) = fixture();
    let path = dir.0.join("pair.zip");
    let mut z = ZipWriter::new(File::create(&path).unwrap());
    let opt = SimpleFileOptions::default();
    z.start_file("data.json", opt).unwrap();
    serde_json::to_writer(&mut z, &json!([{
        "id":"pair","username":"a1","nickname":"A","timestamp":1797926300,
        "media":["pic.png",{"path":"absent.png","liveVideoPath":"film.mp4"},
            {"path":"pic.png","videoPath":"film.mp4"},
            {"path":"pic.png","liveVideoPath":"absent.mp4"},"film.mp4",
            {"path":"pic.png","livePhotoVideo":"film.mp4"}]
    }])).unwrap();
    for (name, bytes) in [("pic.png", &b"\x89PNG\r\n\x1a\n"[..]),("film.mp4",b"1234ftypisom")] {
        z.start_file(name, opt).unwrap();
        z.write_all(bytes).unwrap();
    }
    z.finish().unwrap();
    input::save_batch(&state, "a", SNS, input::read(&path, SNS, "a").unwrap()).unwrap();
    let feed = read_feed(&state, "a", SNS, &Query::default(), false).unwrap();
    let post=&feed.items[0];
    assert_eq!(post.missing,2);
    assert_eq!(post.media.iter().map(|m|m.live).collect::<Vec<_>>(),
        [false,false,false,false,false,false,true,false]);
}

#[test]
fn offline_document_and_json_attachments_roundtrip() {
    let (dir, state, path) = fixture();
    input::save_batch(&state, "a", SNS, input::read(&path, SNS, "a").unwrap()).unwrap();
    let coord = Coordinator::default();
    for format in ["html", "md", "txt", "json", "arkme-json"] {
        let q = Query {
            username: Some("a1".into()),
            format: Some(format.into()),
            include_media: true,
            ..Default::default()
        };
        let report = output::publish(&state, "a", SNS, &q, &dir.0, &coord).unwrap();
        let file = dir.0.join(report["name"].as_str().unwrap());
        assert_eq!(report["count"], 1);
        let mut z = zip::ZipArchive::new(File::open(&file).unwrap()).unwrap();
        assert_eq!(z.len(), 3);
        let mut data = String::new();
        z.by_index(2).unwrap().read_to_string(&mut data).unwrap();
        assert!(data.contains("有空吗"));
        assert!(!data.contains("第二条"));
        if format == "html" {
            assert!(!data.contains("<script>"));
            assert!(data.contains("video controls"));
            assert!(data.contains("poster=\"media/1-1.png\""));
            assert!(data.contains("src=\"media/1-2.mp4\""));
            assert!(data.contains("href=\"media/1-1.png\">查看静图"));
            assert!(data.contains("1 条记录 · 1 天"));
            assert_eq!(data.matches("<video ").count(), 1);
            assert_eq!(data.matches("<img ").count(), 0);
        }
        if format == "arkme-json" {
            let book = load(&state, "a").unwrap();
            let latest = &book.history[0];
            assert_eq!(latest.subject, "朋友圈");
            assert_eq!(latest.document.as_deref(), report["name"].as_str());
            assert_eq!(latest.attachments, Some(2));
            assert!(z.by_index(2).unwrap().name().ends_with(".arkme.json"));
            let doc: Value = serde_json::from_str(&data).unwrap();
            assert_eq!(doc["format"], "arkmejson");
            assert_eq!(doc["totalPosts"], 1);
            let post = &doc["posts"][0];
            assert_eq!(post["author"]["wxid"], "a1");
            assert_eq!(post["likesDetail"][0]["nickname"], "乙");
            assert_eq!(post["comments"][0]["nickname"], "小明");
            assert_eq!(post["commentsDetail"][0]["content"], "有空吗");
            assert_eq!(post["media"].as_array().unwrap().len(), 1);
            assert_eq!(post["media"][0]["localPath"], "media/1-1.png");
            assert_eq!(post["media"][0]["livePhoto"]["localPath"], "media/1-2.mp4");
            assert!(!data.contains("handle"));
            assert!(input::read(&file, Section::Favorites, "a").is_err());
        }
        if matches!(format, "json" | "arkme-json") {
            let batch = input::read(&file, SNS, "a").unwrap();
            input::save_batch(&state, "a", SNS, batch).unwrap();
            assert!(read_feed(&state, "a", SNS, &q, false).unwrap().items[0].media[0].live);
            assert_eq!(
                read_feed(&state, "a", SNS, &q, false).unwrap().items[0]
                    .media
                    .len(),
                2
            );
        }
    }
    assert_eq!(load(&state, "a").unwrap().history.len(), 5);
}
#[test]
fn arkme_moments_check_owner_and_preserve_replies_without_guessing_plain_text() {
    let (dir, state, _) = fixture();
    let file = dir.0.join("moments.arkme.json");
    let mut doc = json!({
        "format":"arkmejson", "schemaVersion":"1.0.0",
        "recordOwner":{"username":"a","wxid":"b"},
        "posts":[{"id":"7","nickname":"甲","createTime":1797926300,"contentDesc":"测试",
            "comments":["备注：明早",{"nickname":"乙","refNickname":"丙","refCommentId":"111",
                "id":"222","content":"好的"}]}]
    });
    fs::write(&file, doc.to_string()).unwrap();
    assert!(input::read(&file, SNS, "a").is_err());
    doc["recordOwner"]["wxid"] = json!("a");
    fs::write(&file, doc.to_string()).unwrap();
    input::save_batch(&state, "a", SNS, input::read(&file, SNS, "a").unwrap()).unwrap();
    let feed = read_feed(&state, "a", SNS, &Query::default(), false).unwrap();
    assert_eq!(feed.items[0].comments, ["备注：明早", "乙 回复 丙：好的"]);
    let bytes = document(serde_json::to_value(feed.items).unwrap(), "arkme-json").unwrap();
    let result: Value = serde_json::from_slice(&bytes).unwrap();
    let post = &result["posts"][0];
    assert_eq!(post["author"]["wxid"], "");
    assert_eq!(post["username"], "");
    assert_eq!(post["comments"][0]["nickname"], "");
    assert_eq!(post["comments"][0]["content"], "备注：明早");
    assert_eq!(post["comments"][1], doc["posts"][0]["comments"][1]);
}

#[test]
fn failed_import_preserves_previous_data() {
    let (dir, state, path) = fixture();
    input::save_batch(&state, "a", SNS, input::read(&path, SNS, "a").unwrap()).unwrap();
    let json = dir.0.join("new.json");
    fs::write(
        &json,
        serde_json::to_vec(&json!([
            {"id":"new","username":"b","timestamp":1797926300,"content":"应回滚"},
            {"id":"one","username":"a1","timestamp":1797926300,"content":"缺附件"}
        ]))
        .unwrap(),
    )
    .unwrap();
    assert!(input::save_batch(&state, "a", SNS, input::read(&json, SNS, "a").unwrap()).is_err());
    assert_eq!(
        read_feed(&state, "a", SNS, &Query::default(), true)
            .unwrap()
            .count,
        2
    );
}
