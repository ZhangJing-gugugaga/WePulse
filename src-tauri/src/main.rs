// 发行构建不弹控制台窗口；调试构建保留控制台便于看托盘/窗口日志。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    wepulse_lib::run()
}
