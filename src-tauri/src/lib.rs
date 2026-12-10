//! Tauri v2 装配层：注册状态与全部 16 个 wp_ 命令。
//!
//! 进程边界纪律（桌面应用安全规范）：
//! - IPC 白名单只包含下方显式列出的 16 个命令，不暴露任意 fs/exec/eval；
//! - capabilities/default.json 仅授 core:default 最小权限，无任何插件；
//! - 每个命令入口自行做参数校验（见 commands.rs），渲染进程视为不可信。

pub mod commands;
pub mod export;
pub mod mock_data;
pub mod mock_insight;
pub mod models;

pub fn run() {
    tauri::Builder::default()
        // 会话内可变状态：待办 / 设置 / 灵感（原型阶段不落盘；
        // TODO(store): 接入 tauri-plugin-store 或本地 JSON 持久化，重启保留设置与待办）
        .manage(commands::AppState::new())
        .invoke_handler(tauri::generate_handler![
            // 状态与巡检
            commands::wp_get_status,
            commands::wp_scan_now,
            // 待办看板
            commands::wp_list_todos,
            commands::wp_update_todo,
            commands::wp_add_todo,
            // 话题洞察与人物焦点
            commands::wp_list_topics,
            commands::wp_get_person,
            commands::wp_list_persons,
            // 灵感墙与知识库
            commands::wp_list_inspirations,
            commands::wp_archive_inspiration,
            // 热力图 / 搜索 / 导出 / 周报
            commands::wp_get_heatmap,
            commands::wp_search,
            commands::wp_export,
            commands::wp_generate_report,
            // 设置中心
            commands::wp_get_settings,
            commands::wp_update_settings
        ])
        .run(tauri::generate_context!())
        // 启动失败必须大声炸（配置错不许拖到第一次请求）
        .expect("WePulse 启动失败：请检查 tauri.conf.json 与 capabilities 配置");
}
