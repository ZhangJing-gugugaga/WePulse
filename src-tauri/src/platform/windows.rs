//! 岛与清单各自使用预建窗口，布局独立保存，过渡中间矩形不写入设置。
mod geometry;
use self::geometry::{ListBounds, Transition};
use crate::{config::keys, store::settings_repo};

use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::{AppError, AppResult, ErrCode};
use crate::platform::win32::{self, Rect};

/// 灵动岛窗口标签。
pub const PANEL_LABEL: &str = "panel";
pub const SNAP_ZONE_DIP: f64 = 48.0;
pub static DETACHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub static PANEL_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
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
    width: 260.0,
    height: 46.0,
};
pub const PANEL_WIDTH: f64 = 380.0;
// geometry::ListBounds::default 的旧布局兼容值，不能用于新窗口。
const PANEL_HEIGHT: f64 = 440.0;
const DEFAULT_PANEL_HEIGHT: f64 = 480.0;
const NOTE: Size = Size { width: 280.0, height: 156.0 };
const FRAME_DIAMETER: f64 = 20.0;
pub const TOAST: Size = Size {
    width: 340.0,
    height: 112.0,
};

// WebView2 将物理高度换回 CSS 像素时向上取整。125% 下 58px 会得到 47 DIP。
fn island_height_px(state: &str, height: f64, scale: f64) -> i32 {
    let px = height * scale;
    if state == "capsule" { px.floor() as i32 } else { px.round() as i32 }
}

/// 合法锚点。
pub fn is_anchor(value: &str) -> bool {
    matches!(value, "top" | "left" | "right" | "bottom")
}

/// 合法状态。
pub fn is_state(value: &str) -> bool {
    matches!(value, "strip" | "capsule" | "panel" | "toast")
}

/// 未保存偏好前的首次尺寸。
pub fn size_for(state: &str, screen_height_dip: f64, custom: Option<Size>) -> Size {
    let base = match state {
        "strip" => STRIP,
        "toast" => TOAST,
        "panel" => Size {
            width: PANEL_WIDTH,
            height: DEFAULT_PANEL_HEIGHT.min(screen_height_dip),
        },
        _ => CAPSULE,
    };
    match custom {
        _ if state == "strip" => STRIP,
        Some(custom) if state == "panel" => Size {
            width: custom.width.clamp(320., 900.),
            height: custom.height.max(300.).min(screen_height_dip),
        },
        Some(custom) => Size {
            width: custom.width.clamp(6.0, 900.0),
            height: custom.height.clamp(6.0, 1200.0),
        },
        None => base,
    }
}

/// **纯函数**：按锚点 + 沿边位置计算窗口物理坐标。
///
/// `offset_px` 是**沿边滑动量**（相对屏幕中心，正为右/下），不是「离边距离」：
/// 离边留白固定为 `gap_px`，所以用户横向拖动不会把岛拖离它贴着的那条边
/// （旧口径把 offset 当「离边距离」，横向拖动会把岛往下推 —— 真机上就是「跑偏」）。
pub fn compute_position(
    anchor: &str,
    monitor: Rect,
    width: i32,
    height: i32,
    offset_px: i32,
    gap_px: i32,
) -> (i32, i32) {
    let centered_x = monitor.left + (monitor.width - width) / 2;
    let centered_y = monitor.top + (monitor.height - height) / 2;
    let gap = gap_px.max(0);
    let (x, y) = match anchor {
        "bottom" => (centered_x + offset_px, monitor.bottom() - height - gap),
        "left" => (monitor.left + gap, centered_y + offset_px),
        "right" => (monitor.right() - width - gap, centered_y + offset_px),
        _ => (centered_x + offset_px, monitor.top + gap),
    };
    win32::clamp_position(x, y, width, height, monitor)
}

// ---------------------------------------------------------------------------
// 贴边吸附：死区判定 + 拖动落点换算（纯函数，可单测）
// ---------------------------------------------------------------------------

/// 默认沿边位置（DIP，0 = 屏幕居中）。
pub const DEFAULT_OFFSET_DIP: f64 = 0.0;
/// 岛与屏幕边缘的固定留白（DIP）：`offset` 只负责沿边滑动，不再兼任「离边距离」。
pub const EDGE_GAP_DIP: f64 = 8.0;
/// 吸附迟滞（DIP）：候选边必须比当前边**近**这么多才允许换边。
///
/// 与前端 `src/island/dragAnchor.ts` 的 `SWITCH_MARGIN_PX` 同一规则同一取值，
/// 两边判定必须一致，否则「窗口贴下边、DOM 却按上边排版」。
/// 等价于旧实现缺失的那条规则：要换边必须**越过屏幕中线**足够距离。
pub const ANCHOR_SWITCH_MARGIN_DIP: f64 = 32.0;
/// 缓动曲线（纯函数）：`t∈[0,1] → 0..1`，前段快、后段慢。
pub fn ease_out_cubic(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    1.0 - (1.0 - t).powi(3)
}

/// 指针（屏幕物理坐标）到四边最近的锚点（纯函数，平局按 上→下→左→右 固定顺序）。
pub fn nearest_anchor(point: (i32, i32), monitor: Rect) -> Anchor {
    let dist_top = point.1 - monitor.top;
    let dist_bottom = monitor.bottom() - point.1;
    let dist_left = point.0 - monitor.left;
    let dist_right = monitor.right() - point.0;
    let mut best = dist_top;
    let mut anchor = Anchor::Top;
    if dist_bottom < best {
        best = dist_bottom;
        anchor = Anchor::Bottom;
    }
    if dist_left < best {
        best = dist_left;
        anchor = Anchor::Left;
    }
    if dist_right < best {
        anchor = Anchor::Right;
    }
    anchor
}
/// 指针到某条边的距离（纯函数，负数按 0 处理，越界不影响判定）。
pub fn edge_distance(anchor: Anchor, point: (i32, i32), monitor: Rect) -> i32 {
    let raw = match anchor {
        Anchor::Top => point.1 - monitor.top,
        Anchor::Bottom => monitor.bottom() - point.1,
        Anchor::Left => point.0 - monitor.left,
        Anchor::Right => monitor.right() - point.0,
    };
    raw.max(0)
}

/// 是否该切换锚点（纯函数，带迟滞）。
///
/// 规则（与前端 `pickAnchorWithHysteresis` 逐条一致）：
/// 1. 先取「最近边」；
/// 2. 只有当最近边比当前边**近** `margin_px` 时才换边，否则保持当前锚点。
///
/// 这一条直接消掉了「稍微一动就从上面吸到下面」：窗口只有 40 DIP 高，
/// 指针在边界附近挪 1px，两条边的距离差只有 2px，永远达不到 32 DIP 的门槛。
pub fn decide_anchor(current: Anchor, point: (i32, i32), monitor: Rect, margin_px: i32) -> Anchor {
    let nearest = nearest_anchor(point, monitor);
    if nearest == current {
        return current;
    }
    let gain = edge_distance(current, point, monitor) - edge_distance(nearest, point, monitor);
    if gain >= margin_px.max(0) {
        nearest
    } else {
        current
    }
}

/// 拖动落点 → 沿边滑动量（DIP，相对屏幕中心）。
///
/// 与 `cfg_get.display.offset` / 前端 `pickOffset` 同一口径：
/// 上下贴边看横向位移，左右贴边看纵向位移；上限由 [`MAX_OFFSET_DIP`] 兜住。
pub fn drag_offset_dip(anchor: Anchor, point: (i32, i32), monitor: Rect, scale: f64) -> f64 {
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let raw = match anchor {
        Anchor::Top | Anchor::Bottom => {
            (point.0 - (monitor.left + monitor.width / 2)) as f64
        }
        Anchor::Left | Anchor::Right => {
            (point.1 - (monitor.top + monitor.height / 2)) as f64
        }
    } / scale;
    raw.clamp(-MAX_OFFSET_DIP, MAX_OFFSET_DIP)
}

/// 沿边偏移上限（DIP）。给足任何屏幕宽度，实际位置再由 `clamp_position` 拉回屏内。
pub const MAX_OFFSET_DIP: f64 = 2000.0;

fn work_rect(monitor: &tauri::Monitor) -> Rect {
    let area = monitor.work_area();
    Rect::new(area.position.x, area.position.y, area.size.width as i32, area.size.height as i32)
}

/// 拖动中保持按下位置与光标的相对距离，松手才向最近边吸附。
fn closest_edge(r: Rect, area: Rect) -> (Anchor, i32) {
    [(Anchor::Top, r.top - area.top), (Anchor::Bottom, area.bottom() - r.bottom()),
     (Anchor::Left, r.left - area.left), (Anchor::Right, area.right() - r.right())]
        .into_iter().min_by_key(|(_, distance)| *distance).unwrap_or((Anchor::Top, 0))
}

fn outside_zone(distance: i32, scale: f64) -> bool {
    distance as f64 > SNAP_ZONE_DIP * scale
}

/// None 抓取点表示从悬浮位置主动归边，不依赖此刻的鼠标位置。
pub fn drag(app: &AppHandle, grab: Option<(f64, f64)>, commit: bool) -> AppResult<Option<(Anchor, f64)>> {
    let Some(window) = app.get_webview_window(ISLAND_LABEL) else { return Ok(None) };
    let mut r = current_bounds(&window)?;
    let monitor = if let Some((gx, gy)) = grab {
        let cursor = window.cursor_position()?;
        let Some(m) = window.monitor_from_point(cursor.x, cursor.y)? else { return Ok(None) };
        r.left = cursor.x as i32 - (gx * m.scale_factor()).round() as i32;
        r.top = cursor.y as i32 - (gy * m.scale_factor()).round() as i32;
        if !commit {
            window.set_position(PhysicalPosition::new(r.left, r.top))?;
            return Ok(None);
        }
        m
    } else if let Some(m) = window.current_monitor()?.or(window.primary_monitor()?) {
        m
    } else { return Ok(None) };
    let area = work_rect(&monitor);
    let scale = monitor.scale_factor();
    (r.left, r.top) = win32::clamp_position(r.left, r.top, r.width, r.height, area);
    let (anchor, distance) = closest_edge(r, area);
    if grab.is_some() && outside_zone(distance, scale) {
        window.set_position(PhysicalPosition::new(r.left, r.top))?;
        DETACHED.store(true, Ordering::SeqCst);
        return Ok(None);
    }
    settings_repo::set(&app.state::<crate::state::AppState>().db, keys::ISLAND_SCREEN,
        monitor.name().map(String::as_str).unwrap_or(""))?;
    DETACHED.store(false, Ordering::SeqCst);
    let center = (r.left + r.width / 2, r.top + r.height / 2);
    Ok(Some((anchor, drag_offset_dip(anchor, center, area, scale))))
}

fn current_bounds(window: &WebviewWindow) -> AppResult<Rect> {
    let pos = window.outer_position()?;
    let size = window.outer_size()?;
    Ok(Rect::new(pos.x, pos.y, size.width as i32, size.height as i32))
}

/// 清单拖动/缩放只使用独立的矩形，不读取或更改灵动岛的锚点。
pub fn edit_list_bounds(
    app: &AppHandle, grab: (f64, f64), edge: Option<&str>, initial: Option<Size>, commit: bool,
) -> AppResult<()> {
    let Some(window) = app.get_webview_window(PANEL_LABEL) else { return Ok(()) };
    let cursor = window.cursor_position()?;
    let monitor = if edge.is_some() { window.current_monitor()? }
        else { window.monitor_from_point(cursor.x, cursor.y)? };
    let Some(monitor) = monitor.or(window.primary_monitor()?) else { return Ok(()) };
    let area = work_rect(&monitor);
    let scale = monitor.scale_factor();
    let current = current_bounds(&window)?;
    let grab = ((grab.0 * scale).round() as i32, (grab.1 * scale).round() as i32);
    let point = (cursor.x as i32, cursor.y as i32);
    let rect = if let Some(edge) = edge {
        if !matches!(edge, "n" | "nw" | "w" | "sw" | "s" | "se" | "e" | "ne") {
            return Err(AppError::new(ErrCode::InvalidArg).detail("未知的清单边缘"));
        }
        geometry::resize(current, edge, point, grab, area, scale)
    } else {
        // 鼠标先跨屏、窗口后跨屏时不要把当前物理尺寸重复乘以新屏缩放。
        let source_scale = window.scale_factor()?;
        let initial = initial.unwrap_or(Size {
            width: current.width as f64 / source_scale, height: current.height as f64 / source_scale,
        });
        let w = ((initial.width.max(320.) * scale).round() as i32).min(area.width);
        let h = ((initial.height.max(300.) * scale).round() as i32).min(area.height);
        let (x, y) = (point.0 - grab.0, point.1 - grab.1);
        let (x, y) = if commit { win32::clamp_position(x, y, w, h, area) } else { (x, y) };
        Rect::new(x, y, w, h)
    };
    let resized = (rect.width, rect.height) != (current.width, current.height);
    win32::layout_frame(&window, rect, (FRAME_DIAMETER * scale).round() as i32, resized || commit)?;
    if commit {
        let saved = ListBounds::save(monitor.name().cloned().unwrap_or_default(), rect, area, scale);
        settings_repo::set(&app.state::<crate::state::AppState>().db, keys::LIST_BOUNDS,
            &serde_json::to_string(&saved)?)?;
    }
    Ok(())
}

/// 仅在后台布局命令使用动效。系统恢复、配置更新和首次落位始终同步完成。
fn animate_layout(
    window: &WebviewWindow, target: Rect, scale: f64, transition: Transition,
    diameter: i32, watch: Option<&AtomicU64>, token: u64,
) -> AppResult<()> {
    let current = current_bounds(window)?;
    let mut departure = if transition == Transition::Relay {
        let compact = current.height.min(current.width) < (65. * scale) as i32;
        win32::Departure::new(current, compact || window.theme().ok() == Some(tauri::Theme::Dark))
    } else { None };
    let start = std::time::Instant::now();
    let changed = current.width != target.width || current.height != target.height;
    let duration_ms = if !changed {
        360.
    } else if current.height.max(target.height) < 150 {
        145.
    } else {
        235.
    };
    let simultaneous = departure.is_some();
    let mut last = current;
    loop {
        let t = if transition == Transition::Direct { 1. }
            else { (start.elapsed().as_secs_f64() * 1000. / duration_ms).min(1.) };
        // 双位置同时变化。无法创建临时轮廓时保留单窗口的两段过渡。
        let phase = if simultaneous {
            0.30 + 0.70 * t
        } else { t };
        let rect = transition.frame(current, target, phase);
        if watch.is_some_and(|counter| counter.load(Ordering::SeqCst) != token) {
            return Ok(());
        }
        if let Some(ghost) = &departure {
            let fade = (t / 0.55).min(1.);
            let r = transition.frame(current, target, fade * 0.299);
            ghost.frame(r, (38. * scale).round() as i32, (220. * (1.-fade).powi(2)) as u8);
            if fade >= 1. { departure = None; }
        }
        if rect != last || t == 1. {
            let d = if t == 1. { diameter } else { (40. * scale).round() as i32 };
            let resized = (rect.width, rect.height) != (last.width, last.height);
            win32::layout_frame(window, rect, d, resized || t == 1.)?;
            last = rect;
        }
        if t == 1. { return Ok(()); }
        win32::next_frame();
    }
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
    if let Err(error) = win32::set_passive(window, window.label() != PANEL_LABEL) {
        tracing::warn!(%error, "设置 No-Activate 失败");
    }
}

fn saved_list_bounds(state: &crate::state::AppState) -> AppResult<ListBounds> {
    Ok(settings_repo::get(&state.db, keys::LIST_BOUNDS)?
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| ListBounds::save(String::new(),
            Rect::new(18, 18, PANEL_WIDTH as i32, DEFAULT_PANEL_HEIGHT as i32),
            Rect::new(0, 0, PANEL_WIDTH as i32, DEFAULT_PANEL_HEIGHT as i32), 1.)))
}

pub fn prepare_panel(app: &AppHandle) -> AppResult<()> {
    if let Some(island) = app.get_webview_window(ISLAND_LABEL) {
        let _ = win32::apply_glass(&island);
    }
    if let Some(panel) = app.get_webview_window(PANEL_LABEL) {
        let _ = win32::apply_glass(&panel);
        let window = panel.clone();
        panel.on_window_event(move |event| {
            if let tauri::WindowEvent::Resized(size) = event {
                if size.width == 0 || size.height == 0 { return; }
                let diameter = (FRAME_DIAMETER * window.scale_factor().unwrap_or(1.)).round() as i32;
                let _ = win32::round_region(&window, size.width as i32, size.height as i32, diameter);
            }
        });
    }
    if let Some(settings) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = win32::apply_settings_acrylic(&settings);
    }
    apply_panel_layout(app, false)
}

pub fn apply_panel_layout(app: &AppHandle, show: bool) -> AppResult<()> {
    let window = app.get_webview_window(PANEL_LABEL).ok_or_else(|| AppError::new(ErrCode::NotFound))?;
    let bounds = saved_list_bounds(&app.state::<crate::state::AppState>())?;
    let Some(monitor) = window.available_monitors()?.into_iter()
        .find(|m| m.name() == Some(&bounds.screen)).or(window.primary_monitor()?) else { return Ok(()) };
    let scale = monitor.scale_factor();
    enforce_overlay_flags(&window);
    win32::layout_frame(&window, bounds.restore(work_rect(&monitor), scale), (FRAME_DIAMETER * scale).round() as i32, true)?;
    if !show && !PANEL_OPEN.load(Ordering::SeqCst) {
        window.hide()?;
    }
    if show {
        PANEL_OPEN.store(true, Ordering::SeqCst);
        if !fullscreen(&monitor) {
            window.show()?;
            // Tao/Windows 在首次 show 时可能重置扩展样式，显式补回 TOOLWINDOW 以免进任务栏/Alt+Tab。
            enforce_overlay_flags(&window);
            let _ = win32::set_passive(&window, false);
            window.set_focus()?;
        }
    }
    Ok(())
}

/// 启动、断屏和主动切换共用同一位置解析。新请求推进序号后旧动画立即让位。
pub fn apply_layout_watched(
    app: &AppHandle,
    state: &str,
    anchor: &str,
    custom: Option<Size>,
    offset_dip: Option<f64>,
    reduce_motion: bool,
    watch: Option<&AtomicU64>,
    token: u64,
) -> AppResult<()> {
    if state == "panel" { return apply_panel_layout(app, true); }
    apply_island_layout(app, state, anchor, custom, offset_dip, reduce_motion, watch, token)
}

pub fn apply_island_layout(
    app: &AppHandle,
    state: &str,
    anchor: &str,
    custom: Option<Size>,
    offset_dip: Option<f64>,
    reduce_motion: bool,
    watch: Option<&AtomicU64>,
    token: u64,
) -> AppResult<()> {
    if !is_state(state) {
        return Err(AppError::new(ErrCode::InvalidArg).detail("未知的岛状态"));
    }
    let window = app
        .get_webview_window(ISLAND_LABEL)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("island 窗口不存在"))?;

    let managed = app.state::<crate::state::AppState>();
    let tray_only = managed.island.lock().map(|cache| cache.tray_only).unwrap_or(false);
    if tray_only {
        win32::hide_overlay(&window)?;
        return Ok(());
    }
    let detached = DETACHED.load(Ordering::SeqCst);
    let monitor = if detached { window.current_monitor()? } else {
        let screen = settings_repo::get_or(&managed.db, keys::ISLAND_SCREEN, "")?;
        window.available_monitors()?.into_iter().find(|m| m.name() == Some(&screen))
    }.or(window.primary_monitor()?);
    let Some(monitor) = monitor else { return Ok(()) };
    let scale = monitor.scale_factor();
    let area = work_rect(&monitor);
    let target = {
        let size = if state == "strip" && matches!(anchor, "left" | "right") {
            Size { width: STRIP.height, height: STRIP.width }
        } else { size_for(state, area.height as f64 / scale, custom) };
        let w = ((size.width * scale).round() as i32).min(area.width);
        let h = island_height_px(state, size.height, scale).min(area.height);
        let offset = (offset_dip.unwrap_or(DEFAULT_OFFSET_DIP) * scale).round() as i32;
        let gap = (EDGE_GAP_DIP * scale).round() as i32;
        let (x, y) = if detached {
            let r = current_bounds(&window)?;
            win32::clamp_position(r.left + (r.width - w)/2, r.top + (r.height - h)/2, w, h, area)
        } else { compute_position(anchor, area, w, h, offset, gap) };
        Rect::new(x, y, w, h)
    };

    let visible = window.is_visible()?;
    let same_screen = window.current_monitor()?.is_some_and(|m| m.position() == monitor.position());
    let direct = reduce_motion || !visible || watch.is_none();
    let transition = match Transition::between(current_bounds(&window)?, target, scale, same_screen, direct) {
        Transition::Relay if same_screen => Transition::Glide,
        other => other,
    };
    let diameter = if state == "toast" { 36. } else { 50. };
    if watch.is_some_and(|counter| counter.load(Ordering::SeqCst) != token) { return Ok(()); }
    let _ = win32::set_passive(&window, true);
    if state == "toast" && app.webview_windows().iter().any(|(label, note)| {
        (label == PANEL_LABEL || label.starts_with("note-")) && current_bounds(note).is_ok_and(|rect| win32::intersects(target, rect))
    }) {
        if let Err(error) = win32::raise_passive(&window) {
            tracing::warn!(%error, "提醒卡可能被便签挡住");
        }
    }
    animate_layout(&window, target, scale, transition, (diameter * scale).round() as i32, watch, token)?;
    if watch.is_some_and(|counter| counter.load(Ordering::SeqCst) != token) { return Ok(()); }
    if !visible && !fullscreen(&monitor) {
        win32::show_passive(&window)?;
    }
    Ok(())
}

fn fullscreen(monitor: &tauri::Monitor) -> bool {
    let rect = Rect::new(monitor.position().x, monitor.position().y, monitor.size().width as i32, monitor.size().height as i32);
    win32::foreground_rect().is_some_and(|front| win32::is_fullscreen_rect(front, rect))
}

#[derive(Default)]
pub struct DesktopWatch {
    hidden: std::collections::HashSet<String>,
    screens: Vec<(String, Rect, f64)>,
    next_check: Option<std::time::Instant>,
}

impl DesktopWatch {
    // Windows 拔屏后 current_monitor 可能直接返回主屏，窗口仍持有旧 DPI 下的尺寸。
    fn topology_changed(&mut self, app: &AppHandle) -> bool {
        let now = std::time::Instant::now();
        if self.next_check.is_some_and(|t| t > now) { return false; }
        self.next_check = Some(now + std::time::Duration::from_secs(1));
        let Ok(monitors) = app.available_monitors() else { return false };
        let mut screens: Vec<_> = monitors.iter().map(|m| {
            (m.name().cloned().unwrap_or_default(), work_rect(m), m.scale_factor())
        }).collect();
        if screens.is_empty() { return false; }
        screens.sort_by(|a,b| a.0.cmp(&b.0));
        let changed = !self.screens.is_empty() && self.screens != screens;
        self.screens = screens;
        changed
    }
}

/// 只恢复由全屏主动隐藏的窗口。用户关闭的便签和仅托盘状态不可复活。
pub fn watch_windows(app: &AppHandle, watch: &mut DesktopWatch) {
    let state = app.state::<crate::state::AppState>();
    let topology_changed = watch.topology_changed(app);
    if topology_changed { crate::ipc::apply_saved_layout_instant(&state); }
    let hidden = &mut watch.hidden;
    let tray = state.island.lock().map(|cache| cache.tray_only).unwrap_or(true);
    for (label, window) in app.webview_windows() {
        if label == PANEL_LABEL {
            if topology_changed { let _ = apply_panel_layout(app, false); }
            if !PANEL_OPEN.load(Ordering::SeqCst) {
                hidden.remove(&label);
                continue;
            }
        }
        if label != ISLAND_LABEL && label != PANEL_LABEL && !label.starts_with("note-") { continue; }
        if label == ISLAND_LABEL && tray {
            hidden.remove(&label);
            if window.is_visible().unwrap_or(false) { let _ = win32::hide_overlay(&window); }
            continue;
        }
        let Ok(Some(primary)) = window.primary_monitor() else { continue };
        let monitor = match window.current_monitor() {
            Ok(Some(m)) => m,
            _ => {
                if label == ISLAND_LABEL { crate::ipc::apply_saved_layout_instant(&state); }
                else { let _ = window.center(); }
                primary
            }
        };
        if topology_changed && label.starts_with("note-") {
            if let Ok(rect) = current_bounds(&window) {
                let (x, y) = win32::clamp_position(rect.left, rect.top, rect.width, rect.height, work_rect(&monitor));
                if (x, y) != (rect.left, rect.top) {
                    let _ = window.set_position(PhysicalPosition::new(x, y));
                }
            }
        }
        if fullscreen(&monitor) {
            if window.is_visible().unwrap_or(false) { let _ = win32::hide_overlay(&window); }
            hidden.insert(label);
        } else if hidden.remove(&label) {
            let _ = win32::show_passive(&window);
        }
    }
}

/// 打开设置窗口。
///
/// 设置窗口在 `tauri.conf.json` 里**声明式预建**（与灵动岛同一条创建路径），
/// 本函数正常只做 show + focus；深链到某个页签时补一次导航
/// （前端只在挂载时读 `?section=`，等价于旧实现「每次新建窗口」的效果）。
///
/// `WebviewWindowBuilder` 分支仅作兜底：运行时创建的 webview 在真机上
/// 出现过 IPC 桥未注入（`invoke` 抛 `transformCallback`）导致白屏，
/// 命中该分支会打 `warn`，日志里能一眼看出走的是哪条路。
pub fn open_settings(app: &AppHandle, section: Option<&str>) -> AppResult<()> {
    use tauri::Emitter;
    let _ = app.emit_to(ISLAND_LABEL, "wp://settings-opened", ());
    if let Some(window) = app.get_webview_window(SETTINGS_LABEL) {
        navigate_to_section(&window, section);
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }

    tracing::warn!("设置窗口未预建，退回运行时创建");
    let query = section
        .map(|value| format!("?win=settings&section={value}"))
        .unwrap_or_else(|| "?win=settings".to_string());
    let url = WebviewUrl::App(format!("index.html{query}").into());
    let state = app.state::<crate::state::AppState>();
    let window = WebviewWindowBuilder::new(app, SETTINGS_LABEL, url)
        .content_protected(settings_repo::get_bool_or(&state.db, "display.protect", false)?)
        .title("WePulse 设置")
        .decorations(false)
        .inner_size(880.0, 720.0)
        .min_inner_size(720.0, 560.0)
        .transparent(true)
        .build()?;
    let _ = win32::apply_settings_acrylic(&window);
    Ok(())
}

/// 预建窗口已带 `?win=settings`；只有目标页签与当前 URL 不一致时才导航一次。
///
/// 用 `location.replace` 而不是 `navigate(Url)`：相对地址由 webview 自己按当前 origin 解析，
/// `tauri://localhost`（发行）与 `http://127.0.0.1:5173`（开发）两种协议下都成立。
/// 导航失败只记日志、不回滚：设置页照常显示默认页签，比白屏或报错好。
fn navigate_to_section(window: &WebviewWindow, section: Option<&str>) {
    let Some(section) = section.map(str::trim).filter(|value| !value.is_empty()) else {
        return;
    };
    let wanted = format!("section={section}");
    let already = window
        .url()
        .ok()
        .and_then(|url| url.query().map(|query| query.to_string()))
        .map(|query| query.split('&').any(|pair| pair == wanted))
        .unwrap_or(false);
    if already {
        return;
    }
    let target = format!("index.html?win=settings&section={section}");
    let literal = serde_json::json!(target).to_string();
    if let Err(error) = window.eval(format!("window.location.replace({literal})")) {
        tracing::warn!(%error, "设置窗口页签导航失败，按默认页签显示");
    }
}

/// 打开单条 Pin 便签（`note-<id>`）。
pub fn open_note(app: &AppHandle, todo_id: &str) -> AppResult<()> {
    let label = format!("note-{todo_id}");
    let state = app.state::<crate::state::AppState>();
    let protected = settings_repo::get_bool_or(&state.db, "display.protect", false)?;
    if let Some(window) = app.get_webview_window(&label) {
        if protected {
            if let Err(error) = window.set_content_protected(true) {
                tracing::warn!(%error, "便签录屏保护未能生效，仍照常显示");
            }
        }
        win32::show_passive(&window)?;
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?win=note&todoId={todo_id}").into());
    let window = WebviewWindowBuilder::new(app, &label, url)
        .title("WePulse 便签")
        .inner_size(NOTE.width, NOTE.height)
        .min_inner_size(220.0, 120.0)
        .resizable(false)
        .shadow(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()?;
    enforce_overlay_flags(&window);
    let _ = win32::apply_glass(&window);
    if protected {
        if let Err(error) = window.set_content_protected(true) {
            tracing::warn!(%error, "便签录屏保护未能生效，仍照常显示");
        }
    }
    let mut bounds = current_bounds(&window)?;
    if let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) {
        let area = work_rect(&monitor);
        let mut occupied: Vec<_> = app.webview_windows().into_iter()
            .filter(|(name, w)| (name == ISLAND_LABEL || name.starts_with("note-")) && w.is_visible().unwrap_or(false))
            .filter_map(|(_, w)| current_bounds(&w).ok()).collect();
        // 重启时岛已显示，清单尚未打开。为它预留上次使用的工作区。
        {
            let list = saved_list_bounds(&state)?;
            if let Some(screen) = window.available_monitors()?.into_iter()
                .find(|m| m.name() == Some(&list.screen))
                .or(window.primary_monitor()?)
            {
                if screen.position() == monitor.position() {
                    occupied.insert(0, list.restore(area, monitor.scale_factor()));
                }
            }
        }
        bounds = geometry::place_note(bounds, area, &occupied, monitor.scale_factor());
    }
    win32::layout_frame(&window, bounds, (FRAME_DIAMETER * window.scale_factor()?).round() as i32, true)?;
    win32::show_passive(&window)?;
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

/// 显示岛窗口，布局由宿主恢复。
///
/// 旧实现在托盘唤起时写死 `"top"` + 偏移 `None`，
/// 用户把岛贴在下边，打开面板却瞬移到屏幕顶部 —— 与「抽搐瞬移」同源。
pub fn show_island_window(app: &AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window(ISLAND_LABEL)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("island 窗口不存在"))?;
    window.show()?;
    Ok(())
}

/// 切换为仅托盘时隐藏岛。
pub fn hide_island(app: &AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window(ISLAND_LABEL)
        .ok_or_else(|| AppError::new(ErrCode::NotFound).detail("island 窗口不存在"))?;
    win32::hide_overlay(&window)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_surface_dimensions() {
        assert_eq!((CAPSULE.width, CAPSULE.height), (260., 46.));
        for scale in [1., 1.25, 1.5, 1.75, 2.] {
            let px = island_height_px("capsule", CAPSULE.height, scale);
            assert_eq!((px as f64 / scale).ceil(), CAPSULE.height);
        }
        assert_eq!(island_height_px("strip", 6., 1.25), 8);
        assert_eq!((PANEL_WIDTH, DEFAULT_PANEL_HEIGHT), (380., 480.));
        assert_eq!((NOTE.width, NOTE.height), (280., 156.));
        assert_eq!((FRAME_DIAMETER * 1.25).round() as i32, 25);
    }

    #[test]
    fn note_clears_capsule_but_covers_toast_actions_at_125_percent() {
        let area = Rect::new(0, 0, 1920, 1030);
        let note = Rect::new(519, 99, 375, 275);
        let (width, height) = ((TOAST.width * 1.25).round() as i32, (TOAST.height * 1.25).round() as i32);
        let (x, y) = compute_position("top", area, width, height, 0, 10);
        let card = Rect::new(x, y, width, height);
        assert!(!win32::intersects(Rect::new(823, 10, 273, 45), note));
        assert!(win32::intersects(card, note));
        let button = Rect::new(796, 116, 1, 1);
        assert!(win32::intersects(card, button) && win32::intersects(note, button));
    }

    #[test]
    fn snap_zone_uses_window_edges_and_monitor_scale() {
        let area = Rect::new(-1920, 0, 1920, 1080);
        let (edge, distance) = closest_edge(Rect::new(-320, 400, 260, 46), area);
        assert_eq!(edge, Anchor::Right);
        assert_eq!(distance, 60);
        assert!(!outside_zone(distance, 1.25));
        assert!(outside_zone(distance + 1, 1.25));
        assert!(!outside_zone(48, 1.0));
        assert!(outside_zone(49, 1.0));
    }

    #[test]
    fn 四态尺寸与钳制() {
        assert_eq!(size_for("strip", 1080.0, None), STRIP);
        assert_eq!(size_for("capsule", 1080.0, None), CAPSULE);
        assert_eq!(size_for("toast", 1080.0, None), TOAST);
        let panel = size_for("panel", 1080.0, None);
        assert_eq!(panel.height, 480.0);
        let clamped = size_for("panel", 1080.0, Some(Size { width: 5000.0, height: 0.1 }));
        assert_eq!(clamped.width, 900.0);
        assert_eq!(clamped.height, 300.0);
    }

    #[test]
    fn 四个锚点位置() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        let gap = 8;
        // offset = 沿边滑动量（+8 = 向屏幕中心右侧 8px），离边留白固定 8px
        assert_eq!(compute_position("top", monitor, 380, 44, 8, gap), (778, 8));
        assert_eq!(compute_position("bottom", monitor, 380, 44, 8, gap), (778, 1028));
        assert_eq!(compute_position("left", monitor, 380, 44, 8, gap), (8, 526));
        assert_eq!(compute_position("right", monitor, 380, 44, 8, gap), (1532, 526));

        // 沿边滑到最右：仍贴在同一条边上（离边距离不变，只是横向移动），并被拉回屏内
        let (x, y) = compute_position("top", monitor, 380, 44, 5000, gap);
        assert_eq!(y, 8, "横向滑动不能把岛推离上边");
        assert_eq!(x + 380, 1920, "越界应被拉回屏内");

        // 沿边滑到最左
        let (x, y) = compute_position("top", monitor, 380, 44, -5000, gap);
        assert_eq!(y, 8);
        assert_eq!(x, 0);
    }

    #[test]
    fn 断屏位置被拉回主屏() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        let (x, y) = compute_position("top", monitor, 380, 44, 8, 8);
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

    #[test]
    fn 缓动曲线首尾与单调() {
        assert!(ease_out_cubic(0.0).abs() < 1e-9);
        assert!((ease_out_cubic(1.0) - 1.0).abs() < 1e-9);
        assert!((ease_out_cubic(0.5) - 0.875).abs() < 1e-9, "缓出曲线中点应已走完大半");
        let mut last = -1.0;
        for step in 0..=20 {
            let value = ease_out_cubic(step as f64 / 20.0);
            assert!(value >= last, "必须单调不减");
            last = value;
        }
    }

    #[test]
    fn 分帧路径末帧命中目标且不越界() {
        let from = Rect::new(100, 8, 218, 36);
        let to = Rect::new(100, 420, 218, 36);
        for frames in [1, 6, 16, 32] {
            let mut previous = from;
            for frame in 1..=frames {
                let next = Transition::Glide.frame(from, to, frame as f64 / frames as f64);
                assert!((previous.top..=to.top).contains(&next.top));
                previous = next;
            }
            assert_eq!(previous, to);
        }
    }

    #[test]
    fn 最近边判定四个方向() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        assert_eq!(nearest_anchor((960, 4), monitor), Anchor::Top);
        assert_eq!(nearest_anchor((960, 1070), monitor), Anchor::Bottom);
        assert_eq!(nearest_anchor((4, 540), monitor), Anchor::Left);
        assert_eq!(nearest_anchor((1900, 540), monitor), Anchor::Right);
        // 多屏：显示器原点不在 (0,0) 也要正确
        let second = Rect::new(1920, 0, 1920, 1080);
        assert_eq!(nearest_anchor((1930, 540), second), Anchor::Left);
    }

    #[test]
    fn 迟滞阻止微动翻转锚点() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        let margin = ANCHOR_SWITCH_MARGIN_DIP as i32;

        // 贴在上边：指针在屏幕上沿附近，最近边就是 top，不变
        assert_eq!(decide_anchor(Anchor::Top, (960, 30), monitor, margin), Anchor::Top);
        assert_eq!(decide_anchor(Anchor::Top, (960, 200), monitor, margin), Anchor::Top);

        // 刚好越过中线一点点：距离差只有十几像素，达不到门槛 → 仍是 top
        // （旧实现就是在这里 top↔bottom 反复抽搐）
        assert_eq!(decide_anchor(Anchor::Top, (960, 540 + 8), monitor, margin), Anchor::Top);
        assert_eq!(
            decide_anchor(Anchor::Top, (960, 540 + margin / 2 - 1), monitor, margin),
            Anchor::Top
        );

        // 越过中线且距离差达到迟滞门槛：才切到 bottom
        assert_eq!(
            decide_anchor(Anchor::Top, (960, 540 + margin / 2), monitor, margin),
            Anchor::Bottom
        );

        // 反向对称
        assert_eq!(
            decide_anchor(Anchor::Bottom, (960, 540 - margin / 2 + 1), monitor, margin),
            Anchor::Bottom
        );
        assert_eq!(
            decide_anchor(Anchor::Bottom, (960, 540 - margin / 2), monitor, margin),
            Anchor::Top
        );

        // 水平互切：同样的迟滞规则（最近边要是 left/right 才谈得上换）
        assert_eq!(
            decide_anchor(Anchor::Left, (margin / 2, 540), monitor, margin),
            Anchor::Left
        );
        assert_eq!(decide_anchor(Anchor::Left, (60, 540), monitor, margin), Anchor::Left);
        assert_eq!(decide_anchor(Anchor::Right, (1900, 540), monitor, margin), Anchor::Right);
        assert_eq!(decide_anchor(Anchor::Right, (1860, 540), monitor, margin), Anchor::Right);

        // 换轴：从 top 拖到屏幕左缘，距离差足够大才换成 left
        assert_eq!(decide_anchor(Anchor::Top, (30, 540), monitor, margin), Anchor::Left);

        // 门槛为 0 时退化为「最近边直接生效」
        assert_eq!(decide_anchor(Anchor::Top, (960, 541), monitor, 0), Anchor::Bottom);
    }

    #[test]
    fn 迟滞规则与前端dragAnchor口径一致() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        assert!((ANCHOR_SWITCH_MARGIN_DIP - 32.0).abs() < 0.001, "必须与 SWITCH_MARGIN_PX 同为 32");
        // 任意点：判定结果与「最近边 + 距离差 ≥ 32」等价
        for y in [0, 100, 500, 540, 550, 556, 560, 700, 1080] {
            let point = (960, y);
            let nearest = nearest_anchor(point, monitor);
            let gain = edge_distance(Anchor::Top, point, monitor) - edge_distance(nearest, point, monitor);
            let expected = if nearest == Anchor::Top || gain >= 32 { nearest } else { Anchor::Top };
            assert_eq!(decide_anchor(Anchor::Top, point, monitor, 32), expected, "y={y}");
        }
    }

    #[test]
    fn 混合缩放副屏左侧带负坐标时仍可贴边() {
        let monitor = Rect::new(-1920, 0, 1920, 1040);
        assert_eq!(decide_anchor(Anchor::Top, (-1915, 520), monitor, 40), Anchor::Left);
        let (x, y) = compute_position("left", monitor, 8, 150, 0, 10);
        assert_eq!((x,y), (-1910,445));
    }

    #[test]
    fn 拖动偏移按沿边滑动换算并夹紧() {
        let monitor = Rect::new(0, 0, 1920, 1080);
        // 贴上边：指针在屏幕正中 → 滑动量 0（岛居中）
        assert!(drag_offset_dip(Anchor::Top, (960, 24), monitor, 1.0).abs() < 0.001);
        // 指针偏右 140 物理像素 → +140 DIP（与前端 pickOffset 同口径）
        assert!((drag_offset_dip(Anchor::Top, (1100, 24), monitor, 1.0) - 140.0).abs() < 0.001);
        // 125% 缩放：140px → 112 DIP
        assert!((drag_offset_dip(Anchor::Top, (1100, 24), monitor, 1.25) - 112.0).abs() < 0.001);
        // 贴左边：滑动量看纵向位移
        assert!((drag_offset_dip(Anchor::Left, (60, 540), monitor, 1.0)).abs() < 0.001);
        assert!((drag_offset_dip(Anchor::Left, (60, 1000), monitor, 1.0) - 460.0).abs() < 0.001);
        // 越界按契约上限夹紧（位置最终由 clamp_position 拉回屏内）
        assert!(
            (drag_offset_dip(Anchor::Bottom, (5000, 100), monitor, 1.0) - MAX_OFFSET_DIP).abs() < 0.001
        );
        // 非法缩放不 panic
        assert!(drag_offset_dip(Anchor::Top, (1100, 24), monitor, 0.0).is_finite());
    }
}
