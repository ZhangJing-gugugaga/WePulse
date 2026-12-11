//! 微信只读读取器门面（群迹 MIT `7e38e74` 移植）。
//!
//! 边界（硬红线，设计文档 9.7）：
//! - **只读**：只复制快照文件后读取副本，不打开微信原文件写入，不改微信数据；
//! - 不调用微信任何网络接口，不发送消息；
//! - 无数据目录 / 无密钥 / 结构不支持时返回明确错误码，**不 panic、不静默返回空**。

pub mod extract;
pub mod keysource;
pub mod page_cipher;
pub mod probe;
pub mod snapshot;
pub mod text;
pub mod wal;

use crate::datasource::{MessageSource};
use crate::domain::model::{ReadRequest, SourceBatch, SourceKind, SourceStatus};
use crate::error::{AppError, AppResult, ErrCode};

pub use probe::WeChatProbe;

/// 内置只读读取器。
pub struct WeChatSource {
    probe: WeChatProbe,
    /// 快照与解密的工作目录（应用缓存目录）
    work_dir: std::path::PathBuf,
}

impl WeChatSource {
    pub fn new(work_dir: std::path::PathBuf) -> Self {
        Self {
            probe: probe::detect(),
            work_dir,
        }
    }

    /// 用给定探测结果构造（测试用）。
    pub fn with_probe(probe: WeChatProbe, work_dir: std::path::PathBuf) -> Self {
        Self { probe, work_dir }
    }
}

impl MessageSource for WeChatSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Builtin
    }

    fn detect(&self) -> SourceStatus {
        // 无 xwechat_files（未登录/未产生数据）时给出明确降级，不 panic。
        // 已定位数据根但里面没有帐号 → 报「请先登录」，比笼统的「不支持自动读取」更有指导意义。
        if !self.probe.has_storage() {
            let code = match self.probe.state() {
                crate::datasource::wechat::probe::ProbeState::NoAccount => ErrCode::WxNotLoggedIn,
                _ => ErrCode::WxKeyUnavailable,
            };
            return SourceStatus {
                available: false,
                kind: SourceKind::Builtin,
                account_masked: None,
                wx_version: self.probe.wx_version.clone(),
                storage_root: None,
                reason: Some(AppError::new(code)),
            };
        }
        SourceStatus {
            available: true,
            kind: SourceKind::Builtin,
            account_masked: self.probe.account_masked(),
            wx_version: self.probe.wx_version.clone(),
            storage_root: self
                .probe
                .storage_root
                .as_ref()
                .map(|path| path.display().to_string()),
            reason: None,
        }
    }

    fn read(&self, request: &ReadRequest) -> AppResult<SourceBatch> {
        let status = self.detect();
        if !status.available {
            return Err(status
                .reason
                .unwrap_or_else(|| AppError::new(ErrCode::WxKeyUnavailable)));
        }

        // 1) 取密钥（环境变量 / DPAPI 缓存文件），拿不到就是明确降级
        let key_bytes = keysource::resolve_key(&self.work_dir)?;
        if key_bytes.len() != 32 {
            return Err(AppError::new(ErrCode::WxKeyUnavailable).detail("微信密钥长度异常"));
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&key_bytes);
        let cipher = page_cipher::PageCipher::from_key(key);

        // 2) 三次稳定快照（不碰原文件）
        let taken = snapshot::take(&self.probe, &self.work_dir)?;

        // 3) 逐库处理：加密库先解密成副本，明文库直接读
        let mut batch = SourceBatch::default();
        for database in &taken.databases {
            let name = database
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
                .unwrap_or_else(|| "unknown.db".to_string());
            let plain_path = if snapshot::looks_encrypted(database)? {
                let target = self.work_dir.join(format!("{name}.plain"));
                page_cipher::decrypt_database(&cipher, database, &target)
                    .map_err(|error| AppError::new(ErrCode::WxSnapshotFailed).detail(error.to_string()))?;
                target
            } else {
                database.clone()
            };
            let extracted = extract::extract_database(&plain_path, &self.probe)?;
            for message in extracted.messages {
                if !request.group_ids.is_empty() && !request.group_ids.contains(&message.group_id) {
                    continue;
                }
                batch.messages.push(message);
            }
            batch.per_group.extend(extracted.per_group);
        }
        Ok(batch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 无微信数据目录时返回WX_KEY_UNAVAILABLE() {
        let probe = WeChatProbe {
            install_root: None,
            storage_root: None,
            account_dir: None,
            wx_version: None,
            ..Default::default()
        };
        let source = WeChatSource::with_probe(probe, std::env::temp_dir().join("wepulse-test"));
        let status = source.detect();
        assert!(!status.available);
        let reason = status.reason.expect("必须有原因");
        assert_eq!(reason.code, ErrCode::WxKeyUnavailable);
        // 读取也必须返回错误而不是 panic
        assert!(source.read(&ReadRequest::new(Vec::new())).is_err());
    }

    #[test]
    fn 已定位数据根但没帐号时提示先登录() {
        let temp = std::env::temp_dir().join(format!("wepulse-no-account-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(temp.join("all_users")).expect("建目录");
        let probe = WeChatProbe {
            storage_root: Some(temp.clone()),
            account_dir: None,
            ..Default::default()
        };
        let source = WeChatSource::with_probe(probe, std::env::temp_dir().join("wepulse-test"));
        let status = source.detect();
        assert!(!status.available);
        assert_eq!(
            status.reason.expect("必须有原因").code,
            ErrCode::WxNotLoggedIn,
            "目录找到但没帐号时应提示登录"
        );
        let _ = std::fs::remove_dir_all(&temp);
    }
}
