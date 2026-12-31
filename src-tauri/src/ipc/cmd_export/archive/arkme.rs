//! 朋友圈交换文件只使用档案中已有的资料，不从当前登录账号补填原档案所属人。
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Comment {
    pub id: String,
    pub nickname: String,
    pub content: String,
    pub ref_comment_id: String,
    pub ref_nickname: String,
}

impl Comment {
    pub fn display(&self) -> String {
        let mut text = self.nickname.clone();
        if !self.ref_nickname.is_empty() {
            text.push_str(&format!(" 回复 {}", self.ref_nickname));
        }
        if !text.is_empty() && !self.content.is_empty() {
            text.push('：');
        }
        text.push_str(&self.content);
        text
    }
}

pub(super) fn render(mut out: impl Write, items: &[Entry], packed: bool) -> AppResult<()> {
    let time = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let media = json!({"images":packed,"videos":packed,"livePhotos":packed});
    write!(
        out,
        r#"{{"format":"arkmejson","schemaVersion":"1.0.0","exportTime":"{time}","recordOwner":{{"username":"","wxid":"","displayName":""}},"mediaSelection":{media},"totalPosts":{},"posts":["#,
        items.len()
    )?;
    for (i, entry) in items.iter().enumerate() {
        let at = DateTime::from_timestamp(entry.timestamp, 0)
            .ok_or_else(invalid_archive)?
            .with_timezone(&Local);
        let mut files = Vec::new();
        let mut missing = entry.missing;
        if packed {
            let mut parts = entry.media.iter().enumerate().peekable();
            while let Some((j, file)) = parts.next() {
                let mut part = json!({"localPath":output::filename(i,j,file)});
                if file.live && parts.peek().is_some_and(|(_, m)| m.mime == "video/mp4") {
                    if let Some((k, clip)) = parts.next() {
                        part["livePhoto"] = json!({"localPath":output::filename(i,k,clip)});
                    }
                }
                if !file.transcript.is_empty() {
                    part["transcription"] = json!(file.transcript);
                }
                files.push(part);
            }
        } else {
            missing += entry.media.len();
        }
        // 旧档案只保存了显示文字，正文中的冒号不能证明前半段是昵称。
        let comments: Vec<_> = entry
            .comments
            .iter()
            .enumerate()
            .map(|(j, text)| match entry.comment_details.get(j) {
                Some(c) => json!(c),
                None => json!({"id":"","nickname":"","content":text,"refCommentId":""}),
            })
            .collect();
        let details: Vec<_> = comments
            .iter()
            .map(|comment| {
                let mut detail = comment.clone();
                detail["displayName"] = comment["nickname"].clone();
                detail["source"] = json!("legacy");
                detail
            })
            .collect();
        let likes: Vec<_> = entry
            .likes
            .iter()
            .map(|name| json!({"nickname":name,"displayName":name,"source":"legacy"}))
            .collect();
        let username = if entry.username_from_name {
            ""
        } else {
            &entry.username
        };
        let wxid = if username == entry.author {
            ""
        } else {
            username
        };
        let mut post = json!({
            "id":entry.id, "username":username, "nickname":entry.author,
            "author":{"username":username,"wxid":wxid,"displayName":entry.author},
            "createTime":entry.timestamp,"createTimeStr":at.format("%Y-%m-%d %H:%M:%S").to_string(),
            "contentDesc":if packed {entry.text.clone()} else {entry.text_with_voice()},
            "media":files,"missing":missing,"likes":entry.likes,"likesDetail":likes,
            "comments":comments,"commentsDetail":details,
        });
        if let Ok(kind) = entry.kind.parse::<i32>() {
            post["type"] = json!(kind);
        } else if !entry.kind.is_empty() {
            post["typeName"] = json!(entry.kind);
        }
        if i > 0 {
            write!(out, ",")?;
        }
        serde_json::to_writer(&mut out, &post)?;
    }
    writeln!(out, "]}}")?;
    Ok(())
}
