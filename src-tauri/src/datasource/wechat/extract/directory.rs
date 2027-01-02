//! 读取已授权的联系人快照。群名单来自 chat_room 的结构化成员记录，不能用发言人推算。
use super::{columns_of, has_table, AppError, AppResult, Connection, ErrCode};
use prost::Message;
use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
};

#[derive(Default, Clone)]
pub(crate) struct Entry {
    pub name: String,
    pub kind: &'static str,
    pub nickname: String,
    pub remark: String,
    pub alias: String,
    pub room_name: String,
    pub notice_flag: Option<bool>,
}

// 兼容 imldy/chatlog a7162bc 的 RoomData 字段编号。忽略邀请人等非展示资料。
#[derive(Message)]
struct Room {
    #[prost(message, repeated, tag = "1")]
    users: Vec<Member>,
    // 部分 RoomData 版本单列管理员 ID。只匹配当前群的真实成员。
    #[prost(bytes = "vec", repeated, tag = "9")]
    admins: Vec<Vec<u8>>,
}
#[derive(Message)]
struct Member {
    #[prost(string, tag = "1")]
    username: String,
    #[prost(string, tag = "2")]
    name: String,
    #[prost(uint32, tag = "3")]
    flags: u32,
}

pub(crate) type Directory = BTreeMap<(String, String), Entry>;

#[derive(Default)]
pub(crate) struct Snapshot {
    pub entries: Directory,
    pub pins: BTreeMap<String, Vec<String>>,
}

// chat_room_info_detail 的 1.1.3 是原消息的服务端编号。忽略置顶人和快照内的文本。
#[derive(Message)]
struct RoomDetail {
    #[prost(message, repeated, tag = "1")]
    lists: Vec<PinList>,
}

#[derive(Message)]
struct PinList {
    #[prost(message, repeated, tag = "1")]
    items: Vec<Pin>,
}

#[derive(Message)]
struct Pin {
    #[prost(uint64, repeated, packed = "false", tag = "3")]
    ids: Vec<u64>,
}

fn pin_ids(bytes: &[u8]) -> Option<Vec<String>> {
    let detail = RoomDetail::decode(bytes).ok()?;
    let [list] = detail.lists.as_slice() else { return None };
    let mut ids = Vec::new();
    let mut unique = HashSet::new();
    for item in &list.items {
        let [id] = item.ids.as_slice() else { return None };
        if *id == 0 || !unique.insert(*id) {
            return None;
        }
        ids.push(id.to_string());
    }
    Some(ids)
}

fn read_pins(db: &Connection, selected: &HashSet<String>, snapshot: &mut Snapshot) -> AppResult<()> {
    if selected.is_empty() || !has_table(db, "chat_room_info_detail")? {
        return Ok(());
    }
    let columns = columns_of(db, "chat_room_info_detail")?;
    if !["username_", "ext_buffer_"].iter().all(|key| columns.iter().any(|c| c == *key)) {
        return Ok(());
    }
    let mut stmt = db.prepare(
        "SELECT username_, ext_buffer_ FROM chat_room_info_detail
         WHERE typeof(username_)='text' AND typeof(ext_buffer_)='blob'
         AND length(ext_buffer_) BETWEEN 1 AND 65536",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let room: String = row.get(0)?;
        if !selected.contains(&room) {
            continue;
        }
        if let Some(ids) = row.get_ref(1)?.as_blob().ok().and_then(pin_ids) {
            snapshot.pins.insert(room, ids);
        }
    }
    Ok(())
}

fn unsupported() -> AppError {
    AppError::new(ErrCode::WxSchemaUnsupported)
        .detail("联系人或群名单格式暂不支持，已保留上次的本机资料")
}

/// 仅在用户检查某个会话时读取小头像地址，普通通讯录更新不保留这些地址。
pub(crate) fn small_avatars(
    files: &[PathBuf],
    wanted: &HashSet<String>,
) -> AppResult<BTreeMap<String, String>> {
    let mut found = BTreeMap::new();
    for file in files {
        let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        if !has_table(&db, "contact")? { continue; }
        let cols = columns_of(&db, "contact")?;
        let has = |field: &str| cols.iter().any(|name| name == field);
        let Some(id) = ["username", "user_name"].into_iter().find(|f| has(f)) else { continue };
        if !has("small_head_url") { continue; }
        let active = if has("delete_flag") { "AND COALESCE(delete_flag,0)<>1" } else { "" };
        let mut stmt = db.prepare(&format!(
            "SELECT {id},small_head_url FROM contact WHERE typeof({id})='text'
             AND typeof(small_head_url)='text' AND length(small_head_url) BETWEEN 1 AND 2048 {active}"
        ))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let user: String = row.get(0)?;
            if wanted.contains(&user) {
                let url: String = row.get(1)?;
                found.entry(user).and_modify(|old: &mut String| {
                    if old != &url { old.clear(); }
                }).or_insert(url);
            }
        }
    }
    Ok(found)
}

fn contacts(db: &Connection, people: &mut BTreeMap<String, Entry>) -> AppResult<()> {
    if !has_table(db, "contact")? {
        return Ok(());
    }
    let columns = columns_of(db, "contact")?;
    let has = |name: &str| columns.iter().any(|c| c == name);
    let id = ["username", "user_name"]
        .into_iter()
        .find(|s| has(s))
        .ok_or_else(unsupported)?;
    let fields = [
        "remark",
        "nick_name",
        "alias",
        "local_type",
        "delete_flag",
        "verify_flag",
        "chat_room_notify",
        "flag",
    ]
    .into_iter()
    .map(|f| if has(f) { f } else { "NULL" })
    .collect::<Vec<_>>()
    .join(",");
    let mut stmt = db.prepare(&format!(
        "SELECT {id},{fields} FROM contact WHERE {id} IS NOT NULL AND {id}<>''"
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let username: String = row.get(0)?;
        let value = |index| {
            row.get::<_, Option<String>>(index)
                .map(Option::unwrap_or_default)
        };
        let (remark, nickname, alias) = (value(1)?, value(2)?, value(3)?);
        let local = row.get::<_, Option<i64>>(4)?;
        let deleted = row.get::<_, Option<i64>>(5)? == Some(1);
        let verified = row.get::<_, Option<i64>>(6)?.unwrap_or_default() & 8 != 0;
        let kind = if username.ends_with("@chatroom") {
            if deleted {
                continue;
            }
            "群聊"
        } else if username.starts_with("gh_") || verified {
            if deleted {
                continue;
            }
            "公众号"
        } else if matches!(
            username.as_str(),
            "filehelper"
                | "weixin"
                | "fmessage"
                | "newsapp"
                | "medianote"
                | "floatbottle"
                | "qmessage"
                | "tmessage"
                | "qqmail"
                | "notifymessage"
                | "brandsessionholder"
                | "brandservicesessionholder"
                | "mphelper"
        ) {
            continue;
        } else if local == Some(1) && deleted {
            "曾经的好友"
        } else if local == Some(1) {
            "好友"
        } else if matches!(local, Some(5 | 6)) && !deleted {
            "企业微信"
        } else {
            ""
        }; // 仅在群内认识的人不能归为好友。
        // 群通知字段在不同版本含义相反，保留原值，按账号核对后使用。私聊只取免打扰位。
        let notice_flag = match kind {
            "群聊" => match row.get::<_, i64>(7) {
                Ok(0) => Some(false),
                Ok(1) => Some(true),
                _ => None,
            },
            "好友" => row.get::<_, i64>(8).ok().map(|flag| flag & 0x200 != 0),
            _ => None,
        };
        let name = [&remark, &nickname, &alias]
            .into_iter()
            .find(|s| !s.trim().is_empty())
            .unwrap_or(&username)
            .clone();
        people.insert(
            username,
            Entry {
                name,
                kind,
                nickname,
                remark,
                alias,
                notice_flag,
                ..Default::default()
            },
        );
    }
    Ok(())
}

pub(crate) fn read(files: &[PathBuf], selected: &HashSet<String>) -> AppResult<Snapshot> {
    let mut snapshot = Snapshot::default();
    let mut people = BTreeMap::new();
    let mut members = Vec::new();
    for path in files {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        contacts(&db, &mut people)?;
        read_pins(&db, selected, &mut snapshot)?;
        if selected.is_empty() || !has_table(&db, "chat_room")? {
            continue;
        }
        let columns = columns_of(&db, "chat_room")?;
        let has = |name: &str| columns.iter().any(|c| c == name);
        if !has("username") || !has("ext_buffer") {
            return Err(unsupported());
        }
        let owner = if has("owner") { "owner" } else { "NULL" };
        let mut stmt=db.prepare(&format!("SELECT username,{owner},ext_buffer FROM chat_room WHERE username IS NOT NULL AND length(ext_buffer)>0"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let room: String = row.get(0)?;
            if !selected.contains(&room) {
                continue;
            }
            let owner: Option<String> = row.get(1)?;
            let data = row.get_ref(2)?.as_blob().map_err(|_| unsupported())?;
            if data.len() > 2 * 1024 * 1024 {
                return Err(unsupported());
            }
            let list = Room::decode(data).map_err(|_| unsupported())?;
            if list.users.is_empty() {
                return Err(unsupported());
            }
            let admins: HashSet<_> = list.admins.into_iter().collect();
            for member in list.users {
                if member.username.trim().is_empty() {
                    return Err(unsupported());
                }
                let role = if owner.as_ref() == Some(&member.username) {
                    "群主"
                } else if member.flags & 0x800 != 0 || admins.contains(member.username.as_bytes()) {
                    "管理员"
                } else {
                    "成员"
                };
                members.push((room.clone(), member, role));
            }
        }
    }
    let out = &mut snapshot.entries;
    for (room, member, role) in members {
        let mut entry = people.get(&member.username).cloned().unwrap_or_default();
        entry.kind = role;
        entry.notice_flag = None;
        entry.room_name = member.name;
        if entry.remark.is_empty() && !entry.room_name.is_empty() {
            entry.name = entry.room_name.clone();
        }
        if entry.name.is_empty() {
            entry.name = member.username.clone();
        }
        out.insert((room, member.username), entry);
    }
    if !people.values().any(|p| !p.kind.is_empty()) {
        return Err(unsupported());
    }
    for (username, entry) in people {
        if !entry.kind.is_empty() {
            out.insert((String::new(), username), entry);
        }
    }
    Ok(snapshot)
}
