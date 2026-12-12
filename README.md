# WePulse

WePulse 是一张常驻 Windows 桌面的个人待办清单。首次打开可以先用示例练习，再选「先用本机清单」。从屏幕边缘或系统托盘打开，输入一件事并回车，点标题可改期、推迟提醒或钉为便签。本机待办不依赖微信、网络或模型密钥。

**0.1.1 为 Windows 本机试用候选版。** 灵动岛负责状态与预览，点击后切换到可自由移动和调整大小的常驻清单。位置分别记忆，切换应用时清单保持展开。主动收起才能回到岛。桌宠暂不排期。

**真实微信群静默读取尚未通过。** 找到目录、微信已登录都不能证明可读取。需要可授权的本机读取条件和已选群。遇到阻塞可从连接页查看存储位置图解、重新检测，继续使用本机清单。可主动粘贴同一天的群消息核对候选，这不会启动自动读取。备份为未加密文件，仍按敏感资料保管。

[0.1.1 复核结果与限制](docs/DESKTOP-ACCEPTANCE.md) · [开发 Goal Prompt](docs/DEVELOPMENT.md#开发-agent-goal-prompt) · [当前任务](TODO.md) · [改动前差距分析](docs/ISLAND-GAPS.md)

## 快速开始

1. 阅读 [产品规范](docs/PROJECT-SPEC.md)，了解首轮要验证的防漏事流程、数据边界和后续范围。
2. 对照 [界面结构](docs/PAGE-STRUCTURE.md) 和 [设计规范](DESIGN.md)，从第一次打开一路走到桌面处理一条待办。
3. 进入 [开发计划](TODO.md)，按任务号查看依赖和 Windows 验证方法。交接时附上 [开发说明](docs/DEVELOPMENT.md#开发-agent-goal-prompt) 与当前验收记录。

## 技术方向

桌面端沿用已确认的 Tauri v2、Rust 和 Web 前端方向。窗口、托盘与通知使用 Windows 桌面能力；前端负责渲染和交互。本地状态使用 SQLite 保存。待办和原文保存在本地；已选群的内容会发给云端模型做任务识别，其他外部服务按通道单独授权。接入方案、系统版本、前端工程选择和存储方案按 [架构](docs/ARCHITECTURE.md) 中的验证状态管理。

## 本机实测命令

2026-12-13 复测 0.1.1，命令表沿用上一轮环境，更新测试数量。离线运行库与打包方式见 [候选记录](docs/DESKTOP-ACCEPTANCE.md)。

以下命令在 2026-12-12 于本机（Windows 10 `10.0.19045` / Node v22.23.4 / npm 10.9.9 / rustc 1.100.1 / MSVC 14.44.35207 / Windows SDK 10.0.22621.0）实际执行通过。**构建后端必须在 MSVC 环境里、且显式指定 `--target x86_64-pc-windows-msvc`**，否则 Git Bash 自带的 `/usr/bin/link.exe` 会抢在 MSVC 前面。

### 前端

| 用途 | 命令 | 实测结果 |
| --- | --- | --- |
| 浏览器内演示（内存 mock，不连真实后端） | `npm run mock` | Vite 以 `--mode mock` 启动，`import.meta.env.VITE_USE_MOCK=1`；5173 端口被占用时改用 `npx vite --port 5174 --mode mock` |
| 真实后端联调 | `npm run dev` | 走 Tauri `invoke`，组件层不变 |
| 类型检查 + 打包 | `npm run build` | `tsc -b && vite build` 通过，产物在 `dist/`（`dist/index.html` 存在） |
| 前端单测 | `npm run test:fe` | `node --test` 运行 `tests/fe/*.test.ts`，**47 项全部通过** |

### 后端

| 用途 | 命令 | 实测结果 |
| --- | --- | --- |
| 编译检查（含测试目标） | `cargo check --manifest-path src-tauri/Cargo.toml --all-targets --target x86_64-pc-windows-msvc` | 0 error / 0 warning |
| 全量隔离测试 | `cargo test --manifest-path src-tauri/Cargo.toml --tests --target x86_64-pc-windows-msvc` | **236 passed / 0 failed / 1 ignored**（1 ignored = 真实配置目录发现探针，不读取聊天库） |
| 上轮真机只读探针（本轮未再执行） | `cargo test --manifest-path src-tauri/Cargo.toml --test qa_uxfix_probe --target x86_64-pc-windows-msvc -- --include-ignored` | 7 passed / 0 failed，输出本机数据根与候选命中情况，不打印路径以外的账号内容 |
| 开发态运行 | `npm run app:dev` | 先 `npm run build` 再 `tauri dev`，需要 Vite 与 WebView2 |
| 打包（NSIS 安装包） | `npm run app:build` | 包含 WebView2 离线安装程序，构建时需要微软官方运行库并可能在线查询版本，最终候选包的离线重打包过程见验收记录，产物在 `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/` |

窗口入口按 `?win=` 分发：`island`（默认）、`settings`、`note&todoId=<id>`、`history`。
演示场景可用 `?mock=` 切换：`ok`（默认）、`empty`（0 条待办）、`nowx`、`wxversion`、`security`、`nokey`、`balance`、`envkey`（密钥由开发环境注入，界面只报来源、不显示密钥字符）。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [DESKTOP-ACCEPTANCE.md](docs/DESKTOP-ACCEPTANCE.md) | 0.1.1 多轮验证与访问限制 |
| [ISLAND-ACCEPTANCE.md](docs/ISLAND-ACCEPTANCE.md) | 灵动岛 Windows 实测、包校验与未验项 |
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
