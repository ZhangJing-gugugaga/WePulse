//! ChatLab 内嵌头像按账号和来源会话隔离，不读取成员资料里的网络链接或文件路径。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{Connection, OptionalExtension};

#[derive(Default)]
pub(super) struct Import {
    room: String,
    images: BTreeMap<String, (&'static str, Vec<u8>)>,
    skipped: usize,
}

fn decode(value: &str) -> Option<(&'static str, Vec<u8>)> {
    let (header, encoded) = value.strip_prefix("data:")?.split_once(";base64,")?;
    if encoded.len() > 350_000 {
        return None;
    }
    let bytes = STANDARD.decode(encoded).ok()?;
    let mime = input::mime(&bytes)?;
    (bytes.len() <= 256 * 1024 && mime.starts_with("image/") && mime == header)
        .then_some((mime, bytes))
}

impl Import {
    pub(super) fn parse(root: &Value, room: &str) -> AppResult<Self> {
        let mut result = Self {
            room: room.into(),
            ..Default::default()
        };
        let mut seen = HashSet::new();
        let mut add = |id: &str, value: &Value| -> AppResult<()> {
            let Some(value) = value.as_str().filter(|s| !s.is_empty()) else {
                return Ok(());
            };
            if id.is_empty() || id.len() > 512 || id == "unknown" {
                result.skipped += 1;
            } else if !seen.insert(id.to_owned()) {
                return Err(invalid("同一成员有多份头像，请检查档案中的成员编号。"));
            } else if let Some(image) = decode(value) {
                result.images.insert(id.into(), image);
            } else {
                result.skipped += 1;
            }
            Ok(())
        };
        if room.ends_with("@chatroom") {
            add(room, &root["meta"]["groupAvatar"])?;
        }
        for m in root["members"].as_array().into_iter().flatten() {
            let id = m["platformId"].as_str().unwrap_or("").trim();
            add(
                if id.ends_with("@chatroom") { "" } else { id },
                &m["avatar"],
            )?;
        }
        Ok(result)
    }

    pub(super) fn save(&self, db: &Connection, account: &str) -> AppResult<usize> {
        if self.images.is_empty() {
            return Ok(0);
        }
        let active: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_group WHERE account_id=?1 AND id=?2
             AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly'))",
            (account, &self.room),
            |r| r.get(0),
        )?;
        if !active {
            return Ok(0);
        }
        let mut members = HashSet::from([account.to_string(), self.room.clone()]);
        if self.room.ends_with("@chatroom") {
            let mut stmt = db.prepare(
                "SELECT username FROM library_directory WHERE account_id=?1 AND room=?2
                 UNION SELECT sender_id FROM msg WHERE account_id=?1 AND group_id=?2
                    AND sender_id IS NOT NULL AND withdraw_at IS NULL AND is_system=0",
            )?;
            for user in stmt.query_map((account, &self.room), |r| r.get::<_, String>(0))? {
                members.insert(user?);
            }
        }
        let mut insert = db.prepare(
            "INSERT INTO library_avatar(account_id,room,username,handle,mime,content)
             VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(account_id,room,username) DO UPDATE SET
               handle=excluded.handle,mime=excluded.mime,content=excluded.content
             WHERE library_avatar.content<>excluded.content",
        )?;
        let mut saved = 0;
        for (user, (mime, bytes)) in &self.images {
            if !members.contains(user) {
                continue;
            }
            insert.execute(params![
                account,
                self.room,
                user,
                Uuid::new_v4().to_string(),
                mime,
                bytes
            ])?;
            saved += 1;
        }
        Ok(saved)
    }

    pub(super) fn missing(&self, saved: usize) -> usize {
        self.images.len() - saved + self.skipped
    }
}

pub(in crate::ipc) fn handle(
    db: &Connection,
    account: &str,
    room: &str,
    user: &str,
) -> AppResult<Option<String>> {
    Ok(db
        .prepare_cached(
            "SELECT handle FROM library_avatar WHERE account_id=?1 AND room=?2 AND username=?3",
        )?
        .query_row((account, room, user), |r| r.get(0))
        .optional()?)
}

pub(in crate::ipc) fn bytes(
    db: &Connection,
    account: &str,
    id: &str,
) -> AppResult<(String, Vec<u8>)> {
    Ok(db.query_row(
        "SELECT a.mime,a.content FROM library_avatar a JOIN chat_group g ON a.account_id=g.account_id AND a.room=g.id
         WHERE a.account_id=?1 AND a.handle=?2 AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')",
        (account,id), |r|Ok((r.get(0)?,r.get(1)?)))?)
}

pub(in crate::ipc::cmd_export) fn export(
    db: &Connection,
    account: &str,
    room: &str,
) -> AppResult<BTreeMap<String, String>> {
    let mut stmt = db.prepare(
        "SELECT username,mime,content FROM library_avatar WHERE account_id=?1 AND room=?2",
    )?;
    let mut rows = stmt.query((account, room))?;
    let mut result = BTreeMap::new();
    let mut total = 0;
    while let Some(row) = rows.next()? {
        let mime: String = row.get(1)?;
        let data: Vec<u8> = row.get(2)?;
        if !mime.starts_with("image/") || input::mime(&data) != Some(mime.as_str()) {
            return Err(invalid("头像格式与内容不符，请重新导入或关闭附带头像。"));
        }
        total += data.len();
        if total > 12 * 1024 * 1024 {
            return Err(invalid("会话头像超过 12 MB，请关闭附带头像后导出。"));
        }
        result.insert(
            row.get(0)?,
            format!("data:{mime};base64,{}", STANDARD.encode(data)),
        );
    }
    Ok(result)
}
