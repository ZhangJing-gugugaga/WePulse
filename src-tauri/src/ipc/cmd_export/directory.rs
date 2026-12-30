//! 本机通讯录独立于会话和待办。只有用户在主窗口确认才刷新，失效或切换授权时回滚。
use super::*;
use crate::datasource::wechat::extract::directory;
use std::collections::HashSet;

fn rooms(conn: &rusqlite::Connection, account: &str) -> AppResult<HashSet<String>> {
    let mut q = conn.prepare(
        "SELECT id FROM chat_group WHERE account_id=?1 AND id LIKE '%@chatroom'
        AND selected=1 AND paused=0 AND policy NOT IN ('paused','intelOnly')",
    )?;
    let result = q
        .query_map([account], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(result)
}

pub(super) fn replace(
    state: &AppState,
    account: &str,
    files: Option<&[PathBuf]>,
) -> AppResult<Value> {
    authorize(state, account)?;
    let allowed = state.db.with(|db| rooms(db, account))?;
    let directory::Snapshot { entries, pins } = match files {
        Some(paths) => directory::read(paths, &allowed)?,
        None => directory::Snapshot::default(),
    };
    let updated = now_utc();
    let mut contacts = 0;
    let mut groups = HashSet::new();
    state.db.transaction(|tx|{
        let valid=||->AppResult<()> {
            let accepted:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM setting WHERE key=?1 AND lower(value) IN ('1','true'))",[keys::NOTICE_WX],|r|r.get(0))?;
            if !accepted || state.account()!=account || crate::ipc::cmd_lock::is_locked(state) || rooms(tx,account)?!=allowed {
                return Err(invalid("账号或授权有变化，请重新确认"));
            }
            Ok(())
        };
        valid()?;
        if files.is_none() {
            crate::ipc::cmd_preferences::clear_mute(tx, account, &updated)?;
        }
        tx.execute("DELETE FROM library_room_pin WHERE account_id=?1",[account])?;
        let mut pin = tx.prepare("INSERT INTO library_room_pin(account_id,room,server_id,position,updated_at)
            VALUES (?1,?2,?3,?4,?5)")?;
        for (room, ids) in pins {
            for (position, id) in ids.iter().enumerate() {
                pin.execute((account,&room,id,position,&updated))?;
            }
        }
        tx.execute("DELETE FROM library_directory WHERE account_id=?1",[account])?;
        let mut insert=tx.prepare("INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at,notice_flag)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)")?;
        for ((room,id),e) in &entries{
            if room.is_empty(){contacts+=1;}else{groups.insert(room);}
            insert.execute(rusqlite::params![account,room,id,e.name,e.kind,e.nickname,e.remark,e.alias,e.room_name,updated,e.notice_flag])?;
        }
        valid()
    })?;
    crate::ipc::cmd_integration::refresh_push_scope(state, account);
    Ok(json!({"contacts":contacts,"members":entries.len()-contacts,"groups":groups.len()}))
}

#[tauri::command(async)]
pub fn library_directory(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    action: String,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请在主窗口中打开通讯录"));
    }
    let account = state.account();
    authorize(&state, &account)?;
    static SYNC: Mutex<()> = Mutex::new(());
    let _guard = SYNC
        .try_lock()
        .map_err(|_| invalid("通讯录正在更新，请稍后再试"))?;
    match action.as_str() {
        "refresh" => crate::util::run_blocking(|| {
            crate::ipc::cmd_group::with_contact_snapshot(&state, |_, owner, files| {
                if owner != account {
                    return Err(invalid("微信账号已变化，请重新确认"));
                }
                replace(&state, &account, Some(&files))
            })
        }),
        "clear" => replace(&state, &account, None),
        _ => Err(invalid("请选择更新或清除本机通讯录")),
    }
}
