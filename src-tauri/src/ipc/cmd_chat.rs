use crate::{datasource::chat_file::{invalid,Batch}, error::AppResult, runtime::chat_watch::{self,Status}, state::AppState};
use tauri_plugin_dialog::DialogExt;
use serde::Serialize;

#[tauri::command(async)]
pub fn flow_watch(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>,
    op: String, port: Option<u16>, token: Option<String>, alias: Option<String>,
    ticket: Option<String>) -> AppResult<crate::runtime::flow_watch::View> {
    if window.label() != "settings" && !(window.label() == "island" && op == "status") { return Err(invalid("请从微信连接设置打开。")); }
    if op=="pickCopy" {
        let Some(folder)=window.dialog().file().set_parent(&window)
            .set_title("选择已授权的独立账号副本（含 db_storage）").blocking_pick_folder()
            else {return crate::runtime::flow_watch::run(&state,"status",None,None,None,None)};
        let path=folder.into_path().map_err(|_|invalid("请选择本机目录。"))?;
        return crate::util::run_blocking(|| crate::runtime::flow_watch::discover_copy(&state,ticket.as_deref().unwrap_or(""),path));
    }
    crate::util::run_blocking(|| crate::runtime::flow_watch::run(&state, &op, port,
        token.as_deref(), alias.as_deref(), ticket.as_deref()))
}

#[derive(Serialize)]
pub struct FileView {
    status: Status,
    batch: Option<Batch>,
    token: Option<String>,
}

#[tauri::command(async)]
pub fn chat_file(window:tauri::WebviewWindow,state:tauri::State<'_,AppState>,
    op:String,token:Option<String>,alias:Option<String>)->AppResult<FileView> {
    if !matches!(window.label(),"island"|"settings") {return Err(invalid("请从待办清单打开。"));}
    let mut picked=None;
    let mut grant=None;
    if op=="pick" {
        if let Some(f)=window.dialog().file().set_parent(&window)
            .add_filter("群聊天记录",&["zip","txt","json","jsonl"]).blocking_pick_file() {
            let (batch,id)=chat_watch::preview(&state,f.into_path().map_err(|_|invalid("请选择本机文件。"))?)?;
            picked=Some(batch);
            grant=id;
        }
    }
    let status=chat_watch::run(&state,if op=="pick" {"status"} else {&op},token.as_deref(),alias.as_deref())?;
    Ok(FileView{status,batch:picked,token:grant})
}
