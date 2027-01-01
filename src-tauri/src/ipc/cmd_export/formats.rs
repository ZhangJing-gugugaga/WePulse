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

pub(super) fn chatlab_meta(
    identity: &Identity,
    options: &Options,
    members: &mut BTreeMap<String, String>,
) -> Value {
    // ChatLab 校验 ownerId 必须能在成员中找到，即使所选时段本人没有发言。
    members.entry(identity.owner.clone()).or_insert_with(|| {
        if options.names == Names::Id { identity.owner.clone() } else { "我".into() }
    });
    let mut meta = json!({"name":identity.name,"platform":"weixin","ownerId":identity.owner,
        "type":if identity.private{"private"}else{"group"}});
    if !identity.private {
        meta["groupId"] = json!(identity.group);
        if let Some(avatar) = identity.avatars.get(&identity.group) {
            meta["groupAvatar"] = json!(avatar);
        }
    } else if options.include_media {
        meta["peerId"] = json!(identity.group);
    }
    meta
}

pub(super) fn text(
    file: &mut dyn Write,
    options: &Options,
    identity: &Identity,
    mut members: BTreeMap<String, String>,
    rows: impl FnOnce(&mut Visit<'_>) -> AppResult<()>,
) -> AppResult<()> {
    let format = options.format;
    let mut out = BufWriter::new(file);
    let title = &identity.name;
    let mut document = reader::Reader::default();
    let mut sender_ids = BTreeMap::new();
    let mut last_timestamp = None;
    match format {
        Format::Html=>document.start(&mut out,title,options.include_media,options.include_avatars.then_some(identity))?,
        Format::Txt=>writeln!(out,"{title}\n")?,
        Format::Markdown=>writeln!(out,"# {}\n",markdown(title))?,
        Format::Json=>write!(out,"{{\"conversation\":{},\"messages\":[",serde_json::to_string(identity)?)?,
        Format::ArkmeJson=>{
            let header=json!({"version":"1.0.3","generator":"WePulse","format":"arkme-json","exportedAt":Utc::now().timestamp()});
            write!(out,"{{\"weflow\":{header},\"senders\":[")?;
            for (n,(id,name)) in members.into_iter().enumerate() {
                let sender=json!({"senderID":n+1,"wxid":id,"displayName":name});
                write!(out,"{}{sender}",if n==0{""}else{","})?;
                sender_ids.insert(id,n+1);
            }
            write!(out,"],\"messages\":[")?;
        }
        Format::ChatlabJson|Format::ChatlabJsonl=>{
            let chatlab = json!({"version":"0.0.2","generator":"WePulse","exportedAt":Utc::now().timestamp()});
            let meta = chatlab_meta(identity, options, &mut members);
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
                let stamp = escaped(&stamp);
                document.day(&mut out, msg.time.get(..10).unwrap_or("日期未知"))?;
                let class = if msg.mine { "mine" } else { "peer" };
                write!(out,r#"<article class="{class}" id="msg-{:016x}"><header>"#,document.anchor(&msg.id))?;
                if options.include_avatars {
                    document.portrait(&mut out,identity,&msg.sender)?;
                }
                write!(out,"<strong>{}</strong><time>{stamp}</time>{kind}</header>",escaped(&msg.name))?;
                if let Some(target)=&msg.reply_to {
                    write!(out,r##"<a class="reply" href="#msg-{:016x}">查看引用原话</a>"##,document.anchor(target))?;
                }
                write!(out,"<p>{}</p>",escaped(&msg.content))?;
                if !msg.todos.is_empty() {
                    write!(out, "<small>待办 · {}</small>", escaped(&msg.todos))?;
                }
                reader::attachments(&mut out, msg.media.iter().map(|file| {
                    (file.path.as_str(), file.mime.as_str(), file.live, file.transcription.as_str())
                }))?;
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
            Format::ArkmeJson => {
                let sender = sender_ids.get(&msg.sender).ok_or_else(|| invalid("发送人信息已变化，请重试。"))?;
                let label = match msg.kind {
                    0 => "文本消息",
                    1 => "图片消息",
                    2 => "语音消息",
                    3 => "视频消息",
                    4 => "文件消息",
                    5 => "动画表情",
                    7 => "链接消息",
                    8 => "位置消息",
                    20 => "红包消息",
                    21 => "转账消息",
                    23 => "通话消息",
                    24 => "小程序消息",
                    25 => "引用消息",
                    27 => "名片消息",
                    _ => kind,
                };
                let mut row = json!({"localId":index,"createTime":msg.timestamp,"formattedTime":stamp,
                    "type":label,"localType":msg.local_type,"content":msg.content,
                    "isSend":u8::from(msg.mine),"senderID":sender,"platformMessageId":msg.id});
                add_references(&mut row, msg);
                last_timestamp = Some(msg.timestamp);
                write!(out, "{comma}{row}")?;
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
        Format::Html => document.end(&mut out, index)?,
        Format::ArkmeJson => {
            let session=json!({"wxid":identity.group,"displayName":title,
                "type":if identity.private{"私聊"}else{"群聊"},
                "messageCount":index,"lastTimestamp":last_timestamp});
            writeln!(out, "],\"session\":{session}}}")?;
        }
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
    add_references(&mut row, msg);
    row
}

fn add_references(row: &mut Value, msg: &Message) {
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
}
