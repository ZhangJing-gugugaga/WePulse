# WePulse 项目状态

## 目标
基于 PRD 制作微信多群只读 AI 助理的 Tauri v2 桌面端原型。已与用户确认：Tauri 桌面壳 + 四模块全覆盖。

## 阶段
Phase 3 实现完成 → 待提交（原型模式，前后端并行已收口）。

## 已完成（带产物路径）
- 前后端接口契约：`CONTRACT.md`（16 个 wp_ 命令、数据模型、目录边界、视觉主张、验收标准）
- 开源复用核验：`REUSE-AUDIT.md`（Moocha 已 404、TODOList-WindowsPet 真实名 DesktopPet 等修正）
- 前端（MiniMax-M4）：`index.html`、`vite.config.js`、`package.json`、`src/**`（5 视图 + 浮层 + 设置 + mock + IPC 适配层），`README-frontend.md`
- 后端（GLM-5.3-Flash）：`src-tauri/**`（16 命令定义与注册、struct 对齐、最小权限、mock 数据、HTML 全转义），`README-backend.md`
- 主交付说明：`README.md`（含所有环境限制如实声明）
- 仓库卫生：`.gitignore`（排除 node_modules 77M / dist / 临时截图 / 密钥）
- 验收：npm run build 通过（2218 模块，373ms）、dev server HTTP 200、16 命令前端调用点全覆盖、无 CDN/emoji、14 张自检截图覆盖五视图+深浅主题+移动端+错误态、乱码扫描干净
- git 仓库已初始化，关联 `https://github.com/ZhangJing-gugugaga/WePulse.git`，分支 main，36 个文件已暂存

## 环境限制（如实记录）
- 本机无 Rust/cargo 工具链：Rust 侧代码未编译验证，README 已标注
- 本机无 playwright：视觉度量 9 条浏览器实测未跑，走静态+截图人工验证
- `design_presence_check` 脚本对 Vite 单挂载点 index.html 崩溃（ZeroDivisionError），属工具适配缺陷
- VM50 门禁经前端逐条举证判定为误判（#232F42 是中性表面阶非选中态），留痕 README-frontend.md

## 下一步（≤3 条）
1. commit 并提交推送到 WePulse 仓库
2. 关闭团队、交付用户
3. 用户侧后续：装 Rust 工具链实机联调 Tauri 命令
