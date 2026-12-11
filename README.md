# WePulse

WePulse 是一张常驻 Windows 桌面的个人待办清单。它从用户选中的微信群里提取需要处理或追踪的事项，显示行动、时间与原话。软件内置只读读取本机微信记录的能力（支持手动「立即读取」和定时读取），任务由团队预置的云端模型服务识别，每位成员只需在 App 内按分步指引连接微信并填写自己的 API 密钥，不要求安装任何外部工具。平时从灵动岛打开待办，通过系统托盘找回入口，App 主窗口用于连接和设置。软件在团队内分发，每位成员单独使用。

当前仓库是**产品文档基线**。旧原型已退役，见 [版本记录与原型复盘](CHANGELOG.md)。本工作树现阶段的交付是文档，快速开始从确认产品形态和验收场景开始。

## 快速开始

1. 阅读 [产品规范](docs/PROJECT-SPEC.md)，了解首轮要验证的防漏事流程、数据边界和后续范围。
2. 对照 [界面结构](docs/PAGE-STRUCTURE.md) 和 [设计规范](DESIGN.md)，从第一次打开一路走到桌面处理一条待办。
3. 进入 [开发计划](TODO.md)，查看文档完成情况与后续 Windows 验证任务。交接开发时把 [Goal Prompt](docs/DEVELOPMENT.md#开发-agent-goal-prompt) 发给开发 Agent。

## 技术方向

桌面端沿用已确认的 Tauri v2、Rust 和 Web 前端方向。窗口、托盘与通知使用 Windows 桌面能力；前端负责渲染和交互。本地状态拟用 SQLite 保存，全文检索按需评估 SQLite FTS。待办和原文保存在本地；已选群的内容会发给云端模型做任务识别，其他外部服务按通道单独授权。接入方案、系统版本、前端工程选择和存储方案按 [架构](docs/ARCHITECTURE.md) 中的验证状态管理。

## 本机实测命令（Web 前端）

以下命令在 2026-12-12 于本机（Windows 11 / Node v22.23.4 / npm 10.9.9）实际执行通过：

| 用途 | 命令 | 实测结果 |
| --- | --- | --- |
| 浏览器内演示（内存 mock，不连真实后端） | `npm run mock` | Vite 以 `--mode mock` 启动，`import.meta.env.VITE_USE_MOCK=1`；5173 端口被占用时改用 `npx vite --port 5174 --mode mock` |
| 真实后端联调 | `npm run dev` | 走 Tauri `invoke`，组件层不变 |
| 类型检查 + 打包 | `npm run build` | `tsc -b && vite build` 通过，产物在 `dist/`（`dist/index.html` 存在） |
| 前端单测 | `npm run test:fe` | `node --test` 运行 `tests/fe/*.test.ts`，19 项全部通过 |

窗口入口按 `?win=` 分发：`island`（默认）、`settings`、`note&todoId=<id>`、`history`。
演示场景可用 `?mock=` 切换：`ok`（默认）、`empty`（0 条待办）、`nowx`、`wxversion`、`security`、`nokey`、`balance`、`envkey`（密钥由开发环境注入，界面只报来源、不显示密钥字符）。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 协作、开发和验收规则 |
| [DESIGN.md](DESIGN.md) | 桌面视觉、布局与公开站点设计原则 |
| [CHANGELOG.md](CHANGELOG.md) | 文档基线、旧原型事实与负面经验 |
| [TODO.md](TODO.md) | 开发顺序、当前进度与阶段验收 |
| [PROJECT-SPEC.md](docs/PROJECT-SPEC.md) | 定位、范围、业务规则和验收口径 |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | 进程、窗口、本地数据与模块依赖 |
| [COMPONENT-GUIDELINES.md](docs/COMPONENT-GUIDELINES.md) | 组件职责、样式、依赖和无障碍 |
| [PAGE-STRUCTURE.md](docs/PAGE-STRUCTURE.md) | 桌面入口、页面流转与公开页面结构 |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md) | 开发顺序、测试方法和组件发布流程 |
| [REGISTRY.md](docs/REGISTRY.md) | 组件登记、复用核验与分发 |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Windows 构建与分发、Cloudflare 公开站点边界 |
