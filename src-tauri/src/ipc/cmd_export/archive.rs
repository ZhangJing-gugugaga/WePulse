//! 用户选取的朋友圈、收藏和 ChatLab 媒体档案。所有附件都从同一个 ZIP 读，
//! 不把内容里的路径、URL 或会话名称当成本机授权。
use super::*;
use crate::error::AppError;
use chrono::{DateTime, Datelike};
use rusqlite::params;
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{Read, Write},
    path::Path,
};
use tauri::{State, WebviewWindow};

pub(in crate::ipc) mod avatar;
mod arkme;
mod input;
pub(in crate::ipc) use input::mime as media_type;
pub(in crate::ipc) mod links;
mod office;
mod output;
#[cfg(test)]
mod tests;
pub(crate) mod voice;
pub(crate) mod relay;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Section {
    Moments,
    Favorites,
    Media,
}
impl Section {
    fn key(self) -> &'static str {
        match self {
            Self::Moments => "moments",
            Self::Favorites => "favorites",
            Self::Media => "media",
        }
    }
    fn title(self) -> &'static str {
        match self {
            Self::Moments => "朋友圈",
            Self::Favorites => "微信收藏",
            Self::Media => "聊天媒体",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct Media {
    handle: String,
    mime: String,
    size: usize,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    live: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    transcript: String,
}
impl Media {
    fn is_document(&self) -> bool {
        matches!(self.mime.as_str(), "application/pdf" | "text/plain")
            || office::extension(&self.mime).is_some()
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct FavoritePart {
    author: String,
    text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    username: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    username_from_name: bool,
    author: String,
    timestamp: i64,
    day: String,
    kind: String,
    text: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    source_chat: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    parts: Vec<FavoritePart>,
    likes: Vec<String>,
    comments: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    comment_details: Vec<arkme::Comment>,
    media: Vec<Media>,
    missing: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<links::Origin>,
}
impl Entry {
    fn text_with_voice(&self) -> String {
        let mut value = self.text.clone();
        for m in &self.media {
            if !m.transcript.is_empty() {
                value.push_str("\n[语音转写] ");
                value.push_str(&m.transcript);
            }
        }
        value
    }
    fn display_text(&self) -> String {
        let mut value = self.text_with_voice();
        if !self.source_chat.is_empty() {
            value.push_str("\n来源会话：");
            value.push_str(&self.source_chat);
        }
        for item in &self.parts {
            value.push('\n');
            if !item.author.is_empty() {
                value.push_str(&item.author);
                value.push('：');
            }
            value.push_str(&item.text);
        }
        value
    }
    fn search_text(&self) -> String {
        format!(
            "{}\n{}\n{}\n{}\n{}\n{}",
            self.author,
            self.username,
            self.kind,
            self.display_text(),
            self.likes.join("\n"),
            self.comments.join("\n")
        )
        .to_lowercase()
    }
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Query {
    entry_id: Option<String>,
    media_handle: Option<String>,
    message_id: Option<i64>,
    voice_handle: Option<String>,
    transcript: Option<String>,
    keyword: Option<String>,
    username: Option<String>,
    from: Option<String>,
    to: Option<String>,
    offset: Option<usize>,
    format: Option<String>,
    #[serde(default)]
    include_media: bool,
}
#[derive(Serialize, PartialEq)]
struct Feed {
    avatars: usize,
    total: usize,
    count: usize,
    days: BTreeMap<String, usize>,
    authors: BTreeMap<String, String>,
    items: Vec<Entry>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    links: BTreeMap<String, i64>,
}
pub(in crate::ipc) fn document(items: Value, format: &str) -> AppResult<Vec<u8>> {
    let items: Vec<Entry> = serde_json::from_value(items)?;
    let mut bytes = Vec::new();
    output::render(
        &mut bytes,
        Section::Moments,
        &items,
        if format == "markdown" { "md" } else { format },
        false,
    )?;
    Ok(bytes)
}

fn invalid_archive() -> AppError {
    invalid("无法识别资料，请检查所选分类、时间、作者和文件格式。")
}
fn read_feed(
    state: &AppState,
    account: &str,
    section: Section,
    q: &Query,
    full: bool,
) -> AppResult<Feed> {
    authorize(state, account)?;
    let keyword = q.keyword.as_deref().unwrap_or("").trim().to_lowercase();
    let from = q.from.as_deref().unwrap_or("");
    let to = q.to.as_deref().unwrap_or("");
    if (!to.is_empty() && from > to)
        || keyword.len() > 768
        || [from, to]
            .iter()
            .any(|s| !s.is_empty() && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_err())
    {
        return Err(invalid("请检查关键词和日期范围"));
    }
    let result = state.db.with(|conn| {
        let mut feed = Feed {
            avatars: if section == Section::Media && !full {
                conn.query_row("SELECT COUNT(*) FROM library_avatar WHERE account_id=?1", [account], |r|r.get(0))?
            } else {0},
            total: 0,
            count: 0,
            days: BTreeMap::new(),
            authors: BTreeMap::new(),
            items: vec![],
            links: BTreeMap::new(),
        };
        let mut stmt = conn.prepare(
            "SELECT username,author,stamp,instr(search,?3)>0 AND (?4 IS NULL OR entry_id=?4),record FROM library_archive
          WHERE account_id=?1 AND section=?2 ORDER BY stamp DESC,entry_id",
        )?;
        let mut rows = stmt.query(params![account, section.key(), keyword,q.entry_id])?;
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            feed.total += 1;
            let user: String = row.get(0)?;
            feed.authors.entry(user.clone()).or_insert(row.get(1)?);
            if !row.get::<_, bool>(3)?
                || q.username
                    .as_ref()
                    .is_some_and(|u| !u.is_empty() && u != &user)
            {
                continue;
            }
            let day = local_day(row.get(2)?)?;
            *feed.days.entry(day.clone()).or_default() += 1;
            if day.as_str() < from || (!to.is_empty() && day.as_str() > to) {
                continue;
            }
            feed.count += 1;
            if !full && (feed.count <= q.offset.unwrap_or(0) || feed.items.len() >= 30) {
                continue;
            }
            let raw: String = row.get(4)?;
            bytes += raw.len();
            if bytes > 64 * 1024 * 1024 {
                return Err(invalid("结果过多，请缩小日期范围"));
            }
            let mut item: Entry = serde_json::from_str(&raw)?;
            if !full && section == Section::Media {
                if let Some(id) = links::message(conn, account, &item)? {
                    feed.links.insert(item.id.clone(), id);
                }
            }
            item.origin = None;
            item.day = day;
            feed.items.push(item);
        }
        Ok(feed)
    })?;
    authorize(state, account)?;
    Ok(result)
}
fn local_day(timestamp: i64) -> AppResult<String> {
    let t = DateTime::from_timestamp(timestamp, 0)
        .ok_or_else(invalid_archive)?
        .with_timezone(&Local);
    if !(1990..=2100).contains(&t.year()) {
        return Err(invalid_archive());
    }
    Ok(t.format("%Y-%m-%d").to_string())
}

fn media_bytes(state: &AppState, account: &str, handle: &str) -> AppResult<Vec<u8>> {
    read_media(state, account, handle, None)
}

fn read_media(
    state: &AppState,
    account: &str,
    handle: &str,
    message_id: Option<i64>,
) -> AppResult<Vec<u8>> {
    authorize(state, account)?;
    let bytes = state.db.with(|db| {
        if message_id.is_some() {
            links::resolve_entry(db, account, Section::Media, handle, message_id)?;
        } else if let Some(id) = handle.strip_prefix("avatar-") {
            return Ok(avatar::bytes(db, account, id)?.1);
        }
        Ok(db.query_row(
            "SELECT content FROM library_media WHERE account_id=?1 AND handle=?2",
            (account, handle),
            |row| row.get(0),
        )?)
    })?;
    authorize(state, account)?;
    Ok(bytes)
}

#[tauri::command(async)]
pub fn library_media(
    window: WebviewWindow,
    state: State<'_, AppState>,
    handle: String,
    message_id: Option<i64>,
) -> AppResult<tauri::ipc::Response> {
    if window.label() != "library" {
        return Err(invalid("请在主窗口中查看附件"));
    }
    Ok(tauri::ipc::Response::new(read_media(
        &state,
        &state.account(),
        &handle,
        message_id,
    )?))
}

#[tauri::command(async)]
pub fn library_archive(
    window: WebviewWindow,
    state: State<'_, AppState>,
    action: String,
    section: Section,
    query: Option<Query>,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请在主窗口中打开资料"));
    }
    let account = state.account();
    authorize(&state, &account)?;
    let q = query.unwrap_or_default();
    match action.as_str() {
        "transcript" => {
            let coord = window.state::<Coordinator>();
            let _slot = coord.0.lock().map_err(|_| invalid("请稍后再试"))?;
            voice::save(
                &state,
                &account,
                section,
                q.voice_handle.as_deref().ok_or_else(invalid_archive)?,
                q.transcript.as_deref().ok_or_else(invalid_archive)?,
                q.message_id,
            )?;
            Ok(json!({"count":1}))
        }
        "list" => Ok(json!(read_feed(&state, &account, section, &q, false)?)),
        "import" => {
            let (filter, extensions): (&str, &[&str]) = if section == Section::Media {
                ("JSON、JSONL 或 ZIP", &["json", "jsonl", "zip"])
            } else {
                ("JSON 或 ZIP", &["json", "zip"])
            };
            let Some(file) = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title(format!("添加{}档案到本机", section.title()))
                .add_filter(filter, extensions)
                .blocking_pick_file()
            else {
                return Ok(Value::Null);
            };
            let file = file.into_path().map_err(|_| invalid_archive())?;
            let batch = input::read(&file, section, &account)?;
            let coord = window.state::<Coordinator>();
            let _slot = coord.0.lock().map_err(|_| invalid("请稍后再试"))?;
            input::save_batch(&state, &account, section, batch)
        }
        "clear" => {
            if section == Section::Media { crate::ipc::cmd_avatars::clear(&state); }
            let coord = window.state::<Coordinator>();
            let _slot = coord.0.lock().map_err(|_| invalid("请稍后再试"))?;
            authorize(&state, &account)?;
            let count = state.db.transaction(|tx| {
                if section == Section::Media {
                    tx.execute("DELETE FROM library_avatar WHERE account_id=?1", [&account])?;
                }
                Ok(tx.execute(
                    "DELETE FROM library_archive WHERE account_id=?1 AND section=?2",
                    (&account, section.key()),
                )?)
            })?;
            Ok(json!({"count":count}))
        }
        "export" | "saveAttachment" => {
            let Some(folder) = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title(if action == "saveAttachment" { "选择附件保存目录" } else { "选择导出目录" })
                .blocking_pick_folder()
            else {
                return Ok(Value::Null);
            };
            let folder = folder.into_path().map_err(|_| invalid_archive())?;
            if action == "saveAttachment" {
                let coord = window.state::<Coordinator>();
                let _slot = coord.0.lock().map_err(|_| invalid("请稍后再试"))?;
                return output::save_attachment(&state, &account, section, &q, &folder);
            }
            output::publish(
                &state,
                &account,
                section,
                &q,
                &folder,
                &window.state::<Coordinator>(),
            )
        }
        _ => Err(invalid("未知的档案操作")),
    }
}
