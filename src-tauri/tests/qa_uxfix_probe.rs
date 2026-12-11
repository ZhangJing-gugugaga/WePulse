//! QA 独立验证：微信数据根「发现」能力（不触碰任何真实聊天数据库内容）。
//!
//! 背景（用户真机反馈）：找不到微信路径时**引导用户配置**，而不是直接显示「连接失败」。
//! 本轮后端新增「读 `%APPDATA%\Tencent\xwechat\config\*.ini` 的存储位置 + 逐盘扫描」。
//!
//! 本文件只用**合成/隔离**数据验证「发现逻辑」，绝不读取、写入、解析任何真实聊天库：
//! - 造一个临时 `config/*.ini`（首行 = 一个临时假父目录的绝对路径）；
//! - 造一棵临时假 `xwechat_files` 树（含一个占位帐号目录 + `db_storage`）；
//! - 通过后端**可注入的** `detect_ex(hint, config_dir_override, scan_drives)` 走同一套发现逻辑。
//!
//! 真机只读校验放在 `#[ignore]` 里，仅开发机手动 `cargo test -- --ignored` 时才跑，
//! 且只报告「是否发现数据根」等布尔信息，不打印任何真实路径或帐号 id。

use std::fs;
use std::path::{Path, PathBuf};

use wepulse_lib::datasource::wechat::probe;

/// 建一个干净的临时目录（按 tag + 进程号隔离，避免并发串味）。
fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wepulse-qa-probe-{}-{}", tag, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("建临时目录");
    dir
}

/// 造一棵「父目录 / xwechat_files / 占位帐号 / db_storage」假树，返回 (父目录, 数据根)。
fn fake_tree(base: &Path, account: &str) -> (PathBuf, PathBuf) {
    let parent = base.join("WeChat_files").join("Documents");
    let root = parent.join("xwechat_files");
    let account_dir = root.join(account);
    fs::create_dir_all(account_dir.join("db_storage")).expect("建假 xwechat_files 树");
    (parent, root)
}

/// 写一个与真实结构同构的 ini（首行 = 存储位置父目录的绝对路径）。
fn write_ini(config_dir: &Path, parent: &Path) {
    fs::create_dir_all(config_dir).expect("建 config 目录");
    let ini = config_dir.join("51a1fffea11325a1e4104c6b3de47af7.ini");
    // 真实 ini 用 CRLF；这里保持一致，验证解析容忍换行。
    fs::write(&ini, format!("{}\r\n", parent.display())).expect("写 ini");
}

#[test]
fn 从同构ini发现自定义数据根_并判为可用() {
    let base = temp_dir("ini");
    let (parent, root) = fake_tree(&base, "wxid_qa_placeholder_01");
    let config = base.join("config");
    write_ini(&config, &parent);

    // 关键：只给配置目录覆盖 + 关掉盘符扫描，结果必须只来自 ini（可复现、不受本机磁盘影响）。
    let found = probe::detect_ex(None, Some(&config), false);

    assert_eq!(
        found.storage_root.as_deref(),
        Some(root.as_path()),
        "应能从这个 ini 的首行发现 ...\\xwechat_files"
    );
    assert!(
        !found.need_path_setup(),
        "已定位到数据根，就不该再要求用户手工选路径"
    );
    assert_eq!(found.hint(), None, "可用时不应有『选路径/先登录』的提示");

    // 帐号必须脱敏：方法返回的形状不得包含完整占位 id。
    let masked = found.account_masked().expect("应识别出一个帐号目录");
    assert!(
        !masked.contains("wxid_qa_placeholder_01"),
        "脱敏帐号不得回显完整目录名：{masked}"
    );
    assert!(masked.len() < "wxid_qa_placeholder_01".len(), "应为截断脱敏：{masked}");

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn 回归防护_数据根空但存在时不再误判为就绪() {
    // 缺陷修复于 ba14524（is_non_account_dir SKIP 加 xwechat_files + pick_account 结构判定）。
    // 修复前：account_dir=Some(…\xwechat_files)、has_storage=true、storage_root=父目录；
    // 修复后应为 NoAccount：storage_root=…\xwechat_files、account_dir=None、hint 走「先登录」。
    let base = temp_dir("noacct");
    let parent = base.join("WeChat_files").join("Documents");
    let root = parent.join("xwechat_files");
    // 只有数据根，没有任何帐号目录（成员还没登录过新版微信）。
    fs::create_dir_all(&root).expect("建空数据根");
    let config = base.join("config");
    write_ini(&config, &parent);

    let found = probe::detect_ex(None, Some(&config), false);

    eprintln!(
        "DIAG noacct: storage_root={:?} account_dir={:?} has_storage={} need_path_setup={} hint={:?}",
        found.storage_root,
        found.account_dir,
        found.has_storage(),
        found.need_path_setup(),
        found.hint()
    );

    assert_eq!(
        found.storage_root.as_deref(),
        Some(root.as_path()),
        "storage_root 应停在 ...\\xwechat_files（不应退回到父目录）"
    );
    assert!(
        found.account_dir.is_none(),
        "没有 wxid_* 时不应识别出帐号：{:?}",
        found.account_dir
    );
    assert!(!found.has_storage(), "无帐号时 has_storage 必须为 false（否则会假就绪）");
    assert!(
        !found.need_path_setup(),
        "数据根已找到，只是没帐号——这不是『选路径』场景"
    );
    let hint = found.hint().expect("该给『先登录』提示");
    assert!(hint.contains("登录"), "提示应引导先登录，实际：{hint}");

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn 父目录里的无关子目录也不被当成帐号() {
    let base = temp_dir("sibling");
    let parent = base.join("WeChat_files").join("Documents");
    let root = parent.join("xwechat_files");
    fs::create_dir_all(&root).expect("建空 xwechat_files");
    // 父目录里除 xwechat_files 外还有无关子目录（如「某资料」）：二者都不能被当成帐号。
    fs::create_dir_all(parent.join("某资料")).expect("建无关子目录");
    let config = base.join("config");
    write_ini(&config, &parent);

    let found = probe::detect_ex(None, Some(&config), false);
    assert_eq!(
        found.storage_root.as_deref(),
        Some(root.as_path()),
        "storage_root 应为 ...\\xwechat_files"
    );
    assert!(
        found.account_dir.is_none(),
        "无关子目录与 xwechat_files 都不应被当成帐号：{:?}",
        found.account_dir
    );
    assert!(!found.has_storage(), "不应假就绪");

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn 完全找不到路径时_必须要求选路径并给出日常用语提示() {
    let base = temp_dir("empty");
    let config = base.join("config"); // 空配置目录：没有任何 ini
    fs::create_dir_all(&config).expect("建空 config");

    let found = probe::detect_ex(None, Some(&config), false);

    assert!(found.storage_root.is_none(), "空配置 + 不扫盘时不应找到数据根");
    assert!(found.need_path_setup(), "找不到路径时必须引导用户选数据目录");
    let hint = found.hint().expect("必须带下一步提示");
    // 文案纪律：不含盘符/反斜杠路径明文，不含帐号 id。
    assert!(!hint.contains('\\'), "提示里不应回显真实路径：{hint}");
    assert!(!hint.to_lowercase().contains("wxid"), "提示里不得出现帐号 id：{hint}");

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn 手动指定数据根的三种输入都被规范化到xwechat_files() {
    let base = temp_dir("validate");
    let (parent, root) = fake_tree(&base, "wxid_qa_account_02");

    // 1) 直接给 ...\xwechat_files
    assert_eq!(
        probe::validate_storage_root(&root.display().to_string()),
        Ok(root.clone()),
        "数据根本身应被接受"
    );
    // 2) 给父目录（如 D:\WeChat_files\Documents）
    assert_eq!(
        probe::validate_storage_root(&parent.display().to_string()),
        Ok(root.clone()),
        "父目录应被规范化为其下的 xwechat_files"
    );
    // 3) 给某个帐号目录
    let account = root.join("wxid_qa_account_02");
    assert_eq!(
        probe::validate_storage_root(&account.display().to_string()),
        Ok(root.clone()),
        "帐号目录应回溯到上级 xwechat_files"
    );

    // 不存在 / 结构不对 / 空串：都必须是 Err（后端映射为 NOT_FOUND / INVALID_ARG）。
    let missing = base.join("does_not_exist");
    assert!(probe::validate_storage_root(&missing.display().to_string()).is_err());
    let wrong = base.join("plain_dir");
    fs::create_dir_all(&wrong).expect("建普通目录");
    assert!(
        probe::validate_storage_root(&wrong.display().to_string()).is_err(),
        "存在但里面没有 xwechat_files 的目录应被拒绝"
    );
    assert!(probe::validate_storage_root("   ").is_err(), "空白输入应被拒绝");

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn 逐盘候选覆盖常见安装布局() {
    let cands = probe::drive_candidates('D');
    let joined: Vec<String> = cands.iter().map(|p| p.display().to_string().to_lowercase()).collect();
    assert!(
        joined.iter().any(|s| s.ends_with("\\xwechat_files")),
        "应包含 <盘>:\\xwechat_files：{joined:?}"
    );
    assert!(
        joined.iter().any(|s| s.ends_with("\\wechat_files\\documents\\xwechat_files")),
        "应包含 <盘>:\\WeChat_files\\Documents\\xwechat_files：{joined:?}"
    );
}

/// 真机只读校验：仅开发机手动运行 `cargo test -- --ignored`。
///
/// 只读取真实 `%APPDATA%\Tencent\xwechat\config` 里的 ini 与目录结构（元信息），
/// **不打开、不解析、不写入任何聊天数据库**，也不打印任何真实路径 / 帐号 id。
#[test]
#[ignore = "仅开发机手动：验证真实 ini 可被发现；不读聊天库"]
fn 真机_从真实配置只读发现数据根() {
    let Some(config) = probe::config_dir() else {
        eprintln!("本机没有微信配置目录，跳过（非失败）");
        return;
    };
    // 关掉盘符扫描，只用真实 ini，避免受无关磁盘影响；仍然只读。
    let found = probe::detect_ex(None, Some(&config), false);
    eprintln!(
        "真机只读：storage_root_present={} need_path_setup={} candidates_tried={} account_masked_present={}",
        found.storage_root.is_some(),
        found.need_path_setup(),
        found.candidates_tried,
        found.account_masked().is_some()
    );
    assert!(
        found.storage_root.is_some(),
        "本机存在微信配置 ini 时，应能只读发现数据根"
    );
    // 声明式证明：脱敏输出不含完整目录名。
    if let Some(masked) = found.account_masked() {
        assert!(!masked.contains("wxid_"), "脱敏输出不应含完整 wxid 前缀：{masked}");
    }
}
