//! 窗口布局：`island` / `settings` / `note-<id>` 的创建与四态尺寸（设计文档 3.5 单一事实源）。
//!
//! 四态尺寸（DIP）：
//! | 态 | 尺寸 |
//! | --- | --- |
//! | strip | 120 × 6（贴边方向 6 × 80~120，首轮只做横向） |
//! | capsule | 320 × 40 |
//! | panel | 380 × min(内容高, 屏高 55%) |
//! | toast | 340 × 112 |

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::{AppError, AppResult, ErrCode};
use crate::platform::win32::{self, Rect};

/// 灵动岛窗口标签。
pub const ISLAND_LABEL: &str = "island";
/// 设置窗口标签。
pub const SETTINGS_LABEL: &str = "settings";

/// 灵动岛四态（与 `src/ipc/contract.ts` 的 `IslandState` 一一对应）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum IslandState {
    /// 收起为一条细边
    #[default]
    Strip,
    /// 胶囊：一行摘要
    Capsule,
    /// 面板：完整列表
    Panel,
    /// Toast：岛内提醒卡片
    Toast,
}

impl IslandState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Strip => "strip",
            Self::Capsule => "capsule",
            Self::Panel => "panel",
            Self::Toast => "toast",
        }
    }

    /// 解析（未知值返回 `None`，由调用方报 `INVALID_ARG`）。
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "strip" => Some(Self::Strip),
            "capsule" => Some(Self::Capsule),
            "panel" => Some(Self::Panel),
            "toast" => Some(Self::Toast),
            _ => None,
        }
    }
}

/// 贴边锚点。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Anchor {
    #[default]
    Top,
    Left,
    Right,
    Bottom,
}

impl Anchor {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Left => "left",
            Self::Right => "right",
            Self::Bottom => "bottom",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "top" => Some(Self::Top),
            "left" => Some(Self::Left),
            "right" => Some(Self::Right),
            "bottom" => Some(Self::Bottom),
            _ => None,
        }
    }
}

/// 尺寸（逻辑像素）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

/// 四态默认尺寸。
pub const STRIP: Size = Size {
    width: 120.0,
    height: 6.0,
};
pub const CAPSULE: Size = Size {
    width: 320.0,
    height: 40.0,
};
pub const PANEL_WIDTH: f64 = 380.0;
pub const PANEL_MAX_RATIO: f64 = 0.55;
pub const TOAST: Size = Size {
    width: 340.0,
    height: 112.0,
};

/// 合法锚点。
pub fn is_anchor(value: &str) -> bool {
    matches!(value, "top" | "left" | "right" | "bottom")
}

/// 合法状态。
pub fn is_state(value: &str) -> bool {
    matches!(value, "strip" | "capsule" | "panel" | "toast")
}

/// 计算某态的尺寸（`panel` 受屏高 55% 与自定义高度约束）。
pub fn size_for(state: &str, screen_height_dip: f64, custom: Option<Size>) -> Size {
    let base = match state {
        "strip" => STRIP,
        "toast" => TOAST,
        "panel" => Size {
            width: PANEL_WIDTH,
            height: (screen_height_dip * PANEL_MAX_RATIO).max(160.0),
        },
        _ => CAPSULE,
    };
    match custom {
        Some(custom) => Size {
            width: custom.width.clamp(80.0, 900.0),
            height: custom.height.clamp(6.0, 1200.0),
        },
        None => base,
    }
}

/// **纯函数**：按锚点计算窗口物理坐标。
pub fn compute_position(anchor: &str, monitor: Rect, width: i32, height: i32, offset: i32) -> (i32, i32) {
    let centered_x = monitor.left + (monitor.width - width) / 2;
    let centered_y = monitor.top + (monitor.height - height) / 2;
    let (x, y) = match anchor {
        "bottom" => (centered_x, monitor.bottom() - height - offset),
        "left" => (monitor.left + offset, centered_y),
        "right" => (monitor.right() - width - offset, centered_y),
        _ => (centered_x, monitor.top + offset),
    };
    win32::clamp_position(x, y, width, height, monitor)
}

/// 浮层窗口的行为兜底：不进任务栏/Alt+Tab、点击不抢焦点。
pub fn enforce_overlay_flags(window: &WebviewWindow) {
    if let Err(error) = window.set_skip_taskbar(true) {
        tracing::warn!(%error, "设置「不进任务栏」失败");
    }
    if let Err(error) = window.set_always_on_top(true) {
        tracing::warn!(%error, "设置「置顶」失败");
    }
    if let Err(error) = win32::set_tool_window(window) {
        tracing::warn!(%error, "设置工具窗口样式失败");
    }
    if let Err(error) = win32::set_no_activate(window) {
        tracing::warn!(%error, "设置 No-Activate 失败");
    }
}

/// 应用布局（`island_layout` 命令的落地点）。
pub fn apply_layout(
    app: &AppHandle,
    state: &str,
    anchor: &str,
    custom: Option<Size>,
    offset_dip: Option<f64>,
) -> AppResult<()> {
    if !is_state(state) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("未知的岛状态"));
    }
    let window = app
        .get_webview_window(ISLAND_LABEL)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("island 窗口不存在"))?;

    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let scale = window.scale_factor()?;
    let monitor_rect = Rect::new(
        monitor.position().x,
        monitor.position().y,
        monitor.size().width as i32,
        monitor.size().height as i32,
    );
    let screen_height_dip = monitor_rect.height as f64 / scale;

    let size = size_for(state, screen_height_dip, custom);
    let width_px = (size.width * scale).round() as i32;
    let height_px = (size.height * scale).round() as i32;

    window.set_size(PhysicalSize::new(width_px as u32, height_px as u32))?;
    let offset_px = (offset_dip.unwrap_or(8.0) * scale).round() as i32;
    let (x, y) = compute_position(anchor, monitor_rect, width_px, height_px, offset_px);
    window.set_position(PhysicalPosition::new(x, y))?;

    if !window.is_visible().unwrap_or(false) {
        window.show()?;
    }
    Ok(())
}

/// 全屏让位：前台全屏则隐藏，退出全屏且非「仅托盘」则显示。
///
/// 返回隐藏后的可见状态（`false` 表示已让位）。
pub fn yield_to_fullscreen(app: &AppHandle, tray_only: bool) -> AppResult<bool> {
    let Some(window) = app.get_webview_window(ISLAND_LABEL) else {
        return Ok(false);
    };
    let fullscreen = match (win32::foreground_rect(), window.current_monitor().ok().flatten()) {
        (Some(foreground), Some(monitor)) => {
            let monitor_rect = Rect::new(
                monitor.position().x,
                monitor.position().y,
                monitor.size().width as i32,
                monitor.size().height as i32,
            );
            win32::is_fullscreen_rect(foreground, monitor_rect)
        }
        _ => false,
    };

    if fullscreen {
        if window.is_visible().unwrap_or(false) {
            window.hide()?;
        }
        return Ok(false);
    }
    if !tray_only && !window.is_visible().unwrap_or(false) {
        window.show()?;
    }
    Ok(true)
}

/// 打开（或聚焦）设置窗口。
pub fn open_settings(app: &AppHandle, section: Option<&str>) -> AppResult<()> {
    let query = section
        .map(|value| format!("?win=settings&section={value}"))
        .unwrap_or_else(|| "?win=settings".to_string());
    if let Some(window) = app.get_webview_window(SETTINGS_LABEL) {
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html{query}").into());
    WebviewWindowBuilder::new(app, SETTINGS_LABEL, url)
        .title("WePulse 设置")
        .inner_size(880.0, 720.0)
        .min_inner_size(720.0, 560.0)
        .build()?;
    Ok(())
}

/// 打开单条 Pin 便签（`note-<id>`）。
pub fn open_note(app: &AppHandle, todo_id: &str, title: &str) -> AppResult<()> {
    let label = format!("note-{todo_id}");
    if let Some(window) = app.get_webview_window(&label) {
        window.show()?;
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?win=note&todoId={todo_id}").into());
    let window = WebviewWindowBuilder::new(app, &label, url)
        .title("WePulse 便签")
        .inner_size(300.0, 220.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .build()?;
    enforce_overlay_flags(&window);
    let _ = title;
    Ok(())
}

/// 关闭便签。
pub fn close_note(app: &AppHandle, todo_id: &str) -> AppResult<()> {
    let label = format!("note-{todo_id}");
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("便签窗口不存在"))?;
    window.close()?;
    Ok(())
}

/// 显示并展开岛（托盘/通知点击）。
pub fn show_panel(app: &AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window(ISLAND_LABEL)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("island 窗口不存在"))?;
    window.show()?;
    apply_layout(app, "panel", "top", None, None)?;
    Ok(())
}

/// 隐藏岛（`island_hide`）。
pub fn hide_island(app: &AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window(ISLAND_LABEL)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("island 窗口不存在"))?;
    window.hide()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 四态尺寸与钳制() {
        assert_eq!(size_for("strip", 1080.0, None), STRIP);
        assert_eq!(size_for("capsule", 1080.0, None), CAPSULE);
        assert_eq!(size_for("toast", 1080.0, None), TOAST);
        let panel = size_for("panel", 1080.0, None);
        assert!((panel.height - 594.0).abs() < 0.001, "面板高度应为屏高 55%");
        let clamped = size_for("panel", 1080.0, Some(Size { width: 5000.0, height: 0.1 }));
        assert_eq!(clamped.width, 900.0);
        assert_eq!(clamped.height, 6.0);
    }

    #[test]
    fn 四个锚点位置() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        assert_eq!(compute_position("top", monitor, 380, 44, 8), (770, 8));
        assert_eq!(compute_position("bottom", monitor, 380, 44, 8), (770, 1028));
        assert_eq!(compute_position("left", monitor, 380, 44, 8), (8, 518));
        assert_eq!(compute_position("right", monitor, 380, 44, 8), (1532, 518));
    }

    #[test]
    fn 断屏位置被拉回主屏() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        let (x, y) = compute_position("top", monitor, 380, 44, 8);
        assert!(x >= 0 && x + 380 <= 1920);
        assert!(y >= 0 && y + 44 <= 1080);
    }

    #[test]
    fn 状态与锚点白名单() {
        assert!(is_state("panel"));
        assert!(!is_state("fullscreen"));
        assert!(is_anchor("bottom"));
        assert!(!is_anchor("center"));
    }
}
