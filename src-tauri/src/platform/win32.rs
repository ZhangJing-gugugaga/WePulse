//! Win32 能力：窗口扩展样式、前台全屏判定、坐标钳制、DPAPI。
//!
//! 安全边界：只操作本进程窗口与自己的密文，
//! 不读取其它进程内存。

use tauri::WebviewWindow;
use windows::Win32::Foundation::{LocalFree, HLOCAL, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetDesktopWindow, GetShellWindow, IsZoomed, GetWindowLongPtrW, GetWindowRect, SetWindowLongPtrW, GWL_EXSTYLE,
    WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

/// 数据目录或数据库异常时阻止进入无法持久化的空清单。
pub fn retry_startup() -> bool {
    use windows::{core::w, Win32::UI::WindowsAndMessaging::*};
    unsafe {
        MessageBoxW(None,
            w!("WePulse 无法打开本机数据。请检查磁盘空间、文件夹写入权限和程序文件是否完整，再重试。请保留原数据文件。取消将退出程序。"),
            w!("WePulse · 无法打开清单"), MB_ICONWARNING | MB_RETRYCANCEL) == IDRETRY
    }
}

pub fn retry_protection() -> bool {
    use windows::{core::w, Win32::UI::WindowsAndMessaging::*};
    unsafe {
        MessageBoxW(None,
            w!("Windows 暂时无法恢复录屏保护，清单仍隐藏。请先停止共享屏幕并检查系统更新，再重试。取消将退出，保护设置会保留。"),
            w!("WePulse · 暂时无法保护窗口"), MB_ICONWARNING | MB_RETRYCANCEL) == IDRETRY
    }
}

/// 平台能力失败原因。
#[derive(Debug, thiserror::Error)]
pub enum Win32Error {
    /// 取不到窗口句柄（窗口尚未创建或已销毁）。
    #[error("取不到窗口句柄：{0}")]
    Window(#[from] tauri::Error),
    #[error("系统未启用窗口模糊")]
    Glass,
    /// DPAPI 调用失败（只报原因，不含明文）。
    #[error("DPAPI 调用失败：{0}")]
    Dpapi(String),
}

/// WCA 的模糊区域是矩形，即便主窗口有 HRGN。把无内容的模糊层放在圆角内部，
/// 主窗口仍独立裁剪、接收输入和绘制文字。只在所属 UI 线程安装一次。
pub fn apply_glass(window: &WebviewWindow) -> tauri::Result<()> {
    use windows::{core::w, Win32::UI::{Shell::SetWindowSubclass, WindowsAndMessaging::*}};
    let host = window.clone();
    window.run_on_main_thread(move || {
        let Ok(hwnd) = host.hwnd() else { return };
        // SAFETY: 两个窗口同属当前 UI 线程，子类回调在宿主销毁时释放模糊层。
        unsafe {
            // Static 控件会在玻璃上绘制窗口名。这里不注册背景刷，也不绘制内容。
            static READY: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
            let class = w!("WePulse.Glass");
            if !*READY.get_or_init(|| RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(glass_background), lpszClassName: class, ..Default::default()
            }) != 0) { return; }
            let Ok(glass) = CreateWindowExW(
                WS_EX_NOREDIRECTIONBITMAP | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                class, w!(""), WS_POPUP, 0, 0, 0, 0,
                None, None, None, None,
            ) else { return };
            if enable_blur(glass).is_err()
                || !SetWindowSubclass(hwnd, Some(glass_proc), 1, glass.0 as usize).as_bool()
            {
                let _ = DestroyWindow(glass);
                return;
            }
            sync_glass(hwnd, glass);
        }
    })
}

unsafe extern "system" fn glass_background(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::*;
    if msg == WM_NCHITTEST { return LRESULT(HTTRANSPARENT as i32 as isize); }
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}

unsafe extern "system" fn glass_proc(
    hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM, id: usize, data: usize,
) -> LRESULT {
    use windows::Win32::UI::{Shell::{DefSubclassProc, RemoveWindowSubclass}, WindowsAndMessaging::*};
    let glass = HWND(data as _);
    unsafe {
        // 无边框窗口由 WebView 绘制。焦点切换时禁止 DefWindowProc 把工具窗标题画到玻璃下。
        if msg == WM_NCPAINT {
            return LRESULT(0);
        }
        if msg == WM_NCACTIVATE {
            return DefSubclassProc(hwnd, msg, w, LPARAM(-1));
        }
        if msg == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(glass_proc), id);
            let _ = DestroyWindow(glass);
        } else if msg == WM_WINDOWPOSCHANGED {
            sync_glass(hwnd, glass);
        }
        DefSubclassProc(hwnd, msg, w, l)
    }
}

fn sync_glass(hwnd: HWND, glass: HWND) {
    use windows::Win32::{Graphics::Gdi::*, UI::WindowsAndMessaging::*};
    let mut rect = RECT::default();
    // SAFETY: 只读取自己的窗口区域，临时 HRGN 始终由本函数释放。
    unsafe {
        let visible = IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool()
            && GetWindowRect(hwnd, &mut rect).is_ok();
        let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
        if visible && width.min(height) > 16 {
            let region = CreateRectRgn(0, 0, 0, 0);
            if !region.is_invalid() {
                // 宿主只有圆角矩形与胶囊。找出四个顶点均落在当前裁剪内的最大等距内框。
                let inset = if GetWindowRgn(hwnd, region).0 > 1 {
                    (0..width.min(height) / 2).find(|&n| {
                        [n, width - 1 - n].into_iter().all(|x|
                            [n, height - 1 - n].into_iter().all(|y| PtInRegion(region, x, y).as_bool()))
                    })
                } else { None };
                let _ = DeleteObject(region.into());
                if let Some(n) = inset {
                    if SetWindowPos(glass, Some(hwnd), rect.left + n, rect.top + n,
                        width - 2 * n, height - 2 * n, SWP_NOACTIVATE | SWP_SHOWWINDOW).is_ok() {
                        return;
                    }
                }
            }
        }
        let _ = ShowWindow(glass, SW_HIDE);
    }
}

/// 无着色 BlurBehind 保留桌面色彩。系统不支持时保留 WebView 的可读底色。
fn enable_blur(hwnd: HWND) -> Result<(), Win32Error> {
    set_blur(hwnd, true)
}

pub fn library_glass(window: &WebviewWindow, enabled: bool) -> bool {
    window.hwnd().is_ok_and(|hwnd| set_blur(hwnd, enabled).is_ok())
}

fn set_blur(hwnd: HWND, enabled: bool) -> Result<(), Win32Error> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *const c_void;
    }
    #[repr(C)]
    struct Accent { state: u32, flags: u32, color: u32, animation: u32 }
    #[repr(C)]
    struct Attribute { kind: u32, data: *const Accent, size: usize }
    type SetComposition = unsafe extern "system" fn(HWND, *const Attribute) -> i32;
    // SAFETY: 函数指针只在符号存在时调用，两个 C 结构在同步调用期间有效。
    unsafe {
        let module = GetModuleHandleW(windows::core::w!("user32.dll").as_ptr());
        if module.is_null() { return Err(Win32Error::Glass); }
        let ptr = GetProcAddress(module, b"SetWindowCompositionAttribute\0".as_ptr());
        if ptr.is_null() { return Err(Win32Error::Glass); }
        let set: SetComposition = std::mem::transmute(ptr);
        let accent = Accent { state: if enabled { 3 } else { 0 }, flags: 0, animation: 0, color: 0 };
        let attr = Attribute { kind: 19, data: &accent, size: std::mem::size_of::<Accent>() };
        if set(hwnd, &attr) != 0 { return Ok(()); }
    }
    Err(Win32Error::Glass)
}

/// 屏幕/窗口矩形（物理像素）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub fn new(left: i32, top: i32, width: i32, height: i32) -> Self {
        Self {
            left,
            top,
            width,
            height,
        }
    }

    pub fn right(&self) -> i32 {
        self.left + self.width
    }

    pub fn bottom(&self) -> i32 {
        self.top + self.height
    }
}

/// 远距切换时留在起点的纯色轮廓。只在动画线程存活，不接收输入，也不复制窗口内容。
pub struct Departure(HWND);

impl Departure {
    pub fn new(from: Rect, dark: bool) -> Option<Self> {
        use windows::{core::w, Win32::{Foundation::COLORREF, Graphics::Gdi::{CreateSolidBrush,DeleteObject}, UI::WindowsAndMessaging::*}};
        use std::sync::OnceLock;
        unsafe extern "system" fn paint(h: HWND, msg:u32, w:WPARAM, l:LPARAM) -> LRESULT {
            unsafe { DefWindowProcW(h, msg, w, l) }
        }
        static LIGHT: OnceLock<bool> = OnceLock::new();
        static DARK: OnceLock<bool> = OnceLock::new();
        let class = if dark { w!("WePulse.Leave.Dark") } else { w!("WePulse.Leave.Light") };
        let registered = if dark { &DARK } else { &LIGHT };
        // 每种背景只注册一次，类刷由系统在进程结束时释放。
        let ready = registered.get_or_init(|| unsafe {
            let brush = CreateSolidBrush(COLORREF(if dark { 0x001B1614 } else { 0x00FCFAF8 }));
            if brush.is_invalid() { return false; }
            let ok = RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(paint), lpszClassName: class,
                hbrBackground: brush, ..Default::default()
            }) != 0;
            if !ok { let _ = DeleteObject(brush.into()); }
            ok
        });
        if !*ready { return None; }
        let h = unsafe { CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            class, w!(""), WS_POPUP, from.left, from.top, from.width, from.height,
            None, None, None, None).ok()? };
        Some(Self(h))
    }

    pub fn frame(&self, r: Rect, diameter: i32, alpha: u8) {
        use windows::Win32::{Foundation::COLORREF, Graphics::Gdi::*, UI::WindowsAndMessaging::*};
        unsafe {
            let d = diameter.min(r.width).min(r.height);
            let mask = CreateRoundRectRgn(0,0,r.width+1,r.height+1,d,d);
            if mask.is_invalid() { return; }
            if SetWindowRgn(self.0,Some(mask),true) == 0 {
                let _ = DeleteObject(mask.into());
                return;
            }
            if SetLayeredWindowAttributes(self.0,COLORREF(0),alpha,LWA_ALPHA).is_err() { return; }
            let _ = SetWindowPos(self.0,None,r.left,r.top,r.width,r.height,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW);
            let _ = UpdateWindow(self.0);
        }
    }
}

impl Drop for Departure {
    fn drop(&mut self) {
        unsafe { let _ = windows::Win32::UI::WindowsAndMessaging::DestroyWindow(self.0); }
    }
}

/// 单次提交窗口位置和大小。避免先放大后移动时遮住其他应用。
pub fn layout_frame(window: &WebviewWindow, r: Rect, diameter: i32, resized: bool) -> tauri::Result<()> {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};
    let hwnd = window.hwnd()?;
    unsafe {
        SetWindowPos(hwnd, None, r.left, r.top, r.width, r.height, SWP_NOZORDER | SWP_NOACTIVATE)
            .map_err(|e| tauri::Error::Io(std::io::Error::other(e)))?;
    }
    if resized { round_region(window, r.width, r.height, diameter)?; }
    Ok(())
}

/// Win32 只在 SetWindowRgn 成功后接管 HRGN。窗口原生调整大小时也要同步裁剪。
pub fn round_region(window: &WebviewWindow, width: i32, height: i32, diameter: i32) -> tauri::Result<()> {
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn};
    let hwnd = window.hwnd()?;
    let d = diameter.min(width).min(height);
    unsafe {
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, d, d);
        if !region.is_invalid() && SetWindowRgn(hwnd, Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            let _ = SetWindowRgn(hwnd, None, true);
        }
    }
    Ok(())
}

/// 让下一帧跟着桌面合成器刷新，不占用 UI 线程。
pub fn next_frame() {
    let start = std::time::Instant::now();
    let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
    if start.elapsed().as_millis() < 2 {
        std::thread::sleep(std::time::Duration::from_millis(7));
    }
}

/// 读取窗口当前扩展样式。
pub fn ex_style(window: &WebviewWindow) -> Result<u32, Win32Error> {
    let hwnd: HWND = window.hwnd()?;
    let bits = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
    Ok(bits)
}

/// 置 `WS_EX_TOOLWINDOW`、清 `WS_EX_APPWINDOW`：不进任务栏与 Alt+Tab。
pub fn set_tool_window(window: &WebviewWindow) -> Result<(), Win32Error> {
    let hwnd: HWND = window.hwnd()?;
    let current = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
    let tool_window = WS_EX_TOOLWINDOW.0 as isize;
    let app_window = WS_EX_APPWINDOW.0 as isize;
    let updated = (current | tool_window) & !app_window;
    if updated != current {
        unsafe { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, updated) };
    }
    Ok(())
}

/// 置 `WS_EX_NOACTIVATE`：点击不抢焦点（浮层与便签必须）。
pub fn set_no_activate(window: &WebviewWindow) -> Result<(), Win32Error> {
    set_passive(window, true)
}

pub fn set_passive(window: &WebviewWindow, passive: bool) -> Result<(), Win32Error> {
    let hwnd: HWND = window.hwnd()?;
    let current = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
    let no_activate = WS_EX_NOACTIVATE.0 as isize;
    let updated = if passive { current | no_activate } else { current & !no_activate };
    if updated != current {
        unsafe { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, updated) };
    }
    Ok(())
}

/// 是否已是工具窗口。
pub fn is_tool_window(bits: u32) -> bool {
    (bits & WS_EX_TOOLWINDOW.0) != 0 && (bits & WS_EX_APPWINDOW.0) == 0
}

/// 是否已禁激活。
pub fn is_no_activate(bits: u32) -> bool {
    (bits & WS_EX_NOACTIVATE.0) != 0
}

/// 便签与岛同为置顶窗。仅提升层次，不移动、不激活，也不显示隐藏窗口。
pub fn raise_passive(window: &WebviewWindow) -> tauri::Result<()> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOOWNERZORDER,
    };
    unsafe {
        SetWindowPos(
            window.hwnd()?,
            Some(HWND_TOPMOST),
            0, 0, 0, 0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER,
        ).map_err(|e| tauri::Error::Io(std::io::Error::other(e)))
    }
}

/// 恢复浮层时保留当前应用的键盘焦点。
pub fn show_passive(window: &WebviewWindow) -> tauri::Result<()> {
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindowAsync, SW_SHOWNOACTIVATE};
    unsafe { ShowWindowAsync(window.hwnd()?, SW_SHOWNOACTIVATE).ok().map_err(|e| tauri::Error::Io(std::io::Error::other(e)))?; }
    Ok(())
}

/// ShowWindowAsync 不更新 Tao 的可见性缓存。收起时同时同步框架和 HWND，
/// 否则从未获得焦点的浮层会被框架误判为已经隐藏。
pub fn hide_overlay(window: &WebviewWindow) -> tauri::Result<()> {
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindowAsync, SW_HIDE};
    window.hide()?;
    unsafe {
        ShowWindowAsync(window.hwnd()?, SW_HIDE)
            .ok()
            .map_err(|error| tauri::Error::Io(std::io::Error::other(error)))?;
    }
    Ok(())
}


/// 前台窗口矩形（物理像素）。取不到返回 `None`。
pub fn foreground_rect() -> Option<Rect> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() || hwnd == GetShellWindow() || hwnd == GetDesktopWindow() || IsZoomed(hwnd).as_bool() {
            return None;
        }
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).ok()?;
        Some(Rect::new(
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
        ))
    }
}

/// **纯函数**：前台窗口是否铺满显示器（含容差），用于「全屏让位」判定。
///
/// 容差 2px：全屏视频/幻灯片常有 1~2px 边框误差。
pub fn is_fullscreen_rect(foreground: Rect, monitor: Rect) -> bool {
    const TOLERANCE: i32 = 2;
    (foreground.left - monitor.left).abs() <= TOLERANCE
        && (foreground.top - monitor.top).abs() <= TOLERANCE
        && (foreground.width - monitor.width).abs() <= TOLERANCE
        && (foreground.height - monitor.height).abs() <= TOLERANCE
}

/// **纯函数**：把窗口位置钳制在显示器范围内（断屏回退用）。
pub fn clamp_position(x: i32, y: i32, width: i32, height: i32, monitor: Rect) -> (i32, i32) {
    let max_x = monitor.right() - width;
    let max_y = monitor.bottom() - height;
    (
        x.clamp(monitor.left, max_x.max(monitor.left)),
        y.clamp(monitor.top, max_y.max(monitor.top)),
    )
}

/// 窗口矩形是否与显示器有交集。
pub fn intersects(window: Rect, monitor: Rect) -> bool {
    window.left < monitor.right()
        && window.right() > monitor.left
        && window.top < monitor.bottom()
        && window.bottom() > monitor.top
}

/// DPAPI 加密（当前用户作用域）。
pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    unsafe {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(
            &mut input,
            windows::core::PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|error| format!("CryptProtectData: {error}"))?;
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut core::ffi::c_void)));
        Ok(bytes)
    }
}

/// DPAPI 解密（当前用户作用域）。
pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    if cipher.is_empty() {
        return Err("密文为空".to_string());
    }
    unsafe {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: cipher.len() as u32,
            pbData: cipher.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(
            &mut input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|error| format!("CryptUnprotectData: {error}"))?;
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut core::ffi::c_void)));
        Ok(bytes)
    }
}

/// 带原生标题栏的设置窗口专用：直接在主 HWND 上启用 Acrylic 模糊 + 淡玻璃色温。
///
/// 与无边框的 `apply_glass` 不同：不走子类回调、不拦截 `WM_NCPAINT`、不改 `SetWindowRgn`，
/// 因此系统标题栏、最大化/最小化与 DWM 圆角全部照常工作；非玻璃皮肤的实色 `--wp-canvas`
/// 会完整盖住原生模糊层，不受影响。失败时回退为无着色 BlurBehind。
pub fn apply_settings_acrylic(window: &WebviewWindow) -> tauri::Result<()> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *const c_void;
    }
    #[repr(C)]
    struct Accent { state: u32, flags: u32, color: u32, animation: u32 }
    #[repr(C)]
    struct Attribute { kind: u32, data: *const Accent, size: usize }
    type SetComposition = unsafe extern "system" fn(HWND, *const Attribute) -> i32;

    let hwnd = window.hwnd()?;
    unsafe {
        let module = GetModuleHandleW(windows::core::w!("user32.dll").as_ptr());
        if module.is_null() {
            let _ = enable_blur(hwnd);
            return Ok(());
        }
        let ptr = GetProcAddress(module, b"SetWindowCompositionAttribute\0".as_ptr());
        if ptr.is_null() {
            let _ = enable_blur(hwnd);
            return Ok(());
        }
        let set: SetComposition = std::mem::transmute(ptr);
        // ABGR 0xAA_BB_GG_RR：alpha 0x72 的深海青灰色温，透壁纸原色同时压住刺眼光斑。
        let accent = Accent { state: 4, flags: 0, color: 0x72_32_24_14, animation: 0 };
        let attr = Attribute { kind: 19, data: &accent, size: std::mem::size_of::<Accent>() };
        if set(hwnd, &attr) == 0 {
            let _ = enable_blur(hwnd);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 全屏判定含容差() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        assert!(is_fullscreen_rect(Rect::new(0, 0, 1920, 1080), monitor));
        assert!(is_fullscreen_rect(Rect::new(1, 0, 1919, 1080), monitor));
        assert!(!is_fullscreen_rect(Rect::new(0, 0, 1280, 720), monitor));
        assert!(!is_fullscreen_rect(Rect::new(0, 40, 1920, 1040), monitor));
    }

    #[test]
    fn 位置钳制不越界() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        assert_eq!(clamp_position(3000, -50, 380, 500, monitor), (1540, 0));
        assert_eq!(clamp_position(100, 200, 380, 500, monitor), (100, 200));
        // 窗口比屏幕还大时不产生负坐标
        let (x, y) = clamp_position(100, 100, 3000, 2000, monitor);
        assert_eq!((x, y), (0, 0));
    }

    #[test]
    fn 交集判定() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        assert!(intersects(Rect::new(10, 10, 100, 100), monitor));
        assert!(!intersects(Rect::new(-500, 10, 100, 100), monitor));
        assert!(!intersects(Rect::new(0, -200, 100, 100), monitor));
    }

    #[test]
    fn DPAPI往返可用() {
        let plain = b"demo-credential-value";
        let cipher = dpapi_protect(plain).expect("加密");
        assert_ne!(cipher, plain);
        let back = dpapi_unprotect(&cipher).expect("解密");
        assert_eq!(back, plain);
        assert!(dpapi_unprotect(b"garbage").is_err());
    }

    #[test]
    fn 扩展样式位判定() {
        assert!(is_tool_window(0x0000_0090));
        assert!(!is_tool_window(0x0004_0090));
        assert!(is_no_activate(0x0800_0000));
    }
}
