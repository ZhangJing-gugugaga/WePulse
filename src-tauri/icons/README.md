# icons 目录说明（原型阶段占位）

本目录在原型阶段**不放伪造的二进制图标文件**。Tauri 打包与 Windows 任务栏/托盘需要真实图标，
生成方式如下（任选其一，在项目根目录执行）：

## 方式一：用 Tauri 官方 CLI 从一张源图批量生成（推荐）

1. 准备一张 1024x1024 的 PNG 源图（透明背景，例如 WePulse 托盘灯设计的圆点图标）；
2. 安装 Tauri CLI：`npm install -D @tauri-apps/cli`；
3. 执行：`npx tauri icon path/to/source-1024.png`
4. CLI 会自动产出 `icons/32x32.png`、`icons/128x128.png`、`icons/128x128@2x.png`、
   `icons/icon.ico`、`icons/icon.icns`、`icons/icon.png` 等全套尺寸，
   `tauri.conf.json` 的 `bundle.icon` 字段无需改动。

## 方式二：手工放置最小集合

Windows NSIS 打包最小需要：
- `icons/icon.ico`（内含 16/24/32/48/256 多尺寸）
- `icons/32x32.png`、`icons/128x128.png`、`icons/128x128@2x.png`、`icons/icon.png`

## 设计要求（对齐 PRD 气质）

- 三色托盘灯是产品核心隐喻：绿（idle 正常巡检）/ 黄（thinking 补扫中）/ 红（alert 异常）；
  应用主图标建议采用"墨蓝圆底 + 单颗绿点"的安静值班室意象，禁 emoji、禁紫粉渐变。
- 后续实现托盘常驻时，三色状态图标由 Rust 侧动态切换（tray icon feature），届时补充
  `tray_idle.png` / `tray_thinking.png` / `tray_alert.png` 三张 32x32 图。
