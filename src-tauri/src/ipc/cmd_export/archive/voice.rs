use super::*;
use rusqlite::{OptionalExtension, Transaction};
use tauri::ipc::{InvokeBody, Request};

// WebView2 在本机解码并降采样。只接受 16 kHz、16 位单声道音频，最长两分钟。
#[tauri::command]
pub async fn library_transcribe(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: Request<'_>,
) -> AppResult<String> {
    static BUSY: Mutex<()> = Mutex::new(());
    let account = state.account();
    authorize(&state, &account)?;
    let InvokeBody::Raw(pcm) = request.body() else {
        return Err(invalid("无法识别音频数据"));
    };
    if window.label() != "library"
        || pcm.len() % 2 != 0
        || !(1600..=120 * 32000).contains(&pcm.len())
    {
        return Err(invalid("请从主窗口选择两分钟以内的语音"));
    }
    let audio = pcm.clone();
    let owner = account.clone();
    let text = tauri::async_runtime::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| invalid("已有语音正在转写，请稍后再试"))?;
        let state = window.state::<AppState>();
        authorize(&state, &owner)?;
        crate::platform::speech::recognize(&audio, || {
            state.locked.load(Ordering::Acquire) || state.account() != owner
        })
        .map_err(|_| {
            invalid("Windows 离线听写未能完成。请检查系统语音识别语言包，或手动填写文字。")
        })
    })
    .await
    .map_err(|_| invalid("语音转写中断，请重新尝试"))??;
    authorize(&state, &account)?;
    if text.trim().is_empty() {
        return Err(invalid(
            "未能识别出文字。请核对语音和系统识别语言，或手动填写。",
        ));
    }
    Ok(text)
}

pub(super) fn save(
    state: &AppState,
    account: &str,
    section: Section,
    handle: &str,
    text: &str,
) -> AppResult<()> {
    authorize(state, account)?;
    if text.chars().count() > 4000 || handle.len() > 64 {
        return Err(invalid("转写文字最多 4000 字"));
    }
    state.db.transaction(|tx| {
        let raw:Option<String> = tx.query_row(
            "SELECT a.record FROM library_media m JOIN library_archive a USING(account_id,section,entry_id)
             WHERE m.account_id=?1 AND m.section=?2 AND m.handle=?3",
             params![account,section.key(),handle],|r|r.get(0)).optional()?;
        let mut item:Entry = serde_json::from_str(&raw.ok_or_else(||invalid("附件已变更，请重新打开"))?)?;
        let file = item.media.iter_mut()
            .find(|m|m.handle==handle && m.mime.starts_with("audio/"))
            .ok_or_else(invalid_archive)?;
        file.transcript = text.trim().to_owned();
        let record = serde_json::to_string(&item)?;
        if record.len()>128*1024 {
            return Err(invalid("此条档案超过 128 KB，请缩短转写文字"));
        }
        if state.locked.load(Ordering::Acquire)||state.account()!=account {
            return Err(invalid("账号或锁定状态已变更"));
        }
        tx.execute("UPDATE library_archive SET record=?4,search=?5 WHERE account_id=?1 AND section=?2 AND entry_id=?3",
            params![account,section.key(),item.id,record,item.search_text()])?;
        Ok(())
    })
}

// 重复导入时按附件内容匹配，防止调换文件顺序后把人工校对文字贴到另一条语音。
pub(super) fn retain(
    tx: &Transaction<'_>,
    account: &str,
    section: Section,
    item: &mut Entry,
    content: &[Vec<u8>],
) -> AppResult<()> {
    let raw: String = tx.query_row(
        "SELECT record FROM library_archive WHERE account_id=?1 AND section=?2 AND entry_id=?3",
        params![account, section.key(), item.id],
        |r| r.get(0),
    )?;
    let old: Entry = serde_json::from_str(&raw)?;
    let mut used = HashSet::new();
    for prev in old.media.iter().filter(|m| !m.transcript.is_empty()) {
        let bytes: Vec<u8> = tx.query_row(
            "SELECT content FROM library_media WHERE account_id=?1 AND handle=?2",
            (account, &prev.handle),
            |r| r.get(0),
        )?;
        let i = content
            .iter()
            .enumerate()
            .find(|(i, b)| !used.contains(i) && **b == bytes)
            .map(|(i, _)| i)
            .ok_or_else(|| invalid("新档案缺少已有转写的语音，已保留原档案。"))?;
        used.insert(i);
        item.media[i].transcript = prev.transcript.clone();
    }
    if serde_json::to_vec(item)?.len() > 128 * 1024 {
        return Err(invalid("单条资料超过 128 KB。"));
    }
    Ok(())
}
