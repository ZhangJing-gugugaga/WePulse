//! 单独授权的本机数据副本。目录选择不代表微信已登录，不接管微信直读。
use crate::{
    datasource::{
        chat_file::{digest, invalid},
        wechat::{extract, probe, snapshot, WeChatProbe},
        weflow::Scope,
    },
    domain::model::{RawMessage, ReadRequest},
    error::{AppResult, ErrCode},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

const CHANGED: &str = "副本目录或文件已被替换，请核对账号后重新连接。";
const UNAVAILABLE: &str = "无法访问副本，请恢复原目录后重试。";

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct CopySource {
    path: PathBuf,
    choice: String,
    identity: String,
    pub stamp: Option<String>,
}

pub(crate) struct OpenCopy {
    _snapshot: snapshot::Snapshot,
    files: Vec<PathBuf>,
    contacts: extract::Contacts,
    pub groups: Vec<Scope>,
    pub stamp: String,
}

fn check_local(path: &Path) -> AppResult<()> {
    if !probe::local_path(path) {
        return Err(invalid("请选择本机磁盘上的副本。"));
    }
    for part in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        if part
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("xwechat_files"))
        {
            return Err(invalid("请选另存的账号副本，不能选择微信正在使用的目录。"));
        }
        let m = fs::symlink_metadata(part).map_err(|_| invalid(UNAVAILABLE))?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return Err(invalid("请选择实际目录，不支持链接或挂载点。"));
            }
        }
        if m.is_symlink() {
            return Err(invalid(CHANGED));
        }
    }
    Ok(())
}

impl CopySource {
    pub fn new(account: &Path, choice: &str, path: PathBuf) -> AppResult<Self> {
        check_local(&path)?;
        if path.file_name() != account.file_name() || path == account {
            return Err(invalid(
                "请选择与所选账号目录同名、包含 db_storage 的独立副本。",
            ));
        }
        let mut copy = Self {
            path,
            choice: choice.into(),
            identity: String::new(),
            stamp: None,
        };
        copy.identity = copy.inventory()?.0;
        Ok(copy)
    }

    pub fn suffix(&self, room: &str) -> String {
        let name = self.path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let label = if name.chars().count() > 6 {
            format!(
                "…{}",
                name.chars()
                    .skip(name.chars().count() - 4)
                    .collect::<String>()
            )
        } else {
            "已隐藏".to_string()
        };
        let room = room.trim_end_matches("@chatroom");
        let tail = room
            .chars()
            .skip(room.chars().count().saturating_sub(5))
            .collect::<String>();
        format!("账号目录 {label} · 群 …{tail}")
    }

    fn probe(&self) -> WeChatProbe {
        WeChatProbe {
            account_dir: Some(self.path.clone()),
            ..Default::default()
        }
    }

    // 绑定账号选择和原有文件。副本被替换时停止，避免旧授权跨到另一套数据。
    fn inventory(&self) -> AppResult<(String, String)> {
        check_local(&self.path)?;
        let root = self.path.join("db_storage");
        check_local(&root)?;
        for name in ["contact", "message"] {
            let folder = root.join(name);
            if folder.try_exists().map_err(|_| invalid(UNAVAILABLE))? {
                check_local(&folder)?;
            }
        }
        let paths = self
            .probe()
            .database_files()
            .map_err(|_| invalid(UNAVAILABLE))?;
        if paths.is_empty() {
            return Err(invalid("副本中没有可识别的消息分片或群目录。"));
        }
        let mut ids = Vec::new();
        let mut versions = Vec::new();
        for file in paths {
            check_local(&file)?;
            let meta = file.metadata().map_err(|_| invalid(UNAVAILABLE))?;
            ids.push((
                file.clone(),
                meta.created().map_err(|_| invalid(UNAVAILABLE))?,
            ));
            versions.push((
                meta.len(),
                meta.modified().map_err(|_| invalid(UNAVAILABLE))?,
            ));
            for suffix in ["-wal", "-journal"] {
                let mut name = file.as_os_str().to_owned();
                name.push(suffix);
                match fs::symlink_metadata(&name) {
                    Ok(m) if m.is_file() => {
                        check_local(Path::new(&name))?;
                        if suffix == "-journal" && m.len() > 0 {
                            return Err(invalid("副本正在写入，请稍后重试。"));
                        }
                        versions.push((m.len(), m.modified().map_err(|_| invalid(UNAVAILABLE))?));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        versions.push((0, std::time::UNIX_EPOCH))
                    }
                    _ => return Err(invalid(UNAVAILABLE)),
                }
            }
        }
        Ok((
            digest(&serde_json::to_vec(&ids)?),
            digest(&serde_json::to_vec(&versions)?),
        ))
    }

    pub fn unchanged(&self) -> AppResult<bool> {
        let (identity, stamp) = self.inventory()?;
        if identity != self.identity {
            return Err(invalid(CHANGED));
        }
        Ok(self.stamp.as_ref() == Some(&stamp))
    }

    pub fn open(&self, work_dir: &Path) -> AppResult<OpenCopy> {
        let before = self.inventory()?;
        if before.0 != self.identity {
            return Err(invalid(CHANGED));
        }
        let snapshot = snapshot::take(&self.probe(), work_dir)
            .map_err(|_| invalid("副本不完整或正在写入，请等更新完成后重试。"))?;
        if self.inventory()? != before {
            return Err(invalid("副本在检查期间发生变化，请重试。"));
        }
        let files = snapshot::readable_files_with_keys(&snapshot, work_dir).map_err(|e| {
            if e.code == ErrCode::WxKeyUnavailable {
                invalid("副本已加密且本机没有匹配的有效授权。请改选已获授权的可读副本。")
            } else {
                invalid("副本校验未通过，请核对文件和读取授权。")
            }
        })?;
        let contacts = extract::contacts_of(&files)?;
        let mut groups = BTreeMap::new();
        for file in &files {
            let conn = rusqlite::Connection::open_with_flags(
                file,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?;
            let rooms = match extract::groups_with_contacts(&conn, &contacts) {
                Ok(g) => g,
                Err(e) if e.code == ErrCode::WxNoLocalRecord => continue,
                Err(e) => return Err(e),
            };
            for (room, name, _) in rooms {
                groups.insert(
                    room.clone(),
                    Scope {
                        room,
                        name,
                        account: self.choice.clone(),
                    },
                );
            }
        }
        if groups.is_empty() {
            return Err(invalid(
                "副本没有匹配的群目录和消息表，请确认联系人与消息分片齐全。",
            ));
        }
        Ok(OpenCopy {
            _snapshot: snapshot,
            files,
            contacts,
            groups: groups.into_values().collect(),
            stamp: before.1,
        })
    }
}

impl OpenCopy {
    pub fn read(&self, scope: &Scope, from: i64, to: i64) -> AppResult<Vec<RawMessage>> {
        if !self.groups.contains(scope) {
            return Err(invalid("已选群与副本不一致，请恢复原副本后重试。"));
        }
        let time = |t| {
            chrono::DateTime::from_timestamp_millis(t)
                .map(|d| d.to_rfc3339())
                .ok_or_else(|| invalid("请检查系统时间。"))
        };
        let mut req = ReadRequest::new(vec![scope.room.clone()]);
        req.from_utc = Some(time(from)?);
        req.to_utc = Some(time(to)?);
        let mut messages = Vec::new();
        for file in &self.files {
            messages.extend(extract::extract_requested(file, &req, &self.contacts)?.messages);
        }
        messages.sort_by(|a, b| a.sent_at_utc.cmp(&b.sent_at_utc));
        Ok(messages)
    }
}
