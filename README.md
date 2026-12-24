# WePulse

WePulse 是一张常驻 Windows 桌面的个人群待办清单：从你勾选的微信群里自动识别需要你行动或跟进的事，附上发言人和原话出处，在桌面直接处理、推迟、纠偏与提醒。

**当前重点**：已完成 **WeFlow 彻底剔除、独立双窗口毛玻璃 UI + 20s 停留、私聊与多群巨量混合消息管线、纯 Rust 微信公众号文章抓取摘要**。手机端与桌宠暂不排期。

## 当前状态

在「设置 → 外观与皮肤」选择透光玻璃、纸质书签、机械翻牌、黑胶唱片、山水手卷或套色海报（六套各自定制材质、字体、动效与专属细节，清单/灵动岛/便签/设置联动换肤）。默认极简视图只看最要紧的 6 件事（底部「展开其余 N 条」只在极简内展开，不切换视图），点标题旁「极简 / 全部」或按 D 切换全部视图。默认点一下圆圈立即完成，也可在外观设置改为长按圆圈（玻璃冰纹铺满全片碎裂金缮、纸卷全卷入筒飞旋、翻牌扣合「✓ 已归档」导轨滑出、黑胶收拢成碟飞回唱片架、手卷墨晕钤印收轴、海报套色合版钤印斜揭）或横划标题；完成先播原地特写再平滑收槽补位，撤销从原路飞回、时光倒流复原，Ctrl + Z 撤销。清单滚动条默认隐藏，可在外观设置开启。

- **独立直读微信 4.x（无 WeFlow）**：`Weixin.exe 4.2.1.53` 上自动识别 517 个会话（群聊 + 私聊）、14 天读取 55,298 条混合消息（`gaps=0`）、发现并抓取真实 `mp.weixin.qq.com` 文章，由 `Hy4-Flash` 完成群聊/私聊与文章摘要；DPAPI 密钥保存在本机。
- **双独立窗口毛玻璃体验**：灵动岛（`island`）与透明毛玻璃待办清单（`panel`）可同时共存；脱离吸附热区后自由悬停至少 20 秒；新增收敛至顶栏 `+` 按钮（`Ctrl+N`），内置公众号文章视图。
- **本机清单可独立使用**：不连接微信、不填模型密钥也能记录待办、推迟提醒、钉为独立便签。
- **已移除 WeFlow**：删除 512.73 MiB 捆绑资源及全部耦合模块，主程序 `wepulse.exe` 约 8.49 MiB；安装包约 288 MiB（含按部署规范保留的 WebView2 离线引导包）。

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
| 动效时序/覆盖与立刻撤销验收（真实 Chrome + 实时录屏） | `NODE_PATH=$(dirname $(which node))/node_modules/@playwright/cli/node_modules node scripts/ritual-choreography-acceptance.cjs` |
| 动效 30fps 逐帧步进录制 + 帧级硬断言 | `NODE_PATH=$(dirname $(which node))/node_modules/@playwright/cli/node_modules node scripts/ritual-frame-record.cjs` |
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
