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
    assert!(voice::save(&state, "a", section, &id, "不能保存").is_err());
    state.locked.store(false, Ordering::Release);
    assert!(voice::save(&state, "b", section, &id, "不能跨账号").is_err());
    assert!(voice::save(&state, "a", SNS, &id, "不能跨类别").is_err());
    assert!(voice::save(&state, "a", section, &id, &"甲".repeat(4001)).is_err());
    voice::save(&state, "a", section, &id, "下午三点开会 <script>").unwrap();
    let query = Query {
        keyword: Some("三点开会".into()),
        ..Default::default()
    };
    make(["b.wav", "a.wav"]);
    add().unwrap();
    assert!(voice::save(&state, "a", section, &id, "旧句柄无效").is_err());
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
    voice::save(&state, "a", section, &rows[0].media[1].handle, "").unwrap();
    assert!(list(&query).is_empty());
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
fn offline_document_and_json_attachments_roundtrip() {
    let (dir, state, path) = fixture();
    input::save_batch(&state, "a", SNS, input::read(&path, SNS, "a").unwrap()).unwrap();
    let coord = Coordinator::default();
    for format in ["html", "md", "txt", "json"] {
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
        }
        if format == "json" {
            let batch = input::read(&file, SNS, "a").unwrap();
            input::save_batch(&state, "a", SNS, batch).unwrap();
            assert_eq!(
                read_feed(&state, "a", SNS, &q, false).unwrap().items[0]
                    .media
                    .len(),
                2
            );
        }
    }
    assert_eq!(load(&state, "a").unwrap().history.len(), 4);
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
