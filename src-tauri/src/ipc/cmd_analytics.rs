//! 聊天分析只读本机已有记录。汇总使用整个授权区间，只有时间线明细限制数量。
use crate::{
    domain::{
        attribution::{is_account_sender, mention_start},
        model::conversation_type,
    },
    error::{AppError, AppResult, ErrCode},
    state::AppState,
    store::{
        message_repo::{HISTORY_COLUMNS, HISTORY_SCOPE},
        settings_repo,
    },
    util,
};
use chrono::{Datelike, Local, NaiveDate, Timelike};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::Write,
};
use tauri_plugin_dialog::DialogExt;

mod annual;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Private,
    Group,
    Footprint,
    Work,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalyticsQuery {
    scope: Scope,
    group_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    #[serde(default)]
    excluded: Vec<String>,
    #[serde(default)]
    year_review: bool,
    #[serde(default)]
    replies_only: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResponseTime {
    count: u64,
    seconds: u64,
}

impl ResponseTime {
    fn add(&mut self, seconds: i64) {
        self.count += 1;
        self.seconds += seconds.max(0) as u64;
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Contact {
    group_id: String,
    name: String,
    sent: u64,
    received: u64,
    first_at: i64,
    last_at: i64,
    first_id: i64,
    last_id: i64,
    opened_mine: u64,
    opened_peer: u64,
    my_wait: ResponseTime,
    peer_wait: ResponseTime,
    mentions: u64,
    is_group: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Member {
    name: String,
    count: u64,
    last_id: i64,
    mine: bool,
}

#[derive(Serialize)]
struct Phrase {
    text: String,
    count: u64,
    id: i64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct TimelineItem {
    kind: &'static str,
    id: i64,
    group_id: String,
    name: String,
    sender: String,
    at: i64,
    end: i64,
    excerpt: String,
    sent: u64,
    received: u64,
    mine: bool,
    my_wait: Option<i64>,
    peer_wait: Option<i64>,
    #[serde(skip)]
    first_mine: Option<i64>,
    #[serde(skip)]
    first_peer: Option<i64>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Tasks {
    done: u64,
    active: u64,
    follow_up: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReplyItem {
    id: i64,
    group_id: String,
    name: String,
    sender: String,
    at: i64,
    excerpt: String,
}

#[derive(Default, Serialize)]
struct ReplyList {
    total: usize,
    items: Vec<ReplyItem>,
}

impl ReplyList {
    fn add(&mut self, item: ReplyItem) {
        const LIMIT: usize = 500;
        self.total += 1;
        let i = self.items.partition_point(|r| (r.at, r.id) > (item.at, item.id));
        if i < LIMIT {
            self.items.insert(i, item);
            self.items.truncate(LIMIT);
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Replies {
    mine: ReplyList,
    follow_up: ReplyList,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsReport {
    signature: String,
    sent: u64,
    received: u64,
    unknown: u64,
    invalid_time: u64,
    mentions: u64,
    mention_all: u64,
    opened_mine: u64,
    opened_peer: u64,
    my_wait: ResponseTime,
    peer_wait: ResponseTime,
    hours: [u64; 24],
    weekdays: [u64; 7],
    days: BTreeMap<NaiveDate, u64>,
    // 单会话详情按本地自然日定位首尾消息，避免在分页时间线上猜测原话。
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    day_anchors: BTreeMap<NaiveDate, [i64; 2]>,
    types: BTreeMap<&'static str, u64>,
    people: Vec<Contact>,
    members: Vec<Member>,
    member_total: usize,
    phrases: Vec<Phrase>,
    phrase_truncated: bool,
    timeline: Vec<TimelineItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replies: Option<Replies>,
    tasks: Tasks,
    #[serde(skip_serializing_if = "Option::is_none")]
    annual: Option<annual::Review>,
}

fn invalid(text: &str) -> AppError {
    let mut e = AppError::new(ErrCode::InvalidArg);
    e.user_message = text.to_string();
    e
}

impl AnalyticsQuery {
    fn bounds(&self) -> AppResult<(String, String)> {
        fn midnight(raw: &str, next: bool) -> AppResult<String> {
            let err = || invalid("日期无效，请重新选择。");
            let date = NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| err())?;
            if !(1..=9998).contains(&date.year()) {
                return Err(err());
            }
            let d = if next {
                date.succ_opt().ok_or_else(err)?
            } else {
                date
            };
            Ok(util::to_utc_string(
                &util::compose_local(d, None).ok_or_else(err)?,
            ))
        }
        let start = self
            .from
            .as_deref()
            .map(|v| midnight(v, false))
            .transpose()?
            .unwrap_or_default();
        let end = self
            .to
            .as_deref()
            .map(|v| midnight(v, true))
            .transpose()?
            .unwrap_or_else(|| "9999-12-31T23:59:59Z".into());
        if end <= start {
            return Err(invalid("开始日期应在结束日期之前或同一天。"));
        }
        Ok((start, end))
    }

    fn includes(&self, id: &str) -> bool {
        let group = conversation_type(id) == "group";
        match self.scope {
            Scope::Private => !group,
            Scope::Group => group,
            Scope::Footprint | Scope::Work => true,
        }
    }
}

fn message_kind(code: i64, full: Option<i64>) -> &'static str {
    match code {
        1 => "文字",
        3 => "图片",
        34 => "语音",
        42 => "名片",
        43 | 62 => "视频",
        47 => "表情",
        48 => "位置",
        50 | 53 => "通话",
        49 => match full.map(|v| v >> 32) {
            Some(6) => "文件",
            Some(57) => "引用",
            Some(19) => "聊天记录",
            Some(33 | 36 | 44) => "小程序",
            Some(2000) => "转账",
            Some(2001) => "红包",
            Some(2003) => "收付款",
            _ => "链接与卡片",
        },
        _ => "其他",
    }
}

type Detail = BTreeMap<(i64, i64), TimelineItem>;

fn retain_recent(rows: &mut Detail, item: TimelineItem, cap: usize) {
    rows.insert((item.at, item.id), item);
    if rows.len() > cap {
        rows.pop_first();
    }
}

impl TimelineItem {
    fn observe(&mut self, at: i64, me: bool, person: &mut Contact, report: &mut AnalyticsReport) {
        self.end = at;
        if me {
            self.sent += 1;
            self.first_mine.get_or_insert(at);
            if let (Some(t), None) = (self.first_peer, self.my_wait) {
                self.my_wait = Some(at - t);
                person.my_wait.add(at - t);
                report.my_wait.add(at - t);
            }
        } else {
            self.received += 1;
            self.first_peer.get_or_insert(at);
            if let (Some(t), None) = (self.first_mine, self.peer_wait) {
                self.peer_wait = Some(at - t);
                person.peer_wait.add(at - t);
                report.peer_wait.add(at - t);
            }
        }
    }
}

// 一次顺序扫描，内存中的活跃会话只保留每人最后一段。
fn aggregate(
    conn: &Connection,
    account: &str,
    query: &AnalyticsQuery,
    aliases: &[String],
) -> AppResult<AnalyticsReport> {
    let (start, end) = query.bounds()?;
    let mut review = query.year_review.then(|| annual::Year::new(query)).transpose()?;
    let excluded: HashSet<_> = query.excluded.iter().map(String::as_str).collect();
    let mut available = HashMap::new();
    {
        let mut s=conn.prepare("SELECT id,name,my_aliases FROM chat_group WHERE account_id=?1 AND ?1<>'' AND
            selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly') AND (?2 IS NULL OR id=?2)")?;
        let mut rows = s.query(rusqlite::params![account, query.group_id])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            if !query.includes(&key) || excluded.contains(key.as_str())
                || (query.year_review && key.starts_with("gh_"))
            {
                continue;
            }
            let names =
                serde_json::from_str::<Vec<String>>(row.get_ref(2)?.as_str().unwrap_or("[]"))
                    .unwrap_or_default();
            available.insert(
                key,
                (
                    row.get::<_, String>(1)?,
                    if names.is_empty() {
                        aliases.to_vec()
                    } else {
                        names
                    },
                ),
            );
        }
    }

    let mut report = AnalyticsReport::default();
    if query.replies_only {
        if query.scope != Scope::Footprint || query.year_review {
            return Err(invalid("请从联络足迹核对回复。"));
        }
        let mut replies = Replies::default();
        for (group, (name, names)) in &available {
            // 日期限制提问时间。保留截止日后的回答，只需读取各会话最近的有效文字。
            crate::store::message_repo::visit_replies(
                conn, account, group, names, Some(&start), None,
                |row, side| {
                    if row.sent_at_utc >= end { return; }
                    let Some(time) = util::parse_iso_utc(&row.sent_at_utc) else { return };
                    let list = match side {
                        crate::domain::reply::ReplyDirection::Mine => &mut replies.mine,
                        crate::domain::reply::ReplyDirection::FollowUp => &mut replies.follow_up,
                    };
                    list.add(ReplyItem {
                        id: row.id, group_id: row.group_id, name: name.clone(),
                        sender: row.sender_name.unwrap_or_default(), at: time.timestamp(),
                        excerpt: row.text.trim().chars().take(160).collect(),
                    });
                },
            )?;
        }
        report.replies = Some(replies);
        return signed(report, account, query);
    }
    let everyone = ["所有人".to_string(), "全体成员".to_string()];
    let mut people = HashMap::<String, Contact>::new();
    let mut members = HashMap::<String, Member>::new();
    let mut phrases = HashMap::<String, (u64, i64)>::new();
    let mut open = HashMap::<String, TimelineItem>::new();
    let mut session_rows = Detail::new();
    let mut mention_rows = Detail::new();

    // 与原话查询共用授权和引用处理。指定单个会话时可使用账号、会话、时间联合索引。
    let scope = if query.group_id.is_some() {
        "AND group_id=?4"
    } else {
        ""
    };
    let sql = format!("SELECT id,group_id,sent_at_utc,sender_id,sender_name,type_code,type_full,
            CASE WHEN text_decoded=1 THEN body ELSE '' END
        FROM (SELECT {HISTORY_COLUMNS} FROM msg WHERE {HISTORY_SCOPE} {scope}
            AND sent_at_utc>=?2 AND sent_at_utc<?3 AND is_system=0 AND is_pat=0 AND withdraw_at IS NULL)
        ORDER BY sent_at_utc,id");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = if let Some(id) = &query.group_id {
        stmt.query([account, &start, &end, id])?
    } else {
        stmt.query([account, &start, &end])?
    };
    while let Some(row) = rows.next()? {
        let group_id = row.get_ref(1)?.as_str().unwrap_or("");
        let Some((name, names)) = available.get(group_id) else {
            continue;
        };
        let id: i64 = row.get(0)?;
        let Some(time) = util::parse_iso_utc(row.get_ref(2)?.as_str().unwrap_or("")) else {
            report.invalid_time += 1;
            continue;
        };
        let at = time.timestamp();
        let local = time.with_timezone(&Local);
        let key = row.get_ref(3)?.as_str().unwrap_or("").trim();
        let me = is_account_sender(account, key);
        let sender = if me {
            "我"
        } else {
            row.get_ref(4)?.as_str().unwrap_or("").trim()
        };
        let sender = if sender.is_empty() {
            "未知成员"
        } else {
            sender
        };
        let code: i64 = row.get(5)?;
        let kind = message_kind(code, row.get(6)?);
        let body = row.get_ref(7)?.as_str().unwrap_or("").trim();
        let group = conversation_type(group_id) == "group";
        report.hours[local.hour() as usize] += 1;
        report.weekdays[local.weekday().num_days_from_monday() as usize] += 1;
        *report.days.entry(local.date_naive()).or_default() += 1;
        if query.group_id.is_some() {
            report
                .day_anchors
                .entry(local.date_naive())
                .or_insert([id, id])[1] = id;
        }
        *report.types.entry(kind).or_default() += 1;
        if key.is_empty() {
            report.unknown += 1;
            continue;
        }

        if !people.contains_key(group_id) {
            people.insert(
                group_id.to_string(),
                Contact {
                    group_id: group_id.to_string(),
                    name: name.clone(),
                    first_at: at,
                    first_id: id,
                    is_group: group,
                    ..Default::default()
                },
            );
        }
        if let Some(year) = &mut review {
            if !group {
                year.observe(local.month(), group_id, id);
            }
        }
        let person = people.get_mut(group_id).expect("contact inserted");
        person.last_at = at;
        person.last_id = id;
        if me {
            person.sent += 1;
            report.sent += 1;
        } else {
            person.received += 1;
            report.received += 1;
        }
        if code == 1
            && !body.is_empty()
            && body.len() <= 72
            && body.chars().count() <= 24
            && !body.contains(['@', '\n', '\r'])
            && !body.contains("://")
        {
            if let Some((n, _)) = phrases.get_mut(body) {
                *n += 1;
            } else if phrases.len() < 8192 {
                phrases.insert(body.to_owned(), (1, id));
            } else {
                report.phrase_truncated = true;
            }
        }
        let event = |tag| TimelineItem {
            kind: tag,
            id,
            group_id: group_id.to_owned(),
            name: name.clone(),
            sender: sender.to_owned(),
            at,
            end: at,
            mine: me,
            excerpt: if body.is_empty() {
                format!("[{kind}]")
            } else {
                body.chars().take(100).collect()
            },
            ..Default::default()
        };
        if group {
            if !members.contains_key(key) {
                members.insert(
                    key.to_string(),
                    Member {
                        name: sender.to_owned(),
                        mine: me,
                        ..Default::default()
                    },
                );
            }
            if let Some(member) = members.get_mut(key) {
                member.count += 1;
                member.last_id = id;
            }
            if !me && body.contains('@') {
                let all = mention_start(body, &everyone).is_some();
                if all || mention_start(body, names).is_some() {
                    let mut item = event(if all { "mentionAll" } else { "mention" });
                    item.received = 1;
                    person.mentions += 1;
                    if all {
                        report.mention_all += 1;
                    } else {
                        report.mentions += 1;
                    }
                    retain_recent(&mut mention_rows, item, 1000);
                }
            }
        } else {
            if open
                .get(group_id)
                .is_none_or(|segment| at - segment.end > 300)
            {
                if let Some(segment) = open.insert(group_id.to_string(), event("session")) {
                    retain_recent(&mut session_rows, segment, 2000);
                }
                if me {
                    person.opened_mine += 1;
                    report.opened_mine += 1;
                } else {
                    person.opened_peer += 1;
                    report.opened_peer += 1;
                }
            }
            if let Some(segment) = open.get_mut(group_id) {
                segment.observe(at, me, person, &mut report);
            }
        }
    }
    for item in open.into_values() {
        retain_recent(&mut session_rows, item, 2000);
    }
    report.timeline = session_rows
        .into_values()
        .chain(mention_rows.into_values())
        .collect();
    report
        .timeline
        .sort_unstable_by_key(|e| std::cmp::Reverse((e.at, e.id)));
    if let Some(year) = review {
        report.annual = Some(year.finish(conn, account, &start, &end, &people)?);
    }
    report.people = people.into_values().collect();
    report.people.sort_by(|a, b| {
        (b.sent + b.received)
            .cmp(&(a.sent + a.received))
            .then_with(|| a.group_id.cmp(&b.group_id))
    });
    report.member_total = members.len();
    report.members = members.into_values().collect();
    report
        .members
        .sort_unstable_by_key(|s| std::cmp::Reverse((s.count, s.last_id)));
    report.members.truncate(500);
    report.phrases = phrases
        .into_iter()
        .filter(|(_, (n, _))| *n > 1)
        .map(|(text, (count, id))| Phrase { text, count, id })
        .collect();
    report
        .phrases
        .sort_unstable_by_key(|p| std::cmp::Reverse((p.count, p.id)));
    report.phrases.truncate(12);
    if query.scope == Scope::Work {
        let mut t=conn.prepare("SELECT group_id,status,bucket FROM todo WHERE account_id=?1
            AND created_at>=?2 AND created_at<?3 AND status NOT IN ('rejected','closed','archived') AND merged_into IS NULL")?;
        let mut jobs = t.query(rusqlite::params![account, start, end])?;
        while let Some(row) = jobs.next()? {
            if !available.contains_key(row.get_ref(0)?.as_str().unwrap_or("")) {
                continue;
            }
            if row.get_ref(1)?.as_str().unwrap_or("") == "done" {
                report.tasks.done += 1;
            } else {
                report.tasks.active += 1;
                if row.get_ref(2)?.as_str().unwrap_or("") == "followUp" {
                    report.tasks.follow_up += 1;
                }
            }
        }
    }
    signed(report, account, query)
}

fn signed(mut report: AnalyticsReport, account: &str, query: &AnalyticsQuery) -> AppResult<AnalyticsReport> {
    let mut digest = Sha256::new();
    digest.update(account.as_bytes());
    digest.update(serde_json::to_vec(query)?);
    digest.update(serde_json::to_vec(&report)?);
    report.signature = format!("{:x}", digest.finalize());
    Ok(report)
}

pub(super) fn current(state: &AppState, query: &AnalyticsQuery) -> AppResult<AnalyticsReport> {
    super::cmd_library::ensure_access(state)?;
    let account = state.account();
    let aliases = settings_repo::get_string_list(&state.db, crate::config::keys::MY_ALIASES)?;
    let path = state.db.path();
    let changed = || invalid("数据范围已变化，请重新分析。");
    let report = if path == std::path::Path::new(":memory:") {
        state
            .db
            .with(|conn| aggregate(conn, &account, query, &aliases))?
    } else {
        // WAL 只读快照，不占用待办主连接。分析中发生并发更新时核对授权与撤回。
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let version = || conn.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0));
        let before = version()?;
        let tx = conn.unchecked_transaction()?;
        let out = aggregate(&tx, &account, query, &aliases)?;
        tx.commit()?;
        if before != version()? {
            let tx = conn.unchecked_transaction()?;
            let next = aggregate(&tx, &account, query, &aliases)?;
            tx.commit()?;
            if out.signature != next.signature {
                return Err(changed());
            }
        }
        out
    };
    super::cmd_library::ensure_access(state)?;
    if account != state.account() {
        return Err(changed());
    }
    Ok(report)
}

#[tauri::command(async)]
pub fn analytics_report(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    query: AnalyticsQuery,
) -> AppResult<AnalyticsReport> {
    if window.label() != "library" {
        return Err(invalid("请从资料库打开聊天分析。"));
    }
    current(&state, &query)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalyticsSave {
    query: AnalyticsQuery,
    signature: String,
    format: String,
    bytes: Vec<u8>,
}

fn validate_export(kind: &str, bytes: &[u8]) -> AppResult<()> {
    if bytes.len() > 24 * 1024 * 1024 {
        return Err(invalid("报告文件超过 24 MiB，请缩小范围后再导出。"));
    }
    let ok = match kind {
        "csv" => bytes.starts_with(b"\xef\xbb\xbf\"") && std::str::from_utf8(bytes).is_ok(),
        "json" => serde_json::from_slice::<serde_json::Value>(bytes).is_ok_and(|v| v.is_object()),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "webm" => bytes.starts_with(b"\x1a\x45\xdf\xa3"),
        _ => false,
    };
    if !ok {
        return Err(invalid("报告文件的格式无效。"));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn analytics_save(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    file: AnalyticsSave,
) -> AppResult<bool> {
    if window.label() != "library" {
        return Err(invalid("请从资料库保存分析结果。"));
    }
    super::cmd_library::ensure_unlocked(&state)?;
    validate_export(&file.format, &file.bytes)?;
    let name = format!(
        "WePulse-{}-{}.{}",
        if matches!(file.format.as_str(), "png" | "webm") {
            "回忆"
        } else {
            "联络分析"
        },
        Local::now().format("%Y%m%d-%H%M%S"),
        file.format
    );
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("保存分析结果")
        .add_filter("WePulse", &[&file.format])
        .set_file_name(name);
    let Some(path) = dialog.blocking_save_file() else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|_| invalid("请选择本地文件。"))?;
    if !path
        .extension()
        .and_then(|v| v.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(&file.format))
    {
        return Err(invalid("请保留文件的原始扩展名。"));
    }
    if current(&state, &file.query)?.signature != file.signature {
        return Err(invalid("消息或授权已变化，请重新分析后再保存。"));
    }
    let mut output = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&path)
        .map_err(|_| invalid("请选择一个可写入且未被使用的文件名。"))?;
    if let Err(err) = output
        .write_all(&file.bytes)
        .and_then(|_| output.sync_all())
    {
        drop(output);
        let _ = std::fs::remove_file(&path);
        return Err(err.into());
    }
    Ok(true)
}
