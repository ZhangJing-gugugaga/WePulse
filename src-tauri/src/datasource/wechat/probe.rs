//! 只读探测：安装目录、`xwechat_files` 数据目录、帐号目录、版本。
//!
//! 只检查进程及文件元信息和存储位置配置，不打开微信数据库，不读取进程内存。
//! 指定存储位置后只检查该位置。自动模式依次参考测试配置、微信位置配置、
//! 用户文档目录及本机磁盘。账号目录仅供定位，不证明登录与授权。

use std::path::{Path, PathBuf};
use super::client;

/// 新版本微信的数据目录名（`xwechat_files`）。
pub const STORAGE_DIR_NAME: &str = "xwechat_files";

/// 候选数据根的可信度来源（**只报来源类型，不用于外发真实路径**）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RootSource {
    /// 用户在设置里手动指定
    UserSetting,
    /// `WEPULSE_WECHAT_ROOT` 环境变量
    Env,
    /// `%APPDATA%\Tencent\xwechat\config\*.ini`
    ConfigIni,
    /// 用户目录 / OneDrive 的 `Documents`
    Documents,
    /// 逐个盘符扫描
    DriveScan,
}

impl RootSource {
    /// 对外文本形式（诊断只报这个，不带路径）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::UserSetting => "userSetting",
            Self::Env => "env",
            Self::ConfigIni => "wechatConfig",
            Self::Documents => "documents",
            Self::DriveScan => "driveScan",
        }
    }

    /// 解析（未知返回 `None`）。
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "userSetting" => Some(Self::UserSetting),
            "env" => Some(Self::Env),
            "wechatConfig" => Some(Self::ConfigIni),
            "documents" => Some(Self::Documents),
            "driveScan" => Some(Self::DriveScan),
            _ => None,
        }
    }
}

/// 一条候选数据根。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub path: PathBuf,
    pub source: RootSource,
}

/// 数据目录探测状态，独立于本机授权。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeState {
    /// 唯一候选目录。不能据此确认登录或访问权限。
    SingleCandidate,
    MultipleAccounts,
    /// 已定位数据根，没有发现候选账号。
    NoAccount,
    /// 装了微信（或装了但装在其他盘），却找不到数据根：需要用户指定路径。
    NeedsPath,
    /// 没找到微信安装目录，也没找到数据根：需要用户指定路径。
    NotInstalled,
}

impl ProbeState {
    /// 对外文本形式（便于日志与诊断）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SingleCandidate => "singleCandidate",
            Self::MultipleAccounts => "multipleAccounts",
            Self::NoAccount => "noAccount",
            Self::NeedsPath => "needsPath",
            Self::NotInstalled => "notInstalled",
        }
    }
}

/// 探测结果。
///
/// 只记录客户端及目录的元信息，**不含群名、聊天内容、密钥**。
#[derive(Debug, Clone, Default)]
pub struct WeChatProbe {
    pub install_root: Option<PathBuf>,
    /// 形如 `...\xwechat_files`
    pub storage_root: Option<PathBuf>,
    /// 形如 `...\xwechat_files\wxid_xxx`
    pub account_dir: Option<PathBuf>,
    pub wx_version: Option<String>,
    pub client_running: Option<bool>,
    pub account_count: usize,
    pub directory_unreadable: bool,
    /// 仅由受支持的本机授权来源提供，目录、旧设置和凭据都不能填充此字段。
    pub(super) verified_account_dir: Option<PathBuf>,
    /// 命中的数据根来源（未命中为 `None`；只用于诊断，不外发路径）。
    pub root_source: Option<RootSource>,
    /// 一共尝试了多少个候选位置（用于「已检查 N 个常见位置」这类提示）。
    pub candidates_tried: usize,
}

impl WeChatProbe {
    /// 是否有且仅有一个候选账号目录。
    pub fn has_storage(&self) -> bool {
        self.account_dir.is_some() && self.storage_root.is_some()
    }

    pub fn account_verified(&self) -> bool {
        self.client_running == Some(true)
            && self.account_dir.is_some()
            && self.account_dir == self.verified_account_dir
    }

    /// 目录探测与登录授权分开判断。
    pub fn state(&self) -> ProbeState {
        if self.account_count > 1 {
            return ProbeState::MultipleAccounts;
        }
        if self.has_storage() {
            return ProbeState::SingleCandidate;
        }
        if self.storage_root.is_some() {
            return ProbeState::NoAccount;
        }
        if self.install_root.is_some() || self.client_running == Some(true) {
            return ProbeState::NeedsPath;
        }
        ProbeState::NotInstalled
    }

    /// 是否该引导用户手动指定数据根。
    pub fn need_path_setup(&self) -> bool {
        matches!(self.state(), ProbeState::NeedsPath | ProbeState::NotInstalled)
    }

    /// 日常用语提示（不含真实路径、不含任何敏感信息）。
    ///
    /// 用户反馈：「找不到路径时指引用户配置路径，而不是直接显示失败」——
    /// 这里给出的每一步都是「用户下一步能做什么」。
    pub fn hint(&self) -> Option<String> {
        if self.directory_unreadable {
            return Some("微信数据目录无法访问，请检查当前 Windows 用户是否可以打开该文件夹。".into());
        }
        match self.state() {
            ProbeState::SingleCandidate => None,
            ProbeState::MultipleAccounts => Some(
                "发现多个账号目录，无法确认当前登录账号。请核对存储位置，暂时可先用本机清单。".into()
            ),
            ProbeState::NoAccount => Some(
                "已找到微信数据目录，但里面还没有账号记录。请先打开电脑版微信登录一次，再点「重新检测」。"
                    .to_string(),
            ),
            ProbeState::NeedsPath => Some(format!(
                "已检查 {} 个常见位置，没找到微信数据目录。微信「设置 → 账号与存储 → 存储位置」里能看到数据放在哪，请点「选择数据目录」指定它。",
                self.candidates_tried.max(1)
            )),
            ProbeState::NotInstalled => Some(format!(
                "没找到电脑版微信。如果微信装在别的盘或数据放在别的盘，请在微信「设置 → 账号与存储 → 存储位置」查看数据目录，再点「选择数据目录」指定它（已检查 {} 个常见位置）。",
                self.candidates_tried.max(1)
            )),
        }
    }

    /// 脱敏帐号（只留前 3 位与后 2 位）。
    pub fn account_masked(&self) -> Option<String> {
        let dir = self.account_dir.as_ref()?;
        let name = dir.file_name()?.to_string_lossy().to_string();
        Some(crate::store::account_repo::mask_id(&name))
    }

    /// 只收集消息分片和群目录。权限错误不能变成一次成功的空扫描。
    pub(super) fn database_files(&self) -> std::io::Result<Vec<PathBuf>> {
        let Some(account) = self.account_dir.as_ref() else {
            return Ok(Vec::new());
        };
        let mut out = Vec::new();
        for sub in ["db_storage", "db_storage/message", "db_storage/contact"] {
            let dir = account.join(sub);
            if !dir.try_exists()? { continue; }
            if !std::fs::symlink_metadata(&dir)?.is_dir() {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            for entry in std::fs::read_dir(&dir)? {
                let entry = entry?;
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                let shard = name.strip_prefix("message_").and_then(|s| s.strip_suffix(".db"))
                    .is_some_and(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
                if !shard && name != "contact.db" { continue; }
                if !entry.file_type()?.is_file() {
                    return Err(std::io::ErrorKind::InvalidData.into());
                }
                out.push(path);
            }
        }
        out.sort();
        Ok(out)
    }

}

// ---------------------------------------------------------------------------
// 候选来源
// ---------------------------------------------------------------------------

/// `%APPDATA%\Tencent\xwechat\config`（微信「存储位置」记录所在目录）。
pub fn config_dir() -> Option<PathBuf> {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let dir = PathBuf::from(appdata).join("Tencent").join("xwechat").join("config");
        if client::is_local(&dir) && dir.is_dir() {
            return Some(dir);
        }
    }
    // 兜底：某些环境没有 APPDATA（服务账号 / 精简镜像），按用户目录推
    let profile = std::env::var_os("USERPROFILE")?;
    let dir = PathBuf::from(profile)
        .join("AppData")
        .join("Roaming")
        .join("Tencent")
        .join("xwechat")
        .join("config");
    (client::is_local(&dir) && dir.is_dir()).then_some(dir)
}

/// 该目录下的 `.ini` 文件（按文件名排序，保证结果稳定）。
fn ini_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("ini"))
        })
        .collect();
    files.sort();
    files
}

/// 字节 → 文本（容忍 UTF-16LE / BOM 的配置文件）。
fn decode_text(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return String::from_utf8_lossy(&bytes[3..]).to_string();
    }
    String::from_utf8_lossy(bytes).to_string()
}

/// 单行 → 绝对路径（跳过注释、键值对、相对路径与不存在的目录）。
pub fn parse_ini_line(line: &str) -> Option<PathBuf> {
    let text = line
        .trim()
        .trim_start_matches('\u{feff}')
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();
    if text.is_empty() || text.starts_with(';') || text.starts_with('#') || text.contains('=') {
        return None;
    }
    let path = PathBuf::from(text);
    if !client::is_local(&path) || !path.is_dir() {
        return None;
    }
    Some(path)
}

/// 读取微信配置目录里的「存储位置」记录，返回数据根候选。
///
/// 每个 ini 的每一行：父目录 → `父目录\xwechat_files` 与 `父目录` 两个候选。
pub fn read_config_roots(dir: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for file in ini_files(dir) {
        if !file.metadata().is_ok_and(|m| m.len() <= 16 * 1024) { continue; }
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        for line in decode_text(&bytes).lines() {
            let Some(parent) = parse_ini_line(line) else {
                continue;
            };
            out.push(parent.join(STORAGE_DIR_NAME));
            out.push(parent);
        }
    }
    out
}

/// 某盘符下的常见数据根布局（纯函数，便于单测）。
pub fn drive_candidates(letter: char) -> Vec<PathBuf> {
    let letter = letter.to_ascii_uppercase();
    vec![
        PathBuf::from(format!(r"{letter}:\{STORAGE_DIR_NAME}")),
        PathBuf::from(format!(r"{letter}:\WeChat_files\Documents\{STORAGE_DIR_NAME}")),
        PathBuf::from(format!(r"{letter}:\WeChat Files\Documents\{STORAGE_DIR_NAME}")),
        PathBuf::from(format!(r"{letter}:\Documents\{STORAGE_DIR_NAME}")),
    ]
}

/// 本机可用盘符，避免探测映射网络驱动器。
fn existing_drives() -> Vec<char> {
    ('A'..='Z')
        .filter(|letter| client::is_local(Path::new(&format!("{letter}:\\"))))
        .collect()
}

/// 追加候选（按小写路径去重，保留首次出现的顺序）。
fn push_candidate(out: &mut Vec<Candidate>, seen: &mut Vec<String>, path: PathBuf, source: RootSource) {
    if !client::is_local(&path) {
        return;
    }
    let key = path.to_string_lossy().to_lowercase().replace('/', "\\");
    let key = key.trim_end_matches('\\').to_string();
    if key.is_empty() || seen.iter().any(|item| item == &key) {
        return;
    }
    seen.push(key);
    out.push(Candidate { path, source });
}

/// 手工指定时只查该位置，自动查找时按来源优先级去重。
///
/// `hint` = 用户在设置里手动指定的数据根，**永远排第一**；
/// `config_override` = 配置目录（测试注入；`None` 用真实 `%APPDATA%`）；
/// `scan_drives` = 是否逐盘扫描（单测里关掉，避免受本机磁盘影响）。
pub fn candidates(hint: Option<&Path>, config_override: Option<&Path>, scan_drives: bool) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    if let Some(hint) = hint {
        // 用户给的是数据根本身，或数据根的父目录（两种都接受）
        let is_root = hint
            .file_name()
            .map(|name| name.to_string_lossy().eq_ignore_ascii_case(STORAGE_DIR_NAME))
            .unwrap_or(false);
        push_candidate(&mut out, &mut seen, hint.to_path_buf(), RootSource::UserSetting);
        if !is_root {
            push_candidate(
                &mut out,
                &mut seen,
                hint.join(STORAGE_DIR_NAME),
                RootSource::UserSetting,
            );
        }
        // 明确指定了来源后，失效也不能退回其他历史目录。
        return out;
    }

    if config_override.is_none() {
        if let Some(value) = std::env::var_os("WEPULSE_WECHAT_ROOT") {
            let text = value.to_string_lossy().trim().to_string();
            if !text.is_empty() {
                push_candidate(&mut out, &mut seen, PathBuf::from(text), RootSource::Env);
                return out;
            }
        }
    }

    let config_dir = match config_override {
        Some(dir) => Some(dir.to_path_buf()),
        None => config_dir(),
    };
    if let Some(dir) = config_dir.as_deref().filter(|path| client::is_local(path)) {
        for root in read_config_roots(dir) {
            push_candidate(&mut out, &mut seen, root, RootSource::ConfigIni);
        }
    }

    if !scan_drives && config_override.is_some() { return out; }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let profile = PathBuf::from(profile);
        push_candidate(
            &mut out,
            &mut seen,
            profile.join("Documents").join(STORAGE_DIR_NAME),
            RootSource::Documents,
        );
        push_candidate(
            &mut out,
            &mut seen,
            profile.join(STORAGE_DIR_NAME),
            RootSource::Documents,
        );
        push_candidate(
            &mut out,
            &mut seen,
            profile.join("Documents").join("WeChat Files"),
            RootSource::Documents,
        );
    }
    if let Some(onedrive) = std::env::var_os("OneDrive") {
        push_candidate(
            &mut out,
            &mut seen,
            PathBuf::from(onedrive).join("Documents").join(STORAGE_DIR_NAME),
            RootSource::Documents,
        );
    }

    if scan_drives {
        for letter in existing_drives() {
            for path in drive_candidates(letter) {
                push_candidate(&mut out, &mut seen, path, RootSource::DriveScan);
            }
        }
    }

    out
}

/// 旧的兼容入口：只要路径（不带来源）。
pub fn candidate_roots() -> Vec<PathBuf> {
    candidates(None, None, true)
        .into_iter()
        .map(|candidate| candidate.path)
        .collect()
}

/// 探测候选安装目录。
fn candidate_installs() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(value) = std::env::var_os("WEPULSE_WEIXIN_INSTALL") {
        let text = value.to_string_lossy().trim().to_string();
        if !text.is_empty() {
            roots.push(PathBuf::from(text));
        }
    }
    for base in [
        r"C:\Program Files\Tencent\Weixin",
        r"C:\Program Files (x86)\Tencent\Weixin",
        r"C:\Program Files\Tencent\WeChat",
        r"C:\Program Files (x86)\Tencent\WeChat",
    ] {
        roots.push(PathBuf::from(base));
    }
    for letter in existing_drives() {
        if letter == 'C' {
            continue;
        }
        roots.push(PathBuf::from(format!(r"{letter}:\Tencent\Weixin")));
        roots.push(PathBuf::from(format!(r"{letter}:\Tencent\WeChat")));
        roots.push(PathBuf::from(format!(r"{letter}:\Program Files\Tencent\Weixin")));
    }
    roots
}

/// 不是帐号目录的已知子目录（备份/缓存/资源目录，绝不当帐号）。
///
/// `xwechat_files` / `wechat_files` / `documents` 必须在这里：
/// ini 会同时产生「父目录」候选，若父目录里的 `xwechat_files` 被子目录当成帐号，
/// 就会把「数据根在但没登录」误判成「已就绪」（QA Round 1 反例）。
fn is_non_account_dir(name: &str) -> bool {
    const SKIP: [&str; 13] = [
        "all_users",
        "backup",
        "temp",
        "cache",
        "crash",
        "config",
        "emoticon",
        "applet",
        "msg",
        "sqlite",
        "xwechat_files",
        "wechat_files",
        "documents",
    ];
    SKIP.iter().any(|item| name.eq_ignore_ascii_case(item))
}

/// 目录名是否「像帐号」（微信 4.x 的帐号目录一律 `wxid_*`）。
fn looks_like_account_name(name: &str) -> bool {
    name.len() > 5 && name.to_ascii_lowercase().starts_with("wxid_")
}

/// 扫描目录不能证明登录身份。多个候选一律保留为歧义，不按修改时间选择。
pub(crate) fn accounts(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() { continue; }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.is_empty() || is_non_account_dir(&name) { continue; }
        let path = entry.path();
        if looks_like_account_name(&name) || path.join("db_storage").is_dir() {
            found.push(path);
        }
    }
    found.sort();
    Ok(found)
}

pub fn pick_account(root: &Path) -> Option<PathBuf> {
    let mut found = accounts(root).ok()?;
    if found.len() == 1 { found.pop() } else { None }
}

pub fn local_path(path: &Path) -> bool {
    client::is_local(path)
}

/// 校验并规范化用户手动指定的数据根。
///
/// 接受三种输入：`...\xwechat_files` 本身、它的父目录、或某个帐号目录。
/// 返回规范化后的 `...\xwechat_files`；失败返回**日常用语**（不含路径明文以外的敏感信息）。
pub fn validate_storage_root(raw: &str) -> Result<PathBuf, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("请选择微信的数据目录".to_string());
    }
    let path = PathBuf::from(text);
    if !local_path(&path) { return Err("请选择本机磁盘中的微信数据目录".into()); }
    if !path.exists() {
        return Err("这个目录不存在，请重新选择".to_string());
    }
    if !path.is_dir() {
        return Err("请选择一个文件夹，而不是文件".to_string());
    }

    let is_root = path
        .file_name()
        .map(|name| name.to_string_lossy().eq_ignore_ascii_case(STORAGE_DIR_NAME))
        .unwrap_or(false);
    if is_root {
        return Ok(path);
    }

    // 用户可能选了某个帐号目录（含 db_storage）→ 回到它的上级 xwechat_files
    if path.join("db_storage").is_dir() {
        if let Some(parent) = path.parent() {
            let parent_is_root = parent
                .file_name()
                .map(|name| name.to_string_lossy().eq_ignore_ascii_case(STORAGE_DIR_NAME))
                .unwrap_or(false);
            if parent_is_root {
                return Ok(parent.to_path_buf());
            }
        }
    }

    let nested = path.join(STORAGE_DIR_NAME);
    if nested.is_dir() {
        return Ok(nested);
    }
    Err("这个目录里没有 xwechat_files，请选择微信「存储位置」所在的那个目录".to_string())
}

/// 执行一次探测（真机口径：带盘符扫描）。
pub fn detect() -> WeChatProbe {
    detect_with(None)
}

/// 传入指定位置时只检查该位置。
pub fn detect_with(hint: Option<&Path>) -> WeChatProbe {
    detect_ex(hint, None, true)
}

/// 探测实现（可注入配置目录与是否扫盘，便于单测）。
pub fn detect_ex(hint: Option<&Path>, config_dir: Option<&Path>, scan_drives: bool) -> WeChatProbe {
    let mut probe = WeChatProbe::default();

    let client = client::detect();
    probe.client_running = client.running;
    if let Some(image) = client.image {
        probe.install_root = image.parent().map(Path::to_path_buf);
        probe.wx_version = client::version(&image);
    } else {
        for install in candidate_installs() {
            if !client::is_local(&install) { continue; }
            if ["Weixin.exe", "WeChat.exe"].iter().any(|exe| install.join(exe).is_file()) {
                probe.wx_version = version_of(&install);
                probe.install_root = Some(install);
                break;
            }
        }
    }

    let list = candidates(hint, config_dir, scan_drives);
    for candidate in list {
        probe.candidates_tried += 1;
        let is_root = candidate.path.file_name().is_some_and(|name| name.eq_ignore_ascii_case(STORAGE_DIR_NAME));
        // 不把普通父目录误报成微信存储位置。只探测规范化后的数据根。
        if !is_root || !candidate.path.is_dir() {
            continue;
        }
        probe.storage_root = Some(candidate.path.clone());
        probe.root_source = Some(candidate.source);
        let Ok(mut found) = accounts(&candidate.path) else {
            probe.directory_unreadable = true;
            return probe;
        };
        probe.account_count = found.len();
        if found.len() == 1 { probe.account_dir = found.pop(); }
        // 当前配置里的空目录也有意义，不改用其他盘的历史账号。
        return probe;
    }
    probe
}

/// 从安装文件读取版本资源，不用文件大小或任意文本伪装版本号。
pub fn version_of(install: &Path) -> Option<String> {
    ["Weixin.exe", "WeChat.exe"].iter().find_map(|name| client::version(&install.join(name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 临时目录（退出时自动清理）。
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!("wepulse-probe-{tag}-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).expect("建临时目录");
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    /// 造一棵 `xwechat_files` 假树（`accounts` 为空则只有 `all_users`）。
    fn fake_wechat_tree(parent: &Path, accounts: &[&str]) -> PathBuf {
        let root = parent.join(STORAGE_DIR_NAME);
        std::fs::create_dir_all(root.join("all_users")).expect("建 all_users");
        std::fs::create_dir_all(root.join("Backup").join("all_users")).expect("建备份");
        for account in accounts {
            let dir = root.join(account);
            std::fs::create_dir_all(dir.join("db_storage").join("message")).expect("建 db_storage");
            std::fs::write(dir.join("db_storage").join("message").join("message_0.db"), b"x")
                .expect("写假库");
        }
        root
    }

    #[test]
    fn 探测不panic且是结构化结果() {
        let probe = detect();
        assert!(probe.candidates_tried > 0, "至少要尝试用户目录候选");
        if !probe.has_storage() {
            assert!(probe.account_masked().is_none());
            assert!(probe.need_path_setup() || matches!(probe.state(), ProbeState::NoAccount | ProbeState::MultipleAccounts));
        }
    }

    #[test]
    fn 账号脱敏() {
        let mut probe = WeChatProbe::default();
        probe.storage_root = Some(PathBuf::from(r"C:\xwechat_files"));
        probe.account_dir = Some(PathBuf::from(r"C:\xwechat_files\wxid_abcdefg123"));
        assert_eq!(probe.account_masked().as_deref(), Some("wxi***23"));
    }

    #[test]
    fn ini里的自定义路径能被读到() {
        let temp = TempDir::new("ini");
        let documents = temp.path().join("WeChat_files").join("Documents");
        std::fs::create_dir_all(&documents).expect("建自定义存储父目录");
        let root = fake_wechat_tree(&documents, &["wxid_abcdefg123_aaaa"]);

        let config = temp.path().join("config");
        std::fs::create_dir_all(&config).expect("建配置目录");
        std::fs::write(
            config.join("51a1fffea11325a1e4104c6b3de47af7.ini"),
            documents.display().to_string(),
        )
        .expect("写 ini");

        let roots = read_config_roots(&config);
        assert!(roots.contains(&root), "ini 的父目录 + xwechat_files 应成为候选：{roots:?}");
        assert!(roots.contains(&documents), "父目录本身也应是候选：{roots:?}");

        // 真实探测路径：只给配置目录，不给 hint，也应命中
        let probe = detect_ex(None, Some(&config), false);
        assert_eq!(probe.state(), ProbeState::SingleCandidate, "应能从 ini 找到数据根");
        assert_eq!(probe.root_source, Some(RootSource::ConfigIni));
        assert_eq!(probe.storage_root.as_deref(), Some(root.as_path()));
        assert!(probe.account_masked().is_some());
        assert!(!probe.need_path_setup());
    }

    #[test]
    fn 忽略密钥文件与键值行与相对路径() {
        assert!(parse_ini_line("").is_none());
        assert!(parse_ini_line("; 注释").is_none());
        assert!(parse_ini_line("# 注释").is_none());
        assert!(parse_ini_line("key=value").is_none());
        assert!(parse_ini_line("relative\\path").is_none());
        assert!(parse_ini_line(r"D:\不存在的目录_zzz").is_none());
    }

    #[test]
    fn 盘符候选覆盖微信常见布局() {
        let list = drive_candidates('d');
        assert_eq!(list.len(), 4);
        assert_eq!(list[0], PathBuf::from(r"D:\xwechat_files"));
        assert_eq!(list[1], PathBuf::from(r"D:\WeChat_files\Documents\xwechat_files"));
        assert_eq!(list[2], PathBuf::from(r"D:\WeChat Files\Documents\xwechat_files"));
        assert_eq!(list[3], PathBuf::from(r"D:\Documents\xwechat_files"));
    }

    #[test]
    fn 候选去重且用户指定最优先() {
        let temp = TempDir::new("order");
        let root = fake_wechat_tree(temp.path(), &["wxid_abcdefg123_aaaa"]);
        let list = candidates(Some(&root), None, false);
        assert_eq!(list.first().map(|item| item.source), Some(RootSource::UserSetting));
        assert_eq!(list.first().map(|item| item.path.clone()), Some(root));
        let mut keys: Vec<String> = list
            .iter()
            .map(|item| item.path.to_string_lossy().to_lowercase())
            .collect();
        let before = keys.len();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), before, "候选不能重复");
    }

    #[test]
    fn 没有路径时要求用户配置路径() {
        // 空探测结果 = 没装微信也没数据根（不注入任何真实路径）
        let empty = WeChatProbe::default();
        assert_eq!(empty.state(), ProbeState::NotInstalled);
        assert!(empty.need_path_setup(), "找不到路径时必须引导用户配置");
        let hint = empty.hint().expect("必须给出提示");
        assert!(hint.contains("存储位置"), "提示要告诉用户去哪看路径：{hint}");
        assert!(hint.contains("选择数据目录"), "提示要给出唯一下一步：{hint}");

        // 装了微信但数据在别的盘：同样要求配置路径
        let installed = WeChatProbe {
            install_root: Some(PathBuf::from(r"C:\Program Files\Tencent\Weixin")),
            ..Default::default()
        };
        assert_eq!(installed.state(), ProbeState::NeedsPath);
        assert!(installed.need_path_setup());
        assert!(installed.hint().is_some_and(|text| text.contains("已检查")));
    }

    #[test]
    fn 找到数据根但没登录时提示登录而不是选路径() {
        let temp = TempDir::new("noaccount");
        let root = fake_wechat_tree(temp.path(), &[]);
        // 关掉盘符扫描、给一个空配置目录：避免本机真实微信数据把结论带跑
        let empty_config = temp.path().join("no-config");
        std::fs::create_dir_all(&empty_config).expect("建空配置目录");
        let probe = detect_ex(Some(&root), Some(&empty_config), false);
        assert_eq!(probe.state(), ProbeState::NoAccount);
        assert_eq!(probe.storage_root.as_deref(), Some(root.as_path()));
        assert!(probe.account_dir.is_none());
        assert!(!probe.need_path_setup(), "目录已定位，不该再让用户选路径");
        assert!(probe.hint().is_some_and(|text| text.contains("登录")));
    }

    #[test]
    fn 帐号目录跳过备份与all_users() {
        let temp = TempDir::new("account");
        let root = fake_wechat_tree(temp.path(), &["wxid_abcdefg123_aaaa", "wxid_zzzzzz999_bbbb"]);
        assert!(pick_account(&root).is_none(), "不得推断最近使用的账号");
        let detected = detect_ex(Some(&root), None, false);
        assert_eq!(detected.account_count, 2);
        assert_eq!(detected.state(), ProbeState::MultipleAccounts);
        assert!(detected.account_dir.is_none() && detected.account_masked().is_none());
        assert!(!detected.need_path_setup());
        assert!(!detected.account_verified());
        let single = TempDir::new("single");
        let root = fake_wechat_tree(single.path(), &["wxid_abcdefg123_aaaa"]);
        let account = pick_account(&root).expect("应有帐号目录");
        let name = account.file_name().expect("名字").to_string_lossy().to_string();
        assert!(name.starts_with("wxid_"), "不能把 all_users / Backup 当帐号：{name}");
        assert!(account.join("db_storage").is_dir());

        let only_meta = TempDir::new("meta");
        let meta_root = fake_wechat_tree(only_meta.path(), &[]);
        assert!(pick_account(&meta_root).is_none(), "只有 all_users/Backup 时应返回 None");
    }

    #[test]
    fn 父目录候选里的xwechat_files不能被当成帐号() {
        // QA Round 1 反例：ini 同时产生「父目录」与「父目录\xwechat_files」两个候选，
        // 父目录里的 xwechat_files 曾被当成帐号目录 → 没登录也被判「已就绪」。
        let temp = TempDir::new("parent-candidate");
        let documents = temp.path().join("WeChat_files").join("Documents");
        std::fs::create_dir_all(&documents).expect("建父目录");
        let root = fake_wechat_tree(&documents, &[]); // 数据根存在但没有 wxid_* 帐号
        assert!(root.is_dir());

        // 父目录本身不该挑出任何帐号
        assert!(
            pick_account(&documents).is_none(),
            "父目录里的 xwechat_files 不是帐号目录"
        );
        assert!(pick_account(&root).is_none(), "没有 wxid_* 时应返回 None");

        let config = temp.path().join("config");
        std::fs::create_dir_all(&config).expect("建配置目录");
        std::fs::write(config.join("abc.ini"), documents.display().to_string()).expect("写 ini");

        let probe = detect_ex(None, Some(&config), false);
        assert_eq!(
            probe.state(),
            ProbeState::NoAccount,
            "数据根在但没登录 → 不能误判成 ready（: {:?}）",
            probe
        );
        assert!(!probe.has_storage(), "没有帐号时不得声称可读");
        assert!(probe.account_dir.is_none(), "account_dir 必须是 None");
        assert_eq!(
            probe.storage_root.as_deref(),
            Some(root.as_path()),
            "storage_root 应停在 ...\\xwechat_files，而不是父目录"
        );
        assert!(!probe.need_path_setup(), "已定位数据根，不该让用户选路径");
        assert!(probe.hint().is_some_and(|text| text.contains("登录")));
        assert_eq!(probe.root_source, Some(RootSource::ConfigIni));
    }

    #[test]
    fn 用户指定路径的三种合法输入与两类非法输入() {
        let temp = TempDir::new("validate");
        let root = fake_wechat_tree(temp.path(), &["wxid_abcdefg123_aaaa"]);
        let parent = root.parent().expect("父目录").to_path_buf();
        let account = root.join("wxid_abcdefg123_aaaa");

        assert_eq!(validate_storage_root(&root.display().to_string()), Ok(root.clone()));
        assert_eq!(validate_storage_root(&parent.display().to_string()), Ok(root.clone()));
        assert_eq!(validate_storage_root(&account.display().to_string()), Ok(root.clone()));

        let missing = temp.path().join("不存在");
        assert!(validate_storage_root(&missing.display().to_string()).is_err());
        let empty_dir = temp.path().join("空目录");
        std::fs::create_dir_all(&empty_dir).expect("建空目录");
        let error = validate_storage_root(&empty_dir.display().to_string()).expect_err("应拒绝");
        assert!(error.contains("xwechat_files"), "错误要说清缺什么：{error}");
        assert!(validate_storage_root("   ").is_err());
    }

    #[test]
    fn 指定路径失效或为空时不回退到其他帐号() {
        let temp = TempDir::new("stale");
        let config = temp.path().join("config");
        std::fs::create_dir_all(&config).unwrap();
        fake_wechat_tree(temp.path(), &["wxid_older"]);
        std::fs::write(config.join("old.ini"), temp.path().display().to_string()).unwrap();
        let missing = temp.path().join("lost").join(STORAGE_DIR_NAME);
        let probe = detect_ex(Some(&missing), Some(&config), false);
        assert!(probe.storage_root.is_none() && probe.account_dir.is_none());
        std::fs::create_dir_all(&missing).unwrap();
        let probe = detect_ex(Some(&missing), Some(&config), false);
        assert_eq!(probe.state(), ProbeState::NoAccount);
        assert!(!probe.account_verified());
    }

    #[cfg(windows)]
    #[test]
    fn 不探测网络与设备路径() {
        for path in [r"\\example.invalid\xwechat_files", r"\\?\C:\xwechat_files", r"C:\..\xwechat_files", r"C:xwechat_files"] {
            assert!(!local_path(Path::new(path)));
            assert!(validate_storage_root(path).is_err());
            assert!(candidates(Some(Path::new(path)), None, false).is_empty());
        }
    }

    #[test]
    fn 探测结果不含敏感字段() {
        let temp = TempDir::new("privacy");
        fake_wechat_tree(temp.path(), &["wxid_abcdefg123_aaaa"]);
        let probe = detect_with(Some(temp.path()));
        let text = format!("{probe:?}");
        assert!(!text.to_lowercase().contains("secret"));
        assert!(!text.contains("sk-"));
        // 只报来源类型，不把内容写进任何对外文本
        assert!(RootSource::ConfigIni.as_str() == "wechatConfig");
        assert!(RootSource::parse("wechatConfig") == Some(RootSource::ConfigIni));
    }
}
