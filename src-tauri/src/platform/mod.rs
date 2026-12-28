//! 平台能力出口。只有 `platform/*` 允许直接调用操作系统 API。

pub mod autostart;
pub mod notify;
pub mod speech;
pub mod tray;
pub mod windows;
pub mod win32;
