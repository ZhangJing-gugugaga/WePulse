# WePulse

**只有电脑版微信时**，在清单点「从群消息整理」，或在连接页点「导入或粘贴群消息」。复制想整理的发言，粘贴后点「整理待办」，核对原句和时间再勾选保存。0.1.9 支持带发言人和完整年月日时间的跨天文字。没有完整日期时请按天分批，选择默认发言日期。[实测和样例](docs/ACCEPTANCE-019.md)

0.1.8 新增[按授权群同步 WeFlow](docs/WEFLOW.md)。已有 WeFlow 1.4.1 本机数据时，在「设置 → 微信与读取 → 通过 WeFlow 同步一个群」配对。此后不必反复导出。能读到哪些消息取决于该服务的实际同步情况。0.1.7 安装包不包含这个入口。

WePulse 是一张常驻 Windows 桌面的个人待办清单。首次打开可以先用示例练习，再选「先用本机清单」。从屏幕边缘或系统托盘打开，输入一件事并回车，点标题可改期、推迟提醒或钉为便签。本机待办不依赖微信、网络或模型密钥。

**0.1.9 为 Windows x64 个人自用候选版，未签名。** 灵动岛负责状态与预览，点击后切换到可自由移动和调整大小的常驻清单。位置分别记忆，切换应用时清单保持展开。主动收起才能回到岛。桌宠暂不排期。

从清单顶栏点「从群消息整理 → 导入聊天记录」。可选择微信分享 ZIP、UTF-8 TXT、ChatLab 单群 JSON/JSONL 或群迹 JSON，按发言时间核对待办。若已有本机程序持续更新同一个带账号与群标识的 JSON/JSONL 文件，可以填写自己的群昵称，开启每 30 秒一次的后台检查。首次只记住已有消息，以后只自动添加以 @该昵称 开头且符合行动词规则的新消息。文件停止更新时，WePulse 不会收到后续发言。详见[入口、限制和验证](docs/ACCEPTANCE-017.md)。

**真实微信群静默读取尚未通过。** 仅有电脑版微信时，WePulse 可以找到存储位置，仍缺少核实当前登录账号和访问指定群记录的接口。反复选择文件夹不会开启自动读取。备份为未加密文件，仍按敏感资料保管。

清单中按 Ctrl+F 可按标题、群名或负责人筛选当前分组。右键任务可查看详情、推迟、钉为便签或完成。「回看」分别显示完成、关闭和归档。点击提醒卡的「完成」或「1 小时后提醒」后会显示保存状态。若未确认保存，可在卡片上重试或稍后从清单核对。登录启动默认关闭，可在设置的「桌面显示」中开启。

[0.1.6 提醒、恢复与候选包复核](docs/ACCEPTANCE-016.md) · [0.1.3 候选包与安装复核](docs/ACCEPTANCE-013.md) · [0.1.2 逐项验收与候选包](docs/ACCEPTANCE-012.md) · [微信来源复核](docs/SOURCE-012.md) · [消息回放](docs/REPLAY-ACCEPTANCE.md) · [0.1.1 复核结果与限制](docs/DESKTOP-ACCEPTANCE.md) · [开发 Goal Prompt](docs/DEVELOPMENT.md#开发-agent-goal-prompt) · [当前任务](TODO.md) · [改动前差距分析](docs/ISLAND-GAPS.md)

## 快速开始

1. 阅读 [产品规范](docs/PROJECT-SPEC.md)，了解首轮要验证的防漏事流程、数据边界和后续范围。
2. 对照 [界面结构](docs/PAGE-STRUCTURE.md) 和 [设计规范](DESIGN.md)，从第一次打开一路走到桌面处理一条待办。
3. 进入 [开发计划](TODO.md)，按任务号查看依赖和 Windows 验证方法。交接时附上 [开发说明](docs/DEVELOPMENT.md#开发-agent-goal-prompt) 与当前验收记录。

## 技术方向

桌面端沿用已确认的 Tauri v2、Rust 和 Web 前端方向。窗口、托盘与通知使用 Windows 桌面能力；前端负责渲染和交互。本地状态使用 SQLite 保存。待办和原文保存在本地；只有在用户授权并确认外发范围后，已选群才可送往配置的识别服务，其他外部服务按通道单独授权。接入方案、系统版本、前端工程选择和存储方案按 [架构](docs/ARCHITECTURE.md) 中的验证状态管理。

## 本机实测命令

2026-12-13 在 Node 24.14.0 与 MSVC x64 环境复测 0.1.6。离线运行库与打包方式见 [候选记录](docs/ACCEPTANCE-016.md)。

本机为 Windows 10 `10.0.19045`、MSVC 14.44.35207 和 Windows SDK 10.0.22621.0。**构建后端必须在 MSVC 环境里、且显式指定 `--target x86_64-pc-windows-msvc`**，否则 Git Bash 自带的 `/usr/bin/link.exe` 会抢在 MSVC 前面。

### 前端

| 用途 | 命令 | 实测结果 |
| --- | --- | --- |
| 浏览器内演示（内存 mock，不连真实后端） | `npm run mock` | Vite 以 `--mode mock` 启动，`import.meta.env.VITE_USE_MOCK=1`；5173 端口被占用时改用 `npx vite --port 5174 --mode mock` |
| 真实后端联调 | `npm run dev` | 走 Tauri `invoke`，组件层不变 |
| 类型检查 + 打包 | `npm run build` | `tsc -b && vite build` 通过，产物在 `dist/`（`dist/index.html` 存在） |
| 前端单测 | `npm run test:fe` | `node --test` 运行 `tests/fe/*.test.ts`，**53 项全部通过** |
| Edge 组件回归 | `node tests/fe/settings.smoke.cjs` 与 `node tests/fe/recovery.smoke.cjs` | 需开发机提供 Playwright 与 Edge。首次设置、连接、卡片、四个窗口路由及注入故障后的恢复通过 |

### 后端

| 用途 | 命令 | 实测结果 |
| --- | --- | --- |
| 编译检查（含测试目标） | `cargo check --manifest-path src-tauri/Cargo.toml --all-targets --target x86_64-pc-windows-msvc` | 0 error / 0 warning |
| 全量隔离测试 | `cargo test --manifest-path src-tauri/Cargo.toml --tests --target x86_64-pc-windows-msvc` | **295 passed / 0 failed / 3 ignored**（真实配置探针、元信息探针、临时登录启动项，后两项有独立专项） |
| 本轮真机只读元信息探针 | `cargo test --manifest-path src-tauri/Cargo.toml --test source_evidence --target x86_64-pc-windows-msvc -- --ignored --nocapture` | 仅查进程、版本、存储位置是否存在、候选数与授权状态。真实读取不可用 |
| 开发态运行 | `npm run app:dev` | 先 `npm run build` 再 `tauri dev`，需要 Vite 与 WebView2 |
| 打包（NSIS 安装包） | `npm run app:build` | 包含 WebView2 离线安装程序，构建时需要微软官方运行库并可能在线查询版本，最终候选包的离线重打包过程见验收记录，本次离线包在 `src-tauri/target/WePulse-0.1.6/`，构建中间包不交付 |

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
