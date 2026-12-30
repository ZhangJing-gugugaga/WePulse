//! 按行生成文档，聊天内容只作数据。ChatLab 0.0.2 与 WeClone 通用 CSV 分别遵循各自的交换格式。
use super::{
    data::{type_name, Identity, Message},
    *,
};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufWriter, Write},
};

pub(super) mod xlsx;

pub(super) const COLUMNS: [&str; 9] = [
    "time", "name", "sender", "mine", "type", "content", "id", "replyTo", "todos",
];
pub(super) type Visit<'a> = dyn FnMut(&Message) -> AppResult<()> + 'a;

pub(super) fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn sql(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''").replace('\0', "'||char(0)||'"))
}

pub(super) fn csv(s: &str) -> String {
    let quote =
        if s.trim_start().starts_with(['=', '+', '-', '@']) || s.starts_with(['\t', '\n', '\r']) {
            "'"
        } else {
            ""
        };
    format!("\"{quote}{}\"", s.replace('"', "\"\""))
}

fn weclone_kind(kind: u8) -> &'static str {
    match kind {
        5 => "动画表情",
        7 | 24 => "(分享)卡片式链接",
        26 => "合并转发的聊天记录",
        80 => "系统通知",
        _ => type_name(kind),
    }
}

pub(super) fn write(
    file: &mut File,
    options: &Options,
    identity: &Identity,
    members: BTreeMap<String, String>,
    rows: impl FnOnce(&mut Visit<'_>) -> AppResult<()>,
) -> AppResult<()> {
    let format = options.format;
    if format == Format::Xlsx {
        return xlsx::write(file, options, rows);
    }
    text(file, options, identity, members, rows)
}

pub(super) fn text(
    file: &mut dyn Write,
    options: &Options,
    identity: &Identity,
    members: BTreeMap<String, String>,
    rows: impl FnOnce(&mut Visit<'_>) -> AppResult<()>,
) -> AppResult<()> {
    let format = options.format;
    let mut out = BufWriter::new(file);
    let title = &identity.name;
    let chatlab =
        json!({"version":"0.0.2","generator":"WePulse","exportedAt":Utc::now().timestamp()});
    let mut meta = json!({"name":title,"platform":"wechat","ownerId":identity.owner,
        "type":if identity.private{"private"}else{"group"}});
    if !identity.private {
        meta["groupId"] = json!(identity.group);
        if let Some(avatar) = identity.avatars.get(&identity.group) {
            meta["groupAvatar"] = json!(avatar);
        }
    } else if options.include_media {
        meta["peerId"] = json!(identity.group);
    }
    match format {
        Format::Html=>{
            let label=escaped(title);
            let assets=if options.include_media {"; img-src 'self'; media-src 'self'"}else{""};
            writeln!(out,r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'{assets}"><title>{label}</title>
<style>body{{margin:36px auto;max-width:760px;padding:0 18px;color:#173437;background:#f8faf9;font:16px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}}h1{{font-size:24px}}article{{margin:22px 0}}header,small{{color:#55716d;font-size:13px}}time{{margin-inline:10px}}p{{margin:6px 0;white-space:pre-wrap}}.mine{{padding:12px 18px;background:#e9f5ef;border-radius:14px}}</style></head><body><h1>{label}</h1>"#)?;
        }
        Format::Txt=>writeln!(out,"{title}\n")?,
        Format::Markdown=>writeln!(out,"# {}\n",markdown(title))?,
        Format::Json=>write!(out,"{{\"conversation\":{},\"messages\":[",serde_json::to_string(identity)?)?,
        Format::ChatlabJson|Format::ChatlabJsonl=>{
            let lines=format==Format::ChatlabJsonl;
            if lines {writeln!(out,"{}",json!({"_type":"header","chatlab":chatlab,"meta":meta}))?;}
            else {write!(out,"{{\"chatlab\":{chatlab},\"meta\":{meta},\"members\":[")?;}
            for (n,(id,name)) in members.into_iter().enumerate() {
                let mut item=json!({"platformId":id,"accountName":name});
                if let Some(avatar)=identity.avatars.get(&id) {item["avatar"]=json!(avatar);}
                if lines {item["_type"]=json!("member");writeln!(out,"{item}")?;}
                else {write!(out,"{}{item}",if n==0{""}else{","})?;}
            }
            if !lines {write!(out,"],\"messages\":[")?;}
        }
        Format::Sql=>writeln!(out,"BEGIN TRANSACTION;
CREATE TABLE IF NOT EXISTS messages (conversation_id TEXT, conversation_name TEXT, message_id TEXT, sent_at TEXT, sender_id TEXT, sender_name TEXT, is_sender INTEGER, type INTEGER, content TEXT, reply_to TEXT, todos TEXT);")?,
        Format::Weclone=>writeln!(out,"id,MsgSvrID,type_name,is_sender,talker,room_name,msg,src,CreateTime,is_forward\r")?,
        Format::Xlsx=>unreachable!()
    }
    let mut index = 0_u64;
    rows(&mut |msg| {
        index += 1;
        let comma = if index == 1 { "" } else { "," };
        let stamp = msg.time.get(..19).unwrap_or(&msg.time).replace('T', " ");
        let kind = type_name(msg.kind);
        match format {
            Format::Html => {
                let class = if msg.mine { "mine" } else { "peer" };
                write!(out,"<article class=\"{class}\"><header><strong>{}</strong><time>{stamp}</time>{kind}</header><p>{}</p>",escaped(&msg.name),escaped(&msg.content))?;
                if !msg.todos.is_empty() {
                    write!(out, "<small>待办 · {}</small>", escaped(&msg.todos))?;
                }
                for file in &msg.media {
                    let path = &file.path;
                    if matches!(file.mime.as_str(), "application/pdf" | "text/plain") {
                        writeln!(out, r#"<a download href="{path}">保存附件 {path}</a>"#)?;
                    } else if file.mime.starts_with("image/") {
                        writeln!(
                            out,
                            r#"<img loading="lazy" style="max-width:100%" alt="图片" src="{path}">"#
                        )?;
                    } else {
                        let tag = if file.mime.starts_with("audio/") {
                            "audio"
                        } else {
                            "video"
                        };
                        writeln!(
                            out,
                            r#"<{tag} preload="none" controls style="max-width:100%" src="{path}"></{tag}>"#
                        )?;
                    }
                    if !file.transcription.is_empty() {
                        writeln!(out, "<p>语音转写 · {}</p>", escaped(&file.transcription))?;
                    }
                }
                writeln!(out, "</article>")?;
            }
            Format::Txt => {
                writeln!(out, "{stamp}  {}  ·  {kind}\n{}", msg.name, msg.content)?;
                if !msg.todos.is_empty() {
                    writeln!(out, "待办 · {}", msg.todos)?;
                }
                for file in &msg.media {
                    writeln!(out, "附件 · {}", file.path)?;
                    if !file.transcription.is_empty() {
                        writeln!(out, "语音转写 · {}", file.transcription)?;
                    }
                }
                writeln!(out)?;
            }
            Format::Markdown => {
                writeln!(
                    out,
                    "**{}** · {stamp} · {kind}\n\n{}\n",
                    markdown(&msg.name),
                    markdown(&msg.content)
                )?;
                if !msg.todos.is_empty() {
                    writeln!(out, "> 待办 · {}\n", markdown(&msg.todos))?;
                }
                for file in &msg.media {
                    writeln!(out, "[附件]({})\n", file.path)?;
                    if !file.transcription.is_empty() {
                        writeln!(out, "语音转写 · {}\n", markdown(&file.transcription))?;
                    }
                }
            }
            Format::Json => {
                write!(out, "{comma}")?;
                serde_json::to_writer(&mut out, msg)?;
            }
            Format::ChatlabJson | Format::ChatlabJsonl => {
                let mut row = chatlab_message(msg);
                if format == Format::ChatlabJsonl {
                    row["_type"] = json!("message");
                    writeln!(out, "{row}")?;
                } else {
                    write!(out, "{comma}{row}")?;
                }
            }
            Format::Weclone => writeln!(
                out,
                "{index},{},{},{},{},{},{},,{stamp},{}\r",
                csv(&msg.id),
                weclone_kind(msg.kind),
                u8::from(msg.mine),
                csv(&msg.sender),
                csv(&identity.group),
                csv(&msg.content),
                u8::from(msg.kind == 26)
            )?,
            Format::Sql => writeln!(
                out,
                "INSERT INTO messages VALUES ({},{},{},{},{},{},{},{},{},{},{});",
                sql(&identity.group),
                sql(title),
                sql(&msg.id),
                sql(&msg.time),
                sql(&msg.sender),
                sql(&msg.name),
                u8::from(msg.mine),
                msg.kind,
                sql(&msg.content),
                msg.reply_to
                    .as_deref()
                    .map(sql)
                    .unwrap_or_else(|| "NULL".into()),
                sql(&msg.todos)
            )?,
            Format::Xlsx => unreachable!(),
        }
        Ok(())
    })?;
    match format {
        Format::Html => writeln!(out, "</body></html>")?,
        Format::Json | Format::ChatlabJson => writeln!(out, "]}}")?,
        Format::Sql => writeln!(out, "COMMIT;")?,
        _ => {}
    }
    out.flush()?;
    Ok(())
}

// 保留换行，但禁止消息在 Markdown 查看器中变成链接、嵌入或原始 HTML。
fn markdown(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '\n' => out.push_str("  \n"),
            '\r' => {}
            c if c.is_ascii_punctuation() => {
                out.push('\\');
                out.push(c);
            }
            c => out.push(c),
        }
    }
    out
}

pub(super) fn chatlab_message(msg: &Message) -> Value {
    let mut row = json!({"platformMessageId":msg.id,"sender":msg.sender,"accountName":msg.name,
        "timestamp":msg.timestamp,"type":msg.kind,"content":msg.content});
    if let Some(reply) = &msg.reply_to {
        row["replyToMessageId"] = json!(reply);
    }
    if let Some(first) = msg.media.first() {
        row["mediaPath"] = json!(first.path);
        if !first.transcription.is_empty() {
            row["transcription"] = json!(first.transcription);
        }
        if msg.media.len() > 1 {
            row["media"] = json!(msg.media);
        }
    }
    row
}
