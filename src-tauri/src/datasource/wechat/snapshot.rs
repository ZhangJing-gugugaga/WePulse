//! 稳定快照：复制整组文件前后核对主库和 WAL，最多试三次，复制后用 `quick_check` 验证副本可读。
//!
//! 只读边界：**原文件一律以只读方式打开并复制**，从不写入微信目录。

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::datasource::wechat::probe::WeChatProbe;
use crate::error::{AppError, AppResult, ErrCode};

/// SQLite 明文文件头（前 16 字节）。
const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

/// 采样次数与间隔。
const SAMPLES: usize = 3;
const SAMPLE_INTERVAL: Duration = Duration::from_millis(120);

/// 快照结果。
#[derive(Debug)]
pub struct Snapshot {
    dir: PathBuf,
    databases: Vec<PathBuf>,
    relative_paths: Vec<String>,
}

type Stamp = (u64, std::time::SystemTime);

fn snapshot_error(_: std::io::Error) -> AppError {
    AppError::new(ErrCode::WxSnapshotFailed)
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

fn stamp(path: &Path) -> AppResult<Option<Stamp>> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some((meta.len(), meta.modified().map_err(snapshot_error)?))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(AppError::new(ErrCode::WxSnapshotFailed)),
    }
}

fn stamps(databases: &[PathBuf]) -> AppResult<Vec<(Stamp, Option<Stamp>)>> {
    databases.iter().map(|path| {
        if stamp(&sidecar(path, "-journal"))?.is_some_and(|(size, _)| size > 0) {
            return Err(AppError::new(ErrCode::WxDbLocked));
        }
        let db = stamp(path)?.ok_or_else(|| AppError::new(ErrCode::WxSnapshotFailed))?;
        Ok((db, stamp(&sidecar(path, "-wal"))?))
    }).collect()
}

/// 每轮独立目录。失败、重试和返回值释放时都由 Snapshot 回收。
pub fn take(probe: &WeChatProbe, work_dir: &Path) -> AppResult<Snapshot> {
    for attempt in 0..SAMPLES {
        if attempt != 0 { std::thread::sleep(SAMPLE_INTERVAL); }
        let databases = probe.database_files().map_err(snapshot_error)?;
        if databases.is_empty() {
            return Err(AppError::new(ErrCode::WxNoLocalRecord));
        }
        let db_root = probe
            .account_dir
            .as_ref()
            .ok_or_else(|| AppError::new(ErrCode::WxNotLoggedIn))?
            .join("db_storage");
        let before = stamps(&databases)?;
        let dir = work_dir.join("snapshot").join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&dir).map_err(snapshot_error)?;
        let mut taken = Snapshot { dir, databases: Vec::new(), relative_paths: Vec::new() };
        for (index, source) in databases.iter().enumerate() {
            let relative = source
                .strip_prefix(&db_root)
                .map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?
                .to_string_lossy()
                .replace('\\', "/");
            let name = source.file_name().ok_or_else(|| AppError::new(ErrCode::WxSnapshotFailed))?;
            let target = taken.dir.join(format!("{index}-{}", name.to_string_lossy()));
            std::fs::copy(source, &target).map_err(snapshot_error)?;
            // SQLite 在临时目录内重建共享索引，不复制来源的瞬时锁状态。
            if before[index].1.is_some() {
                std::fs::copy(sidecar(source, "-wal"), sidecar(&target, "-wal")).map_err(snapshot_error)?;
            }
            taken.databases.push(target);
            taken.relative_paths.push(relative);
        }
        if probe.database_files().map_err(snapshot_error)? != databases || stamps(&databases)? != before {
            continue;
        }
        for target in &taken.databases {
            if !looks_encrypted(target)? { quick_check(target)?; }
        }
        return Ok(taken);
    }
    Err(AppError::new(ErrCode::WxDbLocked))
}

impl Drop for Snapshot {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.dir) {
            tracing::warn!(kind = ?error.kind(), "临时快照未能清理");
        }
    }
}

/// 同一次读取共用这组只读副本，函数退出时由快照统一回收。
pub fn readable_files(taken: &Snapshot, cipher: &super::page_cipher::PageCipher) -> AppResult<Vec<PathBuf>> {
    taken.databases.iter().map(|database| {
        if !looks_encrypted(database)? { return Ok(database.clone()); }
        // 当前适配器不能证明加密库的 WAL 已合并，不能静默使用过时的主库。
        if stamp(&sidecar(database, "-wal"))?.is_some_and(|(size, _)| size > 0) {
            return Err(AppError::new(ErrCode::WxSchemaUnsupported));
        }
        let target = database.with_extension("plain");
        let (_, authenticated) = super::page_cipher::decrypt_database(cipher, database, &target)
            .map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?;
        if !authenticated {
            return Err(AppError::new(ErrCode::WxKeyUnavailable));
        }
        quick_check(&target)?;
        Ok(target)
    }).collect()
}

/// 用上游群迹兼容的 4.x profile 读取快照。
///
/// 关键点是每个数据库使用自己的已授权派生 key，并把已提交 WAL 帧先
/// 覆盖到明文副本；不能只解密主库后忽略 WAL，否则会回退到旧消息状态。
pub fn readable_files_with_keys(taken: &Snapshot, work_dir: &Path) -> AppResult<Vec<PathBuf>> {
    if taken.databases.len() != taken.relative_paths.len() {
        return Err(AppError::new(ErrCode::WxSnapshotFailed));
    }
    taken.databases.iter().zip(&taken.relative_paths).map(|(database, relative)| {
        let prepared = (|| -> AppResult<PathBuf> {
            if !looks_encrypted(database)? {
                quick_check(database)?;
                return Ok(database.clone());
            }

            if relative.is_empty() || relative.contains("..") {
                return Err(AppError::new(ErrCode::WxSnapshotFailed));
            }
            let material = super::keysource::resolve_material_for(work_dir, &relative)?;
            let target = database.with_extension("plain");
            decrypt_snapshot_with_material(
                database,
                &sidecar(database, "-wal"),
                &material,
                &target,
            )?;
            quick_check(&target)?;
            Ok(target)
        })();
        if let Err(error) = &prepared {
            tracing::warn!(db = %relative, code = %error.code.as_text(), "快照解密失败");
            #[cfg(test)]
            eprintln!("snapshot decrypt failed db={relative} code={:?} detail={:?}", error.code, error.detail);
        }
        prepared
    }).collect()
}

fn decrypt_snapshot_with_material(
    source: &Path,
    wal_path: &Path,
    material: &[u8],
    target: &Path,
) -> AppResult<()> {
    use std::io::Write;

    let bytes = std::fs::read(source).map_err(snapshot_error)?;
    if bytes.len() < super::page_cipher::PAGE_SIZE
        || bytes.len() % super::page_cipher::PAGE_SIZE != 0
    {
        return Err(AppError::new(ErrCode::WxSchemaUnsupported));
    }
    let first = &bytes[..super::page_cipher::PAGE_SIZE];
    let cipher = super::page_cipher::PageCipher::from_material(material, first)
        .ok_or_else(|| AppError::new(ErrCode::WxKeyUnavailable))?;

    let wal_bytes = if stamp(wal_path)?.is_some_and(|(size, _)| size > 0) {
        Some(std::fs::read(wal_path).map_err(snapshot_error)?)
    } else {
        None
    };
    let mut overlay = std::collections::BTreeMap::<u32, Vec<u8>>::new();
    let mut committed_pages = None;
    if let Some(wal_bytes) = wal_bytes.as_deref() {
        let parsed = super::wal::parse_with_decoder(
            wal_bytes,
            super::page_cipher::PAGE_SIZE,
            |page, page_number| cipher.decrypt_page_number(page, page_number),
        ).map_err(|error| {
            let code = match error {
                super::wal::DecodeError::DecodeFailed => ErrCode::WxKeyUnavailable,
                _ => ErrCode::WxSnapshotFailed,
            };
            AppError::new(code).detail(format!("wal: {error:?}"))
        })?;
        // WAL 头存在但尚未提交任何事务（或只含旧 salt 的残留帧）时，SQLite
        // 的读取结果是主库本身；不能因此拒绝整个快照。
        if let Some(commit_pages) = parsed.commit_page_count {
            for frame in &parsed.frames {
                let page = cipher
                    .decrypt_page_number(&frame.page, frame.page_no)
                    .ok_or_else(|| AppError::new(ErrCode::WxKeyUnavailable))?;
                overlay.insert(frame.page_no, page);
            }
            committed_pages = Some(commit_pages as usize);
        }
    }

    let base_pages = bytes.len() / super::page_cipher::PAGE_SIZE;
    let page_count = committed_pages.unwrap_or(base_pages);
    if page_count == 0 || overlay.keys().any(|page| *page == 0 || *page as usize > page_count) {
        return Err(AppError::new(ErrCode::WxSchemaUnsupported));
    }
    let mut output = std::fs::File::create(target).map_err(snapshot_error)?;
    for page_number in 1..=page_count {
        let page = if let Some(page) = overlay.remove(&(page_number as u32)) {
            page
        } else {
            let start = (page_number - 1) * super::page_cipher::PAGE_SIZE;
            let end = start + super::page_cipher::PAGE_SIZE;
            if end > bytes.len() {
                return Err(AppError::new(ErrCode::WxSnapshotFailed)
                    .detail(format!("page {page_number}/{page_count} beyond base {base_pages}")));
            }
            cipher
                .decrypt_page_number(&bytes[start..end], page_number as u32)
                .ok_or_else(|| AppError::new(ErrCode::WxKeyUnavailable))?
        };
        output.write_all(&page).map_err(snapshot_error)?;
    }
    output.flush().map_err(snapshot_error)?;
    Ok(())
}

/// 副本可读性校验（`PRAGMA quick_check`）。
fn quick_check(path: &Path) -> AppResult<()> {
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?;
    let result: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|error| AppError::new(ErrCode::WxSnapshotFailed).detail(error.to_string()))?;
    if result != "ok" {
        return Err(AppError::new(ErrCode::WxSnapshotFailed).detail(format!("quick_check: {result}")));
    }
    Ok(())
}

/// 文件是否加密（前 16 字节不是 SQLite 头即视为加密）。
pub fn looks_encrypted(path: &Path) -> AppResult<bool> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(snapshot_error)?;
    let mut head = [0u8; 16];
    let read = file.read(&mut head).map_err(snapshot_error)?;
    if read < 16 {
        return Err(AppError::new(ErrCode::WxSnapshotFailed).detail("文件过短"));
    }
    Ok(head != *SQLITE_HEADER)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 识别加密与明文文件() {
        let dir = std::env::temp_dir().join("wepulse-snapshot-test");
        std::fs::create_dir_all(&dir).expect("建目录");

        let plain = dir.join("plain.db");
        let mut content = SQLITE_HEADER.to_vec();
        content.extend_from_slice(&[0u8; 64]);
        std::fs::write(&plain, content).expect("写明文");
        assert!(!looks_encrypted(&plain).expect("判断"));

        let encrypted = dir.join("enc.db");
        std::fs::write(&encrypted, vec![0xAAu8; 128]).expect("写密文");
        assert!(looks_encrypted(&encrypted).expect("判断"));
    }

    #[test]
    fn 合成明文库可见已提交的写入且排除其他数据库() {
        let tmp = std::env::temp_dir().join(format!("wp-synthetic-{}", uuid::Uuid::new_v4()));
        let dir = tmp.join("db_storage/message");
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("message_0.db");
        let writer = rusqlite::Connection::open(&db).unwrap();
        writer.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            CREATE TABLE synthetic(id INTEGER); INSERT INTO synthetic VALUES(1);
            BEGIN; INSERT INTO synthetic VALUES(2);").unwrap();
        assert!(sidecar(&db, "-wal").exists());
        std::fs::write(dir.join("unrelated.db"), b"ignore").unwrap();
        let probe = WeChatProbe { account_dir: Some(tmp.clone()), ..Default::default() };
        for count in [1, 2] {
            let snap = take(&probe, &tmp).unwrap();
            assert_eq!(snap.databases.len(), 1);
            assert_eq!(snap.relative_paths, ["message/message_0.db"]);
            let reader = rusqlite::Connection::open_with_flags(&snap.databases[0], rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
            let n: i64 = reader.query_row("SELECT count(*) FROM synthetic", [], |row| row.get(0)).unwrap();
            assert_eq!(n, count);
            drop(reader);
            let path = snap.dir.clone();
            drop(snap);
            assert!(!path.exists());
            if count == 1 { writer.execute_batch("COMMIT").unwrap(); }
        }
        drop(writer);
        std::fs::write(sidecar(&db, "-journal"), b"pending").unwrap();
        assert_eq!(take(&probe, &tmp).unwrap_err().code, ErrCode::WxDbLocked);
        std::fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn 加密副本有未确认日志时不得返回过时结果() {
        let dir = std::env::temp_dir().join(format!("wp-synthetic-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("message_0.db");
        std::fs::write(&db, [0xffu8; 128]).unwrap();
        std::fs::write(sidecar(&db, "-wal"), b"unverified").unwrap();
        let snap = Snapshot { dir: dir.clone(), databases: vec![db.clone()], relative_paths: Vec::new() };
        let cipher = super::super::page_cipher::PageCipher::from_key([0u8; 32]);
        assert_eq!(readable_files(&snap, &cipher).unwrap_err().code, ErrCode::WxSchemaUnsupported);
        assert!(!db.with_extension("plain").exists());
        std::fs::remove_file(sidecar(&db, "-wal")).unwrap();
        assert_eq!(readable_files(&snap, &cipher).unwrap_err().code, ErrCode::WxKeyUnavailable);
    }

    #[test]
    fn 没有数据库文件时返回WX_NO_LOCAL_RECORD() {
        let probe = WeChatProbe::default();
        let error = take(&probe, &std::env::temp_dir()).expect_err("应报错");
        assert_eq!(error.code, ErrCode::WxNoLocalRecord);
    }

    #[test]
    #[ignore = "读取本机真实微信数据目录；验收时手动运行"]
    fn live_product_snapshot_readable() {
        let work = std::path::PathBuf::from(std::env::var("APPDATA").unwrap())
            .join("com.wepulse.desktop").join("snapshot");
        let mut probe = super::super::probe::detect_with(Some(std::path::Path::new(
            r"D:\WeChat_files\Documents",
        )));
        let cached = super::super::keysource::load_cached_key_map(&work).expect("缓存密钥");
        let root = probe.storage_root.clone().expect("微信数据根");
        probe.account_dir = Some(root.join(&cached.account));
        probe.account_count = 1;
        let taken = take(&probe, &work).expect("快照");
        eprintln!("snapshot dbs={}", taken.databases.len());
        let files = readable_files_with_keys(&taken, &work);
        match &files {
            Ok(files) => eprintln!("plain dbs={}", files.len()),
            Err(error) => eprintln!("failed code={:?} detail={:?}", error.code, error.detail),
        }
        assert!(files.is_ok());
    }
}
