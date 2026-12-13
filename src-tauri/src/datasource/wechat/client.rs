//! Windows 客户端元信息。只检查进程名、映像路径和文件版本，不检查窗口、内存或聊天内容。
use std::path::{Path, PathBuf};

#[derive(Default)]
pub(super) struct Client {
    pub running: Option<bool>,
    pub image: Option<PathBuf>,
}

#[cfg(windows)]
pub(super) fn detect() -> Client {
    use std::os::windows::ffi::OsStringExt;
    use windows::core::{Owned, PWSTR};
    use windows::Win32::Foundation::ERROR_NO_MORE_FILES;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    let mut client = Client::default();
    // SAFETY: owned handles release on all early returns. The output buffers are sized in WCHARs.
    unsafe {
        let Ok(handle) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return client;
        };
        let snapshot = Owned::new(handle);
        let mut item = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut result = Process32FirstW(*snapshot, &mut item);
        while result.is_ok() {
            let end = item.szExeFile.iter().position(|c| *c == 0).unwrap_or(item.szExeFile.len());
            let name = String::from_utf16_lossy(&item.szExeFile[..end]);
            if matches!(name.to_ascii_lowercase().as_str(), "weixin.exe" | "wechat.exe") {
                client.running = Some(true);
                if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, item.th32ProcessID) {
                    let process = Owned::new(handle);
                    let mut buf = vec![0u16; 32768];
                    let mut len = buf.len() as u32;
                    if QueryFullProcessImageNameW(*process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok() {
                        let path = PathBuf::from(std::ffi::OsString::from_wide(&buf[..len as usize]));
                        if path.file_name().is_some_and(|file| file.eq_ignore_ascii_case(&name)) && is_local(&path) {
                            client.image = Some(path);
                            return client;
                        }
                    }
                }
            }
            result = Process32NextW(*snapshot, &mut item);
        }
        if client.running.is_none() && result.is_err_and(|e| e.code() == ERROR_NO_MORE_FILES.to_hresult()) {
            client.running = Some(false);
        }
    }
    client
}

#[cfg(windows)]
pub(super) fn version(image: &Path) -> Option<String> {
    use windows::core::{w, HSTRING};
    use windows::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
    };
    let filename = HSTRING::from(image.as_os_str());
    // SAFETY: VerQueryValueW returns a view into data, copied before the buffer drops.
    unsafe {
        let size = GetFileVersionInfoSizeW(&filename, None);
        if size == 0 || size > 4 * 1024 * 1024 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(&filename, None, size, data.as_mut_ptr().cast()).ok()?;
        let mut ptr = std::ptr::null_mut();
        let mut length = 0;
        if !VerQueryValueW(data.as_ptr().cast(), w!("\\"), &mut ptr, &mut length).as_bool()
            || ptr.is_null()
            || (length as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
        {
            return None;
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        if info.dwSignature != 0xfeef04bd {
            return None;
        }
        let (hi, lo) = (info.dwFileVersionMS, info.dwFileVersionLS);
        Some(format!("{}.{}.{}.{}", hi >> 16, hi & 0xffff, lo >> 16, lo & 0xffff))
    }
}

/// Before any exists/is_dir call, exclude UNC, device paths and mapped network drives.
#[cfg(windows)]
pub(super) fn is_local(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    let Some(Component::Prefix(prefix)) = path.components().next() else { return false };
    let Prefix::Disk(letter) = prefix.kind() else { return false };
    if !path.is_absolute() || path.components().any(|part| match part {
        Component::ParentDir => true,
        Component::Normal(name) => name.to_string_lossy().contains(':'),
        _ => false,
    }) {
        return false;
    }
    let root = HSTRING::from(format!("{}:\\", char::from(letter)));
    // DRIVE_REMOVABLE / DRIVE_FIXED / DRIVE_RAMDISK
    matches!(unsafe { GetDriveTypeW(&root) }, 2 | 3 | 6)
}

#[cfg(not(windows))]
pub(super) fn detect() -> Client { Client::default() }
#[cfg(not(windows))]
pub(super) fn version(_: &Path) -> Option<String> { None }
#[cfg(not(windows))]
pub(super) fn is_local(path: &Path) -> bool { path.is_absolute() }
