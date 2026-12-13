//! Saved positions are relative to the work area, in DIP, never virtual desktop coordinates.
//! DIP conversion helpers adapted from desktop-todo-widget, product_window/geometry.rs
//! https://github.com/alanfloyd-dev/desktop-todo-widget/tree/01aae73f0e8410b10c7e2fd1300e400017668dd6
//!
//! MIT License
//! Copyright (c) 2026 Alan Floyd
//!
//! Permission is hereby granted, free of charge, to any person obtaining a copy
//! of this software and associated documentation files (the "Software"), to deal
//! in the Software without restriction, including without limitation the rights
//! to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//! copies of the Software, and to permit persons to whom the Software is
//! furnished to do so, subject to the following conditions:
//!
//! The above copyright notice and this permission notice shall be included in all
//! copies or substantial portions of the Software.
//!
//! THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//! IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//! FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//! AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//! LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//! OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//! SOFTWARE.

use super::{win32, Rect};
use serde::{Deserialize, Serialize};

fn normalized_scale_factor(scale_factor: f64) -> f64 {
    if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    }
}

fn logical_i32_to_physical(value: i32, scale_factor: f64) -> i32 {
    (value as f64 * normalized_scale_factor(scale_factor)).round() as i32
}

fn physical_i32_to_logical(value: i32, scale_factor: f64) -> i32 {
    (value as f64 / normalized_scale_factor(scale_factor)).round() as i32
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct ListBounds {
    pub screen: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

impl Default for ListBounds {
    fn default() -> Self {
        Self {
            screen: String::new(),
            x: 18,
            y: 18,
            width: super::PANEL_WIDTH as i32,
            height: super::PANEL_HEIGHT as i32,
        }
    }
}

impl ListBounds {
    pub fn save(screen: String, rect: Rect, area: Rect, scale: f64) -> Self {
        let dip = |v| physical_i32_to_logical(v, scale);
        Self {
            screen,
            x: dip(rect.left - area.left),
            y: dip(rect.top - area.top),
            width: dip(rect.width),
            height: dip(rect.height),
        }
    }

    pub fn restore(&self, area: Rect, scale: f64) -> Rect {
        let px = |v| logical_i32_to_physical(v, scale);
        let w = px(self.width.max(320)).min(area.width);
        let h = px(self.height.max(300)).min(area.height);
        let (x, y) = win32::clamp_position(
            area.left.saturating_add(px(self.x)), area.top.saturating_add(px(self.y)), w, h, area,
        );
        Rect::new(x, y, w, h)
    }
}

// 锚定对边。grab 为鼠标按下时距拖动边的距离，避免按下即跳动。
pub(super) fn resize(
    current: Rect,
    edge: &str,
    point: (i32, i32),
    grab: (i32, i32),
    area: Rect,
    scale: f64,
) -> Rect {
    let mut r = current;
    let w = logical_i32_to_physical(320, scale).min(area.width);
    let h = logical_i32_to_physical(300, scale).min(area.height);
    if edge.contains('w') {
        r.left = (point.0 - grab.0).max(area.left).min(current.right() - w);
        r.width = current.right() - r.left;
    } else if edge.contains('e') {
        r.width = (point.0 + grab.0 - current.left).max(w).min(area.right() - current.left);
    }
    if edge.contains('n') {
        r.top = (point.1 - grab.1).max(area.top).min(current.bottom() - h);
        r.height = current.bottom() - r.top;
    } else if edge.contains('s') {
        r.height = (point.1 + grab.1 - current.top).max(h).min(area.bottom() - current.top);
    }
    r
}

/// 同屏以中心距离作判断。远处分两段在各自原位收放，无中间大窗扫过桌面。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Transition {
    Direct,
    Glide,
    Relay,
}

impl Transition {
    pub fn between(from: Rect, to: Rect, scale: f64, same_screen: bool, instant: bool) -> Self {
        if instant || from == to { return Self::Direct; }
        let dx = (from.left - to.left) as f64 + f64::from(from.width - to.width) / 2.;
        let dy = (from.top - to.top) as f64 + f64::from(from.height - to.height) / 2.;
        if same_screen && dx.hypot(dy) <= 480. * scale { Self::Glide } else { Self::Relay }
    }

    pub fn frame(self, from: Rect, to: Rect, t: f64) -> Rect {
        let compact = |r: Rect, amount: f64| {
            let dx = ((r.width as f64 * amount / 2.).round() as i32).min((r.width - 6).max(0) / 2);
            let dy = ((r.height as f64 * amount / 2.).round() as i32).min((r.height - 6).max(0) / 2);
            Rect::new(r.left + dx, r.top + dy, r.width - dx * 2, r.height - dy * 2)
        };
        if t >= 1. { return to; }
        match self {
            Self::Direct => to,
            Self::Relay if t < 0.30 => compact(from, 0.22 * (t / 0.30).powi(2)),
            Self::Relay => compact(to, 0.28 * (1. - super::ease_out_cubic((t - 0.30) / 0.70))),
            Self::Glide => {
                let k = super::ease_out_cubic(t);
                let mix = |a: i32, b: i32| (a as f64 + (b-a) as f64 * k).round() as i32;
                Rect::new(
                    mix(from.left, to.left),
                    mix(from.top, to.top),
                    mix(from.width, to.width),
                    mix(from.height, to.height),
                )
            }
        }
    }
}

/// 保留不遮挡的旧位置，发生碰撞时优先沿清单或已有便签四周找空位。
pub(super) fn place_note(note: Rect, area: Rect, occupied: &[Rect], scale: f64) -> Rect {
    let gap = logical_i32_to_physical(12, scale);
    let candidate = |x, y| {
        let (x,y) = win32::clamp_position(x,y,note.width,note.height,area);
        Rect::new(x,y,note.width,note.height)
    };
    let overlap = |r: &Rect| -> i64 {
        occupied.iter().map(|other| {
            let w = (r.right().min(other.right()+gap) - r.left.max(other.left-gap)).max(0);
            let h = (r.bottom().min(other.bottom()+gap) - r.top.max(other.top-gap)).max(0);
            i64::from(w)*i64::from(h)
        }).sum()
    };
    std::iter::once(candidate(note.left,note.top)).chain(occupied.iter().flat_map(|r| [
        candidate(r.right()+gap,r.top), candidate(r.left-note.width-gap,r.top),
        candidate(r.left,r.bottom()+gap), candidate(r.left,r.top-note.height-gap),
    ])).min_by_key(overlap).unwrap_or(note)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 重启时旧便签避开上次拖动的清单和当前岛() {
        let area = Rect::new(0, 0, 1920, 1040);
        let panel = ListBounds::save("screen".into(), Rect::new(167, 245, 475, 550), area, 1.25)
            .restore(area, 1.25);
        let island = Rect::new(823, 10, 273, 45);
        let old = Rect::new(256, 256, 375, 275);
        let placed = place_note(old, area, &[panel, island], 1.25);
        assert_eq!(placed.left, panel.right() + 15);
        assert_eq!(place_note(placed, area, &[panel, island], 1.25), placed);
    }

    #[test]
    fn 两张便签不会挡住左上角清单() {
        let area = Rect::new(0,0,1920,1040);
        let panel = Rect::new(23,23,475,550);
        let note = Rect::new(32,32,375,275);
        let first = place_note(note,area,&[panel],1.25);
        let second = place_note(note,area,&[panel,first],1.25);
        assert!(first.left >= panel.right());
        assert!(second.left >= first.right() || second.top >= panel.bottom() || second.top >= first.bottom());
        assert_eq!(place_note(first,area,&[panel],1.25),first);
    }

    #[test]
    fn 清单布局落库不改变岛锚点() {
        use crate::config::keys;
        use crate::store::{db::Db, settings_repo};
        let db = Db::in_memory().expect("建库");
        settings_repo::set_many(&db, &[
            (keys::ISLAND_SCREEN, "B".to_string()),
            (keys::ISLAND_ANCHOR, "right".to_string()),
            (keys::ISLAND_OFFSET, "53".to_string()),
        ]).unwrap();
        let area = Rect::new(-1920, 0, 1920, 1080);
        let rect = Rect::new(-1908, 144, 540, 666);
        let saved = ListBounds::save("A".into(), rect, area, 1.5);
        settings_repo::set(&db, keys::LIST_BOUNDS, &serde_json::to_string(&saved).unwrap()).unwrap();
        let restored: ListBounds = serde_json::from_str(
            &settings_repo::get(&db, keys::LIST_BOUNDS).unwrap().unwrap()
        ).unwrap();
        assert_eq!(restored.screen, "A");
        assert_eq!(restored.restore(area, 1.5), rect);
        assert_eq!(settings_repo::get_or(&db, keys::ISLAND_SCREEN, "").unwrap(), "B");
        assert_eq!(settings_repo::island_layout(&db).unwrap(), ("right".to_string(), 53., false));
    }

    #[test]
    fn 旧配置与首次打开不读取岛的位置() {
        let area = Rect::new(0, 42, 1920, 1038);
        assert_eq!(ListBounds::default().restore(area, 1.), Rect::new(18, 60, 380, 440));
        let tiny = Rect::new(-480, 0, 480, 320);
        assert_eq!(ListBounds::default().restore(tiny, 2.), tiny);
    }

    #[test]
    fn 跨屏恢复位置与尺寸不受虚拟桌面原点影响() {
        let area = Rect::new(-1920, -200, 1920, 1040);
        let r = Rect::new(-1740, -50, 600, 720);
        let saved = ListBounds::save("B".into(), r, area, 1.5);
        assert_eq!(saved.restore(area, 1.5), r);
        assert_eq!(saved.restore(Rect::new(0, 0, 1280, 960), 1.), Rect::new(120, 100, 400, 480));
        assert_eq!(saved.restore(Rect::new(0, 0, 400, 400), 1.), Rect::new(0, 0, 400, 400));
    }

    #[test]
    fn 调大小保留对边与最小可用范围() {
        let area = Rect::new(0, 0, 1920, 1040);
        let r = Rect::new(100, 100, 440, 540);
        assert_eq!(resize(r, "nw", (500, 530), (2, 2), area, 1.), Rect::new(220, 340, 320, 300));
        assert_eq!(resize(r, "se", (2000, 1200), (4, 4), area, 1.), Rect::new(100, 100, 1820, 940));
        assert_eq!(resize(r, "e", (650, 50), (5, 4), area, 1.), Rect::new(100, 100, 555, 540));
    }

    #[test]
    fn 同屏短程连续变形而远程不横扫且可减少动画() {
        let a = Rect::new(280, 8, 218, 36);
        let b = Rect::new(18, 18, 380, 440);
        let c = Rect::new(1420, 100, 380, 440);
        assert_eq!(Transition::between(a, b, 1., true, false), Transition::Glide);
        assert_eq!(Transition::between(a, b, 1., false, false), Transition::Relay);
        assert_eq!(Transition::between(a, c, 1., true, false), Transition::Relay);
        assert_eq!(Transition::between(a, b, 1., true, true), Transition::Direct);
        for i in 0..=20 {
            let t = i as f64 / 20.;
            let r = Transition::Relay.frame(a, c, t);
            assert!(r.right() <= a.right() || r.left >= c.left);
            let r = Transition::Glide.frame(a, b, t);
            assert!((a.width..=b.width).contains(&r.width));
            assert!((b.left..=a.left).contains(&r.left));
        }
        assert_eq!(Transition::Glide.frame(b, a, 1.), a);
    }
}
