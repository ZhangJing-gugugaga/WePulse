use super::super::formats::escaped;
use super::*;
use zip::{write::SimpleFileOptions, ZipWriter};

fn extension(m: &Media) -> &'static str {
    match m.mime.as_str() {
        "audio/mp4" => "m4a",
        "audio/mpeg" => "mp3",
        "audio/ogg" => "ogg",
        "audio/wav" => "wav",
        "video/mp4" => "mp4",
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        _ => "bin",
    }
}
pub(super) fn filename(i: usize, j: usize, m: &Media) -> String {
    format!("media/{}-{}.{}", i + 1, j + 1, extension(m))
}

pub(super) fn save_attachment(
    state: &AppState,
    account: &str,
    section: Section,
    query: &Query,
    folder: &Path,
) -> AppResult<Value> {
    let handle = query.media_handle.as_deref().ok_or_else(invalid_archive)?;
    let resolve = || {
        authorize(state, account)?;
        state.db.with(|db| {
            let entry = if let Some(id) = query.message_id {
                if section != Section::Media { return Err(invalid_archive()); }
                links::linked(db, account, id)?.ok_or_else(|| invalid("原话或附件已不可用。"))?
            } else {
                let raw: String = db.query_row(
                    "SELECT record FROM library_archive JOIN library_media USING(account_id,section,entry_id)
                     WHERE account_id=?1 AND section=?2 AND handle=?3",
                    (account,section.key(),handle), |r| r.get(0),
                )?;
                serde_json::from_str(&raw)?
            };
            entry.media.into_iter().find(|m| m.handle == handle).ok_or_else(invalid_archive)
        })
    };
    let media = resolve()?;
    files::check_folder(folder)?;
    let id = Uuid::new_v4().to_string();
    let name = format!(
        "WePulse-{}-{}.{}",
        Local::now().format("%Y%m%d-%H%M%S"),
        &id[..8],
        extension(&media)
    );
    let temp = files::Pending(folder.join(format!(".wepulse-{id}.part")));
    let mut file = File::create_new(&temp.0)?;
    file.write_all(&media_bytes(state, account, handle)?)?;
    file.sync_all()?;
    drop(file);
    if resolve()? != media {
        return Err(invalid("附件发生变化，请重新保存。"));
    }
    files::check_folder(folder)?;
    files::copy_new(&temp.0, &folder.join(&name))?;
    Ok(json!({"count":1, "name":name}))
}
fn markdown(s: &str) -> String {
    let mut result = String::new();
    for c in escaped(s).chars() {
        if r"\`*_{}[]()#+-.!|~".contains(c) {
            result.push('\\');
        }
        result.push(c);
    }
    result
}
pub(super) fn render(
    mut w: impl Write,
    section: Section,
    items: &[Entry],
    format: &str,
    attachments: bool,
) -> AppResult<()> {
    let title = section.title();
    if format == "json" {
        write!(w, "{{\"section\":\"{}\",\"items\":[", section.key())?;
    }
    if format == "html" {
        write!(
            w,
            r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'"><title>{title}</title><style>body{{font:16px/1.7 system-ui;max-width:680px;margin:5% auto;padding:0 5%;color:#193839}}article{{margin:2.8em 0;overflow-wrap:anywhere}}h2{{font-size:1.1em;color:#22675f;margin:0}}time,small{{font-size:.84em;color:#587373}}p{{white-space:pre-wrap;margin:8px 0}}aside{{padding:10px 16px;background:#eef6f5;border-radius:12px}}img,video,audio{{max-width:100%;max-height:70vh;border-radius:10px}}</style><h1>{title}</h1>"#
        )?;
    }
    if format == "md" {
        writeln!(w, "# {title}\n")?;
    }
    for (i, e) in items.iter().enumerate() {
        let at = DateTime::from_timestamp(e.timestamp, 0)
            .ok_or_else(invalid_archive)?
            .with_timezone(&Local)
            .format("%Y-%m-%d %H:%M")
            .to_string();
        let missing = e.missing + if attachments { 0 } else { e.media.len() };
        let paths: Vec<_> = e
            .media
            .iter()
            .enumerate()
            .filter(|_| attachments)
            .map(|(j, m)| filename(i, j, m))
            .collect();
        if format == "json" {
            if i > 0 {
                write!(w, ",")?;
            }
            let mut record = serde_json::to_value(e)?;
            if !attachments {
                record["text"] = json!(e.text_with_voice());
            }
            record["media"] = Value::Array(
                e.media
                    .iter()
                    .zip(paths)
                    .map(|(m, path)| {
                        if m.live {
                            json!({"path":path,"live":true})
                        } else if m.transcript.is_empty() {
                            json!(path)
                        } else {
                            json!({"path":path,"transcription":m.transcript})
                        }
                    })
                    .collect(),
            );
            record["missing"] = json!(missing);
            serde_json::to_writer(&mut w, &record)?;
        } else if format == "html" {
            write!(
                w,
                "<article><h2>{}</h2><time>{at}</time><p>{}</p>",
                escaped(&e.author),
                escaped(&e.text_with_voice())
            )?;
            for (m, p) in e.media.iter().zip(paths) {
                if m.is_document() {
                    write!(w, r#"<a download href="{p}">保存附件 {p}</a>"#)?;
                } else if m.mime.starts_with("image/") {
                    write!(w, "<img loading=lazy alt=\"图片\" src=\"{p}\">")?;
                } else {
                    let tag = if m.mime.starts_with("audio/") {
                        "audio"
                    } else {
                        "video"
                    };
                    write!(w, "<{tag} controls preload=none src=\"{p}\"></{tag}>")?;
                }
            }
            if missing > 0 {
                write!(w, "<small>{missing} 件媒体未随附</small>")?;
            }
            if !e.likes.is_empty() || !e.comments.is_empty() {
                write!(w, "<aside>")?;
                if !e.likes.is_empty() {
                    write!(w, "<p>♡ {}</p>", escaped(&e.likes.join("、")))?;
                }
                for c in &e.comments {
                    write!(w, "<p>{}</p>", escaped(c))?;
                }
                write!(w, "</aside>")?;
            }
            write!(w, "</article>")?;
        } else {
            let md = format == "md";
            let clean = |s: &str| if md { markdown(s) } else { s.to_owned() };
            writeln!(
                w,
                "{}{} · {at}\n\n{}\n",
                if md { "## " } else { "" },
                clean(&e.author),
                clean(&e.text_with_voice())
            )?;
            for (m, p) in e.media.iter().zip(paths) {
                if md {
                    writeln!(
                        w,
                        "{}[附件]({p})\n",
                        if m.mime.starts_with("image/") {
                            "!"
                        } else {
                            ""
                        }
                    )?;
                } else {
                    writeln!(w, "{p}")?;
                }
            }
            if missing > 0 {
                writeln!(w, "{missing} 件媒体未随附")?;
            }
            if !e.likes.is_empty() {
                writeln!(w, "点赞　{}", clean(&e.likes.join("、")))?;
            }
            for c in &e.comments {
                writeln!(w, "评论　{}", clean(c))?;
            }
            writeln!(w)?;
        }
    }
    match format {
        "json" => write!(w, "]}}")?,
        "html" => write!(w, "</html>")?,
        _ => {}
    }
    Ok(())
}
pub(super) fn publish(
    state: &AppState,
    account: &str,
    section: Section,
    q: &Query,
    folder: &Path,
    coord: &Coordinator,
) -> AppResult<Value> {
    files::check_folder(folder)?;
    let format = q
        .format
        .as_deref()
        .filter(|f| matches!(*f, "json" | "html" | "md" | "txt"))
        .ok_or_else(invalid_archive)?;
    let feed = read_feed(state, account, section, q, true)?;
    if feed.count == 0 {
        return Err(invalid("当前范围没有可导出的资料。"));
    }
    let id = Uuid::new_v4().to_string();
    let packed = q.include_media && feed.items.iter().any(|e| !e.media.is_empty());
    let base = format!(
        "{}-{}-{}",
        section.title(),
        Local::now().format("%Y%m%d-%H%M%S"),
        &id[..8]
    );
    let name = format!("{base}.{}", if packed { "zip" } else { format });
    let temp = files::Pending(folder.join(format!(".wepulse-{id}.part")));
    let mut file = File::create_new(&temp.0)?;
    if packed {
        let failed = || invalid("写入媒体压缩包失败，请检查磁盘空间。");
        let mut zip = ZipWriter::new(&mut file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (i, e) in feed.items.iter().enumerate() {
            for (j, m) in e.media.iter().enumerate() {
                zip.start_file(filename(i, j, m), options)
                    .map_err(|_| failed())?;
                zip.write_all(&media_bytes(state, account, &m.handle)?)?;
            }
        }
        zip.start_file(format!("{base}.{format}"), options)
            .map_err(|_| failed())?;
        render(&mut zip, section, &feed.items, format, true)?;
        zip.finish().map_err(|_| failed())?;
    } else {
        render(&mut file, section, &feed.items, format, false)?;
    }
    file.sync_all()?;
    drop(file);
    let _slot = coord.0.lock().map_err(|_| invalid("导出中心忙"))?;
    if read_feed(state, account, section, q, true)? != feed {
        return Err(invalid("资料发生变化，请重新导出。"));
    }
    files::check_folder(folder)?;
    files::copy_new(&temp.0, &folder.join(&name))?;
    let mut book = load(state, account)?;
    book.history.insert(
        0,
        Report {
            id,
            at: now_utc(),
            format: format.to_owned(),
            total: 1,
            processed: 1,
            written: 1,
            folder: folder.to_string_lossy().into_owned(),
            rows: feed.count as u64,
            ..Default::default()
        },
    );
    book.history.truncate(30);
    save(state, account, &book)?;
    Ok(json!({"name":name,"count":feed.count}))
}
