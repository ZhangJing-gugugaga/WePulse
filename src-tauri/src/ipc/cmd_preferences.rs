//! 主窗口账号和新消息提醒。只切换 WePulse 已登记的本机资料，不改变微信登录。
use crate::{
    config::keys,
    datasource::chat_file::{digest, invalid},
    domain::{
        attribution::is_account_sender,
        notify_rules::{self, ReminderConfig},
    },
    error::AppResult,
    state::AppState,
    store::{account_repo, group_repo, message_repo::HISTORY_SCOPE, settings_repo},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Emitter, Manager, State};

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Alerts {
    enabled: bool,
    only: bool,
    groups: Vec<String>,
}

pub(super) fn select_known(state: &AppState, id: &str) -> AppResult<()> {
    super::cmd_library::ensure_unlocked(state)?;
    if id.is_empty() || !account_repo::list(&state.db)?.iter().any(|r| r.id == id) {
        return Err(invalid("找不到此账号"));
    }
    let read = state.read.lock().map_err(|_| invalid("读取状态不可用"))?;
    let previous = state.account();
    if previous != id && read.running {
        return Err(invalid("读取中，请稍后再切换账号"));
    }
    settings_repo::set(&state.db, "account.current", id)?;
    if previous == id {
        return Ok(());
    }
    super::cmd_integration::stop(state);
    state.set_account(id);
    drop(read);
    if let Some(app) = state.app() {
        for (label, w) in app.webview_windows() {
            if label.starts_with("note-") {
                let _ = w.hide();
                let _ = w.destroy();
            }
        }
        // 路由收到账号变更会重建各窗口的 Store，旧订阅在这里已开始释放。
        // 不再紧接着给上一账号的监听器发送重复的待办刷新。
        let _ = app.emit("wp://account-changed", ());
        super::cmd_lock::show_notes(state);
    }
    Ok(())
}
pub(super) fn token(id: &str) -> String {
    digest(format!("profile:{id}").as_bytes())
}
fn key(id: &str) -> String {
    format!("message.alert.{}", token(id))
}
fn read_alerts(state: &AppState, id: &str) -> AppResult<Alerts> {
    let Some(value) = settings_repo::get(&state.db, &key(id))? else {
        return Ok(Alerts::default());
    };
    Ok(serde_json::from_str(&value)?)
}
fn preferences(
    state: &AppState,
    selected: Option<String>,
    alerts: Option<Alerts>,
    current: Option<String>,
) -> AppResult<Value> {
    super::cmd_library::ensure_unlocked(state)?;
    let profiles = account_repo::list(&state.db)?;
    if let Some(choice) = selected {
        let chosen = profiles
            .iter()
            .find(|a| token(&a.id) == choice)
            .ok_or_else(|| invalid("请选择本机已登记的账号"))?;
        select_known(state, &chosen.id)?;
    }
    let account = state.account();
    let allowed: std::collections::HashSet<_> = group_repo::selected_for(&state.db, &account)?
        .into_iter()
        .map(|g| g.id)
        .collect();
    let mut config = read_alerts(state, &account)?;
    config.groups.retain(|id| allowed.contains(id));
    if let Some(mut a) = alerts {
        if account.is_empty()
            || current.as_deref() != Some(token(&account).as_str())
            || a.groups.iter().any(|g| !allowed.contains(g))
        {
            return Err(invalid("账号或会话范围已变化，请重新选择"));
        }
        a.groups.sort();
        a.groups.dedup();
        if a.enabled && a.only && a.groups.is_empty() {
            return Err(invalid("请至少选择一个接收通知的会话"));
        }
        settings_repo::set(&state.db, &key(&account), &serde_json::to_string(&a)?)?;
        config = a;
    }
    let accounts: Vec<_> = profiles
        .into_iter()
        .map(|r| {
            json!({
                "key":token(&r.id),"label":account_repo::mask_id(&r.id),"lastAt":r.last_ok_read_at,
                "current":r.id==account
            })
        })
        .collect();
    super::cmd_library::ensure_unlocked(state)?;
    if account != state.account() {
        return Err(invalid("账号已切换，请重新打开"));
    }
    Ok(json!({"accounts":accounts,"alerts":config}))
}
#[tauri::command(async)]
pub fn library_preferences(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    selected: Option<String>,
    alerts: Option<Alerts>,
    current: Option<String>,
) -> AppResult<Value> {
    if window.label() != "library" {
        return Err(invalid("请从主窗口访问账号设置"));
    }
    preferences(&state, selected, alerts, current)
}

pub(crate) fn notice_cursor(state: &AppState, account: &str) -> AppResult<Option<i64>> {
    if !read_alerts(state, account)?.enabled {
        return Ok(None);
    }
    state.db.with(|c| {
        Ok(Some(c.query_row(
            "SELECT COALESCE(MAX(id),0) FROM msg",
            [],
            |r| r.get(0),
        )?))
    })
}

fn incoming(state: &AppState, account: &str, cursor: i64) -> AppResult<(usize, usize)> {
    let db = &state.db;
    let config = read_alerts(state, account)?;
    let dnd = ReminderConfig {
        dnd_from: settings_repo::get(db, keys::DND_FROM)?,
        dnd_to: settings_repo::get(db, keys::DND_TO)?,
        ..Default::default()
    };
    if account != state.account()
        || super::cmd_lock::is_locked(state)
        || !config.enabled
        || !settings_repo::get_bool_or(db, keys::NOTICE_WX, false)?
        || crate::runtime::notify_service::is_paused(
            settings_repo::get(db, keys::NOTIFY_PAUSED_UNTIL)?.as_deref(),
        )
        || notify_rules::in_dnd(&dnd, &chrono::Local::now().format("%H:%M").to_string())
    {
        return Ok((0, 0));
    }
    let set: std::collections::HashSet<_> = config.groups.into_iter().collect();
    db.with(|c|{
        let mut stmt=c.prepare(&format!("SELECT group_id,sender_id FROM msg WHERE {HISTORY_SCOPE} AND id>?2
            AND source='builtin' AND is_system=0 AND is_pat=0 AND withdraw_at IS NULL AND sender_id IS NOT NULL AND sender_id!=''"))?;
        let rows=stmt.query_map((account,cursor),|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?;
        let mut chats=std::collections::HashSet::new();
        let mut total=0;
        for item in rows{
            let (group,sender)=item?;
            if set.contains(&group)==config.only && !is_account_sender(account,&sender){
                chats.insert(group);total+=1;
            }
        }
        Ok((total,chats.len()))
    })
}

pub(crate) fn notify_new(state: &AppState, account: &str, cursor: i64) -> AppResult<()> {
    let (total, chats) = incoming(state, account, cursor)?;
    if total > 0 && account == state.account() && !super::cmd_lock::is_locked(state) {
        if let Some(app) = state.app() {
            crate::platform::notify::toast(
                &app,
                "WePulse · 新消息",
                &format!("{chats} 个会话有 {total} 条新消息"),
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profiles_reopen_and_notifications_follow_current_scope() {
        let state = AppState::new(
            crate::store::Db::in_memory().unwrap(),
            crate::config::Preset::load().unwrap(),
            std::env::temp_dir(),
        );
        for id in ["test_account_one", "test_account_two"] {
            account_repo::upsert(&state.db, id, "", None, None).unwrap();
        }
        settings_repo::set_bool(&state.db, keys::NOTICE_WX, true).unwrap();
        let first = "test_account_one";
        let config = Alerts {
            enabled: true,
            only: true,
            groups: vec!["a".into()],
        };
        select_known(&state, first).unwrap();
        assert!(preferences(&state, None, Some(config.clone()), Some(token(first))).is_err());
        state.db.with(|c|{
            c.execute_batch("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at)
                VALUES ('a','test_account_one','a',1,'',''),('b','test_account_one','b',1,'','');
                INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,type_code,text,inserted_at)
                VALUES ('test_account_one','a','builtin','a','','','peer',1,'x',''),
                       ('test_account_one','a','builtin','b','','','test_account_one',1,'x',''),
                       ('test_account_one','b','builtin','c','','','peer',1,'x','')")?;Ok(())
        }).unwrap();
        let response = preferences(&state, None, Some(config.clone()), Some(token(first))).unwrap();
        assert!(!response.to_string().contains(first));
        assert_eq!(incoming(&state, first, 0).unwrap(), (1, 1));
        assert_eq!(
            incoming(
                &state,
                first,
                notice_cursor(&state, first).unwrap().unwrap()
            )
            .unwrap(),
            (0, 0)
        );
        let second = "test_account_two";
        preferences(&state, Some(token(second)), None, None).unwrap();
        assert_eq!(incoming(&state, first, 0).unwrap(), (0, 0));
        assert!(!read_alerts(&state, second).unwrap().enabled);
        assert_eq!(
            account_repo::current(&state.db).unwrap().unwrap().id,
            second
        );
        assert!(preferences(&state, None, Some(config), Some(token(first))).is_err());
        assert!(preferences(&state, Some("unknown".into()), None, None).is_err());
    }
}
