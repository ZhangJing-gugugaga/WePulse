use super::*;
use std::io::Cursor;
use zip::ZipArchive;
type Zip = ZipArchive<Cursor<Vec<u8>>>;
const MB: usize = 1024 * 1024;

fn bounded(reader: impl Read, limit: usize) -> AppResult<Vec<u8>> {
    let mut data = vec![];
    reader.take(limit as u64 + 1).read_to_end(&mut data)?;
    if data.len() > limit {
        return Err(invalid(
            "档案过大，请按时间拆分。JSON 最多 16 MB，ZIP 最多 128 MB，单件媒体最多 32 MB。",
        ));
    }
    Ok(data)
}
fn field(item: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|&k| match &item[k] {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        })
        .unwrap_or_default()
}
// 只保留收藏条目中的可展示文字。子项不能授权读取文件、链接或其他聊天。
fn favorite_parts(row: &Value) -> AppResult<Vec<FavoritePart>> {
    let Some(list) = ["parts", "messages", "dataItems", "items"].iter()
        .find_map(|&key| row[key].as_array()) else { return Ok(vec![]); };
    if list.len() > 500 {
        return Err(invalid("单条收藏最多包含 500 条明细。"));
    }
    let mut parts = Vec::new();
    for item in list {
        if ["withdrawn", "revoked", "isRevoked", "deleted"].iter()
            .any(|&key| item[key] == true || item[key] == 1 || item[key] == "1" || item[key] == "true")
            || !field(item, &["withdrawAt", "withdraw_at"]).is_empty()
        {
            continue;
        }
        let author = field(item, &["author", "senderName", "sourceName", "from", "sender"]);
        let text = item.as_str().map(|s| s.trim().to_owned()).unwrap_or_else(||
            field(item, &["text", "content", "description", "dataDesc", "title", "summary"]));
        if author.len() > 512 { return Err(invalid_archive()); }
        if !text.is_empty() {
            parts.push(FavoritePart { author, text });
        }
    }
    Ok(parts)
}

fn interactions(row: &Value, key: &str) -> (Vec<String>, Vec<arkme::Comment>) {
    let mut labels = Vec::new();
    let mut details = Vec::new();
    let mut structured = false;
    for v in row[key].as_array().into_iter().flatten() {
        let comment = arkme::Comment {
            id: field(v, &["id", "commentId"]),
            nickname: field(
                v,
                &[
                    "nickname",
                    "nickName",
                    "displayName",
                    "name",
                    "username",
                    "userName",
                    "author",
                ],
            ),
            content: v
                .as_str()
                .map(|s| s.trim().to_owned())
                .unwrap_or_else(|| field(v, &["content", "text", "comment"])),
            ref_comment_id: field(v, &["refCommentId"]),
            ref_nickname: field(v, &["refNickname", "replyTo", "replyNickname"]),
        };
        let text = comment.display();
        if !text.is_empty() {
            labels.push(text);
            if key != "likes" {
                structured |= v.is_object();
                details.push(comment);
            }
        }
    }
    if !structured {
        details.clear();
    }
    (labels, details)
}
pub(in crate::ipc) fn mime(data: &[u8]) -> Option<&'static str> {
    Some(if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if data.starts_with(&[255, 216, 255]) {
        "image/jpeg"
    } else if data.starts_with(b"GIF89a") || data.starts_with(b"GIF87a") {
        "image/gif"
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE") {
        "audio/wav"
    } else if data.get(4..8) == Some(b"ftyp") {
        if data.get(8..11) == Some(b"M4A") {
            "audio/mp4"
        } else {
            "video/mp4"
        }
    } else if data.starts_with(b"ID3") || data.starts_with(&[255, 251]) {
        "audio/mpeg"
    } else if data.starts_with(b"OggS") {
        "audio/ogg"
    } else {
        return None;
    })
}

fn document_mime(name: &str, data: &[u8]) -> Option<&'static str> {
    let (_, ext) = name.rsplit_once('.')?;
    if ext.eq_ignore_ascii_case("pdf") && data.starts_with(b"%PDF-") {
        Some("application/pdf")
    } else if ext.eq_ignore_ascii_case("txt") && !data.contains(&0) && std::str::from_utf8(data).is_ok() {
        Some("text/plain")
    } else {
        office::identify(ext, data)
    }
}

pub(super) struct Batch {
    entries: Vec<(Entry, Vec<Vec<u8>>)>,
    avatars: avatar::Import,
}

// 沿用手记导入的 ChatLab 行类型，保留成员头像与附件字段交给同一套校验。
fn chatlab_lines(raw: &[u8]) -> AppResult<Value> {
    let mut lines = raw
        .split(|b| *b == b'\n')
        .filter(|s| !s.trim_ascii().is_empty())
        .map(|s| serde_json::from_slice::<Value>(s).map_err(|_| invalid_archive()));
    let mut root = lines.next().ok_or_else(invalid_archive)??;
    if root["_type"] != "header"
        || !root["chatlab"].is_object()
        || !root["meta"].is_object()
        || ["members", "messages", "items", "data", "media"]
            .iter()
            .any(|k| root.get(k).is_some())
    {
        return Err(invalid_archive());
    }
    let mut messages = Vec::new();
    let mut members = Vec::new();
    for item in lines {
        let row = item?;
        match row["_type"].as_str() {
            Some("member") if members.len() < 20_000 => members.push(row),
            Some("message") if messages.len() < 20_000 => messages.push(row),
            _ => {
                return Err(invalid(
                    "请使用单会话 ChatLab JSONL，每份最多两万条消息和两万名成员。",
                ))
            }
        }
    }
    root["members"] = Value::Array(members);
    root["messages"] = Value::Array(messages);
    Ok(root)
}

pub(super) fn read(path: &Path, section: Section, account: &str) -> AppResult<Batch> {
    files::check_folder(path.parent().ok_or_else(invalid_archive)?)?;
    let info = std::fs::symlink_metadata(path)?;
    if !info.is_file() || info.is_symlink() {
        return Err(invalid_archive());
    }
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&info) & 0x400 != 0 {
        return Err(invalid_archive());
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let file = File::open(path)?;
    let mut zip = None;
    let mut lines = section == Section::Media && ext == "jsonl";
    let raw = match ext.as_str() {
        "json" => bounded(file, 16 * MB)?,
        "jsonl" if lines => bounded(file, 16 * MB)?,
        "zip" => {
            let mut z = ZipArchive::new(Cursor::new(bounded(file, 128 * MB)?))
                .map_err(|_| invalid_archive())?;
            if z.len() > 25_000 {
                return Err(invalid_archive());
            }
            let names: Vec<String> = z
                .file_names()
                .filter(|s| !s.contains(['/', '\\']) && (s.to_lowercase().ends_with(".json")
                    || (section == Section::Media && s.to_lowercase().ends_with(".jsonl"))))
                .map(str::to_owned)
                .collect();
            if names.len() != 1 {
                return Err(invalid("ZIP 根目录需要且只能有一份资料文件。"));
            }
            lines = names[0].to_lowercase().ends_with(".jsonl");
            let json = bounded(
                z.by_name(&names[0]).map_err(|_| invalid_archive())?,
                16 * MB,
            )?;
            zip = Some(z);
            json
        }
        _ => return Err(invalid_archive()),
    };
    let raw = raw.strip_prefix(&[239, 187, 191]).unwrap_or(&raw);
    let root = if lines {chatlab_lines(raw)?} else {
        serde_json::from_slice(raw).map_err(|_| invalid_archive())?
    };
    parse(root, section, account, zip)
}

fn parse(root: Value, section: Section, account: &str, mut zip: Option<Zip>) -> AppResult<Batch> {
    let owner = field(&root, &["accountId", "account_id", "ownerId"]);
    let other = field(&root["meta"], &["ownerId", "accountId"]);
    if [&owner, &other]
        .into_iter()
        .any(|s| !s.is_empty() && s != account)
    {
        return Err(invalid("档案账号与当前账号不一致，请先切换账号。"));
    }
    if root.get("section").is_some_and(|v| v != section.key()) {
        return Err(invalid_archive());
    }
    let arkme = root["format"] == "arkmejson";
    if arkme {
        if section != Section::Moments || root["schemaVersion"] != "1.0.0" {
            return Err(invalid_archive());
        }
        let owner = &root["recordOwner"];
        for key in ["wxid", "username"] {
            let id = field(owner, &[key]);
            if !id.is_empty() && id != account {
                return Err(invalid("档案账号与当前账号不一致，请先切换账号。"));
            }
        }
    }
    let chatlab = root["chatlab"].is_object() && root["messages"].is_array();
    if chatlab && section != Section::Media {
        return Err(invalid("ChatLab 附件请从「图片与视频」打开。"));
    }
    let meta = &root["meta"];
    if chatlab && !field(meta, &["groupId"]).is_empty() && !field(meta, &["peerId"]).is_empty() {
        return Err(invalid("档案同时标记了群聊和私聊，请按单个会话重新导出。"));
    }
    let mut chat_id = field(meta, &["groupId", "peerId"]);
    if chatlab && chat_id.is_empty() && meta["type"] == "private" {
        // 私聊不一定有 groupId，只认成员表中唯一的对方编号，不按昵称推断。
        let peers: HashSet<_> = root["members"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|m| field(m, &["platformId"]))
            .filter(|id| !id.is_empty() && id != account)
            .collect();
        if peers.len() == 1 {
            chat_id = peers.into_iter().next().unwrap_or_default();
        }
    }
    let can_link = chatlab
        && (owner == account || other == account)
        && matches!(field(meta, &["platform"]).to_ascii_lowercase().as_str(), "wechat" | "weixin")
        && !chat_id.is_empty();
    let rows = if arkme {
        root["posts"].as_array()
    } else {
        root.as_array()
            .or_else(|| root[section.key()].as_array())
            .or_else(|| root["items"].as_array())
            .or_else(|| root["data"]["items"].as_array())
            .or_else(|| root["data"].as_array())
            .or_else(|| {
                if chatlab {
                    root["messages"].as_array()
                } else {
                    None
                }
            })
    }
    .ok_or_else(invalid_archive)?;
    if (!can_link && rows.is_empty()) || rows.len() > 20_000 {
        return Err(invalid("请按时段选择包含 1 至 20000 条记录的文件。"));
    }
    let mut entries = vec![];
    let mut ids = HashSet::new();
    let mut budget = 128 * MB;
    for row in rows {
        let mut paths = vec![];
        let mut motion = HashSet::new();
        let mut transcripts = BTreeMap::new();
        let list = row["media"]
            .as_array()
            .or_else(|| row["mediaList"].as_array())
            .or_else(|| row["images"].as_array());
        for m in list.into_iter().flatten() {
            paths.push(
                m.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| field(m, &["path", "localPath", "file", "src", "url"])),
            );
            let voice = field(m, &["transcription", "voiceText", "transcript"]);
            if !voice.is_empty() {
                transcripts.insert(paths.len() - 1, voice);
            }
            let live = if arkme {
                field(&m["livePhoto"], &["localPath"])
            } else {
                field(m, &["liveVideoPath", "livePhotoVideo"])
            };
            let video = field(m, &["videoPath"]);
            if !live.is_empty() {
                motion.insert(paths.len());
                paths.push(live);
            } else if !video.is_empty() {
                paths.push(video);
            } else if m["live"] == true {
                motion.insert(paths.len());
            }
        }
        let path = field(row, &["mediaPath", "filePath", "localPath"]);
        if !path.is_empty() && !paths.contains(&path) {
            paths.push(path);
        }
        if chatlab && paths.is_empty() {
            continue;
        }
        if paths.len() > 32 {
            return Err(invalid("单条记录最多包含 32 个媒体文件。"));
        }
        let mut text = field(
            row,
            &[
                "text",
                "content",
                "description",
                "title",
                "note",
                "contentDesc",
            ],
        );
        let mut parts = vec![];
        let mut source_chat = String::new();
        if section == Section::Favorites {
            parts = favorite_parts(row)?;
            source_chat = field(row, &["sourceChat", "source_chat", "chatName"]);
            if source_chat.len() > 512 { return Err(invalid_archive()); }
            if text.is_empty() { text = field(row, &["summary"]); }
            let link = field(row, &["url", "link"]);
            if (link.starts_with("https://") || link.starts_with("http://"))
                && !text.contains(&link)
            {
                text.push('\n');
                text += &link;
            }
        }
        let transcript = field(row, &["transcription", "voiceText", "transcript"]);
        let date = field(
            row,
            &[
                "timestamp",
                "createTime",
                "create_time",
                "createdAt",
                "time",
                "date",
                "sentAt",
            ],
        );
        let mut timestamp = date
            .parse::<i64>()
            .ok()
            .or_else(|| {
                DateTime::parse_from_rfc3339(&date)
                    .ok()
                    .map(|d| d.timestamp())
            })
            .or_else(|| {
                chrono::NaiveDateTime::parse_from_str(&date, "%Y-%m-%d %H:%M:%S")
                    .or_else(|_| chrono::NaiveDateTime::parse_from_str(&date, "%Y-%m-%d %H:%M"))
                    .ok()?
                    .and_local_timezone(Local)
                    .earliest()
                    .map(|d| d.timestamp())
            })
            .ok_or_else(invalid_archive)?;
        if timestamp > 10_000_000_000 {
            timestamp /= 1000;
        }
        let day = local_day(timestamp)?;
        let mut username = field(
            row,
            &[
                "username",
                "userName",
                "user_name",
                "sender",
                "senderId",
                "authorId",
            ],
        );
        let mut author = field(
            row,
            &[
                "author",
                "nickname",
                "nickName",
                "displayName",
                "senderName",
                "accountName",
                "sourceName",
                "name",
            ],
        );
        let origin = can_link
            .then(|| {
                links::Origin::new(
                    field(row, &["platformMessageId"]),
                    field(row, &["sender", "senderId"]),
                )
            })
            .flatten();
        if chatlab {
            let chat = field(meta, &["name", "groupId", "peerId"]);
            if !chat.is_empty() {
                text = format!("{author}  {text}");
                author = chat;
            }
            username = if chat_id.is_empty() {
                author.clone()
            } else {
                chat_id.clone()
            };
        }
        if section == Section::Favorites && author.is_empty() {
            author = field(row, &["from"]);
        }
        if author.is_empty() {
            author = username.clone();
        }
        if author.is_empty() && section == Section::Favorites {
            author = "我的收藏".into();
        }
        let username_from_name = section == Section::Moments
            && (username.is_empty() || (username == author && row["usernameFromName"] == true));
        if username.is_empty() {
            username = author.clone();
        }
        if username.is_empty()
            || author.len() > 512
            || username.len() > 512
            || (text.is_empty() && paths.is_empty() && transcript.is_empty() && parts.is_empty())
        {
            return Err(invalid_archive());
        }
        let mut id = field(
            row,
            &["id", "snsId", "sns_id", "favId", "platformMessageId"],
        );
        if id.is_empty() {
            // 保留旧版用整条转写生成的记录编号，避免升级后重复导入。
            let identity = if transcript.is_empty() {
                text.clone()
            } else {
                format!("{text}\n[语音转写] {transcript}")
            };
            let identity = if parts.is_empty() && source_chat.is_empty() {
                identity
            } else {
                serde_json::to_string(&(&identity, &source_chat, &parts))?
            };
            id = digest(
                serde_json::to_string(&(&username, timestamp, &identity, &paths))?.as_bytes(),
            );
        } else if chatlab {
            id = digest(serde_json::to_string(&(&username, &id))?.as_bytes());
        }
        if id.len() > 512 {
            return Err(invalid_archive());
        }
        if !ids.insert(id.clone()) {
            continue;
        }
        let kind = field(row, &["kind", "typeName", "type"]);
        let mut media: Vec<Media> = vec![];
        let mut last_image = None;
        let mut content = vec![];
        for (index, p) in paths.iter().enumerate() {
            // 只读压缩包中的条目，不解压到磁盘，不回退到文件系统。
            let name = p.strip_prefix("./").unwrap_or(p);
            if name.starts_with('/')
                || name.contains([':', '\\'])
                || name.split('/').any(|v| matches!(v, "" | ".." | "."))
            {
                continue;
            }
            let Some(file) = zip.as_mut().and_then(|z| z.by_name(name).ok()) else {
                continue;
            };
            if !file.is_file() || file.enclosed_name().is_none() {
                continue;
            }
            let data = bounded(file, budget.min(32 * MB))?;
            budget -= data.len();
            // 文件仅保留在本机资料中，不运行，也不沿用原始路径或扩展名生成输出文件。
            let mime = if section == Section::Media && matches!(kind.as_str(), "4" | "file" | "文件") {
                document_mime(name, &data)
            } else {
                mime(&data)
            };
            let Some(mime) = mime else { continue };
            // 导入时有一侧缺失，不能让相邻的其他照片或视频补位。
            if motion.contains(&index) && last_image == Some(index) && mime.starts_with("video/") {
                if let Some(photo) = media.last_mut() {
                    photo.live = true;
                }
            }
            last_image = mime.starts_with("image/").then_some(index + 1);
            media.push(Media {
                live: false,
                transcript: if mime.starts_with("audio/") {
                    transcripts.remove(&index).unwrap_or_default()
                } else {
                    String::new()
                },
                handle: Uuid::new_v4().to_string(),
                mime: mime.to_owned(),
                size: data.len(),
            });
            content.push(data);
        }
        if !transcript.is_empty() {
            let mut audio = media.iter_mut().filter(|m| m.mime.starts_with("audio/"));
            if let (Some(file), None) = (audio.next(), audio.next()) {
                if file.transcript.is_empty() {
                    file.transcript = transcript;
                }
            } else {
                text += &format!("\n[语音转写] {transcript}");
            }
        }
        let (comments, mut comment_details) = interactions(row, "comments");
        if section != Section::Moments {
            comment_details.clear();
        } else if comment_details.is_empty() && row["commentDetails"].is_array() {
            // WePulse JSON 同时带有显示文本，必须逐条对应才接受结构化评论。
            let (labels, details) = interactions(row, "commentDetails");
            if labels == comments {
                comment_details = details;
            }
        }
        let entry = Entry {
            id,
            username,
            username_from_name,
            author,
            timestamp,
            day,
            kind,
            text,
            source_chat,
            parts,
            likes: interactions(row, "likes").0,
            comments,
            comment_details,
            origin,
            missing: (paths.len() - media.len())
                .saturating_add(row["missing"].as_u64().unwrap_or(0).min(32) as usize),
            media,
        };
        if serde_json::to_vec(&entry)?.len() > 128 * 1024 {
            return Err(invalid("单条资料超过 128 KB。"));
        }
        entries.push((entry, content));
    }
    let avatars = if can_link {
        avatar::Import::parse(&root, &chat_id)?
    } else {
        avatar::Import::default()
    };
    if entries.is_empty() && avatars.missing(0) == 0 {
        return Err(invalid("没有可读取的资料。媒体档案需要明确的附件字段。"));
    }
    Ok(Batch { entries, avatars })
}
pub(super) fn save_batch(
    state: &AppState,
    account: &str,
    section: Section,
    mut batch: Batch,
) -> AppResult<Value> {
    authorize(state, account)?;
    let mut missing = 0;
    let mut added = 0;
    let avatars = state.db.transaction(|tx|{
        let mut insert=tx.prepare("INSERT INTO library_archive(account_id,section,entry_id,stamp,author,username,search,record)
          VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(account_id,section,entry_id) DO UPDATE SET
          stamp=excluded.stamp,author=excluded.author,username=excluded.username,search=excluded.search,record=excluded.record")?;
        for (e,content) in &mut batch.entries{
            if state.account()!=account||state.locked.load(Ordering::Acquire){return Err(invalid("账号或锁定状态已变化，导入已取消。"));}
            let key=params![account,section.key(),e.id];
            let existing:Option<String>=tx.query_row("SELECT MAX(username) FROM library_archive WHERE account_id=?1 AND section=?2 AND entry_id=?3",key,|r|r.get(0))?;
            if existing.as_ref().is_some_and(|name|*name!=e.username){return Err(invalid("档案中的记录编号和已有作者冲突。"));}
            if existing.is_some() && section == Section::Favorites {
                let (count,source):(usize,String)=tx.query_row("SELECT COALESCE(json_array_length(record,'$.parts'),0),
                    COALESCE(json_extract(record,'$.sourceChat'),'') FROM library_archive
                    WHERE account_id=?1 AND section=?2 AND entry_id=?3",key,|r|Ok((r.get(0)?,r.get(1)?)))?;
                if count>e.parts.len() || (!source.is_empty() && source!=e.source_chat) {
                    return Err(invalid("同编号收藏的来源不同或明细减少，已保留原有资料。请核对后再导入。"));
                }
            }
            added+=usize::from(existing.is_none());
            let old:usize=tx.query_row("SELECT COUNT(*) FROM library_media WHERE account_id=?1 AND section=?2 AND entry_id=?3",key,|r|r.get(0))?;
            if old>e.media.len(){return Err(invalid("此次档案缺少此前保存的附件，已保留原有资料。请选择含完整附件的 ZIP。"));}
            if old>0 {voice::retain(tx,account,section,e,content)?;}
            tx.execute("DELETE FROM library_media WHERE account_id=?1 AND section=?2 AND entry_id=?3",params![account,section.key(),e.id])?;
            let search=e.search_text();
            insert.execute(params![account,section.key(),e.id,e.timestamp,e.author,e.username,search,serde_json::to_string(e)?])?;
            missing+=e.missing;
            for (m,bytes) in e.media.iter().zip(content.iter()){
                tx.execute("INSERT INTO library_media(account_id,section,entry_id,handle,content) VALUES(?1,?2,?3,?4,?5)",params![account,section.key(),e.id,m.handle,bytes])?;
                if m.mime.starts_with("image/") {
                    crate::store::schema::index_image(tx, &m.handle, bytes)?;
                }
            }
        }
        let saved = batch.avatars.save(tx, account)?;
        if saved == 0 && batch.entries.is_empty() {
            return Err(invalid("未找到可用头像。请确认已勾选对应会话，头像是档案内嵌的图片。"));
        }
        if state.account()!=account || state.locked.load(Ordering::Acquire) {
            return Err(invalid("账号或锁定状态已变化，导入已取消。"));
        }
        Ok(saved)
    })?;
    Ok(json!({"count":batch.entries.len(),"added":added,"missing":missing,
        "avatars":avatars,"skippedAvatars":batch.avatars.missing(avatars)}))
}
