fn main() {
    // Tauri v2 构建钩子：生成 context、校验 tauri.conf.json、处理 capabilities 权限清单
    tauri_build::build()
}
