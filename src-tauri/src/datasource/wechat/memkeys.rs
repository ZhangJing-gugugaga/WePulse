//! 当前登录微信的数据库密钥自动解锁（只读）。
//!
//! 流程只有一条：在正在运行的 `Weixin.exe` 地址空间里定位 WeChat 4.x
//! `Config.Cipher` 节点，解出候选密钥，再用各账号 `db_storage` 中数据库首页的
//! HMAC 验证密钥归属。哪个账号的消息分片和联系人库能全部通过验证，哪个就是
//! 当前登录账号；多账号目录不再需要猜时间戳。
//!
//! 边界：只调用 `OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION)` 和
//! `ReadProcessMemory`，不写进程内存，不修改微信文件，不输出密钥明文。扫描结果
//! 只以 DPAPI 密文写入 `<work_dir>/wx_keys.dat`。

use std::path::Path;

use super::{keysource, page_cipher, probe::WeChatProbe};
use crate::error::{AppError, AppResult, ErrCode};
#[cfg(all(windows, target_pointer_width = "64"))]
use std::ffi::c_void;

#[cfg(all(windows, target_pointer_width = "64"))]
mod win {
    use std::ffi::c_void;

    pub type Handle = *mut c_void;
    pub const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    pub const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    pub const PROCESS_VM_READ: u32 = 0x0010;
    pub const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
    pub const MEM_COMMIT: u32 = 0x1000;
    pub const PAGE_GUARD: u32 = 0x100;
    pub const PAGE_NOACCESS: u32 = 0x01;

    #[repr(C)]
    pub struct ProcessEntry32W {
        pub dw_size: u32,
        pub cnt_usage: u32,
        pub th32_process_id: u32,
        pub th32_default_heap_id: usize,
        pub th32_module_id: u32,
        pub cnt_threads: u32,
        pub th32_parent_process_id: u32,
        pub pc_pri_class_base: i32,
        pub dw_flags: u32,
        pub sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    pub struct MemoryBasicInformation {
        pub base_address: *mut c_void,
        pub allocation_base: *mut c_void,
        pub allocation_protect: u32,
        pub _align1: u32,
        pub region_size: usize,
        pub state: u32,
        pub protect: u32,
        pub _align2: u32,
    }

    #[repr(C)]
    pub struct ProcessMemoryCounters {
        pub cb: u32,
        pub page_fault_count: u32,
        pub peak_working_set_size: usize,
        pub working_set_size: usize,
        pub quota_peak_paged_pool_usage: usize,
        pub quota_paged_pool_usage: usize,
        pub quota_peak_non_paged_pool_usage: usize,
        pub quota_non_paged_pool_usage: usize,
        pub pagefile_usage: usize,
        pub peak_pagefile_usage: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        pub fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> Handle;
        pub fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        pub fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        pub fn CloseHandle(object: Handle) -> i32;
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        pub fn ReadProcessMemory(
            process: Handle,
            base: *const c_void,
            buffer: *mut c_void,
            size: usize,
            read: *mut usize,
        ) -> i32;
        pub fn K32GetProcessMemoryInfo(
            process: Handle,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
        pub fn VirtualQueryEx(
            process: Handle,
            address: *const c_void,
            info: *mut MemoryBasicInformation,
            length: usize,
        ) -> usize;
    }
}

/// WCDB 类名字符串；附近的内存结构持有 `Config.Cipher` 密文。
const NEEDLE: &[u8] = b"com.Tencent.WCDB.Config.Cipher";
/// WeChat 4.1 runtime Config.Cipher 的 32 字节循环 XOR 掩码。
const CONFIG_XOR_MASK: &[u8] = &[
    0xd2, 0xc7, 0x44, 0x24, 0x58, 0x02, 0x00, 0x00, 0x00, 0x48, 0x89, 0x44, 0x24,
    0x50, 0x48, 0x8b, 0x45, 0x00, 0x48, 0x84, 0x4c, 0x24, 0x48, 0x48, 0x89, 0x44,
    0x25, 0x40, 0x48, 0x58, 0x4c, 0x24,
];
const CHUNK: usize = 4 * 1024 * 1024;
const MAX_REGION: usize = 1024 * 1024 * 1024;
const MAX_PROCESS_BYTES: usize = 3 * 1024 * 1024 * 1024;
const MAX_CANDIDATES: usize = 512;
const MIN_USER_ADDRESS: u64 = 0x1_0000;
const MAX_USER_ADDRESS: u64 = 0x0000_7fff_ffff_ffff;

#[derive(Clone)]
struct DbTarget {
    rel: String,
    salt: [u8; 16],
    page1: [u8; page_cipher::PAGE_SIZE],
}

#[derive(Clone)]
struct AccountTargets {
    dir: std::path::PathBuf,
    name: String,
    dbs: Vec<DbTarget>,
    required: Vec<String>,
}

/// 找到当前登录账号、自动取密钥并写入 DPAPI 缓存。只修改 `probe` 的账号选择字段。
///
/// 单元测试默认不读取开发机真实微信进程；真实内存验收用
/// `cargo test live_scan_wechat_memory -- --ignored --nocapture`。
pub fn prepare_session(probe: &mut WeChatProbe, work_dir: &Path) -> AppResult<()> {
    if cfg!(test) && std::env::var_os("WEPULSE_LIVE_WX_TEST").is_none() {
        return Err(AppError::new(ErrCode::WxKeyUnavailable));
    }
    if probe.client_running != Some(true) {
        return Err(AppError::new(ErrCode::WxNotLoggedIn));
    }
    let Some(root) = probe.storage_root.clone() else {
        return Err(AppError::new(ErrCode::WxKeyUnavailable));
    };
    if !root.is_dir() {
        return Err(AppError::new(ErrCode::WxKeyUnavailable));
    }
    let dirs = super::probe::accounts(&root).map_err(|_| AppError::new(ErrCode::WxSnapshotFailed))?;
    let accounts = load_accounts(&dirs);
    if accounts.is_empty() {
        return Err(AppError::new(ErrCode::WxNotLoggedIn));
    }

    // 只有唯一账号目录时才信任旧缓存；多账号目录必须重新扫描当前进程，
    // 否则切号后旧账号的缓存会继续解密旧库并被误判为当前登录。
    if accounts.len() == 1 {
        if let Ok(cached) = keysource::load_cached_key_map(work_dir) {
            if cached.account == accounts[0].name
                && account_covered(&accounts[0], &cached.keys)
                && verify_key_map(&accounts[0], &cached.keys)
            {
                apply_selection(probe, &accounts[0]);
                return Ok(());
            }
        }
    }

    let found = scan_accounts(&accounts)?;
    let map = keys_by_target(&accounts, &found);
    let matched: Vec<&AccountTargets> = accounts
        .iter()
        .filter(|account| account_covered(account, &map))
        .collect();
    if matched.len() != 1 {
        return Err(AppError::new(ErrCode::WxKeyUnavailable)
            .detail(format!("当前登录账号匹配数={}", matched.len())));
    }
    let account = matched[0];
    let mut account_keys = std::collections::BTreeMap::new();
    for db in &account.dbs {
        if let Some(key) = found.get(&db.salt) {
            account_keys.insert(db.rel.clone(), hex_encode(key));
        }
    }
    keysource::save_key_map(work_dir, &account.name, &account_keys)?;
    apply_selection(probe, account);
    Ok(())
}

fn apply_selection(probe: &mut WeChatProbe, account: &AccountTargets) {
    probe.account_dir = Some(account.dir.clone());
    probe.verified_account_dir = Some(account.dir.clone());
    // 已经按当前登录进程确认了唯一活跃账号，后续 `state()` 不再把它当歧义目录。
    probe.account_count = 1;
}

fn load_accounts(dirs: &[std::path::PathBuf]) -> Vec<AccountTargets> {
    let mut accounts = Vec::new();
    for dir in dirs {
        let db_storage = dir.join("db_storage");
        if !db_storage.is_dir() {
            continue;
        }
        let mut dbs = Vec::new();
        collect_db_targets(&db_storage, &db_storage, &mut dbs);
        if dbs.is_empty() {
            continue;
        }
        let required = super::probe::WeChatProbe {
            account_dir: Some(dir.clone()),
            ..Default::default()
        }
        .database_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| {
            path.strip_prefix(&db_storage)
                .ok()
                .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        })
        .collect::<Vec<_>>();
        if required.is_empty() {
            continue;
        }
        accounts.push(AccountTargets {
            dir: dir.clone(),
            name: dir
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default(),
            dbs,
            required,
        });
    }
    accounts
}

fn collect_db_targets(root: &Path, current: &Path, out: &mut Vec<DbTarget>) {
    let Ok(entries) = std::fs::read_dir(current) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else { continue };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            collect_db_targets(root, &path, out);
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.to_ascii_lowercase().ends_with(".db") {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let rel = rel.to_string_lossy().replace('\\', "/");
        let Ok(mut file) = std::fs::File::open(&path) else { continue };
        use std::io::Read;
        let mut page1 = [0u8; page_cipher::PAGE_SIZE];
        if file.read_exact(&mut page1).is_err() {
            continue;
        }
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&page1[..16]);
        out.push(DbTarget { rel, salt, page1 });
    }
}

fn keys_by_target(
    accounts: &[AccountTargets],
    found: &std::collections::HashMap<[u8; 16], [u8; 32]>,
) -> std::collections::BTreeMap<String, Vec<u8>> {
    let mut map = std::collections::BTreeMap::new();
    for account in accounts {
        for db in &account.dbs {
            if let Some(key) = found.get(&db.salt) {
                map.insert(format!("{}/{}", account.name, db.rel), key.to_vec());
            }
        }
    }
    map
}

fn account_covered(
    account: &AccountTargets,
    map: &std::collections::BTreeMap<String, Vec<u8>>,
) -> bool {
    account.required.iter().all(|rel| {
        map.get(&format!("{}/{}", account.name, rel))
            .or_else(|| map.get(rel))
            .is_some()
    })
}

fn verify_key_map(
    account: &AccountTargets,
    keys: &std::collections::BTreeMap<String, Vec<u8>>,
) -> bool {
    account.required.iter().all(|rel| {
        let Some(db) = account.dbs.iter().find(|db| &db.rel == rel) else { return false };
        let Some(material) = keys.get(rel).or_else(|| keys.get(&format!("{}/{}", account.name, rel))) else {
            return false;
        };
        verify_key_bytes(material, &db.page1)
    })
}

fn verify_key_bytes(material: &[u8], page1: &[u8; page_cipher::PAGE_SIZE]) -> bool {
    if material.len() < 32 {
        return false;
    }
    page_cipher::PageCipher::from_material(material, page1)
        .and_then(|cipher| cipher.decrypt_page_number(page1, 1))
        .is_some()
}

/// 扫描当前全部 `Weixin.exe` 进程，返回 salt → 32 字节 enc_key。
#[cfg(all(windows, target_pointer_width = "64"))]
fn scan_accounts(
    accounts: &[AccountTargets],
) -> AppResult<std::collections::HashMap<[u8; 16], [u8; 32]>> {
    let targets: Vec<(AccountTargets, DbTarget)> = accounts
        .iter()
        .flat_map(|account| {
            account
                .dbs
                .iter()
                .cloned()
                .map(move |db| (account.clone(), db))
        })
        .collect();
    let mut found = std::collections::HashMap::new();
    for pid in weixin_pids() {
        let Some(handle) = ProcessHandle::open(pid) else { continue };
        scan_process(&handle, &targets, &mut found);
        // 只要有一个账号的必要库全部通过首页校验就可以停：这个账号就是
        // 当前登录进程正在用的账号。旧账号留在磁盘上的库在本进程里没有密钥。
        let matched_now = accounts.iter().any(|account| {
            let map = keys_by_target(std::slice::from_ref(account), &found);
            account_covered(account, &map)
        });
        if matched_now {
            break;
        }
    }
    Ok(found)
}

#[cfg(not(all(windows, target_pointer_width = "64")))]
fn scan_accounts(
    _accounts: &[AccountTargets],
) -> AppResult<std::collections::HashMap<[u8; 16], [u8; 32]>> {
    Err(AppError::new(ErrCode::WxKeyUnavailable).detail("仅支持 64 位 Windows 微信"))
}

#[cfg(all(windows, target_pointer_width = "64"))]
fn weixin_pids() -> Vec<u32> {
    use win::*;
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
        return Vec::new();
    }
    let mut pids = Vec::new();
    let mut entry: ProcessEntry32W = unsafe { std::mem::zeroed() };
    entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
    unsafe {
        let mut ok = Process32FirstW(snapshot, &mut entry) != 0;
        while ok {
            let end = entry
                .sz_exe_file
                .iter()
                .position(|ch| *ch == 0)
                .unwrap_or(entry.sz_exe_file.len());
            let name = String::from_utf16_lossy(&entry.sz_exe_file[..end]);
            if name.eq_ignore_ascii_case("Weixin.exe") {
                let working_set = ProcessHandle::open(entry.th32_process_id)
                    .map(|handle| handle.working_set())
                    .unwrap_or(0);
                pids.push((entry.th32_process_id, working_set));
            }
            ok = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    // 主进程通常占数百 MB~1 GB，渲染/解码子进程只有几 MB。先扫大的，
    // 找到当前账号后即可提前结束，避免白白扫一遍子进程。
    pids.sort_by(|&(pid_a, ws_a), &(pid_b, ws_b)| ws_b.cmp(&ws_a).then(pid_a.cmp(&pid_b)));
    pids.into_iter().map(|(pid, _)| pid).collect()
}

#[cfg(all(windows, target_pointer_width = "64"))]
struct ProcessHandle(win::Handle);

#[cfg(all(windows, target_pointer_width = "64"))]
impl ProcessHandle {
    fn open(pid: u32) -> Option<Self> {
        let handle = unsafe {
            win::OpenProcess(
                win::PROCESS_VM_READ | win::PROCESS_QUERY_INFORMATION,
                0,
                pid,
            )
        };
        if handle.is_null() || handle == win::INVALID_HANDLE_VALUE {
            None
        } else {
            Some(Self(handle))
        }
    }

    fn working_set(&self) -> usize {
        let mut counters: win::ProcessMemoryCounters = unsafe { std::mem::zeroed() };
        counters.cb = std::mem::size_of::<win::ProcessMemoryCounters>() as u32;
        let ok = unsafe {
            win::K32GetProcessMemoryInfo(self.0, &mut counters, counters.cb)
        };
        if ok != 0 {
            counters.working_set_size
        } else {
            0
        }
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
impl Drop for ProcessHandle {
    fn drop(&mut self) {
        unsafe {
            win::CloseHandle(self.0);
        }
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
fn scan_process(
    handle: &ProcessHandle,
    targets: &[(AccountTargets, DbTarget)],
    found: &mut std::collections::HashMap<[u8; 16], [u8; 32]>,
) {
    let needles = collect_needle_addresses(handle);
    let debug = std::env::var_os("WEPULSE_SCAN_DEBUG").is_some();
    if debug {
        eprintln!("[memkeys] needles={}", needles.len());
    }
    if needles.is_empty() {
        return;
    }
    let needle_len = NEEDLE.len() as u64;
    let patterns: Vec<([u8; 16], u64)> = needles
        .iter()
        .map(|&addr| {
            let mut pattern = [0u8; 16];
            pattern[..8].copy_from_slice(&addr.to_le_bytes());
            pattern[8..].copy_from_slice(&needle_len.to_le_bytes());
            (pattern, addr)
        })
        .collect();
    if debug {
        eprintln!("[memkeys] patterns={}", patterns.len());
    }
    let mut candidate_count = 0usize;
    let mut seen = std::collections::HashSet::new();
    for_each_readable_chunk(handle, 0x100, |base, data| {
        if candidate_count >= MAX_CANDIDATES {
            return;
        }
        for (pattern, needle_addr) in &patterns {
            let mut search_from = 0usize;
            while let Some(found_at) = find_bytes(&data[search_from..], pattern) {
                let pos = search_from + found_at;
                let qaddr = base.wrapping_add(pos as u64);
                for (key, embedded_salt) in extract_from_node(handle, qaddr, *needle_addr) {
                    if !seen.insert((key, embedded_salt)) {
                        continue;
                    }
                    candidate_count += 1;
                    let target_matches_salt = embedded_salt
                        .is_some_and(|salt| targets.iter().any(|(_, db)| db.salt == salt));
                    for (_, db) in targets {
                        if found.contains_key(&db.salt) {
                            continue;
                        }
                        if target_matches_salt && embedded_salt != Some(db.salt) {
                            continue;
                        }
                        if verify_key_bytes(&key, &db.page1) {
                            found.insert(db.salt, key);
                        }
                    }
                    if candidate_count >= MAX_CANDIDATES {
                        return;
                    }
                }
                search_from = pos + 1;
                if search_from >= data.len() {
                    break;
                }
            }
        }
    });
    if debug {
        eprintln!("[memkeys] candidates={}", candidate_count);
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
fn collect_needle_addresses(handle: &ProcessHandle) -> Vec<u64> {
    let mut out = Vec::new();
    for_each_readable_chunk(handle, NEEDLE.len().saturating_sub(1), |base, data| {
        let mut from = 0usize;
        while let Some(found) = find_bytes(&data[from..], NEEDLE) {
            let pos = from + found;
            out.push(base.wrapping_add(pos as u64));
            from = pos + 1;
            if from >= data.len() || out.len() > 64 {
                return;
            }
        }
    });
    out
}

#[cfg(all(windows, target_pointer_width = "64"))]
fn extract_from_node(
    handle: &ProcessHandle,
    qaddr: u64,
    needle_addr: u64,
) -> Vec<([u8; 32], Option<[u8; 16]>)> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    let call_no = CALLS.fetch_add(1, Ordering::Relaxed);
    let debug = std::env::var_os("WEPULSE_SCAN_DEBUG").is_some() && call_no < 8;
    let mut out = Vec::new();
    let Some(node) = qaddr.checked_sub(0x10) else { return out };
    let Some(node_bytes) = read_mem(handle, node, 0x50) else { return out };
    let q = |off: usize| -> u64 {
        let mut bytes = [0u8; 8];
        bytes.copy_from_slice(&node_bytes[off..off + 8]);
        u64::from_le_bytes(bytes)
    };
    if debug {
        eprintln!("[memkeys] node qaddr={qaddr:#x} sptr={:#x} slen={} cfg={:#x}", q(0x10), q(0x18), q(0x28));
    }
    if q(0x10) != needle_addr || q(0x18) != NEEDLE.len() as u64 {
        return out;
    }
    let config = q(0x28);
    if !(MIN_USER_ADDRESS..=MAX_USER_ADDRESS).contains(&config) {
        return out;
    }
    let Some(blob_obj) = read_mem(handle, config.wrapping_add(0x88), 0x28) else { return out };
    let data_ptr = u64::from_le_bytes(blob_obj[0x08..0x10].try_into().unwrap_or([0; 8]));
    let data_len = u64::from_le_bytes(blob_obj[0x10..0x18].try_into().unwrap_or([0; 8]));
    if data_ptr == 0
        || !(MIN_USER_ADDRESS..=MAX_USER_ADDRESS).contains(&data_ptr)
        || !(1..=0x400).contains(&data_len)
    {
        return out;
    }
    let Some(blob) = read_mem(handle, data_ptr, data_len as usize) else { return out };
    if blob.len() > 1024 {
        return out;
    }
    let decoded: Vec<u8> = blob
        .iter()
        .enumerate()
        .map(|(index, byte)| byte ^ CONFIG_XOR_MASK[index % CONFIG_XOR_MASK.len()])
        .collect();
    if debug && call_no < 3 {
        eprintln!("[memkeys] blob len={} decoded_head={:02x?}", decoded.len(), &decoded[..8.min(decoded.len())]);
    }
    out.extend(find_config_candidates(&decoded));
    out
}

#[cfg(all(windows, target_pointer_width = "64"))]
fn for_each_readable_chunk(handle: &ProcessHandle, overlap: usize, mut visit: impl FnMut(u64, &[u8])) {
    use win::*;
    let debug = std::env::var_os("WEPULSE_SCAN_DEBUG").is_some();
    let mut queries = 0usize;
    let mut readable_regions = 0usize;
    let mut bytes_read = 0usize;
    let mut address: u64 = 0;
    let mut budget = MAX_PROCESS_BYTES;
    while budget > 0 {
        let mut info: MemoryBasicInformation = unsafe { std::mem::zeroed() };
        let got = unsafe {
            VirtualQueryEx(
                handle.0,
                address as *const c_void,
                &mut info,
                std::mem::size_of::<MemoryBasicInformation>(),
            )
        };
        if got == 0 || info.region_size == 0 {
            if debug && queries < 3 {
                eprintln!("[memkeys] vq stop at {address:#x} got={got} size={:#x}", info.region_size);
            }
            break;
        }
        queries += 1;
        let base = info.base_address as u64;
        let size = info.region_size as u64;
        let protect = info.protect & 0xff;
        let readable = info.state == MEM_COMMIT
            && info.protect & PAGE_GUARD == 0
            && protect != PAGE_NOACCESS
            && matches!(protect, 0x02 | 0x04 | 0x08 | 0x20 | 0x40 | 0x80)
            && size <= MAX_REGION as u64;
        if readable {
            readable_regions += 1;
            let overlap = overlap.min(CHUNK / 2);
            let mut offset: u64 = 0;
            let mut tail: Vec<u8> = Vec::new();
            let mut tail_base: u64 = 0;
            while offset < size && budget > 0 {
                let want = ((size - offset) as usize).min(CHUNK);
                let Some(mut chunk) = read_mem(handle, base + offset, want) else { break };
                bytes_read += chunk.len();
                budget = budget.saturating_sub(chunk.len());
                let chunk_base = base + offset;
                if tail.is_empty() {
                    visit(chunk_base, &chunk);
                } else {
                    let mut joined = Vec::with_capacity(tail.len() + chunk.len());
                    joined.extend_from_slice(&tail);
                    joined.extend_from_slice(&chunk);
                    visit(tail_base, &joined);
                }
                if overlap > 0 {
                    let keep = overlap.min(chunk.len());
                    tail = chunk[chunk.len() - keep..].to_vec();
                    tail_base = chunk_base + (chunk.len() - keep) as u64;
                }
                offset += chunk.len() as u64;
                chunk.clear();
            }
        }
        match address.checked_add(size) {
            Some(next) => address = next,
            None => break,
        }
    }
    if debug {
        eprintln!("[memkeys] sweep queries={queries} readable={readable_regions} bytes={bytes_read}");
    }
}

#[cfg(all(windows, target_pointer_width = "64"))]
fn read_mem(handle: &ProcessHandle, address: u64, size: usize) -> Option<Vec<u8>> {
    if size == 0 || size > 4 * 1024 * 1024 {
        return None;
    }
    let mut buffer = vec![0u8; size];
    let mut read = 0usize;
    let ok = unsafe {
        win::ReadProcessMemory(
            handle.0,
            address as *const c_void,
            buffer.as_mut_ptr() as *mut c_void,
            size,
            &mut read,
        )
    };
    if ok == 0 || read != size {
        return None;
    }
    Some(buffer)
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn find_config_candidates(data: &[u8]) -> Vec<([u8; 32], Option<[u8; 16]>)> {
    let mut out = Vec::new();
    let mut index = 0usize;
    while index + 4 < data.len() {
        let prefix = (data[index] == b'x' || data[index] == b'X') && data[index + 1] == b'\'';
        if !prefix {
            index += 1;
            continue;
        }
        let start = index + 2;
        let mut end = start;
        while end < data.len() && data[end].is_ascii_hexdigit() {
            end += 1;
        }
        let length = end - start;
        if end < data.len()
            && data[end] == b'\''
            && (64..=192).contains(&length)
            && length % 2 == 0
        {
            let run = &data[start..end];
            let mut starts = vec![0usize];
            if length > 96 {
                let mut cursor = 0usize;
                while cursor + 64 <= length {
                    if !starts.contains(&cursor) {
                        starts.push(cursor);
                    }
                    cursor += 32;
                }
                let tail = length - 64;
                if !starts.contains(&tail) {
                    starts.push(tail);
                }
            }
            for begin in starts {
                if begin + 64 > run.len() {
                    continue;
                }
                let Some(key_vec) = decode_hex(&run[begin..begin + 64]) else { continue };
                let mut key = [0u8; 32];
                key.copy_from_slice(&key_vec);
                if !probable_key(&key) {
                    continue;
                }
                let salt = if begin + 96 <= run.len() {
                    decode_hex(&run[begin + 64..begin + 96]).map(|bytes| {
                        let mut salt = [0u8; 16];
                        salt.copy_from_slice(&bytes);
                        salt
                    })
                } else {
                    None
                };
                if !out.contains(&(key, salt)) {
                    out.push((key, salt));
                }
            }
        }
        index = end.max(index + 1);
    }
    out
}

fn probable_key(key: &[u8; 32]) -> bool {
    if key.iter().all(|byte| *byte == 0) || key.iter().all(|byte| *byte == 0xff) {
        return false;
    }
    let mut distinct = [false; 256];
    let mut count = 0usize;
    for byte in key {
        if !distinct[*byte as usize] {
            distinct[*byte as usize] = true;
            count += 1;
        }
    }
    count >= 15
}

fn decode_hex(hex: &[u8]) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    for pair in hex.chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    Some(out)
}

fn hex_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(TABLE[(byte >> 4) as usize] as char);
        out.push(TABLE[(byte & 0x0f) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 候选十六进制长度与边界正确() {
        let key_hex: String = (0..32).map(|index| format!("{:02x}", index * 7 + 3)).collect();
        let text = format!("xx'{}'tail", key_hex);
        let found = find_config_candidates(text.as_bytes());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0.len(), 32);
        assert_eq!(found[0].0[0], 3);
        assert!(found[0].1.is_none());
        assert!(find_config_candidates(format!("x'{}'", "a".repeat(62)).as_bytes()).is_empty());
        assert!(find_config_candidates(format!("x'{}'", "g".repeat(64)).as_bytes()).is_empty());
        let salt_hex: String = (0..16).map(|index| format!("{:02x}", index + 1)).collect();
        let found_long = find_config_candidates(format!("x'{}{}'", key_hex, salt_hex).as_bytes());
        assert!(found_long.iter().any(|(_, salt)| salt.is_some()));
    }

    #[test]
    fn 真实库密钥可由首页HMAC验证() {
        use aes::cipher::{BlockEncryptMut, KeyIvInit};
        let material = [7u8; 32];
        let salt_plain = b"SQLite format 3\0";
        let mut plain = vec![0u8; page_cipher::PAGE_SIZE];
        plain[..16].copy_from_slice(salt_plain);
        plain[16..18].copy_from_slice(&4096u16.to_be_bytes());
        plain[18] = 1;
        plain[19] = 1;
        plain[20] = 80;
        let iv = [3u8; 16];
        let mut mac_salt = [0u8; 16];
        for (index, byte) in salt_plain.iter().enumerate() {
            mac_salt[index] = byte ^ 0x3a;
        }
        let mut mac_key = [0u8; 32];
        pbkdf2::pbkdf2_hmac::<sha2::Sha512>(&material, &mac_salt, 2, &mut mac_key);
        let mut body = plain[16..4016].to_vec();
        cbc::Encryptor::<aes::Aes256>::new(&material.into(), &iv.into())
            .encrypt_padded_mut::<aes::cipher::block_padding::NoPadding>(&mut body, 4000)
            .unwrap();
        let mut page1 = vec![0u8; page_cipher::PAGE_SIZE];
        page1[..16].copy_from_slice(salt_plain);
        page1[16..4016].copy_from_slice(&body);
        page1[4016..4032].copy_from_slice(&iv);
        use hmac::{Hmac, Mac};
        let mut mac = Hmac::<sha2::Sha512>::new_from_slice(&mac_key).unwrap();
        mac.update(&page1[16..4032]);
        mac.update(&1u32.to_le_bytes());
        let tag = mac.finalize().into_bytes();
        page1[4032..4096].copy_from_slice(&tag);
        let mut array = [0u8; page_cipher::PAGE_SIZE];
        array.copy_from_slice(&page1);
        assert!(verify_key_bytes(&material, &array));
        let wrong = [8u8; 32];
        assert!(!verify_key_bytes(&wrong, &array));
    }

    #[test]
    #[ignore = "读取本机正在运行的微信进程；用 --ignored 手动验收"]
    fn live_scan_wechat_memory() {
        let root = std::path::PathBuf::from(r"D:\WeChat_files\Documents\xwechat_files");
        let dirs = super::super::probe::accounts(&root).expect("账号目录");
        let accounts = load_accounts(&dirs);
        let found = scan_accounts(&accounts).expect("扫描");
        let map = keys_by_target(&accounts, &found);
        for account in &accounts {
            let covered = account.required.iter().filter(|rel| map.contains_key(&format!("{}/{}", account.name, rel))).count();
            println!("account={} required_covered={}/{} total_dbs={}", account.name, covered, account.required.len(), account.dbs.len());
        }
        let matched = accounts.iter().filter(|a| account_covered(a, &map)).count();
        println!("verified_accounts={} found_keys={}", matched, found.len());
        assert_eq!(matched, 1, "应当只验证出一个当前登录账号");
    }
}
