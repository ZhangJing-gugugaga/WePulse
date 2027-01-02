//! 统计、预览与导出共享原话的授权条件，所有游标均包含时间和行号。
use super::*;
use crate::{
    domain::{attribution::is_account_sender, model::conversation_type},
    store::{
        message_repo::{HISTORY_COLUMNS, HISTORY_SCOPE},
        Db,
    },
    util::{parse_iso_utc, to_local_string},
};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeMap;

// ChatLab 0.0.2 消息类型，微信复合类型的高 32 位为卡片子类。
const KIND: &str = "CASE
 WHEN is_pat THEN 22 WHEN is_system OR type_code IN (10000,10002) THEN 80
 WHEN type_code=1 THEN 0 WHEN type_code=3 THEN 1 WHEN type_code=34 THEN 2
 WHEN type_code IN (43,62) THEN 3 WHEN type_code=47 THEN 5 WHEN type_code=48 THEN 8
 WHEN type_code=42 THEN 27 WHEN type_code IN (50,53) THEN 23
 WHEN type_code=49 THEN CASE (type_full >> 32)
   WHEN 2000 THEN 21 WHEN 2001 THEN 20 WHEN 6 THEN 4 WHEN 19 THEN 26
   WHEN 57 THEN 25 WHEN 33 THEN 24 WHEN 36 THEN 24 WHEN 44 THEN 24
   ELSE CASE WHEN quote_msg_key IS NOT NULL THEN 25
             WHEN text LIKE '[小程序]%' THEN 24 WHEN text LIKE '[聊天记录]%' THEN 26
             WHEN text LIKE '[文件]%' THEN 4 WHEN text LIKE '[转账]%' THEN 21
             WHEN text LIKE '[红包]%' THEN 20 ELSE 7 END END
 ELSE 99 END";

pub(super) fn type_name(t: u8) -> &'static str {
    match t {
        0 => "文本",
        1 => "图片",
        2 => "语音",
        3 => "视频",
        4 => "文件",
        5 => "表情",
        7 => "链接",
        8 => "位置",
        20 => "红包",
        21 => "转账",
        22 => "拍一拍",
        23 => "通话",
        24 => "分享",
        25 => "引用回复",
        26 => "合并转发",
        27 => "名片",
        80 => "系统消息",
        _ => "其他",
    }
}

/// 仅包含经过验证的整数枚举值；多选时按导出类型过滤。
fn type_filter(options: &Options) -> String {
    if options.types.is_empty() {
        return String::new();
    }
    let values = options
        .types
        .iter()
        .map(u8::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!(" AND ({KIND}) IN ({values})")
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Counts {
    total: u64,
    categories: BTreeMap<u8, u64>,
    last: Option<String>,
}
pub(super) fn stats(
    db: &Db,
    account: &str,
    options: &Options,
) -> AppResult<BTreeMap<String, Counts>> {
    let (start, end) = options.range()?;
    let query = format!(
        "SELECT group_id,{KIND} AS kind,COUNT(*),MAX(sent_at_utc)
        FROM msg WHERE {HISTORY_SCOPE} AND withdraw_at IS NULL
        AND group_id IN (SELECT value FROM json_each(?2))
        AND sent_at_utc>=?3 AND sent_at_utc<?4 {}
        GROUP BY group_id,kind",
        type_filter(options)
    );
    let groups = serde_json::to_string(&options.groups)?;
    // 统计可能耗时，磁盘库独立只读连接，不占用待办写连接。
    let read = |conn: &Connection| -> AppResult<_> {
        let mut results = BTreeMap::<String, Counts>::new();
        let mut stmt = conn.prepare(&query)?;
        let mut rows = stmt.query(params![account, groups, start, end])?;
        while let Some(row) = rows.next()? {
            let item = results.entry(row.get(0)?).or_default();
            let n: u64 = row.get(2)?;
            item.total += n;
            item.categories.insert(row.get(1)?, n);
            let time: String = row.get(3)?;
            if item.last.as_ref().is_none_or(|last| last < &time) {
                item.last = Some(time);
            }
        }
        Ok(results)
    };
    if db.path() == std::path::Path::new(":memory:") {
        db.with(read)
    } else {
        let conn =
            Connection::open_with_flags(db.path(), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        conn.busy_timeout(Duration::from_secs(2))?;
        read(&conn)
    }
}

#[derive(Serialize, PartialEq, Eq, Debug)]
pub(super) struct Identity {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub avatars: BTreeMap<String,String>,
    pub name: String,
    pub group: String,
    pub owner: String,
    pub private: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Message {
    pub id: String,
    pub time: String,
    pub timestamp: i64,
    pub sender: String,
    pub name: String,
    pub mine: bool,
    pub kind: u8,
    #[serde(skip)]
    pub local_type: i64,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub todos: String,
    #[serde(skip)]
    pub cursor: (String, i64),
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub media: Vec<archive::links::Asset>,
}
#[derive(Serialize, PartialEq, Eq, Debug)]
pub(super) struct Version {
    pub identity: Identity,
    pub rows: u64,
    pub high: i64,
    #[serde(rename = "updated")]
    todo_signature: Option<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    labels: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub media: archive::links::Bundle,
}
pub(super) struct Chat<'a> {
    pub account: &'a str,
    pub group: &'a str,
    pub options: &'a Options,
    pub range: &'a (String, String),
    predicate: String,
}
impl<'a> Chat<'a> {
    pub fn new(
        account: &'a str,
        group: &'a str,
        options: &'a Options,
        range: &'a (String, String),
    ) -> Self {
        let predicate = format!(
            "{HISTORY_SCOPE} AND group_id=?2 AND sent_at_utc>=?3 AND sent_at_utc<?4
            AND withdraw_at IS NULL AND id<=?5 {}",
            type_filter(options)
        );
        Self {
            account,
            group,
            options,
            range,
            predicate,
        }
    }
    fn alias(&self, id: &str) -> String {
        if self.options.names == Names::Anonymous {
            digest(format!("{}\0{}\0{}", self.account, self.group, id).as_bytes())[..12].to_string()
        } else {
            id.to_owned()
        }
    }
    fn sender(&self, sender: &str, name: &str, version: &Version) -> (String, String, bool) {
        let mine = is_account_sender(self.account, sender);
        let id = if mine {
            self.account
        } else if conversation_type(self.group) == "private" {
            self.group
        } else if sender.trim().is_empty() {
            "unknown"
        } else {
            sender
        };
        let display = match self.options.names {
            Names::Anonymous if mine => "我".to_owned(),
            Names::Anonymous => format!("成员 {}", &self.alias(id)[..6]),
            Names::Id => id.to_owned(),
            _ if version.labels.contains_key(id) => version.labels[id].clone(),
            _ if !name.trim().is_empty() => name.to_owned(),
            _ if mine => "我".to_owned(),
            _ => id.to_owned(),
        };
        (self.alias(id), display, mine)
    }
    // 整个会话使用同一份称呼。资料更新会改变导出签名，避免增量跳过改过备注的会话。
    fn labels(&self, conn: &Connection, private: bool) -> AppResult<BTreeMap<String, String>> {
        let field = match self.options.names {
            Names::Remark => "remark",
            Names::RoomName if !private => "room_name",
            Names::Nickname => "nickname",
            _ => return Ok(BTreeMap::new()),
        };
        let predicate = if private {
            "room='' AND username=?2"
        } else {
            "room=?2"
        };
        let mut stmt = conn.prepare(&format!(
            "SELECT username,{field} FROM library_directory
            WHERE account_id=?1 AND {predicate} AND trim({field})<>''"
        ))?;
        let labels = stmt
            .query_map([self.account, self.group], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(labels)
    }
    pub fn version(&self, conn: &Connection, high: i64) -> AppResult<Version> {
        let name:String=conn.query_row(
            "SELECT COALESCE(NULLIF(remark,''),NULLIF(name,''),id) FROM chat_group
            WHERE account_id=?1 AND id=?2 AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly')",
            [self.account,self.group],|r|r.get(0)).optional()?.ok_or_else(||invalid("会话未启用或已暂停，未导出。"))?;
        let private = conversation_type(self.group) == "private";
        let labels = self.labels(conn, private)?;
        let name = if self.options.names == Names::Anonymous {
            format!(
                "{} {}",
                if private { "私聊" } else { "群聊" },
                &self.alias(self.group)[..6]
            )
        } else {
            name
        };
        let identity = Identity {
            avatars: if self.options.include_avatars {
                archive::avatar::export(conn,self.account,self.group)?
            } else {
                BTreeMap::new()
            },
            name,
            group: self.alias(self.group),
            owner: self.alias(self.account),
            private,
        };
        // 更新时间只精确到秒，关联来源也可能独立变化。只在导出标题时核对标题和来源。
        let todo_signature = if self.options.linked_todos {
            use sha2::{Digest, Sha256};
            let mut hash = Sha256::new();
            let mut stmt = conn.prepare_cached(
                "SELECT json_array(t.id,t.title,s.msg_dedupe_key)
                 FROM todo t JOIN todo_source s ON s.todo_id=t.id
                 WHERE t.account_id=?1 AND t.group_id=?2 ORDER BY t.id,s.msg_dedupe_key",
            )?;
            let mut rows = stmt.query([self.account, self.group])?;
            while let Some(row) = rows.next()? {
                hash.update(row.get::<_, String>(0)?.as_bytes());
            }
            Some(format!("{:x}", hash.finalize()))
        } else {
            None
        };
        let sql = format!(
            "SELECT COUNT(*),COALESCE(MAX(id),0) FROM msg WHERE {}",
            self.predicate
        );
        let media = if self.options.include_media {
            let mut scoped = conn.prepare_cached(&format!(
                "SELECT type_code FROM msg WHERE {} AND id=?6",
                self.predicate
            ))?;
            archive::links::bundle(conn, self.account, self.group, self.options, |id| {
                Ok(scoped.query_row(params![
                    self.account,
                    self.group,
                    self.range.0,
                    self.range.1,
                    high,
                    id
                ], |row| row.get(0)).optional()?)
            })?
        } else {
            Default::default()
        };
        Ok(conn.query_row(
            &sql,
            params![self.account, self.group, self.range.0, self.range.1, high],
            |r| {
                Ok(Version {
                    identity,
                    rows: r.get(0)?,
                    high: r.get(1)?,
                    todo_signature,
                    labels,
                    media,
                })
            },
        )?)
    }
    pub fn members(&self, conn: &Connection, v: &Version) -> AppResult<BTreeMap<String, String>> {
        let mut out = BTreeMap::new();
        if v.identity.private {
            let (_, name, _) = self.sender(self.account, "我", v);
            out.insert(v.identity.owner.clone(), name);
            let (_, name, _) = self.sender(self.group, &v.identity.name, v);
            out.insert(v.identity.group.clone(), name);
            return Ok(out);
        }
        let sql=format!("SELECT COALESCE(sender_id,''),COALESCE(MAX(sender_name),'') FROM msg WHERE {} GROUP BY sender_id",self.predicate);
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(params![
            self.account,
            self.group,
            self.range.0,
            self.range.1,
            v.high
        ])?;
        while let Some(row) = rows.next()? {
            let (id, name, _) =
                self.sender(&row.get::<_, String>(0)?, &row.get::<_, String>(1)?, v);
            out.insert(id, name);
        }
        Ok(out)
    }
    pub fn page(
        &self,
        conn: &Connection,
        version: &Version,
        cursor: &(String, i64),
    ) -> AppResult<Vec<Message>> {
        // 关联标题可能来自多条消息。任一来源不可见时不带出该标题。
        let filter = type_filter(self.options);
        let todos = if self.options.linked_todos {
            format!(
                "COALESCE((SELECT group_concat(t.title,'、') FROM todo t
             WHERE t.account_id=msg.account_id AND t.group_id=msg.group_id
              AND t.id IN (SELECT todo_id FROM todo_source WHERE msg_dedupe_key=msg.dedupe_key)
              AND NOT EXISTS(SELECT 1 FROM todo_source s WHERE s.todo_id=t.id AND NOT EXISTS(
                SELECT 1 FROM msg linked WHERE linked.account_id=msg.account_id
                  AND linked.group_id=msg.group_id AND linked.dedupe_key=s.msg_dedupe_key
                  AND linked.withdraw_at IS NULL AND linked.id<=?5
                  AND linked.sent_at_utc>=?3 AND linked.sent_at_utc<?4 {filter}))), '')"
            )
        } else {
            "''".to_owned()
        };
        // 网页锚点使用唯一的本机行号，避免不同来源的相同消息编号互相串联。
        let (id, target) = if self.options.format == Format::Html {
            ("CAST(id AS TEXT)", "CAST(q.id AS TEXT)")
        } else {
            ("COALESCE(NULLIF(server_id,''),dedupe_key)", "COALESCE(NULLIF(q.server_id,''),q.dedupe_key)")
        };
        let query=format!("SELECT {HISTORY_COLUMNS},{id},{KIND},
            CASE WHEN quote_msg_key IS NOT NULL THEN
                (SELECT {target} FROM msg q
                 WHERE q.account_id=msg.account_id AND q.group_id=msg.group_id AND q.source=msg.source
                    AND q.dedupe_key=msg.quote_msg_key AND q.withdraw_at IS NULL
                    AND q.sent_at_utc>=?3 AND q.sent_at_utc<?4 AND q.id<=?5 {filter}) END,
            {todos} FROM msg WHERE {} AND (sent_at_utc,id)>(?6,?7)
            ORDER BY sent_at_utc,id LIMIT 256",self.predicate);
        let mut stmt = conn.prepare_cached(&query)?;
        let mut rows = stmt.query(params![
            self.account,
            self.group,
            self.range.0,
            self.range.1,
            version.high,
            cursor.0,
            cursor.1
        ])?;
        let mut messages = Vec::new();
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let time: String = row.get(4)?;
            let timestamp = parse_iso_utc(&time)
                .ok_or_else(|| invalid("消息日期无效，无法导出。"))?
                .timestamp();
            let sender_id = row.get::<_, Option<String>>(5)?.unwrap_or_default();
            let sender_name = row.get::<_, Option<String>>(6)?.unwrap_or_default();
            let (sender, name, mine) = self.sender(&sender_id, &sender_name, version);
            let kind: u8 = row.get(17)?;
            let content: String = if row.get::<_, bool>(11)? {
                row.get(10)?
            } else {
                format!("[{}未解析]", type_name(kind))
            };
            bytes += content.len();
            messages.push(Message {
                id: self.alias(&row.get::<_, String>(16)?),
                sender,
                name,
                mine,
                kind,
                local_type: row.get::<_, Option<i64>>(15)?.unwrap_or(row.get(7)?),
                content,
                timestamp,
                time: to_local_string(&time),
                cursor: (time, id),
                reply_to: row
                    .get::<_, Option<String>>(18)?
                    .map(|key| self.alias(&key)),
                todos: row.get(19)?,
                media: version.media.get(&id).cloned().unwrap_or_default(),
            });
            if bytes >= 4 * 1024 * 1024 {
                break;
            }
        }
        Ok(messages)
    }
}
