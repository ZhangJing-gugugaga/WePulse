use super::*;
use crate::{config::Preset, store::Db};
use std::fs;
use zip::{write::SimpleFileOptions, ZipWriter};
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
