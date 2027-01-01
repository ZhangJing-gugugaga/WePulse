# WePulse

开发版可从托盘或清单的「更多 → 微信与待办」打开独立窗口。查到原话后，点星标可收藏，点「转为待办」可补建事项。聊天分析、报告、导出和 AI 助手都使用已选会话。侧栏「切换皮肤」可同步切换主窗口、清单和灵动岛的材质与明暗。还可以在本机添加[朋友圈、收藏或媒体档案](docs/LOCAL-ARCHIVE.md)。桌面待办仍可独立使用。开发状态与尚未验收的能力见 [TODO](TODO.md)。

WePulse 是常驻 Windows 桌面的个人待办清单，从你勾选的微信群聊和私聊里识别需要行动或跟进的事，附上发言人和原话。默认使用内置微信 4.x 只读连接。也可以只用本机清单。

**第一阶段**已统一开发基线与产品规则，加入原话检索联动、ChatLab 私聊文件整理与双向回复核对。下一个验收重点是 [W1 多会话多日实测](TODO.md)。下文区分既有真机记录与本轮合成验证。

## 从桌面开始

1. 在「设置 → 微信与群聊」勾选会话。群聊、私聊共用读取和 AI 整理授权。启用 AI 整理后，必要文字会发给所配置的服务。
2. 从清单「更多 → 查原话与待回复」打开本机历史。按会话、日期或关键词查找，查看引用或打开关联待办。漏掉的事可以从原话补建。
3. 核对「等我回复」和「等对方回复」。确认后分别加入「待我处理」和「需跟进」。忽略只隐藏这条候选，仍可查询原话。WePulse 不代发消息。
4. 微信暂时连不上时，可在「设置 → 历史与文章 → 聊天原话 → 导入聊天记录」粘贴文字，或选择单个微信会话的 ChatLab JSON / JSONL。手动整理只在本机进行，核对后保存选中的待办。

在「设置 → AI 与密钥」选择 Chat Completions、OpenAI Responses、Anthropic Messages 或 Gemini generateContent。保存前先核对实际请求地址。远端服务使用 HTTPS，本机回环服务也支持 HTTP。切换服务地址或协议后需重新验证密钥并确认授权。

有可播放的语音附件时，在聊天或「图片与视频 → 本机媒体档案」点「语音转文字 → 中转转写」。复用已验证的 OpenAI 兼容服务，确认地址、段数和模型后才发送。中转站需支持 `/audio/transcriptions`。也可用 Windows 已有的听写功能或手动填写，无需下载模型。详见[语音转文字](docs/LOCAL-ARCHIVE.md#语音转文字)。

## 当前状态

在「设置 → 外观与皮肤」选择透光玻璃、纸质书签、机械翻牌、黑胶唱片、山水手卷或套色海报（六套各自定制材质、字体、动效与专属细节，清单/灵动岛/便签/设置联动换肤）。默认极简视图只看最要紧的 6 件事（底部「展开其余 N 条」只在极简内展开，不切换视图），点标题旁「极简 / 全部」或按 D 切换全部视图。默认点一下圆圈立即完成，也可在外观设置改为长按圆圈（玻璃冰纹铺满全片碎裂金缮、纸卷全卷入筒飞旋、翻牌扣合「✓ 已归档」导轨滑出、黑胶收拢成碟飞回唱片架、手卷墨晕钤印收轴、海报套色合版钤印斜揭）或横划标题；完成先播原地特写再平滑收槽补位，撤销从原路飞回、时光倒流复原，Ctrl + Z 撤销。清单滚动条默认隐藏，可在外观设置开启。

- **既有微信 4.x 真机记录**：`Weixin.exe 4.2.1.53` 上自动识别 517 个会话（群聊 + 私聊）、14 天读取 55,298 条混合消息（`gaps=0`）、发现并抓取真实 `mp.weixin.qq.com` 文章，由 `Hy4-Flash` 完成群聊/私聊与文章摘要；DPAPI 密钥保存在本机。
- **双独立窗口毛玻璃体验**：灵动岛（`island`）与透明毛玻璃待办清单（`panel`）可同时共存；脱离吸附热区后自由悬停至少 20 秒；新增收敛至顶栏 `+` 按钮（`Ctrl+N`），内置公众号文章视图。
- **本机清单可独立使用**：不连接微信、不填模型密钥也能记录待办、推迟提醒、钉为独立便签。
- **Windows 安装**使用 WebView2 在线引导。缺少运行时时需要联网，详见[构建与分发](docs/DEPLOYMENT.md)。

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

Rust 测试请使用独立的临时数据目录，保留真实凭据和原始数据。详见[开发指南](docs/DEVELOPMENT.md)。

窗口入口按 `?win=` 分发：`island`（默认）、`panel`、`settings`、`note&todoId=<id>`、`history`。mock 场景可用 `?mock=` 切换（`ok`、`empty`、`nowx`、`wxversion`、`security`、`nokey`、`balance`、`envkey`）。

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

历史验收与调研存档（仅供参考，不代表现行规则）：[历史真机验收](docs/ACCEPTANCE-20261216.md) · [差距基线](docs/ISLAND-GAPS.md) · [来源调研 012](docs/SOURCE-012.md) · [来源调研 019](docs/SOURCE-019.md) · [WeFlow 排查](docs/WEFLOW.md) · [回放验证](docs/REPLAY-ACCEPTANCE.md) · [其他验收归档](docs/)
