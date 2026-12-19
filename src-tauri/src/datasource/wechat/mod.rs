//! 微信只读读取器门面（群迹 MIT `7e38e74` 移植）。
//!
//! 边界（硬红线，设计文档 9.7）：
//! - **只读**：只复制快照文件后读取副本，不打开微信原文件写入，不改微信数据；
//! - 不调用微信任何网络接口，不发送消息；
//! - 无数据目录 / 无密钥 / 结构不支持时返回明确错误码，**不 panic、不静默返回空**。

mod client;
pub mod extract;
pub mod keysource;
pub mod memkeys;
pub mod page_cipher;
pub mod probe;
pub mod snapshot;
pub mod text;
pub mod wal;

use crate::datasource::MessageSource;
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
        let mut probe = probe::detect();
        let _ = memkeys::prepare_session(&mut probe, &work_dir);
        Self {
            probe,
            work_dir,
        }
    }

    /// 群发现、诊断、手动读取和调度共用此检查。不得以本机目录或旧凭据替代当前账号授权。
    pub(crate) fn check_access(&self) -> AppResult<()> {
        use probe::ProbeState;
        let state = self.probe.state();
        if self.probe.directory_unreadable {
            let mut error = AppError::new(ErrCode::WxSnapshotFailed);
            error.user_message = "无法访问微信数据目录".into();
            error.next_action = "请检查当前 Windows 用户能否打开该文件夹，或重新选择存储位置。".into();
            return Err(error);
        }
        if state == ProbeState::NoAccount {
            let mut error = AppError::new(ErrCode::WxNotLoggedIn);
            error.user_message = "已找到存储位置，尚未发现账号目录".into();
            return Err(error);
        }
        if state == ProbeState::NotInstalled {
            let mut error = AppError::new(ErrCode::WxKeyUnavailable);
            error.user_message = "没有检测到电脑版微信".into();
            error.next_action = "请确认微信已安装并启动，再重新检测。".into();
            return Err(error);
        }
        if self.probe.client_running == Some(false) {
            let mut error = AppError::new(ErrCode::WxNotLoggedIn);
            error.user_message = "未检测到正在运行的电脑版微信".into();
            return Err(error);
        }
        if !self.probe.has_storage() || !self.probe.account_verified() {
            let mut error = AppError::new(ErrCode::WxKeyUnavailable);
            error.user_message = match state {
                ProbeState::MultipleAccounts => "发现多个账号目录，无法确认当前登录账号",
                ProbeState::NeedsPath => "未找到微信存储位置",
                _ => "位置已找到，无法确认当前登录账号和读取授权",
            }.into();
            error.next_action = self.probe.hint().unwrap_or_else(||
                "可以先用本机清单。复制诊断信息给管理员，确认此设备是否支持读取。".into()
            );
            return Err(error);
        }
        if keysource::has_key_material(&self.work_dir) { Ok(()) }
        else { Err(AppError::new(ErrCode::WxKeyUnavailable)) }
    }

    /// 传入本次检测的证据，避免重复扫描。
    pub fn with_probe(probe: WeChatProbe, work_dir: std::path::PathBuf) -> Self {
        Self { probe, work_dir }
    }
}

impl MessageSource for WeChatSource {
    fn kind(&self) -> SourceKind {
        SourceKind::Builtin
    }

    fn detect(&self) -> SourceStatus {
        let reason = self.check_access().err();
        SourceStatus {
            available: reason.is_none(),
            kind: SourceKind::Builtin,
            account_masked: self.probe.account_masked(),
            wx_version: self.probe.wx_version.clone(),
            storage_root: self.probe.storage_root.as_ref().map(|path| path.display().to_string()),
            reason,
        }
    }

    fn read(&self, request: &ReadRequest) -> AppResult<SourceBatch> {
        self.read_pages(request, None)
    }
}

impl WeChatSource {
    pub(crate) fn read_pages(
        &self,
        request: &ReadRequest,
        mut sink: Option<&mut extract::PageSink<'_>>,
    ) -> AppResult<SourceBatch> {
        self.check_access()?;
        if request.group_ids.is_empty() {
            return Err(AppError::new(ErrCode::InvalidArg));
        }
        // 1) 复制前后核对整组文件是否稳定
        let taken = snapshot::take(&self.probe, &self.work_dir)?;

        // 2) 逐库处理：加密库按相对路径取匹配的已授权派生密钥，
        // 明文库直接读；所有副本在本轮读取结束时由 Snapshot 回收。
        let mut batch = SourceBatch::default();
        let files = snapshot::readable_files_with_keys(&taken, &self.work_dir)?;
        let contacts = extract::contacts_of(&files)?;
        for path in files {
            let extracted = extract::extract_inner(&path, request, &contacts, sink.as_deref_mut())?;
            batch.messages.extend(extracted.messages);
            batch.per_group.extend(extracted.per_group);
        }
        batch.messages.sort_by(|a,b| a.sent_at_utc.cmp(&b.sent_at_utc));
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
    fn 旧目录及运行状态均不能证明账号授权() {
        for running in [Some(true), Some(false), None] {
            let probe = WeChatProbe {
                client_running: running,
                account_count: 1,
                storage_root: Some("test".into()),
                account_dir: Some("test/wxid_synthetic".into()),
                ..Default::default()
            };
            let source = WeChatSource::with_probe(probe, std::env::temp_dir());
            let view = source.detect();
            assert!(!view.available);
            assert!(view.account_masked.is_some());
            let expected = if running == Some(false) { ErrCode::WxNotLoggedIn } else { ErrCode::WxKeyUnavailable };
            assert_eq!(view.reason.unwrap().code, expected);
            let request = ReadRequest::new(vec!["sample@chatroom".into()]);
            assert_eq!(source.read(&request).unwrap_err().code, expected);
        }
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
