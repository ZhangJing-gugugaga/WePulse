//! 入口：只做三件事——声明 Windows 发布态无控制台、调 lib::run()。
//! 零业务逻辑（对齐代码组织规范「入口只装配」）。

// 发布构建下不弹控制台黑窗（桌面常驻工具必备）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    wepulse_lib::run()
}
