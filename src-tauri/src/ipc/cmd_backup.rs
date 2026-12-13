//! 可迁移内容使用字段白名单。绝不执行文件提供的 SQL，也不导入读取与外发授权。
use crate::{config::keys, error::{AppError, AppResult, ErrCode}, state::AppState, store::Db};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};
use tauri_plugin_dialog::DialogExt;

const MAX_SIZE: u64 = 64 * 1024 * 1024;
const TABLES: &[(&str, &str)] = &[
    ("todo", "id,account_id,group_id,title,action_text,origin,owner_kind,owner_name,status,bucket,due_at_utc,due_at_local,due_has_clock,due_raw,remind_at_utc,postpone_until_utc,urgency,priority,must_read,model_confirmed,confidence,merge_key,dedupe_hash,sort_key,created_at,updated_at,done_at,done_by,last_action_at,archive_before,merged_into,closed_reason"),
    ("chat_group", "id,account_id,name,remark,member_count,paused,policy,my_aliases,first_seen_at,updated_at"),
    ("reject_rule", "id,account_id,group_id,kind,pattern,scope,created_at,revoked_at"),
    ("todo_source", "todo_id,msg_dedupe_key,role,sent_at_utc,added_at"),
];
const OPTIONS: &[&str] = &[keys::MY_ALIASES, keys::WORK_START, keys::OFF_WORK, keys::REDUCE_MOTION,
    keys::REMIND_LEAD, keys::DND_FROM, keys::DND_TO, keys::CAP_DAILY, keys::CAP_MONTHLY];

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {
    version: u32,
    tables: std::collections::BTreeMap<String, Vec<Vec<Value>>>,
    preferences: std::collections::BTreeMap<String, String>,
}

fn invalid(message: &str) -> AppError {
    let mut error = AppError::new(ErrCode::InvalidArg);
    error.user_message = message.to_owned();
    error
}

fn snapshot(db: &Db) -> AppResult<Backup> {
    db.transaction(|tx| {
        let mut tables = std::collections::BTreeMap::new();
        for &(table, fields) in TABLES {
            // 旧版本会把原文存入 action_text，降级时还会把前 40 字作为标题。
            // 保持 v1 的列顺序，导出前就剔除这些副本。手记和群任务分开处理。
            let projection = fields.split(',').map(|field| match (table, field) {
                ("todo", "action_text") => "CASE WHEN origin='manual' AND group_id IS NULL THEN action_text END",
                ("todo", "title") => "CASE WHEN origin='manual' AND group_id IS NULL THEN title
                    WHEN (model_confirmed=0 AND origin!='rebuilt')
                      OR (length(action_text)>0 AND (instr(title,action_text)>0 OR instr(action_text,title)>0))
                      OR EXISTS (SELECT 1 FROM todo_source s JOIN msg m ON m.id=s.msg_id
                        WHERE s.todo_id=todo.id AND length(m.text)>0 AND (instr(title,m.text)>0 OR instr(m.text,title)>0))
                      OR EXISTS (SELECT 1 FROM todo_source s WHERE s.todo_id=todo.id
                         AND length(s.quote_text)>0 AND (instr(title,s.quote_text)>0 OR instr(s.quote_text,title)>0))
                    THEN '群待办（请核对标题）' ELSE title END",
                ("todo", "due_raw") => "CASE WHEN origin='manual' AND group_id IS NULL THEN due_raw END",
                _ => field,
            }).collect::<Vec<_>>().join(",");
            let mut stmt = tx.prepare(&format!("SELECT json_array({projection}) FROM {table}"))?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            let mut values = Vec::new();
            for row in rows { values.push(serde_json::from_str(&row?)?); }
            tables.insert(table.to_owned(), values);
        }
        let mut preferences = std::collections::BTreeMap::new();
        let mut settings = tx.prepare("SELECT key,value FROM setting")?;
        for row in settings.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)))? {
            let (key,value) = row?;
            if OPTIONS.contains(&key.as_str()) { preferences.insert(key, value); }
        }
        Ok(Backup { version: 1, tables, preferences })
    })
}

fn restore(db: &Db, data: Backup) -> AppResult<usize> {
    let malformed = || invalid("文件不是有效的 WePulse 备份，未导入");
    if data.version != 1 || data.tables.len() != TABLES.len() { return Err(malformed()); }
    db.transaction(|tx| {
        let occupied: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM todo UNION ALL SELECT 1 FROM account UNION ALL SELECT 1 FROM chat_group UNION ALL SELECT 1 FROM reject_rule UNION ALL SELECT 1 FROM msg)", [], |row| row.get(0))?;
        if occupied { return Err(invalid("请在尚未添加待办、连接微信的新设备上恢复，已有内容不会被覆盖")); }
        for &(table, fields) in TABLES {
            let count = fields.split(',').count();
            let columns = (0..count).map(|i| format!("json_extract(?1,'$[{i}]')")).collect::<Vec<_>>().join(",");
            let mut stmt = tx.prepare(&format!("INSERT INTO {table}({fields}) SELECT {columns}"))?;
            for row in data.tables.get(table).ok_or_else(malformed)? {
                if row.len() != count || row.iter().any(|v| v.is_array() || v.is_object() || v.is_boolean()) { return Err(malformed()); }
                if table == "todo" && !row[0].as_str().is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')) { return Err(malformed()); }
                stmt.execute([serde_json::to_string(row)?]).map_err(|_| malformed())?;
            }
        }
        // 旧版群任务可能带入正文副本，恢复时同样排除。个人手记归本机。
        tx.execute("UPDATE todo SET action_text=NULL,due_raw=NULL WHERE origin!='manual' OR group_id IS NOT NULL", [])?;
        tx.execute("UPDATE todo SET account_id='local:manual' WHERE origin='manual' AND group_id IS NULL", [])?;
        let mut stmt = tx.prepare("INSERT OR REPLACE INTO setting(key,value,updated_at) VALUES(?1,?2,?3)")?;
        for (key,value) in data.preferences {
            if !OPTIONS.contains(&key.as_str()) { return Err(malformed()); }
            if [keys::CAP_DAILY,keys::CAP_MONTHLY,keys::REMIND_LEAD].contains(&key.as_str()) &&
                !value.parse::<i64>().is_ok_and(|n| (0..=1000000).contains(&n)) {return Err(malformed());}
            stmt.execute([&key, &value, &crate::util::now_utc()])?;
        }
        for (key,value) in [(keys::NOTICE_WX,"0"),(keys::NOTICE_MODEL,"0"),(keys::READ_MODE,"manual"),(keys::ONBOARD_DONE,"0"),(keys::ONBOARD_STEP,"0"),(keys::LOCAL_LIST,"1"),(keys::REMIND_ENABLED,"0")] {
            stmt.execute([key,value,&crate::util::now_utc()])?;
        }
        Ok(data.tables["todo"].len())
    })
}

#[tauri::command(async)]
pub fn backup_transfer(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>, restore_file: bool) -> AppResult<Option<usize>> {
    if window.label() != "settings" { return Err(invalid("请从设置打开备份")); }
    let dialog = window.dialog().file().set_parent(&window).add_filter("WePulse", &["wepulse"]);
    if restore_file {
        let Some(file) = dialog.blocking_pick_file() else {return Ok(None)};
        let mut bytes = Vec::new();
        std::fs::File::open(file.into_path().map_err(|_| invalid("请选择本地文件"))?)?.take(MAX_SIZE+1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_SIZE {return Err(invalid("备份超过 64 MB，未导入"));}
        let data = serde_json::from_slice(&bytes).map_err(|_| invalid("无法识别此备份，未写入任何内容"))?;
        let count = restore(&state.db, data)?;
        super::emit_todos_changed(&state,"restore");
        if let Some(app) = state.app() { super::emit_or_log(&app, "wp://settings-changed", ()); }
        Ok(Some(count))
    } else {
        let name = format!("WePulse-{}.wepulse", chrono::Local::now().format("%Y%m%d-%H%M%S"));
        let Some(file) = dialog.set_file_name(name).blocking_save_file() else {return Ok(None)};
        let path = file.into_path().map_err(|_| invalid("请选择本地文件"))?;
        let data = snapshot(&state.db)?;
        let bytes = serde_json::to_vec(&data)?;
        if bytes.len() as u64 > MAX_SIZE {return Err(invalid("备份超过 64 MB，未写入文件"));}
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_| invalid("请选择可写入且尚未使用的文件名"))?;
        if let Err(error) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(error.into());
        }
        Ok(Some(data.tables["todo"].len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 群原文与降级标题不进入备份且保留手记() {
        let db = Db::in_memory().unwrap();
        db.with(|conn| {
            for (id,origin,group,title,note,confirmed) in [
                ("a","assigned",Some("g"),"核对报价","private-automatic",1),
                ("b","myPromise",Some("g"),"private-fallback","private-fallback extra",0),
                ("c","rebuilt",Some("g"),"private-rebuilt","private-rebuilt",0),
                ("d","manual",None,"个人清单","保留笔记",0),
            ] {
                conn.execute("INSERT INTO todo(id,account_id,group_id,title,action_text,origin,owner_kind,status,bucket,dedupe_hash,model_confirmed,created_at,updated_at,last_action_at)
                VALUES(?1,'a',?2,?3,?4,?5,'me','open','mine',?1,?6,'now','now','now')",
                    rusqlite::params![id,group,title,note,origin,confirmed])?;
            }
            Ok(())
        }).unwrap();
        let data = snapshot(&db).unwrap();
        let text = serde_json::to_string(&data).unwrap();
        assert!(!text.contains("private-"));
        assert!(text.contains("核对报价") && text.contains("保留笔记"));
        let dest = Db::in_memory().unwrap();
        assert_eq!(restore(&dest, data).unwrap(), 4);
        assert!(crate::store::todo_repo::require(&dest,"a").unwrap().action_text.is_none());
        assert_eq!(crate::store::todo_repo::require(&dest,"d").unwrap().action_text.as_deref(),Some("保留笔记"));
    }

    #[test]
    fn 迁移仅保留白名单且坏文件整批回滚() {
        let src = Db::in_memory().unwrap();
        src.with(|conn| {
            conn.execute_batch("INSERT INTO setting VALUES('privacy.wxRiskAccepted','1','now'),('advanced.baseUrl','sensitive-url','now'),('reminders.offWork','18:30','now');
                INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at) VALUES('g','a','群',1,'now','now');
                INSERT INTO todo(id,account_id,title,origin,owner_kind,status,bucket,dedupe_hash,created_at,updated_at,last_action_at) VALUES('t','a','开会','manual','me','open','mine','h','now','now','now');
                INSERT INTO reject_rule(id,account_id,kind,pattern,created_at) VALUES('r','a','not_mine_msg','s:1','now');
                INSERT INTO todo_source(todo_id,msg_dedupe_key,role,quote_text,added_at) VALUES('t','s:1','primary','sensitive-quote','now');")?;
            Ok(())
        }).unwrap();
        let text = serde_json::to_string(&snapshot(&src).unwrap()).unwrap();
        assert!(!text.contains("sensitive") && !text.contains("wxRiskAccepted"));
        let dest = Db::in_memory().unwrap();
        let mut broken = snapshot(&src).unwrap();
        broken.preferences.insert(keys::NOTICE_MODEL.into(),"1".into());
        assert!(restore(&dest, broken).is_err());
        assert_eq!(restore(&dest, serde_json::from_str(&text).unwrap()).unwrap(),1);
        assert!(restore(&dest, snapshot(&src).unwrap()).is_err());
        assert!(crate::store::group_repo::selected(&dest).unwrap().is_empty());
        assert_eq!(crate::store::rule_repo::active(&dest).unwrap().len(),1);
        assert_eq!(crate::store::settings_repo::get(&dest,keys::OFF_WORK).unwrap().unwrap(),"18:30");
    }
}
