//! 完整主窗口和按消息位置分页的本机查询。查询结果与待办共用账户和会话边界。
use crate::error::{AppError, AppResult, ErrCode};
use crate::state::AppState;
use super::cmd_export::archive::links;
use crate::store::{
    db::Db,
    message_repo::{self, HISTORY_COLUMNS, HISTORY_SCOPE},
    settings_repo,
};
use rusqlite::{params_from_iter, types::Value};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub(super) mod cards;
mod calendar;
pub use calendar::*;

pub(super) fn ensure_access(state: &AppState) -> AppResult<()> {
    ensure_unlocked(state)?;
    if !settings_repo::get_bool_or(&state.db, crate::config::keys::NOTICE_WX, false)? {
        return Err(crate::datasource::chat_file::invalid(
            "请先确认微信读取范围",
        ));
    }
    Ok(())
}

pub fn ensure_unlocked(state: &AppState) -> AppResult<()> {
    if state.locked.load(std::sync::atomic::Ordering::Acquire) {
        return Err(AppError::new(ErrCode::Cancelled).detail("请先解锁 WePulse"));
    }
    Ok(())
}

/// 标题栏在 WebView 中绘制，系统模糊覆盖同一个窗口。
#[tauri::command]
pub fn library_glass(window: tauri::WebviewWindow, enabled: bool) -> bool {
    window.label() == "library" && crate::platform::win32::library_glass(&window, enabled)
}

#[tauri::command(async)]
pub fn library_open(app: AppHandle) -> AppResult<()> {
    open(&app)
}

pub fn open(app: &AppHandle) -> AppResult<()> {
    let state = app.state::<AppState>();
    if let Some(window) = app.get_webview_window("library") {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }
    let protected = settings_repo::get_bool_or(&state.db, "display.protect", false)?;
    let window = WebviewWindowBuilder::new(
        app,
        "library",
        WebviewUrl::App("index.html?win=library".into()),
    )
    .title("WePulse · 微信与待办")
    .decorations(false)
    .transparent(true)
    .inner_size(1180., 768.)
    .min_inner_size(760., 520.)
    .center()
    .visible(false)
    .build()?;
    if protected && window.set_content_protected(true).is_err() {
        tracing::warn!("主窗口录屏保护未生效");
    }
    window.show()?;
    window.set_focus()?;
    Ok(())
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    #[serde(flatten)]
    pub item: super::dto::MsgItemView,
    pub sender_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    pub mine: bool,
    pub type_code: i64,
    pub subtype: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<cards::MessageCard>,
    pub quoted_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<super::dto::MsgQuote>,
    pub starred: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment: Option<super::cmd_export::archive::links::Attachment>,
}

#[derive(Default, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageQuery {
    // 仅由主窗口入口开启。外部查询不能使用附件转写推断档案内容。
    #[serde(skip)]
    pub(super) local_media: bool,
    pub group_id: Option<String>,
    pub keyword: Option<String>,
    pub sender_id: Option<String>,
    pub category: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub before: Option<i64>,
    pub after: Option<i64>,
    pub around: Option<i64>,
    pub limit: Option<usize>,
    pub starred: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomPin {
    pub id: i64,
    pub group_id: String,
    pub sender: Option<String>,
    pub text: String,
    pub updated_at: String,
}

// 先找群置顶编号，再通过唯一键查本机消息。只取当前可读正文，不使用快照中的消息副本。
pub(super) fn room_pins(db: &Db, account: &str, group: &str) -> AppResult<Vec<RoomPin>> {
    db.with(|conn| {
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT msg.id,msg.group_id,msg.sender_name,
                    CASE WHEN msg.text_decoded THEN substr(msg.body,1,120) ELSE '' END,p.updated_at
             FROM library_room_pin p
             CROSS JOIN (SELECT {HISTORY_COLUMNS},account_id,server_id FROM msg) msg
             WHERE p.account_id=?1 AND p.room=?2 AND msg.dedupe_key='s:'||p.server_id
               AND msg.server_id=p.server_id AND msg.group_id=p.room AND msg.source='builtin'
               AND msg.withdraw_at IS NULL AND msg.is_system=0 AND {HISTORY_SCOPE}
             ORDER BY p.position"
        ))?;
        let rows = stmt.query_map((account,group), |r| Ok(RoomPin {
            id: r.get(0)?,
            group_id: r.get(1)?,
            sender: r.get(2)?,
            text: r.get(3)?,
            updated_at: crate::util::to_local_string(&r.get::<_,String>(4)?),
        }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Entry>,
    pub older: bool,
    pub newer: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pins: Vec<RoomPin>,
}

fn invalid() -> AppError {
    AppError::new(ErrCode::InvalidArg).detail("请检查消息范围和筛选条件")
}

#[tauri::command(async)]
pub fn library_page(window: tauri::WebviewWindow, state: State<'_, AppState>, query: PageQuery, include_pins: Option<bool>) -> AppResult<Page> {
    ensure_unlocked(&state)?;
    let account = state.account();
    ensure_access(&state)?;
    let query = PageQuery { local_media: window.label() == "library", ..query };
    let mut result = page(&state.db, &account, &query)?;
    if query.local_media && include_pins == Some(true) {
        if let Some(group) = query.group_id.as_deref().filter(|id| id.ends_with("@chatroom")) {
            result.pins = room_pins(&state.db, &account, group)?;
        }
    }
    ensure_access(&state)?;
    if account != state.account() {
        return Err(AppError::new(ErrCode::Cancelled));
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    pub name: String,
    pub member_count: Option<i64>,
    pub last_at: Option<String>,
    pub preview: String,
    pub latest_id: Option<i64>,
    pub mine: bool,
}

#[tauri::command(async)]
pub fn library_catalog(state: State<'_, AppState>) -> AppResult<Vec<Conversation>> {
    ensure_unlocked(&state)?;
    let account = state.account();
    if !settings_repo::get_bool_or(&state.db, crate::config::keys::NOTICE_WX, false)? {
        return Ok(Vec::new());
    }
    let result = catalog(&state.db, &account)?;
    ensure_access(&state)?;
    if state.account() != account {
        return Err(AppError::new(ErrCode::Cancelled));
    }
    ensure_unlocked(&state)?;
    Ok(result)
}

pub(super) fn catalog(db: &Db, account: &str) -> AppResult<Vec<Conversation>> {
    db.with(|conn| {
        let mut st = conn.prepare(
            "SELECT g.id,g.name,g.member_count,m.sent_at,
            CASE WHEN m.withdraw_at IS NOT NULL THEN '消息已撤回'
                 WHEN instr(m.text,char(10)||'[引用] ')>0 THEN substr(m.text,1,min(120,instr(m.text,char(10)||'[引用] ')-1))
                 ELSE substr(m.text,1,120) END,m.id,m.sender_id,
            (SELECT handle FROM library_avatar WHERE account_id=g.account_id AND room=g.id AND username=g.id)
            FROM chat_group g LEFT JOIN msg m ON m.id=(
                SELECT id FROM msg WHERE account_id=g.account_id AND group_id=g.id
                ORDER BY sent_at_utc DESC,id DESC LIMIT 1)
            WHERE g.account_id=?1 AND ?1<>'' AND g.selected=1 AND g.paused=0
                AND g.policy NOT IN ('paused','intelOnly')
            ORDER BY m.sent_at_utc DESC,m.id DESC,g.name,g.id")?;
        let rows = st.query_map([account], |r| Ok(Conversation {
            id:r.get(0)?,name:r.get(1)?,member_count:r.get(2)?,avatar:r.get(7)?,
            last_at:r.get::<_,Option<String>>(3)?.as_deref().map(crate::util::to_local_string),
            preview:r.get::<_,Option<String>>(4)?.unwrap_or_default(),latest_id:r.get(5)?,
            mine: crate::domain::attribution::is_account_sender(account,&r.get::<_,Option<String>>(6)?.unwrap_or_default())
        }))?;
        Ok(rows.collect::<Result<Vec<_>,_>>()?)
    })
}

#[tauri::command(async)]
pub fn library_star(state: State<'_, AppState>, id: i64, enabled: bool) -> AppResult<()> {
    ensure_access(&state)?;
    star(&state.db, &state.account(), id, enabled)
}

fn star(db: &Db, account: &str, id: i64, enabled: bool) -> AppResult<()> {
    db.transaction(|tx| {
        let sql = format!("SELECT EXISTS(SELECT 1 FROM msg WHERE {HISTORY_SCOPE} AND id=?2 AND withdraw_at IS NULL)");
        if !tx.query_row(&sql, (account,id), |r|r.get::<_,bool>(0))? {
            return Err(AppError::new(ErrCode::NotFound));
        }
        if enabled {
            tx.execute("INSERT OR IGNORE INTO library_star(account_id,msg_id,created_at) VALUES(?1,?2,?3)",
                (account,id,crate::util::now_utc()))?;
        } else {
            tx.execute("DELETE FROM library_star WHERE account_id=?1 AND msg_id=?2",(account,id))?;
        }
        Ok(())
    })
}

// 游标是可重新核验的本地消息 ID。相同发送时间的消息以行号稳定排序。
pub(super) fn page(db: &Db, account: &str, q: &PageQuery) -> AppResult<Page> {
    let limit = q.limit.unwrap_or(60).clamp(3, 200);
    let cursors = [q.before, q.after, q.around];
    if cursors.iter().flatten().count() > 1 {
        return Err(invalid());
    }
    db.with(|conn| {
        let mut conditions = String::new();
        let mut args: Vec<Value> = vec![account.to_owned().into()];
        let mut group = q.group_id.clone();
        let mut position = None;
        if let Some(id) = cursors.into_iter().flatten().next() {
            let sql = format!("SELECT sent_at_utc,group_id FROM msg WHERE {HISTORY_SCOPE} AND id=?2");
            let (time, chat): (String, String) = conn.query_row(&sql, (account,id), |r| Ok((r.get(0)?,r.get(1)?)))
                .map_err(|_| AppError::new(ErrCode::NotFound))?;
            if group.as_ref().is_some_and(|g| g != &chat) { return Err(invalid()); }
            position = Some((time,id));
            if q.around.is_some() { group=Some(chat); }
        }
        if let Some(chat) = &group {
            conditions.push_str(" AND group_id=?");
            args.push(chat.clone().into());
        }
        for (time, operator) in [(&q.from,">="),(&q.to,"<=")] {
            if let Some(t) = time {
                if crate::util::parse_iso_utc(t).is_none() { return Err(invalid()); }
                conditions.push_str(&format!(" AND sent_at_utc{operator}?"));
                args.push(crate::util::to_utc_string(t).into());
            }
        }
        if let Some(sender) = &q.sender_id {
            conditions.push_str(" AND sender_id=?");
            args.push(sender.clone().into());
        }
        if let Some(needle)=q.keyword.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            conditions.push_str(" AND withdraw_at IS NULL AND (instr(lower(body),lower(?))>0");
            args.push(needle.to_string().into());
            if q.local_media && matches!(q.category.as_deref(), None | Some("all" | "voice")) {
                let ids = links::transcript_hits(conn, account, group.as_deref(), needle)?;
                if !ids.is_empty() {
                    conditions.push_str(" OR (type_code=34 AND id IN (SELECT value FROM json_each(?)))");
                    args.push(serde_json::to_string(&ids)?.into());
                }
            }
            conditions.push(')');
        }
        if q.starred==Some(true) { conditions.push_str(" AND withdraw_at IS NULL AND starred"); }
        let category=match q.category.as_deref().unwrap_or("all") {
            "all" => "",
            "text" => "type_code=1 OR quote_msg_key IS NOT NULL",
            "photo" => "type_code=3",
            "video" => "type_code IN (43,62)",
            "media" => "type_code IN (3,43,62)",
            "voice" => "type_code=34",
            "emoji" => "type_code=47",
            "link" => "(type_code=49 AND type_full >> 32 IN (4,5)) OR instr(body,'https://')>0 OR instr(body,'http://')>0",
            "file" => "type_code=49 AND (type_full >> 32=6 OR body LIKE '[文件]%')",
            "place" => "type_code IN (42,48)",
            "payment" => "type_code=49 AND type_full >> 32 IN (2000,2001,2003)",
            "call" => "type_code IN (50,53)",
            "applet" => "type_code=49 AND (type_full >> 32 IN (33,36,44) OR body LIKE '[小程序]%')",
            "forward" => "type_code=49 AND (type_full >> 32=19 OR body LIKE '[聊天记录]%')",
            "withdrawn" => {conditions.push_str(" AND withdraw_at IS NOT NULL"); ""},
            _ => return Err(invalid()),
        };
        if !category.is_empty() { conditions.push_str(&format!(" AND withdraw_at IS NULL AND ({category})")); }
        let fetch = |cmp: &str, n: usize, asc: bool| -> AppResult<(Vec<Entry>,bool)> {
            let mut values=args.clone();
            let mut extra=conditions.clone();
            if let Some((time,id))=&position {
                extra.push_str(&format!(" AND (sent_at_utc,id) {cmp} (?,?)"));
                values.push(time.clone().into());
                values.push((*id).into());
            }
            let order=if asc { "ASC" } else { "DESC" };
            // 先分页，再关联同账号、同会话、同来源的原话。两边均用去除引用副本的正文。
            let sql = format!("SELECT p.*, q.id, q.sender_name,
                CASE WHEN q.text_decoded=1 AND q.is_system=0 THEN substr(q.body,1,120) END
                FROM (SELECT {HISTORY_COLUMNS},
                EXISTS(SELECT 1 FROM todo_source s JOIN todo t ON t.id=s.todo_id
                     WHERE s.msg_dedupe_key=msg.dedupe_key AND t.account_id=msg.account_id),
                EXISTS(SELECT 1 FROM library_star f WHERE f.account_id=msg.account_id AND f.msg_id=msg.id) AS starred
                FROM msg WHERE {HISTORY_SCOPE} {extra}
                ORDER BY sent_at_utc {order}, id {order} LIMIT {}) p
                LEFT JOIN (SELECT {HISTORY_COLUMNS}, account_id FROM msg) q
                  ON q.account_id=?1 AND q.group_id=p.group_id AND q.source=p.source
                 AND q.dedupe_key=p.quote_msg_key AND q.withdraw_at IS NULL AND p.withdraw_at IS NULL
                ORDER BY p.sent_at_utc {order},p.id {order}",n+1);
            let mut stmt=conn.prepare(&sql)?;
            let rows=stmt.query_map(params_from_iter(values), |r| {
                let m=message_repo::map_row(r)?;
                let mine=crate::domain::attribution::is_account_sender(account,m.sender_id.as_deref().unwrap_or_default());
                let visible=m.withdraw_at.is_none();
                let sender_name = r.get(19)?;
                Ok(Entry {
                    item:super::cmd_message::to_item(&m,r.get(16)?),
                    card:cards::decode(&m),
                    sender_id:m.sender_id, mine, type_code:m.type_code, subtype:m.type_full.map(|t|t>>32),
                    quoted_id:r.get(18)?,
                    quote:r.get::<_,Option<String>>(20)?.map(|text| super::dto::MsgQuote{sender_name,text}),
                    starred:visible && r.get::<_,bool>(17)?,
                    attachment:None,avatar:None,
                })
            })?;
            let mut items=rows.collect::<Result<Vec<_>,_>>()?;
            let more=items.len()>n;
            items.truncate(n);
            if asc { items.reverse(); }
            if q.local_media { links::attach(conn, account, &mut items)?; }
            Ok((items,more))
        };
        if let Some(id)=q.around {
            let (mut next,newer)=fetch(">",limit/2,true)?;
            let (prev,older)=fetch("<=",limit-next.len(),false)?;
            if prev.first().map(|v|v.item.id)!=Some(id) { return Err(AppError::new(ErrCode::NotFound)); }
            next.extend(prev);
            return Ok(Page {items:next,older,newer,pins:Vec::new()});
        }
        let forward=q.after.is_some();
        let (items,more)=fetch(if forward {">"} else {"<"},limit,forward)?;
        Ok(Page{items,pins:Vec::new(),older:forward||more,newer:q.before.is_some() || (forward&&more)})
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Db {
        let db = Db::in_memory().unwrap();
        db.with(|c| {
            c.execute_batch("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at)
            VALUES('work','a','团队',1,'',''),('quiet','a','暂停',0,'','');
            INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
            SELECT 'a','work','builtin','k'||value,'2026-03-02T12:00:00Z','2026-03-02T12:00:00Z','peer',1,'内容'||value,''
            FROM json_each('[1,2,3,4,5,6,7]');
            UPDATE msg SET group_id='quiet' WHERE id=4;
            UPDATE msg SET text='确认'||char(10)||'[引用] 隐藏正文',quote_msg_key='k2',type_code=49 WHERE id=7;
            UPDATE msg SET withdraw_at='now' WHERE id=2;")?;
            Ok(())
        }).unwrap();
        db
    }
    #[test]
    fn calendar_keeps_local_days_scoped_and_uses_stable_anchors() {
        let db = fixture();
        db.with(|c| {
            for (id, day) in [(7,"2026-02-28T23:59:59"),(6,"2026-03-01T00:00:00"),(5,"2026-04-01T00:00:00")] {
                c.execute("UPDATE msg SET sent_at_utc=?1,sent_at=?1 WHERE id=?2",(crate::util::to_utc_string(day),id))?;
            }
            Ok(())
        }).unwrap();
        let result = calendar::read(&db, "a", "work", "2026-03").unwrap();
        assert_eq!(result.earlier.as_deref(),Some("2026-02"));
        assert_eq!(result.later.as_deref(),Some("2026-04"));
        assert_eq!(result.days["2026-03-01"].first,6);
        let same_day=crate::util::local_date_of("2026-03-02T12:00:00Z").unwrap().to_string();
        assert_eq!((result.days[&same_day].first,result.days[&same_day].count),(1,2));
        assert!(calendar::read(&db,"a","quiet","2026-03").unwrap().days.is_empty());
        let hidden=calendar::read(&db,"b","work","2026-03").unwrap();
        assert!(hidden.days.is_empty() && hidden.earlier.is_none() && hidden.later.is_none());
        assert!(calendar::read(&db,"a","work","2026-13").is_err());
        db.with(|c| {c.execute("UPDATE chat_group SET paused=1",[])?;Ok(())}).unwrap();
        let paused=calendar::read(&db,"a","work","2026-03").unwrap();
        assert!(paused.days.is_empty() && paused.earlier.is_none() && paused.later.is_none());
    }
    #[test]
    fn quote_previews_are_scoped_and_never_copy_nested_or_withdrawn_text() {
        let db = fixture();
        db.with(|c| {
            c.execute_batch("UPDATE msg SET quote_msg_key='k7' WHERE id=6;
              UPDATE msg SET quote_msg_key='k4' WHERE id=5;
              UPDATE msg SET quote_msg_key='k1' WHERE id=2;
              UPDATE msg SET quote_msg_key='k1',source='import' WHERE id=3;")?;
            Ok(())
        }).unwrap();
        let result = page(&db,"a",&PageQuery::default()).unwrap();
        let reply = result.items.iter().find(|m| m.item.id==6).unwrap();
        assert_eq!(reply.quoted_id,Some(7));
        assert_eq!(reply.quote.as_ref().unwrap().text,"确认");
        assert!(result.items.iter().filter(|m| m.item.id!=6).all(|m| m.quote.is_none() && m.quoted_id.is_none()));
        assert!(!serde_json::to_string(&result).unwrap().contains("隐藏正文"));
    }
    #[test]
    fn page_boundaries_and_hidden_anchors() {
        let db = fixture();
        let q = PageQuery {
            limit: Some(3),
            ..Default::default()
        };
        let first = page(&db, "a", &q).unwrap();
        assert!(first.older);
        assert_eq!(
            first.items.iter().map(|m| m.item.id).collect::<Vec<_>>(),
            [7, 6, 5]
        );
        assert_eq!(first.items[0].item.text, "确认");
        assert!(first.items[0].quoted_id.is_none());
        let p = page(
            &db,
            "a",
            &PageQuery {
                before: Some(5),
                ..q
            },
        )
        .unwrap();
        assert_eq!(
            p.items.iter().map(|m| m.item.id).collect::<Vec<_>>(),
            [3, 2, 1]
        );
        assert!(!p.older && p.items[1].item.text.is_empty());
        for (account, id) in [("a", 4), ("b", 1)] {
            assert!(page(
                &db,
                account,
                &PageQuery {
                    around: Some(id),
                    ..Default::default()
                }
            )
            .is_err());
            assert!(star(&db, account, id, true).is_err());
        }
        assert_eq!(catalog(&db, "a").unwrap()[0].preview, "确认");
        assert!(catalog(&db, "b").unwrap().is_empty());
        let p = page(
            &db,
            "a",
            &PageQuery {
                around: Some(3),
                limit: Some(3),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            p.items.iter().map(|m| m.item.id).collect::<Vec<_>>(),
            [5, 3, 2]
        );
        assert!(p.older && p.newer);
    }
    #[test]
    fn saved_messages_respect_access_and_withdrawal() {
        let db = fixture();
        let q = PageQuery {
            starred: Some(true),
            ..Default::default()
        };
        star(&db, "a", 1, true).unwrap();
        assert_eq!(page(&db, "a", &q).unwrap().items.len(), 1);
        assert!(page(&db, "b", &q).unwrap().items.is_empty());
        db.with(|c| {
            c.execute("UPDATE msg SET withdraw_at='now' WHERE id=1", [])?;
            Ok(())
        })
        .unwrap();
        assert!(page(&db, "a", &q).unwrap().items.is_empty());
        assert!(star(&db, "a", 1, true).is_err());
    }
}
