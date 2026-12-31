//! 通讯录、发言成员和事件资料共用一份只读查询。导出只取授权范围，撤回记录不含正文。
use super::*;
use crate::store::message_repo::{HISTORY_COLUMNS, HISTORY_SCOPE};
use std::{
    fs::File,
    io::{BufWriter, Write},
};

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Dataset {
    Contacts,
    Directory,
    Roster,
    Members,
    Payments,
    Calls,
    Withdrawals,
    Verifications,
    Interactions,
    Searches,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Query {
    pub dataset: Dataset,
    pub group_id: Option<String>,
    pub member_id: Option<String>,
    pub keyword: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub format: Option<String>,
    pub offset: Option<usize>,
    pub kind: Option<String>,
}

#[derive(Serialize, PartialEq, Debug)]
pub(super) struct Row {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) avatar: Option<String>,
    pub(super) message: Option<i64>,
    pub(super) group: String,
    pub(super) values: Vec<String>,
}
#[derive(Serialize, PartialEq, Debug)]
pub(super) struct Table {
    name: &'static str,
    columns: &'static [&'static str],
    pub(super) rows: Vec<Row>,
    pub(super) more: bool,
}

impl Dataset {
    fn fields(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Contacts => ("通讯录", &["名称", "会话 ID", "类别", "人数", "最近消息"]),
            Self::Directory => (
                "微信通讯录",
                &[
                    "名称",
                    "微信 ID",
                    "类别",
                    "昵称",
                    "备注",
                    "微信号",
                    "更新时间",
                ],
            ),
            Self::Roster => (
                "群名单",
                &[
                    "名称",
                    "成员 ID",
                    "群聊",
                    "身份",
                    "群昵称",
                    "昵称",
                    "备注",
                    "群 ID",
                    "更新时间",
                ],
            ),
            Self::Members => (
                "发言成员",
                &["名称", "成员 ID", "会话", "消息数", "最近发言"],
            ),
            Self::Withdrawals => ("撤回记录", &["原消息时间", "会话", "撤回时间"]),
            Self::Calls => ("通话记录", &["时间", "发送人", "会话", "通话"]),
            Self::Payments => ("转账与红包", &["时间", "发送人", "会话", "内容"]),
            Self::Verifications => ("好友验证", &["时间", "发送人", "会话", "内容"]),
            Self::Interactions => (
                "朋友圈互动",
                &["动态时间", "发布者", "类别", "互动", "动态正文"],
            ),
            Self::Searches => ("搜索记录", &["时间", "关键词", "搜索范围"]),
        }
    }
}

fn time(raw: Option<&str>) -> AppResult<Option<String>> {
    raw.map(|s| {
        crate::util::parse_iso_utc(s)
            .map(|_| crate::util::to_utc_string(s))
            .ok_or_else(|| invalid("日期无效"))
    })
    .transpose()
}
pub(super) fn collect(state: &AppState, account: &str, q: &Query) -> AppResult<Table> {
    authorize(state, account)?;
    let (name, columns) = q.dataset.fields();
    if q.member_id.is_some() && q.dataset != Dataset::Roster {
        return Err(invalid("成员筛选仅适用于群名单"));
    }
    let format = q.format.as_deref();
    let full = format.is_some();
    if let Some(f) = format {
        if !matches!(f, "csv" | "xlsx" | "json")
            && !(f == "html"
                && matches!(
                    q.dataset,
                    Dataset::Contacts | Dataset::Members | Dataset::Directory | Dataset::Roster
                ))
            && !(f == "vcf" && matches!(q.dataset, Dataset::Contacts | Dataset::Directory))
        {
            return Err(invalid("不支持此格式"));
        }
    }
    let from = time(q.from.as_deref())?;
    let to = time(q.to.as_deref())?;
    if matches!((&from,&to),(Some(a),Some(b)) if a>b) {
        return Err(invalid("请先检查日期范围"));
    }
    let keyword = q
        .keyword
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let limit = if full { 100_000 } else { 80 };
    let offset = if full { 0 } else { q.offset.unwrap_or(0) };
    let sql=match q.dataset{
        Dataset::Interactions=>String::from("SELECT NULL,a.entry_id,strftime('%Y-%m-%dT%H:%M:%SZ',a.stamp,'unixepoch'),a.author,
            CASE k.value WHEN 'likes' THEN '点赞' ELSE '评论' END,j.value,json_extract(a.record,'$.text')
            FROM library_archive a, json_each('[\"likes\",\"comments\"]') k, json_each(a.record,'$.'||k.value) j
            WHERE a.account_id=?1 AND a.section='moments' AND ?2 IS NULL
            AND (?3 IS NULL OR a.stamp>=unixepoch(?3)) AND (?4 IS NULL OR a.stamp<=unixepoch(?4))
            ORDER BY a.stamp DESC,a.entry_id,k.key,j.key"),
        Dataset::Searches=>String::from("SELECT h.id,h.group_id,h.searched_at,h.keyword,COALESCE(g.name,'全部会话')
            FROM library_search h LEFT JOIN chat_group g ON g.account_id=h.account_id AND g.id=h.group_id
            WHERE h.account_id=?1 AND (h.group_id='' OR (g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')))
            AND (?2 IS NULL OR h.group_id=?2) AND (?3 IS NULL OR h.searched_at>=?3) AND (?4 IS NULL OR h.searched_at<=?4)
            ORDER BY h.id DESC"),
        Dataset::Directory=>String::from("SELECT NULL,d.username,d.display_name,d.username,d.kind,d.nickname,d.remark,d.alias,d.updated_at
            FROM library_directory d WHERE d.account_id=?1 AND d.room='' AND (?2 IS NULL OR d.username=?2)
            AND ?3 IS NULL AND ?4 IS NULL ORDER BY d.display_name,d.username"),
        Dataset::Roster=>String::from("SELECT NULL,d.room,d.display_name,d.username,g.name,d.kind,d.room_name,d.nickname,d.remark,d.room,d.updated_at
            FROM library_directory d JOIN chat_group g ON g.account_id=d.account_id AND g.id=d.room
            WHERE d.account_id=?1 AND d.room<>'' AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')
            AND (?2 IS NULL OR d.room=?2) AND ?3 IS NULL AND ?4 IS NULL AND (?5 IS NULL OR d.username=?5)
            AND (COALESCE(?6,'')='' OR d.kind=?6)
            ORDER BY g.name,d.room,(d.kind='群主') DESC,(d.kind='管理员') DESC,d.display_name,d.username"),
        Dataset::Contacts=>String::from("SELECT NULL,g.id,g.name,g.id,
            CASE WHEN g.id LIKE '%@chatroom' THEN '群聊' WHEN g.id GLOB 'gh_*' THEN '公众号' ELSE '好友' END,
            CAST(g.member_count AS TEXT),
            (SELECT sent_at FROM msg WHERE account_id=g.account_id AND group_id=g.id ORDER BY sent_at_utc DESC,id DESC LIMIT 1)
            FROM chat_group g WHERE g.account_id=?1 AND g.selected=1 AND g.paused=0 AND g.policy NOT IN ('paused','intelOnly')
            AND (?2 IS NULL OR g.id=?2) AND ?3 IS NULL AND ?4 IS NULL ORDER BY g.name,g.id"),
        Dataset::Members=>format!("SELECT NULL,msg.group_id,COALESCE(NULLIF(sender_name,''),sender_id),sender_id,
            g.name,CAST(COUNT(*) AS TEXT),MAX(sent_at)
            FROM msg JOIN chat_group g ON g.account_id=msg.account_id AND g.id=msg.group_id
            WHERE {HISTORY_SCOPE} AND msg.group_id LIKE '%@chatroom' AND (?2 IS NULL OR msg.group_id=?2)
            AND (?3 IS NULL OR sent_at_utc>=?3) AND (?4 IS NULL OR sent_at_utc<=?4)
            AND withdraw_at IS NULL AND NOT is_system AND sender_id IS NOT NULL AND sender_id!=''
            GROUP BY msg.group_id,sender_id ORDER BY COUNT(*) DESC,msg.group_id,sender_id"),
        other=>{
            let (predicate,fields)=match other{
                Dataset::Withdrawals=>("withdraw_at IS NOT NULL","sent_at,g.name,withdraw_at"),
                Dataset::Verifications=>("withdraw_at IS NULL AND type_code IN (37,40)","sent_at,sender_name,g.name,body"),
                Dataset::Payments=>("withdraw_at IS NULL AND type_code=49 AND (type_full >> 32 IN (2000,2001,2003) OR body LIKE '[红包]%' OR body LIKE '[转账]%')","sent_at,sender_name,g.name,body"),
                Dataset::Calls=>("withdraw_at IS NULL AND type_code IN (50,53)","sent_at,sender_name,g.name,body"),
                _=>unreachable!(),
            };
            format!("SELECT msg.id,msg.group_id,{fields} FROM (SELECT {HISTORY_COLUMNS},account_id FROM msg) msg
                JOIN chat_group g ON g.id=msg.group_id AND g.account_id=msg.account_id WHERE {HISTORY_SCOPE} AND {predicate}
                AND (?2 IS NULL OR msg.group_id=?2) AND (?3 IS NULL OR sent_at_utc>=?3) AND (?4 IS NULL OR sent_at_utc<=?4)
                ORDER BY sent_at_utc DESC,msg.id DESC")
        }
    };
    let table = state.db.with(|conn| {
        let mut st = conn.prepare(&sql)?;
        let mut cursor = if q.dataset == Dataset::Roster {
            st.query(rusqlite::params![account, q.group_id, from, to, q.member_id, q.kind])?
        } else {
            st.query(rusqlite::params![account, q.group_id, from, to])?
        };
        let mut rows = Vec::new();
        let mut skip = offset;
        let mut bytes = 0usize;
        let mut more = false;
        while let Some(row) = cursor.next()? {
            let mut values = Vec::with_capacity(columns.len());
            for (index, label) in columns.iter().enumerate() {
                let mut value = row.get::<_, Option<String>>(index + 2)?.unwrap_or_default();
                if matches!(
                    *label,
                    "时间"
                        | "原消息时间"
                        | "撤回时间"
                        | "最近发言"
                        | "最近消息"
                        | "更新时间"
                        | "动态时间"
                ) && !value.is_empty()
                {
                    value = crate::util::to_local_string(&value)
                        .chars()
                        .take(19)
                        .collect::<String>()
                        .replace('T', " ");
                }
                values.push(value);
            }
            if matches!(
                q.dataset,
                Dataset::Contacts | Dataset::Directory | Dataset::Interactions
            ) && q
                .kind
                .as_deref()
                .is_some_and(|k| !k.is_empty() && k != values[2])
            {
                continue;
            }
            if !keyword.is_empty() && !values.iter().any(|s| s.to_lowercase().contains(&keyword)) {
                continue;
            }
            if skip > 0 {
                skip -= 1;
                continue;
            }
            if rows.len() == limit {
                more = true;
                break;
            }
            bytes += values.iter().map(String::len).sum::<usize>();
            if bytes > 64 * 1024 * 1024 {
                return Err(invalid("资料超过 64 MB，请缩小时间或会话范围"));
            }
            let group: String = row.get(1)?;
            let avatar = if !full && matches!(q.dataset,Dataset::Contacts|Dataset::Directory|Dataset::Roster|Dataset::Members) {
                archive::avatar::handle(conn, account, &group, &values[1])?
            } else {
                None
            };
            rows.push(Row {
                message: row.get(0)?,
                group,
                avatar,
                values,
            });
        }
        if full && more {
            return Err(invalid("超过十万条，请分时段导出"));
        }
        Ok(Table {
            name,
            columns,
            rows,
            more,
        })
    })?;
    authorize(state, account)?;
    Ok(table)
}
fn vcard(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace("\r\n", "\n")
        .replace(['\r', '\n'], "\\n")
}

pub(super) fn write(file: &mut File, table: &Table, format: &str) -> AppResult<()> {
    use formats::{csv, escaped};
    if format == "xlsx" {
        return formats::xlsx::table(
            file,
            table.name,
            table.columns,
            (0..table.columns.len()).collect(),
            |visit| {
                for row in &table.rows {
                    visit(&row.values.iter().map(String::as_str).collect::<Vec<_>>())?;
                }
                Ok(())
            },
        );
    }
    let mut out = BufWriter::new(file);
    match format {
        "csv" => {
            writeln!(out, "\u{feff}{}\r", table.columns.join(","))?;
            for row in &table.rows {
                writeln!(
                    out,
                    "{}\r",
                    row.values
                        .iter()
                        .map(|s| csv(s))
                        .collect::<Vec<_>>()
                        .join(",")
                )?;
            }
        }
        "json" => {
            write!(out, "[")?;
            for (i, row) in table.rows.iter().enumerate() {
                if i != 0 {
                    write!(out, ",")?;
                }
                let record: serde_json::Map<_, _> = table
                    .columns
                    .iter()
                    .zip(&row.values)
                    .map(|(k, v)| (k.to_string(), json!(v)))
                    .collect();
                serde_json::to_writer(&mut out, &record)?;
            }
            write!(out, "]")?;
        }
        "vcf" => {
            for row in &table.rows {
                let n = vcard(&row.values[0]);
                write!(out,"BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{n}\r\nN:{n};;;;\r\nX-WECHAT:{}\r\nNOTE:{}\r\nEND:VCARD\r\n",vcard(&row.values[1]),vcard(&row.values[2]))?;
            }
        }
        "html" => {
            write!(out,"<!doctype html><html lang=zh-CN><meta charset=utf-8><title>{}</title><style>body{{font:15px/1.7 system-ui;max-width:1000px;margin:5% auto;color:#173640}}table{{width:100%;text-align:left}}th,td{{padding:9px;overflow-wrap:anywhere}}tr:nth-child(odd){{background:#eff6f6}}</style><h1>{}</h1><table><thead><tr>",table.name,table.name)?;
            for c in table.columns {
                write!(out, "<th>{c}</th>")?;
            }
            write!(out, "</tr></thead><tbody>")?;
            for row in &table.rows {
                write!(out, "<tr>")?;
                for value in &row.values {
                    write!(out, "<td>{}</td>", escaped(value))?;
                }
                write!(out, "</tr>")?;
            }
            write!(out, "</tbody></table></html>")?;
        }
        _ => return Err(invalid("未知的导出格式")),
    }
    out.flush()?;
    Ok(())
}

pub(super) fn run(window: &tauri::WebviewWindow, state: &AppState, q: Query) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请从主窗口打开资料"));
    }
    let account = state.account();
    let Some(format) = q.format.as_deref() else {
        return Ok(json!(collect(state, &account, &q)?));
    };
    authorize(state, &account)?;
    let Some(picked) = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("选择资料导出目录")
        .blocking_pick_folder()
    else {
        return Ok(Value::Null);
    };
    let folder = picked.into_path().map_err(|_| invalid("请选择本机目录"))?;
    files::check_folder(&folder)?;
    let id = Uuid::new_v4().to_string();
    let table = collect(state, &account, &q)?;
    if table.rows.is_empty() {
        return Err(invalid("当前条件下没有可导出的资料"));
    }
    let temp = files::Pending(folder.join(format!(".wepulse-{id}.part")));
    let mut file = File::create_new(&temp.0)?;
    write(&mut file, &table, format)?;
    file.sync_all()?;
    drop(file);
    let name = format!(
        "{}-{}-{}.{}",
        table.name,
        Local::now().format("%Y%m%d-%H%M%S"),
        &id[..8],
        format
    );
    let coord = window.state::<Coordinator>();
    let _slot = coord
        .0
        .lock()
        .map_err(|_| invalid("导出中心忙，请稍后再试"))?;
    if collect(state, &account, &q)? != table {
        return Err(invalid("资料或授权发生变化，请重新导出"));
    }
    files::check_folder(&folder)?;
    files::copy_new(&temp.0, &folder.join(&name))?;
    let mut book = load(state, &account)?;
    book.history.insert(
        0,
        Report {
            id,
            at: now_utc(),
            subject: table.name.into(),
            document: Some(name.clone()),
            format: format.to_owned(),
            total: 1,
            processed: 1,
            written: 1,
            folder: folder.to_string_lossy().into_owned(),
            rows: table.rows.len() as u64,
            ..Default::default()
        },
    );
    book.history.truncate(30);
    save(state, &account, &book)?;
    Ok(json!({"name":name,"rows":table.rows.len()}))
}
