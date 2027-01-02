//! 会话头像只从授权联系人快照中匹配。检查阶段不联网，地址只在本次操作的内存中保留。
use super::{cmd_export::archive, cmd_group, cmd_integration, cmd_library};
use crate::{
    datasource::{chat_file::invalid, wechat::extract::directory},
    domain::attribution::is_account_sender,
    error::{AppError, AppResult},
    state::AppState,
};
use reqwest::blocking::Client;
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    io::Read,
    time::{Duration, Instant},
};
use uuid::Uuid;

#[cfg(test)]
mod tests;

const HOST: &str = "wx.qlogo.cn";
const LIMIT: usize = 256 * 1024;

pub(crate) struct Plan {
    id: String,
    account: String,
    room: String,
    pending: Vec<(String, String, Option<i64>)>,
    touched: Instant,
    busy: bool,
    client: Option<Client>,
}

pub(crate) fn clear(state: &AppState) {
    if let Ok(mut plan) = state.avatars.lock() {
        *plan = None;
    }
}

fn changed() -> AppError {
    invalid("头像来源或授权已变化，请重新检查。")
}

fn address(raw: &str) -> Option<String> {
    let tail = raw
        .strip_prefix("https://wx.qlogo.cn/mmhead/")
        .or_else(|| raw.strip_prefix("http://wx.qlogo.cn/mmhead/"))?;
    if tail.len() > 2048
        || tail.split('/').any(|part| {
            part.is_empty()
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
    {
        return None;
    }
    Some(format!("https://{HOST}/mmhead/{tail}"))
}

fn authorize(state: &AppState, account: &str, room: &str) -> AppResult<()> {
    cmd_library::ensure_access(state)?;
    if account.is_empty()
        || account != state.account()
        || !state.db.with(|db| {
            Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM chat_group WHERE account_id=?1 AND id=?2
         AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly'))",
                (account, room),
                |r| r.get::<_, bool>(0),
            )?)
        })?
    {
        return Err(changed());
    }
    Ok(())
}

fn missing(db: &Connection, account: &str, room: &str) -> AppResult<BTreeMap<String, Option<i64>>> {
    // 每位发言人仅保留一条可见原话的编号，下载时按行号复核，避免逐人重扫会话。
    let mut stmt = db.prepare(
        "SELECT sender_id,MAX(id) FROM msg WHERE account_id=?1 AND group_id=?2
         AND source='builtin' AND withdraw_at IS NULL AND is_system=0 AND sender_id IS NOT NULL
         AND length(sender_id) BETWEEN 1 AND 512 GROUP BY sender_id",
    )?;
    let mut users = BTreeMap::from([(room.to_owned(), None)]);
    for row in stmt.query_map((account, room), |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
    })? {
        let (id, source) = row?;
        if is_account_sender(account, &id)
            || (room.ends_with("@chatroom") && id != "unknown" && !id.ends_with("@chatroom"))
        {
            users.insert(id, Some(source));
        }
    }
    users.retain(|id, _| !id.trim().is_empty());
    let mut known =
        db.prepare("SELECT username FROM library_avatar WHERE account_id=?1 AND room=?2")?;
    for row in known.query_map((account, room), |r| r.get::<_, String>(0))? {
        let id = row?;
        if id == account {
            users.retain(|u, _| !is_account_sender(account, u));
        }
        users.remove(&id);
    }
    Ok(users)
}

fn preview(
    state: &AppState,
    account: &str,
    room: &str,
    lookup: impl FnOnce(&HashSet<String>) -> AppResult<BTreeMap<String, String>>,
) -> AppResult<Value> {
    authorize(state, account, room)?;
    // 先占位再读快照。期间切换账号、清空档案或重新检查都会使旧结果失效。
    let id = Uuid::new_v4().to_string();
    *state.avatars.lock().map_err(|_| changed())? = Some(Plan {
        id: id.clone(),
        account: account.to_owned(),
        room: room.to_owned(),
        pending: Vec::new(),
        touched: Instant::now(),
        busy: true,
        client: None,
    });
    let build = || -> AppResult<_> {
        let users = state.db.with(|db| missing(db, account, room))?;
        let mut pending = Vec::new();
        if !users.is_empty() {
            for (user, raw) in lookup(&users.keys().cloned().collect())? {
                if let (Some(source), Some(url)) = (users.get(&user), address(&raw)) {
                    pending.push((user, url, *source));
                }
            }
        }
        authorize(state, account, room)?;
        Ok((users.len(), pending))
    };
    let checked = build();
    let mut slot = state.avatars.lock().map_err(|_| changed())?;
    if !slot.as_ref().is_some_and(|p| p.id == id) {
        return Err(changed());
    }
    let mut plan = slot.take().ok_or_else(changed)?;
    let (missing, pending) = checked?;
    let mut result = json!({"missing":missing,"count":pending.len(),"host":HOST});
    if !pending.is_empty() {
        result["ticket"] = json!(id);
        plan.pending = pending;
        plan.touched = Instant::now();
        plan.busy = false;
        *slot = Some(plan);
    }
    Ok(result)
}

fn fetch(
    client: &mut Option<Client>,
    url: &str,
    current: &dyn Fn() -> AppResult<bool>,
) -> AppResult<Option<Vec<u8>>> {
    let unavailable = || invalid("无法连接微信头像服务，请稍后重试。");
    if client.is_none() {
        *client = Some(cmd_integration::public_client(HOST).map_err(|_| unavailable())?);
    }
    if !current()? {
        return Ok(None);
    }
    let response = client
        .as_ref()
        .ok_or_else(unavailable)?
        .get(url)
        .timeout(Duration::from_secs(10))
        .send()
        .map_err(|_| unavailable())?;
    if response.status().is_server_error() || response.status().as_u16() == 429 {
        return Err(unavailable());
    }
    if response.status().as_u16() != 200
        || response
            .content_length()
            .is_some_and(|size| size > LIMIT as u64)
    {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    response
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unavailable())?;
    Ok(Some(bytes))
}

fn valid_image(data: &[u8]) -> Option<&'static str> {
    if data.len() > LIMIT {
        return None;
    }
    let mime = archive::media_type(data)?;
    if !mime.starts_with("image/") {
        return None;
    }
    let decoder = cmd_integration::image_decoder(data).ok()?;
    if !(1..=2048).contains(&decoder.PixelWidth().ok()?)
        || !(1..=2048).contains(&decoder.PixelHeight().ok()?)
    {
        return None;
    }
    decoder.GetSoftwareBitmapAsync().ok()?.join().ok()?;
    Some(mime)
}

fn next(
    state: &AppState,
    ticket: &str,
    download: impl FnOnce(
        &mut Option<Client>,
        &str,
        &dyn Fn() -> AppResult<bool>,
    ) -> AppResult<Option<Vec<u8>>>,
) -> AppResult<Value> {
    let (account, room, user, url, source, mut client) = {
        let mut slot = state.avatars.lock().map_err(|_| changed())?;
        let plan = slot
            .as_mut()
            .filter(|p| p.id == ticket && !p.busy && p.touched.elapsed() < Duration::from_secs(300))
            .ok_or_else(changed)?;
        let (user, url, source) = plan.pending.pop().ok_or_else(changed)?;
        plan.busy = true;
        (
            plan.account.clone(),
            plan.room.clone(),
            user,
            url,
            source,
            plan.client.take(),
        )
    };
    let result = (|| {
        let key = if is_account_sender(&account, &user) {
            &account
        } else {
            &user
        };
        let eligible = |db: &Connection| -> AppResult<bool> {
            Ok(db.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM library_avatar WHERE account_id=?1 AND room=?2 AND username=?3)
                 AND (?4=?2 OR EXISTS(SELECT 1 FROM msg WHERE id=?5 AND account_id=?1 AND group_id=?2 AND sender_id=?4
                 AND source='builtin' AND withdraw_at IS NULL AND is_system=0))",
                params![account,room,key,user,source],|r|r.get(0))?)
        };
        let current = || {
            authorize(state, &account, &room)?;
            if !state
                .avatars
                .lock()
                .map_err(|_| changed())?
                .as_ref()
                .is_some_and(|p| p.id == ticket)
            {
                return Err(changed());
            }
            state.db.with(eligible)
        };
        if !current()? {
            return Ok(false);
        }
        let Some(data) = download(&mut client, &url, &current)? else {
            return Ok(false);
        };
        let Some(mime) = valid_image(&data) else {
            return Ok(false);
        };
        authorize(state, &account, &room)?;
        state.db.transaction(|tx|{
            let guard=state.avatars.lock().map_err(|_|changed())?;
            if !guard.as_ref().is_some_and(|p|p.id==ticket) || state.account()!=account || super::cmd_lock::is_locked(state) {return Err(changed());}
            if !eligible(tx)? {return Ok(false);}
            let saved=tx.execute(
                "INSERT OR IGNORE INTO library_avatar(account_id,room,username,handle,mime,content)
                 SELECT ?1,?2,?3,?4,?5,?6 FROM chat_group WHERE account_id=?1 AND id=?2
                 AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly')
                 AND EXISTS(SELECT 1 FROM setting WHERE key=?7 AND lower(value) IN ('1','true'))
                 AND (SELECT COALESCE(SUM(length(content)),0) FROM library_avatar WHERE account_id=?1 AND room=?2)
                     +length(?6)<=12582912",
                params![account,room,key,Uuid::new_v4().to_string(),mime,data,crate::config::keys::NOTICE_WX])?;
            Ok(saved==1)
        })
    })();
    let mut slot = state.avatars.lock().map_err(|_| changed())?;
    let plan = slot
        .as_mut()
        .filter(|p| p.id == ticket)
        .ok_or_else(changed)?;
    if result.is_err() || plan.pending.is_empty() {
        *slot = None;
    } else {
        plan.client = client;
        plan.touched = Instant::now();
        plan.busy = false;
    }
    Ok(json!({"saved":result?}))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Check { room: String },
    Download { ticket: String, consent: bool },
    Cancel { ticket: String },
}

#[tauri::command(async)]
pub(crate) fn library_avatars(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    request: Request,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请从主窗口查看会话头像。"));
    }
    cmd_library::ensure_access(&state)?;
    let account = state.account();
    crate::util::run_blocking(|| match request {
        Request::Check { room } => preview(&state, &account, &room, |wanted| {
            cmd_group::with_contact_snapshot(&state, |_, owner, files| {
                if owner != account {
                    return Err(changed());
                }
                directory::small_avatars(&files, wanted)
            })
        }),
        Request::Download {
            ticket,
            consent: true,
        } => next(&state, &ticket, fetch),
        Request::Download { .. } => Err(changed()),
        Request::Cancel { ticket } => {
            let mut slot = state.avatars.lock().map_err(|_| changed())?;
            if slot.as_ref().is_some_and(|p| p.id == ticket) {
                *slot = None;
            }
            Ok(Value::Null)
        }
    })
}
