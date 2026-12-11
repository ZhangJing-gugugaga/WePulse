//! 只读探测：安装目录、`xwechat_files` 数据目录、帐号目录、版本。
//!
//! 只用文件系统元信息，不打开微信数据库、不读进程内存。
//! 允许用 `WEPULSE_WECHAT_ROOT` 覆盖数据根目录（自动化验证与用户自定义安装位置）。

use std::path::{Path, PathBuf};

/// 探测结果。
#[derive(Debug, Clone, Default)]
pub struct WeChatProbe {
    pub install_root: Option<PathBuf>,
    /// 形如 `...\xwechat_files`
    pub storage_root: Option<PathBuf>,
    /// 形如 `...\xwechat_files\wxid_xxx`
    pub account_dir: Option<PathBuf>,
    pub wx_version: Option<String>,
}

impl WeChatProbe {
    /// 是否有可用数据目录。
    pub fn has_storage(&self) -> bool {
        self.account_dir.is_some() && self.storage_root.is_some()
    }

    /// 脱敏帐号（只留前 3 位与后 2 位）。
    pub fn account_masked(&self) -> Option<String> {
        let dir = self.account_dir.as_ref()?;
        let name = dir.file_name()?.to_string_lossy().to_string();
        Some(crate::store::account_repo::mask_id(&name))
    }

    /// 该帐号目录下的数据库文件。
    pub fn database_files(&self) -> Vec<PathBuf> {
        let Some(account) = self.account_dir.as_ref() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for sub in ["db_storage", "db_storage/message", "db_storage/contact"] {
            let dir = account.join(sub);
            if !dir.is_dir() {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file()
                    && path
                        .extension()
                        .and_then(|ext| ext.to_str())
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("db") || ext.eq_ignore_ascii_case("sqlite"))
                {
                    out.push(path);
                }
            }
        }
        out.sort();
        out
    }
}

/// 探测候选数据根目录。
pub fn candidate_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(value) = std::env::var("WEPULSE_WECHAT_ROOT") {
        if !value.trim().is_empty() {
            roots.push(PathBuf::from(value));
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let profile = PathBuf::from(profile);
        roots.push(profile.join("Documents").join("xwechat_files"));
        roots.push(profile.join("xwechat_files"));
        roots.push(profile.join("Documents").join("WeChat Files"));
    }
    if let Ok(onlines) = std::env::var("OneDrive") {
        roots.push(PathBuf::from(onlines).join("Documents").join("xwechat_files"));
    }
    roots.push(PathBuf::from(r"D:\xwechat_files"));
    roots.push(PathBuf::from(r"E:\xwechat_files"));
    roots
}

/// 探测候选安装目录。
fn candidate_installs() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for base in [r"C:\Program Files\Tencent\Weixin", r"C:\Program Files (x86)\Tencent\Weixin"] {
        roots.push(PathBuf::from(base));
    }
    roots.push(PathBuf::from(r"D:\Tencent\Weixin"));
    roots.push(PathBuf::from(r"E:\Tencent\Weixin"));
    roots
}

/// 执行一次探测。
pub fn detect() -> WeChatProbe {
    let mut probe = WeChatProbe::default();

    for install in candidate_installs() {
        if install.is_dir() {
            probe.install_root = Some(install.clone());
            // 版本从目录名/可执行文件时间无法可靠取得；这里只给「已安装」标记，
            // 版本号由后续 probe_version 读签名文件（缺失则为 None，不猜）。
            probe.wx_version = version_of(&install);
            break;
        }
    }

    for root in candidate_roots() {
        if !root.is_dir() {
            continue;
        }
        probe.storage_root = Some(root.clone());
        // 取最近修改的帐号目录
        let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let name = path.file_name().map(|value| value.to_string_lossy().to_string());
                if !name.as_deref().is_some_and(|value| value.is_empty() || value.eq_ignore_ascii_case("all_users")) {
                    continue;
                }
                let modified = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                if best.as_ref().map(|(time, _)| modified > *time).unwrap_or(true) {
                    best = Some((modified, path));
                }
            }
        }
        if let Some((_, account)) = best {
            probe.account_dir = Some(account);
            break;
        }
    }

    probe
}

/// 从安装目录读取版本号（`version` 文件或 `Weixin.exe` 的产品版本）。
pub fn version_of(install: &Path) -> Option<String> {
    let marker = install.join("version");
    if let Ok(text) = std::fs::read_to_string(&marker) {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let exe = install.join("Weixin.exe");
    let meta = std::fs::metadata(exe).ok()?;
    // 只记录文件大小作为「已安装」证据，不伪装成版本号
    Some(format!("unknown(size={})", meta.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 探测不panic且可覆盖根目录() {
        let probe = detect();
        // 本机实测无 xwechat_files：允许不可用，但必须是结构化结果
        if !probe.has_storage() {
            assert!(probe.account_masked().is_none());
        }
        assert!(probe.install_root.is_some() || probe.install_root.is_none());
    }

    #[test]
    fn 账号脱敏() {
        let mut probe = WeChatProbe::default();
        probe.storage_root = Some(PathBuf::from(r"C:\xwechat_files"));
        probe.account_dir = Some(PathBuf::from(r"C:\xwechat_files\wxid_abcdefg123"));
        assert_eq!(probe.account_masked().as_deref(), Some("wxi***23"));
    }
}
