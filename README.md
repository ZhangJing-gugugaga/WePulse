# WePulse

WePulse 是一张常驻 Windows 桌面的个人群待办清单：从你勾选的微信群里自动识别需要你行动或跟进的事，附上发言人和原话出处，在桌面直接处理、推迟、纠偏与提醒。

**当前重点**：先打通 **Windows 桌面闭环**（真实多群读取 → 识别/改期/合并/引用/撤回 → 提醒/纠偏/消项/重启一致）。**手机端（含手机反馈完成情况）、公众号资讯摘要与桌宠暂不排期。**

## 当前状态

- **内置只读微信 4.x 读取已跑通首轮真机闭环**：在 Windows 10 + `Weixin.exe 4.2.1.53` + 真实 `Hy4-Flash` 上完成「自动识别当前登录账号 → 读取 2 个选群 54 条真实消息（含 zstd/WAL/发送人显示名）→ 生成待办 → 灵动岛待确认点『是我的』→ 查看原话证据 → 手动增量不重复」。密钥通过 Windows DPAPI 保存在本机，重启无需环境变量。详见 [真机与真实模型验收](docs/ACCEPTANCE-20261216-REAL-MODEL.md)。
- **本机清单可独立使用**：不连接微信、不填模型密钥也能记录待办、推迟提醒、钉为独立便签。
- **尚未收口**：引用/撤回提取、覆盖缺口接线、催办语带原话、真实多群多日质量基线（详见 [TODO](TODO.md)）。
- **历史旁路**：旧版 WeFlow Lite、授权副本、单群文件跟踪和粘贴整理仍留在代码中作为备用，不再作为默认推荐或扩建方向。

## 快速开始

1. 先读 [产品规范](docs/PROJECT-SPEC.md) 和 [TODO](TODO.md)，了解当前范围与 P0 任务。
2. 界面与交互看 [界面结构](docs/PAGE-STRUCTURE.md) 和 [设计规范](DESIGN.md)。
3. 开发、构建与版本号纪律见 [开发指南](docs/DEVELOPMENT.md)。

## 常用命令（Windows MSVC x64）

构建 Rust 后端**必须在 MSVC 环境里显式指定 `--target x86_64-pc-windows-msvc`**，避免 Git Bash 的 `/usr/bin/link.exe` 干扰。交付用 release 安装包必须通过 `npm run app:build`（Tauri CLI 内嵌前端）。

| 用途 | 命令 |
| --- | --- |
| 浏览器 mock 预览 | `npm run mock` |
| 类型检查 + 前端构建 | `npm run build` |
| 前端单测 | `npm run test:fe` |
| 后端编译检查 | `cargo check --manifest-path src-tauri/Cargo.toml --all-targets --target x86_64-pc-windows-msvc` |
| 后端全量测试 | `cargo test --manifest-path src-tauri/Cargo.toml --tests --target x86_64-pc-windows-msvc` |
| 开发态运行 | `npm run app:dev` |
| 打包 NSIS 安装包 | `npm run app:build` |

运行 Rust 测试前请先关闭 WePulse 并临时移走 `%APPDATA%\com.wepulse.desktop\credential.bin`（以免影响无密钥前提用例），测完恢复。

窗口入口按 `?win=` 分发：`island`（默认）、`settings`、`note&todoId=<id>`、`history`。mock 场景可用 `?mock=` 切换（`ok`、`empty`、`nowx`、`wxversion`、`security`、`nokey`、`balance`、`envkey`）。

## 文档导航

| 文档 | 说明 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 协作、版本号与文档纪律 |
| [TODO.md](TODO.md) | 当前 Windows 闭环 P0/P1/P2 清单 |
| [PROJECT-SPEC.md](docs/PROJECT-SPEC.md) | 产品定位、用户故事、业务规则与安全边界 |
| [PAGE-STRUCTURE.md](docs/PAGE-STRUCTURE.md) | 桌面窗口、首次引导与设置结构 |
| [DESIGN.md](DESIGN.md) | 视觉层级、灵动岛/清单交互与桌面约束 |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | 模块边界、数据流与本地存储 |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md) | 开发环境、测试、版本号规则与调试底线 |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Windows 打包、升级与分发说明 |
| [REGISTRY.md](docs/REGISTRY.md) | 复用组件、许可证与版本登记 |
| [CHANGELOG.md](CHANGELOG.md) | 历史版本、取舍与原型复盘 |

历史验收与调研存档（仅供参考，不代表现行规则）：[0.1.15 真机验收](docs/ACCEPTANCE-20261216-REAL-MODEL.md) · [差距基线](docs/ISLAND-GAPS.md) · [来源调研 012](docs/SOURCE-012.md) · [来源调研 019](docs/SOURCE-019.md) · [WeFlow 排查](docs/WEFLOW.md) · [回放验证](docs/REPLAY-ACCEPTANCE.md) · [其他验收归档](docs/)
