# WePulse 构建与分发

## 当前状态

当前为个人自用 Windows x64 未签名构建（当前正式里程碑版本为 `0.2.1`，按 [版本号纪律](../AGENTS.md#核心纪律) 仅在重大里程碑确认后升版）。必须通过 `npm run app:build`（Tauri CLI 内嵌前端）产出可运行包；不要用裸 `cargo build --release` 作为安装源。

## Windows 打包与分发

1. 使用 Tauri NSIS（`currentUser` 模式）构建，记录对应 git commit、工具链、系统架构、签名状态与安装包 SHA-256。
2. 打包前核对并排除所有 API 密钥、DPAPI 凭据、个人授权数据与真实聊天内容；预置配置只允许含可选的默认服务地址、默认模型与参数。
3. **离线依赖与瘦身**：WeFlow Lite 资源（512.73 MiB）已于 `0.2.0` 彻底移除；`0.2.1` 起将 `webviewInstallMode` 切换为在线引导（`downloadBootstrapper`），安装包体积由约 288 MiB 降至约 6–7 MiB（绝大多数 Win10/11 机器已自带 WebView2，可直接离线秒装）。
4. **应用内可选更新（静态服务器托管）**：
   - 默认更新源为 `https://moonzj.com/wepulse/latest.json`（定义在 `src-tauri/resources/preset.json`，并可在「设置 → 高级设置」中随时覆盖或填写多行备用地址）。
   - 更新包由 Tauri Minisign 私钥签名（私钥保存在打包机 `%USERPROFILE%\.tauri\wepulse.key`，**严禁提交进仓库**；公钥固化在 `src-tauri/tauri.conf.json`）。
   - 发版命令：`npm run app:release -- --notes "更新说明"`，会在 `release-upload/` 目录生成 `latest.json` 与 `WePulse_<version>_x64-setup.exe`，将这两个文件上传到服务器静态目录即可。
   - Nginx 静态目录示例（加在 `moonzj.com` 的 `server {}` 内即可）：
     ```nginx
     location /wepulse/ {
         alias /var/www/wepulse/;
         autoindex off;
     }
     location = /wepulse/latest.json {
         alias /var/www/wepulse/latest.json;
         add_header Cache-Control "no-cache, no-store, must-revalidate";
     }
     ```
5. 分发前在独立环境核对：首次安装与启动、托盘常驻、彻底退出、覆盖升级保留数据（待办/选群/纠偏/密钥）、卸载提示与可选清除、杀软拦截说明。
6. 未获明确审批前不对外发布或公开发包。

## 公开官网

暂不排期；确认建设时再另行制定部署方案。
