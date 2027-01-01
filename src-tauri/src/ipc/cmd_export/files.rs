//! 单个会话先写入随机临时文件，再检查授权与撤回，最后在同目录发布。
use super::{
    data::{Chat, Version},
    *,
};
use std::{
    fs::{self, File},
    path::Path,
};

pub(super) fn check_folder(folder: &Path) -> AppResult<()> {
    let bad = || invalid("请选择仍存在的本地目录，不能使用网络路径或链接。");
    if !folder.is_absolute() {
        return Err(bad());
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix)) = folder.components().next() else {
            return Err(bad());
        };
        if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) {
            return Err(bad());
        }
    }
    for parent in folder.ancestors() {
        let meta = fs::symlink_metadata(parent).map_err(|_| bad())?;
        if !meta.is_dir() || meta.is_symlink() {
            return Err(bad());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(bad());
            }
        }
    }
    Ok(())
}

pub(super) fn open_folder(folder: &Path) -> AppResult<()> {
    check_folder(folder)?;
    std::process::Command::new("explorer.exe")
        .arg(folder)
        .spawn()
        .map_err(|_| invalid("未能打开文件夹，请在资源管理器中查看。"))?;
    Ok(())
}

pub(super) fn job_directory(spec: &Spec, id: &str) -> AppResult<PathBuf> {
    check_folder(&spec.folder)?;
    if spec.options.layout == Layout::Fixed {
        return Ok(spec.folder.clone());
    }
    let path = spec.folder.join(format!(
        "WePulse-{}-{}",
        Local::now().format("%Y%m%d-%H%M%S"),
        &id[..8]
    ));
    fs::create_dir(&path).map_err(|_| invalid("无法创建导出目录，请检查写入权限。"))?;
    Ok(path)
}

fn stem(chat: &Chat<'_>, version: &Version) -> String {
    let name: String = version
        .identity
        .name
        .chars()
        .take(42)
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let id = digest(format!("{}\0{}", chat.account, chat.group).as_bytes());
    format!("WePulse-{}-{}", name.trim_matches([' ', '.']), &id[..12])
}
fn extension(format: Format) -> &'static str {
    match format {
        Format::Txt => "txt",
        Format::Markdown => "md",
        Format::Html => "html",
        Format::Json => "json",
        Format::ChatlabJson => "chatlab.json",
        Format::ChatlabJsonl => "chatlab.jsonl",
        Format::ArkmeJson => "arkme.json",
        Format::Weclone => "csv",
        Format::Sql => "sql",
        Format::Xlsx => "xlsx",
    }
}
fn location(
    directory: &Path,
    base: &str,
    options: &Options,
    count: u64,
) -> AppResult<(PathBuf, bool)> {
    let extension = extension(options.format);
    for i in 1..=9999 {
        let prefix = if i == 1 {
            base.to_owned()
        } else {
            format!("{base} ({i})")
        };
        let path = if options.format == Format::Weclone {
            let folder = directory.join(prefix);
            if folder.try_exists()? {
                if options.mode == Mode::Copy {
                    continue;
                }
                check_folder(&folder)?;
            } else {
                fs::create_dir(&folder)?;
            }
            folder.join(format!("messages_1_{count}.csv"))
        } else if options.include_media {
            directory.join(format!("{prefix}.{extension}.zip"))
        } else {
            directory.join(format!("{prefix}.{extension}"))
        };
        if !path.try_exists()? {
            return Ok((path, i == 1));
        }
        if options.mode != Mode::Copy {
            let info = fs::symlink_metadata(&path)?;
            if !info.is_file() || info.is_symlink() {
                return Err(invalid("目标文件不是普通文件。"));
            }
            return Ok((path, true));
        }
    }
    Err(invalid("同名文件过多，请更换目录。"))
}

pub(super) struct Pending(pub(super) PathBuf);
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// 增量以会话为单位。只更新上一次生成且未被手工改动的文件，撤回后重新生成完整快照。
#[derive(Serialize, Deserialize)]
struct Snapshot {
    signature: String,
    rows: u64,
    size: u64,
    modified: std::time::SystemTime,
}
impl Snapshot {
    fn current(&self, path: &Path) -> bool {
        fs::symlink_metadata(path).is_ok_and(|m| {
            m.is_file()
                && !m.is_symlink()
                && self.size == m.len()
                && m.modified().ok() == Some(self.modified)
        })
    }
}

#[cfg(windows)]
pub(super) fn copy_new(from: &Path, to: &Path) -> AppResult<()> {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::MoveFileW};
    // 同卷移动不替换目标，防止同时出现的同名文件被覆盖。
    unsafe {
        MoveFileW(
            &HSTRING::from(from.as_os_str()),
            &HSTRING::from(to.as_os_str()),
        )
    }
    .map_err(|_| invalid("文件名已被占用或不可写，请重试。"))
}
#[cfg(not(windows))]
pub(super) fn copy_new(from: &Path, to: &Path) -> AppResult<()> {
    fs::hard_link(from, to)?;
    Ok(())
}

pub(super) fn write_chat(
    state: &AppState,
    task: &Task,
    directory: &Path,
    options: &Options,
    range: &(String, String),
    id: &str,
    report: &mut Report,
) -> AppResult<Option<String>> {
    let chat = Chat::new(&task.account, id, options, range);
    let version = state.db.with(|c| chat.version(c, i64::MAX))?;
    let base = stem(&chat, &version);
    task.check(state)?;
    check_folder(directory)?;
    let (path, primary) = location(directory, &base, options, version.rows)?;
    let parent = path.parent().ok_or_else(|| invalid("文件夹路径无效。"))?;
    let mut key = format!(
        "export.snapshot.{}",
        digest(&serde_json::to_vec(&(directory, &base, options.format))?)
    );
    let mut signature = digest(&serde_json::to_vec(&(
        &version,
        options.names,
        &options.columns,
        options.linked_todos,
        &options.types,
        range,
    ))?);
    if matches!(options.format, Format::ChatlabJson | Format::ChatlabJsonl) {
        // 旧快照可能缺少本人信息，沿用原路径和改动保护，重新生成一次。
        signature.push_str(":weixin-owner");
    }
    if options.format == Format::Html {
        signature.push_str(":reply-links");
    }
    if options.include_media {
        key.push_str(".zip");
        signature = digest(&serde_json::to_vec(&(
            signature,
            archive::links::handles(&version.media),
        ))?);
    }
    let previous = if options.mode != Mode::Copy {
        settings_repo::get(&state.db, &key)?.and_then(|s| serde_json::from_str::<Snapshot>(&s).ok())
    } else {
        None
    };
    let old = previous.as_ref().map(|p| {
        if options.format == Format::Weclone {
            parent.join(format!("messages_1_{}.csv", p.rows))
        } else {
            path.clone()
        }
    });
    if options.mode == Mode::Incremental {
        if let (Some(p), Some(old)) = (&previous, &old) {
            if p.current(old) {
                if signature == p.signature {
                    return Ok(None);
                }
            } else if old.try_exists()? {
                return Err(invalid("上次导出的文件已被修改，请使用保留副本。"));
            }
        }
        if path.try_exists()? && old.as_ref() != Some(&path) {
            return Err(invalid(
                "文件已存在且没有增量记录，请先保留副本或选择覆盖。",
            ));
        }
    }
    let members = if matches!(options.format, Format::ChatlabJson | Format::ChatlabJsonl | Format::ArkmeJson) {
        state.db.with(|c| chat.members(c, &version))?
    } else {
        Default::default()
    };
    task.check(state)?;
    let temp = parent.join(format!(".wepulse-{}.part", Uuid::new_v4()));
    let mut file = File::create_new(&temp)
        .map_err(|_| invalid("无法写入临时文件，请检查目录权限和磁盘空间。"))?;
    let pending = Pending(temp);
    let mut cursor = (String::new(), 0);
    let mut count = 0;
    let rows = |visit: &mut formats::Visit<'_>| -> AppResult<()> {
        while count < version.rows {
            task.check(state)?;
            let page = state.db.with(|c| chat.page(c, &version, &cursor))?;
            if page.is_empty() {
                break;
            }
            for row in page {
                visit(&row)?;
                cursor = row.cursor;
                count += 1;
                report.rows += 1;
            }
            task.update(report);
        }
        Ok(())
    };
    if options.include_media {
        let name = format!("messages.{}", extension(options.format));
        archive::links::pack(state, task, &mut file, &name, &version.media, |zip| {
            formats::text(zip, options, &version.identity, members, rows)
        })?;
    } else {
        formats::write(&mut file, options, &version.identity, members, rows)?;
    }
    file.sync_all()?;
    drop(file);
    task.check(state)?;
    check_folder(parent)?;
    state.db.with(|conn| {
        let notice: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM setting WHERE key=?1 AND lower(value) IN ('1','true'))",
            [keys::NOTICE_WX],
            |r| r.get(0),
        )?;
        if !notice || count != version.rows || chat.version(conn, version.high)? != version {
            return Err(invalid("授权或原话已变化，请重新导出。"));
        }
        super::super::cmd_library::ensure_unlocked(state)?;
        if task.canceled.load(Ordering::Relaxed) || task.account != state.account() {
            return Err(invalid("导出已停止。"));
        }
        if options.mode == Mode::Copy || !path.try_exists()? {
            copy_new(&pending.0, &path)?;
        } else {
            if options.mode == Mode::Incremental
                && !previous
                    .as_ref()
                    .is_some_and(|p| old.as_ref() == Some(&path) && p.current(&path))
            {
                return Err(invalid("文件在导出时发生了变化，未覆盖。"));
            }
            fs::rename(&pending.0, &path)
                .map_err(|_| invalid("无法覆盖文件，请关闭已打开的文档后重试。"))?;
        }
        Ok(())
    })?;
    if primary && options.layout == Layout::Fixed {
        if let (Some(p), Some(old)) = (&previous, old) {
            if old != path && p.current(&old) {
                fs::remove_file(old)?;
            }
        }
        let info = fs::metadata(&path)?;
        let snap = Snapshot {
            signature,
            rows: count,
            size: info.len(),
            modified: info.modified()?,
        };
        settings_repo::set(&state.db, &key, &serde_json::to_string(&snap)?)?;
    }
    if let Some(total) = &mut report.attachments {
        *total += version.media.values().map(Vec::len).sum::<usize>();
    }
    Ok(Some(
        path.strip_prefix(directory)
            .map_err(|_| invalid("文件路径不在导出目录。"))?
            .to_string_lossy()
            .into_owned(),
    ))
}
