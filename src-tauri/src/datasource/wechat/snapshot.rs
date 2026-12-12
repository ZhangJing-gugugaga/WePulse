//! 稳定快照：三次采样一致才复制，复制后用 `quick_check` 验证副本可读。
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
    pub dir: PathBuf,
    pub databases: Vec<PathBuf>,
}

/// 文件指纹（大小 + 修改时间）。
fn fingerprint(path: &Path) -> Option<(u64, u128)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis());
    Some((meta.len(), modified.unwrap_or(0)))
}

/// 等文件在 `SAMPLES` 次采样内指纹不变（微信正在写入时不能复制）。
fn wait_stable(path: &Path) -> AppResult<()> {
    let mut last = fingerprint(path);
    for _ in 0..SAMPLES {
        std::thread::sleep(SAMPLE_INTERVAL);
        let current = fingerprint(path);
        if current.is_none() {
            return Err(AppError::new(ErrCode::WxSnapshotFailed)
                .detail(format!("文件不可访问：{}", path.display())));
        }
        if current != last {
            last = current;
            // 仍在变化，继续再采样一轮
            continue;
        }
        return Ok(());
    }
    Err(AppError::new(ErrCode::WxDbLocked).detail("文件仍在变化，读取时微信正在写入"))
}

/// 创建一次快照。
pub fn take(probe: &WeChatProbe, work_dir: &Path) -> AppResult<Snapshot> {
    let databases = probe.database_files();
    if databases.is_empty() {
        return Err(AppError::new(ErrCode::WxNoLocalRecord)
            .detail("帐号目录下没有可读的 .db 文件"));
    }

    let snapshot_dir = work_dir.join("snapshot").join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&snapshot_dir)?;
    let mut taken = Snapshot { dir: snapshot_dir.clone(), databases: Vec::new() };
    for source in databases {
        wait_stable(&source)?;
        let name = source
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown.db".to_string());
        let name = format!("{}-{name}", taken.databases.len());
        let target = snapshot_dir.join(&name);
        std::fs::copy(&source, &target).map_err(|error| {
            AppError::new(ErrCode::WxBlockedBySecurity).detail(error.to_string())
        })?;

        // 同目录的 `-wal` 一并带走（只读），否则会漏掉最近提交
        for suffix in ["-wal", "-shm"] {
            let side = PathBuf::from(format!("{}{suffix}", source.display()));
            if side.is_file() {
                let target_side = snapshot_dir.join(format!("{name}{suffix}"));
                std::fs::copy(side, target_side)?;
            }
        }

        quick_check(&target)?;
        taken.databases.push(target);
    }

    Ok(taken)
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
        let target = database.with_extension("plain");
        super::page_cipher::decrypt_database(cipher, database, &target)
            .map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?;
        quick_check(&target)?;
        Ok(target)
    }).collect()
}

/// 副本可读性校验（`PRAGMA quick_check`）。
fn quick_check(path: &Path) -> AppResult<()> {
    if looks_encrypted(path)? {
        // 加密库此时还不能打开，校验放到解密之后
        return Ok(());
    }
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| AppError::new(ErrCode::WxSnapshotFailed).detail(error.to_string()))?;
    let result: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|error| AppError::new(ErrCode::WxDbLocked).detail(error.to_string()))?;
    if result != "ok" {
        return Err(AppError::new(ErrCode::WxSnapshotFailed).detail(format!("quick_check: {result}")));
    }
    Ok(())
}

/// 文件是否加密（前 16 字节不是 SQLite 头即视为加密）。
pub fn looks_encrypted(path: &Path) -> AppResult<bool> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut head = [0u8; 16];
    let read = file.read(&mut head)?;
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
    fn 没有数据库文件时返回WX_NO_LOCAL_RECORD() {
        let probe = WeChatProbe::default();
        let error = take(&probe, &std::env::temp_dir()).expect_err("应报错");
        assert_eq!(error.code, ErrCode::WxNoLocalRecord);
    }
}
