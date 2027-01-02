# WePulse 组件登记、校验与分发

## 本机接口

- 可选局域网访问对照 [Alpha 免费功能表](https://github.com/Alpha-zua/alpha-releases/tree/v0.5.0)。用已有 Windows 0.62.2 的 [NetworkInformation](https://learn.microsoft.com/uwp/api/windows.networking.connectivity.networkinformation.gethostnames) 获取地址和前缀。HTTPS 沿用 [rustls 0.23.48](https://docs.rs/rustls/0.23.48/rustls/struct.ServerConfig.html)（Apache-2.0、ISC 或 MIT）和 ring，按 [rcgen 0.14.12 的自签示例](https://github.com/rustls/rcgen/blob/v0.14.12/examples/simple.rs)创建临时证书，用 time 0.3.55 限制有效期。rcgen 和 time 均为 MIT 或 Apache-2.0。无需安装证书服务或外部运行时。

- OpenCode Go 预设对照 [Go 官方说明](https://opencode.ai/console/go) 和 [models.dev 的 Kimi K3 接口](https://github.com/anomalyco/models.dev/blob/HEAD/providers/opencode-go/models/kimi-k3.toml)。使用 WePulse 自身的客户端标识和随机会话编号。CLIProxyAPI 的本机地址参考[配置样例](https://github.com/router-for-me/CLIProxyAPI/blob/HEAD/config.example.yaml)与[路由](https://github.com/router-for-me/CLIProxyAPI/blob/HEAD/internal/api/server_routes.go)。均复用 Chat Completions、reqwest 和已有 uuid 依赖，未内置或启动外部代理。

- 见[接口文档](LOCAL-API.md)。HTTP 请求头用 httparse 1.10.1（MIT 或 Apache-2.0），查询参数用 url 2.5.9（MIT 或 Apache-2.0），令牌比较用 subtle 2.6.1（BSD-3-Clause）。三者均已在锁文件中。服务不依赖外部运行时。

## 微信资料与导出

- 媒体墙按 [Alpha v0.5.0 公开说明](https://github.com/Alpha-zua/alpha-releases/tree/v0.5.0)核对会话与时间筛选，复用项目的聊天分页、实况配对、附件授权和预览对话框。缩略图沿用 WebView2 的 [IntersectionObserver](https://developer.mozilla.org/zh-CN/docs/Web/API/Intersection_Observer_API)。未引入 Alpha 二进制或新播放器依赖。

- 中转转写参考 [OpenAI 音频转写接口](https://github.com/openai/openai-python/blob/main/src/openai/resources/audio/transcriptions.py) 的文件字段和响应格式。复用 reqwest 0.12.24 的 multipart 功能及已有服务绑定，新增间接库 mime_guess 2.0.5（MIT）和 unicase 2.10.0（MIT 或 Apache-2.0）。不分发离线模型。

- 助手搜索菜单复用项目的 SkinSelect 键盘交互和 picker.css 材质。焦点保留在输入框、当前选项滚动到可见位置的行为参考 [W3C 可编辑组合框示例](https://github.com/w3c/aria-practices/blob/main/content/patterns/combobox/examples/combobox-autocomplete-list.html)，未复制外部实现。

- 群名单沿用只读联系人快照。按 [chatlog a7162bc 的 RoomData 字段](https://github.com/imldy/chatlog/blob/a7162bca9454fa43b5950a2414670983fe180e56/internal/model/wxproto/roomdata.proto) 和 [chat_room 结构](https://github.com/imldy/chatlog/blob/a7162bca9454fa43b5950a2414670983fe180e56/internal/model/chatroom_v4.go) 实现兼容读取。群身份优先取 `owner`。管理员读取 [WeChatFerry 的 RoomData 字段 9](https://github.com/lich0821/WeChatFerry/blob/master/WeChatFerry/rpc/proto/wcf.proto)（MIT，文件版本 ad44e9e6）与[公开的成员字段 3 说明](https://github.com/gongyuanshen/xwechat/blob/e5d2ff2dbfbc6f35f86952a8268749e84351e46f/src/wechat_decrypt_tool/routers/chat_contacts.py)（0x800 位）。仅参考数据格式，未移植第三方客户端代码。使用 [prost 0.14.6](https://docs.rs/prost/0.14.6/prost/)（Apache-2.0，Rust 1.85+），无需额外进程或 protoc。合成测试覆盖未发言成员、非好友、异常数据回滚、分账号和增量导出。

- 日期筛选复用聊天日历的浮层材质、档案月份计算和分析模块的本地日期。键盘行为参考 [W3C 日期选择器示例](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/datepicker-dialog/)。使用 WebView2 Popover API，未引入组件依赖。
- 收藏的内容与来源参考 [Alpha v0.5.0 的收藏工具](https://github.com/Alpha-zua/alpha-releases/blob/v0.5.0/docs/api/mcp.md) 和 [wechat-cli 公开 JSON 输出字段](https://github.com/huohuoer/wechat-cli/blob/a3789232d4f79bf0b30634d9dadbce71e4acd601/wechat_cli/commands/favorites.py)。仅对照文件字段，未使用外部程序或复制实现。明细采用 WePulse 档案格式，不假设其他产品的输出结构一致。
- 免打扰字段对照 [wxkit 的会话通知说明](https://github.com/liusheng22/wxkit/blob/0aa9279cc2661c015d166d362cc7948206567bc1/src/domain/session.rs) 与 [Windows 消息助手的兼容说明](https://github.com/TerminatorForMHT/wechat-message-assistant-windows/blob/fc287cf7d3e29b6dc6179b9feb2ecb5288773390/README.md)。只参考字段含义，未移植代码。好友取 `contact.flag` 的 `0x200` 位，群聊保留 `contact.chat_room_notify` 的 0 或 1。不同版本群聊取值含义可能相反，用用户核对结果判断，未知值不参与过滤。
- 群置顶记录的表名和字段含义参考[公开的置顶数据格式](https://github.com/gongyuanshen/xwechat/blob/e5d2ff2dbfbc6f35f86952a8268749e84351e46f/src/wechat_decrypt_tool/routers/chat_pins.py)。未引入外部代码或进程。用现有 prost 读取联系人快照中 `chat_room_info_detail.ext_buffer_` 的 1.1.3 字段，按十进制字符串保存原消息编号，避免大整数精度损失。只用同账号同群的内置来源原话展示内容。没有置顶信息时不从聊天文字推算。

- 语音转文字用 WebView2 的 OfflineAudioContext 解码、降采样，经现有 windows 0.62.2 绑定调用 [Windows SAPI](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/ms723627(v=vs.85)) 进程内识别器。项目只增加系统 API 功能开关。识别引擎和语言包由 Windows 提供，不随应用分发。
- WeClone CSV 仅参考[项目导出说明](https://docs.weclone.love/zh/docs/deploy/export-chat-history)和[读取器字段](https://github.com/xming521/WeClone/blob/master/weclone/data/chat_csv.py)。聊天与资料表复用已有 serde_json、zip、sha2 和 SQLite。Excel 使用 OOXML inlineStr，CSV 防止把消息当作公式。
- Office 附件对照项目内 Excel 导出器和 [Open XML SDK 的文件类型映射](https://github.com/dotnet/Open-XML-SDK/blob/main/src/DocumentFormat.OpenXml/Packaging/SpreadsheetDocument.cs)，不引入 Office 运行环境。复用 zip 8.6.0 和锁文件已有的 [quick-xml 0.42.0](https://docs.rs/quick-xml/0.42.0/quick_xml/)（MIT）读取限长类型清单。测试覆盖三种文档类型、扩展名不匹配、截断、活动内容标记和旧计划。
- 应用锁沿用 PBKDF2、SHA-256 和 HMAC。Windows Hello 使用已锁定的 windows 0.62.2 与 windows-future 0.3.2（MIT 或 Apache-2.0），后者从间接依赖提升为直接使用，未引入另一份运行环境。
- [微软桌面应用验证说明](https://learn.microsoft.com/en-us/uwp/api/windows.security.credentials.ui.userconsentverifier)区分可用性检测和绑定窗口的身份验证。检查设置使用 CheckAvailabilityAsync，保存或解锁时只接受 RequestVerificationForWindowAsync 返回的 Verified。

## 原话检索、回复核对与 ChatLab

- 对照 [Alpha v0.5.0 媒体工具](https://github.com/Alpha-zua/alpha-releases/blob/v0.5.0/docs/api/mcp.md)，沿用文章读取的域名检查思路、档案媒体格式识别和 [reqwest 0.12.24](https://docs.rs/reqwest/0.12.24/reqwest/blocking/struct.ClientBuilder.html#method.resolve_to_addrs)（MIT 或 Apache-2.0）。固定已核验公网地址，禁止跳转和代理，不新增依赖。
- MCP 图片响应按 [2025-11-25 ImageContent](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/schema/2025-11-25/schema.ts) 和 [Alpha 的工具说明](https://github.com/Alpha-zua/alpha-releases/blob/v0.5.0/docs/api/mcp.md) 实现。大图使用 [Windows 图像解码与编码](https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/imaging) 和现有 windows 0.62.2 投影（MIT 或 Apache-2.0），启用 Graphics_Imaging、Storage_Streams。复用 base64 0.22.1，不增加第三方图像库。
- 本机 MCP 互通测试使用已安装的 [MCP Python SDK 1.28.0](https://github.com/modelcontextprotocol/python-sdk)（MIT），通过 Streamable HTTP 验证真实客户端请求。仅用于手动运行的测试，桌面程序和安装包均不依赖 Python。
- 按 Alpha v0.5.0 的 [HTTP](https://github.com/Alpha-zua/alpha-releases/blob/v0.5.0/docs/api/http-api.md) 和 [MCP](https://github.com/Alpha-zua/alpha-releases/blob/v0.5.0/docs/api/mcp.md) 说明提供本机图片编号查询。复用项目已有的 RustCrypto md-5 0.10.6（MIT 或 Apache-2.0）和 SQLite 索引，仅用于文件定位。

- 参考 [Alpha v0.5.0 发行说明](https://github.com/Alpha-zua/alpha-releases/releases/tag/v0.5.0) 和[公开仓库](https://github.com/Alpha-zua/alpha-releases)。本轮核对的发行仓库没有客户端源码和明确的客户端开源许可。依据公开产品说明与接口格式独立实现微信资料能力，未引入其程序、接口服务、代码或资源。
- Arkme JSON 会话导出对照 [Alpha v0.5.0 格式列表](https://github.com/Alpha-zua/alpha-releases/blob/v0.5.0/docs/api/http-api.md) 与 Afterglow 9e2a32b 的[合成样例](https://github.com/kldhsh123/Afterglow/blob/9e2a32bb74c306870b5e1d587e534793e274e8dc/backend/tests/fixtures/sample_wechat_weflow.json)和[读取器](https://github.com/kldhsh123/Afterglow/blob/9e2a32bb74c306870b5e1d587e534793e274e8dc/backend/xuwen/ingestion/plugins/wechat_weflow.py)（AGPL-3.0）。复用本项目的分页读取、成员表、附件和 serde_json，按字段独立实现。第三方读取器仅在仓库外做兼容验证，不随包分发。朋友圈使用另一套字段。
- 朋友圈 Arkme JSON 的字段名和类型参考 [Weport 84ffda3 的公开导出结构](https://github.com/Panther114/Weport/blob/84ffda36503071c7b856d01355c76e8c2a6ea955/electron/services/snsService.ts#L2004-L2072)（CC BY-NC-SA 4.0）。只核对互操作字段，未移植代码或引入依赖。读写继续使用本机档案的 JSON、压缩包和媒体范围检查。
- ChatLab 头像使用同一格式规范的 `groupAvatar` 与成员 `avatar`，仅处理内嵌图片。复用锁文件中已有的 [base64 0.22.1](https://docs.rs/base64/0.22.1/base64/)（MIT 或 Apache-2.0）、档案文件类型判断和会话范围校验。未添加图片服务或 Alpha 运行时。
- 「会话头像」复用现有通讯录快照、本机头像表、[reqwest 0.12.24](https://docs.rs/reqwest/0.12.24/reqwest/blocking/struct.ClientBuilder.html)（MIT 或 Apache-2.0）的公网地址校验与连接复用，以及 MCP 预览使用的 Windows 图像解码器。仅对微信通讯录中符合条件的小头像提供按次确认下载，不从用户导入的文件取网址。
- ChatLab 平台标识与本人信息对照 [shared-types](https://github.com/ChatLab/ChatLab/blob/b61ea50aeafb384f4b45f3f93d262c55642504c8/packages/shared-types/index.ts) 和 [chatlab-validator.ts](https://github.com/ChatLab/ChatLab/blob/b61ea50aeafb384f4b45f3f93d262c55642504c8/packages/parser/src/chatlab-validator.ts)。仓库外使用同一提交的 TypeScript 校验器及 JSON、JSONL 解析器（AGPL-3.0）读回合成文件，未引入应用或安装包。
- 按 [ChatLab 0.0.2 格式说明（b61ea50）](https://github.com/ChatLab/ChatLab/blob/b61ea50aeafb384f4b45f3f93d262c55642504c8/docs/cn/standard/chatlab-format.md) 核对微信单会话的 JSON 与 JSONL 字段。沿用 `chat_file.rs`、`serde_json`、`chrono` 和手记预览。支持文字、发言时间、成员名与消息 ID 去重，私聊要求双方成员信息。以合成文件验证，未导入真实 Alpha 导出件。
- 复用 `message_repo` 的历史范围、现有点名识别、`todo_source`、待办去重和清单详情。补充候选方向判断、忽略标记和账号内的引用查找。无新增产品依赖。

## 历史记录 · WeFlow Lite 1.6.0（已移除）

[官方 Windows x64 安装包](https://github.com/hicccc77/WeFlow/releases/tag/v1.6.0) SHA-256 为 22353759f9c09dd675e785f026b96930da382004d046c8ad73c78925389f00de。当时的资源清单固定 48 个解包文件。旧版 WePulse 单独启动原版发行程序，沿用 CC BY-NC-SA 4.0 署名与非商业条件。[上游补丁草案](upstream/weflow-v1.6.0-watch-retry.patch)基于 [hicccc77/WeFlow 的公开源码](https://github.com/hicccc77/WeFlow/tree/a7eebb3848fd22601bd3b0188103554679a48df2)，修改启动重试时限和单元测试，按相同[许可](https://creativecommons.org/licenses/by-nc-sa/4.0/)提供。该补丁仅用于评审，未进入随包程序。[本机兼容性验证](WEFLOW.md)

## 登记项

0.1.9 对照 [obsidian-wechatqq-view 的文本格式](https://github.com/XoYaPeng/obsidian-wechatqq-view/blob/3924bc65c095f86aa907940ef27ae429b40e5679/src/Core/codeBlock.ts)（MIT，Copyright (c) 2022 Linc）核对发言人、中文日期及同一行时间的排列方式。自行实现分段和校验，日期提议沿用项目的 chrono-node/zh。未移植或分发插件代码，未引入新依赖。Windows 样例见[记录](ACCEPTANCE-019.md)。

0.1.8 独立实现 [WeFlow Lite v1.4.1](https://github.com/hicccc77/WeFlow/tree/494dc4f1f2eaa8618e0367d6d56a83ae6c7502d9) 的只读 HTTP 客户端。上游 CC BY-NC-SA 4.0，作者及协议见[原仓库](https://github.com/hicccc77/WeFlow/blob/494dc4f1f2eaa8618e0367d6d56a83ae6c7502d9/LICENSE)。本地隔离测试执行该提交的 integration-http、integration-service、integration-policy、shared/integration，存储和数据引擎使用合成替身。上游代码不入库、不打包。生产代码复用已有 reqwest 0.12.24、Windows DPAPI 和 SQLite。兼容性范围见[记录](WEFLOW.md)。

0.1.10 随 Windows 安装包内置 [WeFlow Lite v1.5.0](https://github.com/hicccc77/WeFlow/releases/tag/v1.5.0)，固定发行包 SHA-256 为 `1cdce3967bd22aef4328bc38cc05f7bf53295205c3c9ce2dac07580255ca3154`。资源放在 `src-tauri/resources/weflow/`，构建前由 `scripts/prepare-weflow.ps1` 从本机已核验安装目录注入；不把个人授权数据放入包或仓库。WePulse 只负责托管进程、隔离 WeFlow 用户数据目录和复用其本机 HTTP 授权，不复制 WeFlow 的数据库 key 获取、Hook 或进程内存实现。许可证为 CC BY-NC-SA 4.0，必须随包保留上游署名与许可证；本机后端未就绪，真实配对与消息读取均未验证。[0.1.10 兼容性验收失败记录](WEFLOW.md)

0.1.11 隔离复测使用 [WeFlow 1.5.0 源码](https://github.com/hicccc77/WeFlow/tree/477956c6b5bb97131dbac02a65afd3cea01801cf) 中的 integration-http、integration-service、integration-policy 和 shared/integration。四个文件逐一比对本机 1.5.0 源码，测试使用替代存储和合成引擎，未另行打包测试服务。内置运行程序沿用上条发行包及许可。

0.1.12 的本机副本入口复用已有群迹移植模块、Tauri 原生文件夹选择器、SQLite 和本机单群调度，不新增依赖。仅校验所选副本，未引入读取微信进程的组件。验收使用合成 SQLite 数据。

当前为 **0.1.12 个人自用**阶段。已落地的组件条目见下方「实际复用怎么登记」，待办行、原话详情、浮层入口、托盘状态、连接步骤和 Pin 便签随代码建立条目。

0.1.7 对照 [Speedboat 0aa5ae1a](https://github.com/zhaocore/Speedboat/blob/0aa5ae1a552102bec1d2c2786638878041dbb378/crates/speedboat-core/src/archive.rs#L24-L116)（MIT）的消息头和多行分段规则，使用 zip 8.6.0（MIT，含 typed-path 0.12.4）与 regex 1.13.2（后两者可选 MIT）读取 TXT，不解出媒体。Cargo.lock 锁定摘要，Rust 最低版本随 zip 调为 1.88。声明见 [THIRD-PARTY-NOTICES](../THIRD-PARTY-NOTICES.md)。对照 [ChatLab 格式](https://github.com/ChatLab/ChatLab/blob/f6fc654ca80336db6008a69ec0dd07ef189c233f/docs/cn/standard/chatlab-format.md)独立解析文本消息，未移植其 AGPL 程序。[WeChatBridge 合成分享包](https://github.com/freestylefly/WeChatBridge/blob/f0f2b98284e613948f13d17ebc0a3730ac7a0ecb/windows/tests/WeChatBridge.Windows.Tests/ArchiveTests.cs#L7-L32)仅用于本机试验，未随包分发。

0.1.6 沿用 windows 0.62.2 的 SetWindowPos。卡片与便签位置相交时设置 HWND_TOPMOST 和 SWP_NOACTIVATE，不移动便签。该系统调用与原有窗口布局共用绑定和许可。

0.1.4–0.1.5 复用已登记的 rusqlite 0.32.1（MIT）参数化查询和语句缓存、Tauri 2.13.0（MIT 或 Apache-2.0）事件、notify-rust 4.19.0（选 MIT）以及 React 19.3.1（MIT）组件状态。按账号、群和去重键复查是本项目的业务规则。没有新增随包依赖或复制其他项目代码。验收脚本仅在开发机使用 Playwright 和 Windows UI 自动化。

0.1.3 继续复用 [reqwest 0.12.24 的阻塞响应读取](https://github.com/seanmonstar/reqwest/blob/b126ca49da7897e5d676639cdbf67a0f6838b586/src/blocking/response.rs)（MIT 或 Apache-2.0）及 Rust 标准库 Read::take。通过回环 HTTP 验证响应中断、截断和重试。离线包沿用 Tauri CLI 2.13.0（MIT 或 Apache-2.0）生成的 NSIS 3.13 脚本和简体中文语言文件，只在打包副本修正占位符及维护选项。未引入新的第三方依赖。

| 字段 | 内容 |
| --- | --- |
| 名称及入口 | 组件用途、源码位置、正常使用页面或窗口 |
| 接口及状态 | 参数、事件、输入验证、异步错误、空态与权限状态 |
| 依赖与许可 | 对应版本、直接依赖、上游地址、许可证及署名要求 |
| 验证记录 | 构建来源、键盘、主题、缩放、Windows 实测记录与已知限制 |
| 分发信息 | 随应用内置或经批准独立分发，记录产物版本和完整性校验 |

## Glasswork 液态玻璃材质与 Kubai Design Tips 复用登记（2026-12-24）

| 字段 | 内容 |
| --- | --- |
| 名称及入口 | **Glasswork** 液态玻璃材质与边缘折射/自适应算法，用于「透光玻璃（glass）」皮肤：待办清单面板、灵动岛胶囊、Pin 便签、实时外观样片、设置整窗与卡片/控件、弹窗菜单。移植入口 `src/skins/liquidLens.ts`（边缘折射与色散）、`src/skins/liquidAdapt.ts`（背景采样自适应与对比度保底）、`src/skins/useLiquidGlass.ts`（运行时挂载、采样与镜面追光控制）、`src/skins/liquidGlass.css`（唯一玻璃材质样式，在 `router.tsx` 最后加载）。 |
| 接口及状态 | `liquidGlass(el, { rim, edge, power, dispersion, radius, corner, enabled })` 返回 `{ supported, bezel, update(), refresh(), destroy() }`；元素 `backdrop-filter` 末尾必须带 `var(--glass-lens,)`。`computeSurfaceTone({ sample, ink, tintRGB, briFactor, autoDensity })` 返回 `{ density, keep, floor }` 写入表面内联 `--density` / `--keep` / `--floor`。仅 `CSS.supports('backdrop-filter', 'url(#a)')` 且 Chromium 内核、浏览器内页面壁纸环境（`USE_MOCK`）挂载 `url()` 位移滤镜；小表面（短边 < 32px）由模块内部跳过；菜单、Toast、动画层走纯 CSS 玻璃不挂 `url()`。柔雾磨砂档（`style=1`）与用户关闭「边缘折射与色散」（`lens=false`）时关闭 lens。 |
| 依赖与许可 | Glasswork 许可证 **MIT，Copyright (c) 2026 Kubai087**；固定依据：`glass.css`/`adapt.js` 取 `v1.1.0`（`2fb84e9cda31b83c83ec325dcc1451324b352c2e`），`lens.js` 取 `4f0b6744b898b3a9b98fbd913ab24fdb83c53162`（含 resize 期间不掉滤镜补丁）。零新增 npm/Cargo 依赖，不加载 CDN。完整许可原文已附在 `THIRD-PARTY-NOTICES.md` §3.3，随安装包资源分发。**Kubai Design Tips Skill**（`kubai087/vibedesign-skills` 版本 `2026.12.23`，提交 `8931b25591a6aa2dbc97bfe52de17f71c095c9b7`）仅作为开发期 AI 设计规范安装在本机用户技能目录 `~/.workbuddy/skills/kubai-design-tips`，**其文本文件不进入产品仓库与安装包**；应用了 010（液态玻璃）、004（连续曲率与 r=R-p 同心圆角）、011（缓动曲线）、020（选择控件）、032（细滚动条）、018（光源与光层性能约束）与 popover-origin（浮层生长原点）规则，代码与样式在本项目内独立实现。 |
| 验证记录 | ① 真实 Chrome 打开 Glasswork playground 实测 5 套预设计算样式（Lumno blur≈2px / saturate 1.8 / brightness 1.06、Frosted 22px 且 lens=false、Thick slab rim 64 / edge 1.6 / dispersion 0.24）作为标定基准。② 纯函数单测 `tests/fe/liquidGlass.test.ts` 覆盖位移方向/九宫格拓扑/cornerExponent、pickInk 滞回、adapt 饱和抑制、`tintFloorExact` 真实 RGB 三通道合成 ≥4.5:1（含实测失败案例 `rgb(220,235,245)` + tint `rgb(11,38,54)` 回归），全套 89 项前端单测通过。③ `scripts/glass-acceptance.cjs` 真实 Chrome 专项验收 **8/8 通过、0 控制台/页面异常**：真实点击折射开关后左缘像素 MAE 21.43、中心 MAE 0.01（证明边缘弯折、中心不动）；面板压在纯白模拟窗口+亮丝带上时行缝隙背景实测最低对比度 5.76:1；三档材质模糊与位移 scale 差异、开关持久化、浅青白全链路、胶囊正圆不压扁、便签折射、`prefers-reduced-transparency` 与 `reduced-motion` 回退、五套非玻璃皮肤零折射串染。④ 原有 `scripts/ui-acceptance.cjs` 18/18 通过，`npm run build` 与 `cargo check --all-targets` 通过。⑤ 已知边界与踩坑：Chromium 中若玻璃面板祖先带 `filter: drop-shadow(...)` 会创建透明离屏组，导致 `backdrop-filter`（含 blur 与 url lens）采不到壁纸而完全失效——玻璃下已强制祖先 `filter: none`，投影改由面板自身 box-shadow 承担；自定义属性含 `var()` 在 `:root` 声明处求值后继承，故 `--tint-a` 与 `--m-filter` 在每个玻璃承载面重新声明以读取局部采样值。真机桌面壁纸因跨进程无法被 WebView `getImageData` 采样，真机走原生 Win32 Acrylic/BlurBehind + `tintFloorExact` 极端黑白背景安全下限；设置窗真机原生 Acrylic 已改代码并通过 `cargo check` 编译验证，**尚未重打包安装包做真机桌面肉眼复核**。 |
| 分发信息 | 随 WePulse 前端产物内置打包（Tauri `frontendDist`），无单独外部二进制资源；`THIRD-PARTY-NOTICES.md` 已包含在 `tauri.conf.json` `bundle.resources` 中随包分发。预览模拟壁纸由代码绘制生成（Blob URL `<img>` 层挂载，避开 Chromium 约 2MB CSS 自定义属性 token 长度上限），不使用 Apple 版权壁纸或任何第三方图片素材。 |

## 复用怎么做

1. **优先使用现成 API 或正式包。** 先检查仓库已有实现，再查 Tauri、Windows 和维护中的库。先用官方的窗口、托盘、单实例、通知和窗口状态接口。应用数据优先评估 `rusqlite` 和 SQLite，序列化用 `serde`；需要图标、CSV 或 Word 时，可以先评估 Lucide、`csv` 和 `docx-rs`。选适配项目的发行版，锁版本并验证功能。 [Tauri 托盘](https://v2.tauri.app/learn/system-tray/) · [单实例](https://v2.tauri.app/plugin/single-instance/) · [通知](https://v2.tauri.app/plugin/notification/) · [窗口状态](https://v2.tauri.app/plugin/window-state/) · [rusqlite](https://github.com/rusqlite/rusqlite) · [Serde](https://github.com/serde-rs/serde) · [Lucide](https://github.com/lucide-icons/lucide) · [CSV](https://github.com/BurntSushi/rust-csv) · [DOCX](https://github.com/bokuweb/docx-rs)
2. **需要借用实现时，只移植匹配的模块。** 找到源码、许可证以及所需类型和调用依赖。用小样例验证它确实能省下目标工作，再移植具体函数或模块，保留版权与许可文本，在应用边界接入。优先移植纯几何、纯状态转换、格式处理等可单独验证的部分。异构应用的经验可以用于设计本项目的适配层。
3. **借鉴交互或算法时写出可观察行为。** 例如「拔掉副屏后窗口要回到主屏工作区」「先按群和日期过滤，再做全文搜索」。只根据行为和产品需求独立实现，用对应场景验收。源码许可证未查到、禁止再分发、带非商业条款或与项目发行政策未对齐的项目，暂按这一层使用。资产与品牌标记单独核对权利。
4. **通用能力确需自写时留下理由。** 写明看过哪些现成方案、为何在 Windows、许可、依赖或行为上不合适，以及自写部分如何验收。待办归属、纠偏持久化、覆盖语义和提醒优先级按 WePulse 用户故事实现。

下列核查以 2026-12-11 查到的公开上游为准。源码链接固定到查阅提交，便于开发者一次定位。记录代表上游文件与许可检查，Windows 集成效果在实际复用时验证。

## 桌面能力的复用地图

| 要做的能力 | 参考入口与采用方式 | 用 WePulse 场景验证 |
| --- | --- | --- |
| 双形态与窗口配合 | **Mintu，MIT。** 看 `IslandController` 的收起／展开状态和 Rust 入口的窗口与托盘组织。优先考虑移植独立的尺寸和交互逻辑，窗口生命周期用官方 Tauri API 接入。 [IslandController.ts](https://github.com/HuseynDeveloper/Mintu/blob/4dd0d2e31340395c57ad82088af2fcc726e0c1eb/src/island/IslandController.ts) · [lib.rs](https://github.com/HuseynDeveloper/Mintu/blob/4dd0d2e31340395c57ad82088af2fcc726e0c1eb/src-tauri/src/lib.rs) | 在 Windows 打开两种浮层形态、切换后数据一致、关设置后托盘仍可找回。 |
| 多屏、缩放、贴边与位置恢复 | **desktop-todo-widget，MIT。** 先做小样例验证 `geometry.rs` 的逻辑坐标和物理坐标转换、显示器身份选取及回退，再移植适用函数。 [geometry.rs](https://github.com/alanfloyd-dev/desktop-todo-widget/blob/01aae73f0e8410b10c7e2fd1300e400017668dd6/src-tauri/src/product_window/geometry.rs) | 双屏不同比例下拖动，拔掉副屏后回到可见工作区，重启恢复位置。 |
| 桌宠点击、拖动与任务排序 | **TODOList-DesktopPet，MIT。** 旧仓库名 `TODOList-WindowsPet` 已指向新名。优先复用拖动阈值和可独立使用的任务排序逻辑，Electron 部分仅参考交互，具体窗口调用接 Tauri。Moocha 当前返回 404，角色状态和资产以自己的设计为准。 [windowDrag.ts](https://github.com/xiaohei366/TODOList-DesktopPet/blob/088c95c5452b1f6e392fcb7f77a6710ae5a731fa/src/renderer/src/windowDrag.ts) · [todoOrdering.ts](https://github.com/xiaohei366/TODOList-DesktopPet/blob/088c95c5452b1f6e392fcb7f77a6710ae5a731fa/src/renderer/src/todoOrdering.ts) | 普通点击展开、超过阈值才拖动、键盘仍能打开和处理、切换形态后顺序一致。 |
| 灵动岛命中区与收起预览 | **Widgeto，MIT。** 看 `island.rs` 对光标、窗口位置和缩放的处理，只考虑与收起态命中相关的片段。**dynamic-island-4win，GPL-3.0**，用 `CompactIsland.tsx` 理解紧凑信息摆放。**MemoPad** 的 README 明确源码未公开，仅参考公开演示的交互。 [Widgeto island.rs](https://github.com/Mxqius/Widgeto/blob/7043799b03253de04a2d6489777705512fc79869/src-tauri/src/island.rs) · [CompactIsland.tsx](https://github.com/souverth/dynamic-island-4win/blob/f0a1ad52dc6bd0d397c8e8a9d29d3957b0aa831c/src/components/CompactIsland.tsx) · [MemoPad 说明](https://github.com/kejizhixing/MemoPad/blob/ce52e687f69306e49901d1afdee28c27d45471ab/README.md) | 收起状态能用滚轮或键盘访问待办，留出浏览器滚动条，展开和收起位置可预期。 |
| 屏幕边缘让位 | **HopperDock，GPL-3.0。** 参考 Windows AppBar 停靠后与最大化窗口的相处方式。在产品里先验证需要保留系统工作区的场景；浮层只在相应位置与状态占用空间。 [HopperDock README](https://github.com/scarylasers/HopperDock/blob/312c9697d8c392c0a38c4f3362cf36c5310b5b31/README.md) | 全屏、最大化、靠边和正常工作都能找到浮层，遮挡处可让位。 |
| 单条 Pin 与录屏保护 | **Snapboard、ScreenPrompt，MIT。** 先用 Tauri 创建置顶小窗和本窗内容保护；以 Snapboard 便签的拖动、关闭和焦点行为作为参考，处理特定 Windows 差异时再对照 ScreenPrompt 的窗口保护实现或移植最小片段。实际支持范围按采集方式和系统版本记录。 [Snapboard PinWindow](https://github.com/Flowdesktech/Snapboard/blob/379651086cd7ce6eb50733925ffe4c74f006fdab/Snapboard/PinWindow.xaml.cs) · [Snapboard CaptureAffinity](https://github.com/Flowdesktech/Snapboard/blob/379651086cd7ce6eb50733925ffe4c74f006fdab/Snapboard/Helpers/CaptureAffinity.cs) · [ScreenPrompt Windows 实现](https://github.com/dan0dev/ScreenPrompt/blob/f2c07e37d3189fd00ce364c976e446b8e8b01557/screenprompt-tauri/src-tauri/src/windows_api.rs) | Pin 与任务同步、可关闭、全屏和多屏可恢复。用目标截图或会议工具核对该应用窗口的保护效果。 |

## 数据与深度能力的复用地图

| 要做的能力 | 参考入口与采用方式 |
| --- | --- |
| 微信本机只读读取 | **群迹（`WenNinghan/local-chat-insights`），MIT。** 已核对本机副本（提交 `7e38e74520b16988a987b5938a07f32963df1e78`）。`core/wechat.py` 与 `skills/local-chat-insights/references/wechat-local.md` 实现了经验证的 WeChat 4.x（4096 字节页、80 字节保留区、AES-CBC、HMAC-SHA512）只读快照、WAL 提交帧校验、按页认证解密、联系人和群发现、分片提取与类型解析。已按 MIT 许可移植核心只读逻辑到 WePulse（保留版权与署名）。上游本身只接受已有派生密钥缓存，WePulse 已在 `src-tauri/src/datasource/wechat/memkeys.rs` 独立实现只读 WCDB `Config.Cipher` 扫描、首页 HMAC 校验与 DPAPI 本机缓存，补齐首次连接体验。外部导出文件导入（群迹标准 JSON，见 `data-schema.md`；以及 `imldy/chatlog` 的 Apache-2.0 格式参考，提交 `a7162bc`）保留在「历史与文章」和连接失败提示中，供本机备用整理。原 `sjzar/chatlog` 当前只保留移除说明。 [local-chat-insights](https://github.com/WenNinghan/local-chat-insights/tree/7e38e74) · [imldy 文档](https://github.com/imldy/chatlog/blob/a7162bca9454fa43b5950a2414670983fe180e56/README.md) · [Apache-2.0 许可](https://github.com/imldy/chatlog/blob/a7162bca9454fa43b5950a2414670983fe180e56/LICENSE) · [原上游说明](https://github.com/sjzar/chatlog) |
| WePulse 的凭证保管 | PRD 提到 **`Sherlock488/wechat-chatlog-plus`**。实现选用 Windows 系统保护接口或已审查的系统凭证库，保护范围限定为 WePulse 自己的模型 Key、邮件凭证和连接器令牌。分别验证 Windows 账户隔离、重启后的读取和诊断日志脱敏。 [Windows 数据保护 API](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata) |
| 跨群搜索 | **liaoji 的第一方源码仅授权自建使用，未授予再分发。** `search.py` 可用于理解字符片段、发送者筛选与分页排序。实现用 SQLite FTS5 和 `rusqlite`，先用中文短词、群名／发言人／日期组合和分页样本检验分词效果，再评估是否需引入 `jieba-rs`。 [liaoji 搜索源码](https://github.com/LonglongLab/liaoji/blob/ff34af88a407279441db0c533cd97faec4d2f17a/chat-archive/backend/src/chat_archive/search.py) · [许可](https://github.com/LonglongLab/liaoji/blob/ff34af88a407279441db0c533cd97faec4d2f17a/SOURCE-LICENSE.txt) · [SQLite FTS5](https://sqlite.org/fts5.html) · [jieba-rs](https://github.com/messense/jieba-rs) |
| 历史面板与热力图 | **WeFlow 的根许可证是 CC BY-NC-SA 4.0**，参考其星期 × 小时的呈现及筛选方式；`wechat-history-dashboard` 在查阅提交根目录未找到许可证，只参考公开展示与页面交互。基于本应用的覆盖模型聚合，分别渲染零消息和未覆盖。 [WeFlow 热力图](https://github.com/hicccc77/WeFlow/blob/477956c6b5bb97131dbac02a65afd3cea01801cf/apps/desktop/src/renderer/src/components/charts/WeekdayHourHeatmap.tsx) · [WeFlow 许可](https://github.com/hicccc77/WeFlow/blob/477956c6b5bb97131dbac02a65afd3cea01801cf/LICENSE) · [历史看板说明](https://github.com/allen7u/wechat-history-dashboard/blob/8aa3bccc7dc7bd92c0f66e342f043d532ea90a34/README.md) |
| 多格式导出 | `dengzi111/wechat-chat-export` 在查阅提交根目录未找到许可证，作为历史候选记录。实际用本应用已授权的对话片段作为输入，优先由 `csv` 和 `docx-rs` 生成 CSV、Word，Markdown 和 HTML 用成熟格式化方式及转义能力。用干净环境打开导出件，验证中文、引用、链接、脱敏和记录范围。 [CSV](https://github.com/BurntSushi/rust-csv) · [DOCX](https://github.com/bokuweb/docx-rs) |
| 主题、观点与周报 | `vx_chat_analysis` 在查阅提交根目录未找到许可证，从 `topic_builder.py` 了解时间窗口与回复关系如何聚类。**chatlog-summarizer，MIT**，可从摘要文件参考 JSON 输出和时间范围。报告输入统一为已授权、可追溯的本地记录，重点验证证据引用与结论一致、分歧保留和已确认消项。 [TopicBuilder](https://github.com/Weihong-Liu/vx_chat_analysis/blob/b8bb31af0f71551b17876992ef2e4a88404f6b07/src/wia/analysis/topic_builder.py) · [摘要格式](https://github.com/ronething/chatlog-summarizer/blob/ae1df3d2b6d9edf2200aa9263dc5eb5ab2a17e28/chatlog_summary.py) |
| 灵感与本地笔记 | `dailybot` 在查阅提交根目录未找到许可证，参考 `content_extractor.py` 的内容适配与 `obsidian_manager.py` 的归档组织。**TrendRadar，GPL-3.0**，参考 `filter_pipeline.py` 的分类、过滤与结果保存顺序。接入实际抓取或分析服务前对 URL、群聊上下文、接收方和归档路径分别处理授权。用重复链接、读取失败和预算降级案例验收。 [dailybot 内容处理](https://github.com/minghchen/dailybot/blob/fb77a58f2c0a333ddb6e8ba443f0d98561884383/services/content_extractor.py) · [dailybot 本地归档](https://github.com/minghchen/dailybot/blob/fb77a58f2c0a333ddb6e8ba443f0d98561884383/services/obsidian_manager.py) · [TrendRadar 筛选流程](https://github.com/sansan0/TrendRadar/blob/c4dd6063814018585399bcbc3d1a3d06c02bc7aa/trendradar/ai/filter_pipeline.py) |

## 实际复用怎么登记

每次引入时在此登记一行，开发完成后用测试结果更新。移植代码时在目标模块和许可证清单保留上游归属、版本和改动说明。包直接走项目锁文件；少量源文件移植时按单一功能组织，升级时可追溯原始文件。参考交互同样登记来源和对应验收，便于后来解释为何选择该做法。

| 功能 | 采用方式 | 包版本或上游提交与文件 | 许可证和署名 | 引入的范围及改动 | Windows 验证 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| 微信 4.x 只读读取 | **源码移植**（Python → Rust，单一功能目录） | 群迹 `WenNinghan/local-chat-insights` 提交 `7e38e74` 的 `core/wechat.py`；落到 `src-tauri/src/datasource/wechat/{snapshot,wal,page_cipher,extract,text,keysource}.rs` | MIT，归属与上游提交写在 `src-tauri/src/datasource/wechat/README.md` 与 `mod.rs` 首行 | 只移植读取路径：快照隔离、明文 WAL 由 SQLite 处理、加密库按库匹配 key，校验 4096/80 页、WAL 头/盐/累计校验和/提交边界后合并解密页、群发现与分片抽取、zstd 与脱敏。**未移植**写入、发送、语音/视频/图片解析、朋友圈，以及上游任何调外部进程或网络的逻辑。密钥取得由 WePulse 独立实现的 `memkeys.rs`（只读 `ReadProcessMemory` 扫描 WCDB `Config.Cipher` + 首页 HMAC 校验 + DPAPI 本机缓存）承担 | 合成测试与 Weixin 4.2.1.53 真机首轮 54 条消息读取通过；多版本、换号/重登与长稳待续验 | 采用 |
| 窗口、托盘、单实例、通知、窗口状态、文件对话框、剪贴板 | **直接用官方包** | `tauri` 2.13.0；`tauri-plugin-{single-instance 2.5.5, notification 2.8.1, window-state 2.5.1, dialog 2.9.0, clipboard-manager 2.5.0}`，版本锁在 `src-tauri/Cargo.toml` | 与 Tauri 一致（MIT/Apache-2.0 双许可） | 托盘菜单、单实例唤起、桌面通知、窗口位置记忆、选目录对话框、复制诊断全部走官方接口；无自写替代 | 真机窗口与托盘由交付者复核；Win32 层单测覆盖窗口标志与位置钳制 | 采用 |
| 本地持久化 | **直接用官方包** | `rusqlite` 0.32.1（`bundled` 编译内置 SQLite） | MIT | 17 张表幂等迁移、去重键唯一索引、覆盖游标；不用 ORM | `store_migration` 测试；真机数据库落在 `%APPDATA%\com.wepulse.desktop\wepulse.db` | 采用 |
| 模型凭证保管 | **系统接口 + 自写薄封装** | Windows DPAPI `CryptProtectData` / `CryptUnprotectData`（`windows` 0.62.2，与 Tauri 对齐） | 系统 API，无第三方署名义务 | 仅保护 WePulse 自己的模型 Key 与连接器令牌，范围限当前 Windows 账户；密文落 `%APPDATA%\com.wepulse.desktop\credential.bin`；密钥永不进日志/诊断/错误/前端存储 | 单测覆盖三级优先与掩码；0.1.15 已完成真机无环境变量重启后自动读取实测，跨账户隔离待验 | 采用 |
| 清单坐标与缩放 | MIT 源码移植 | [desktop-todo-widget · geometry.rs](https://github.com/alanfloyd-dev/desktop-todo-widget/blob/01aae73f0e8410b10c7e2fd1300e400017668dd6/src-tauri/src/product_window/geometry.rs) | Alan Floyd，许可随源码与声明保留 | 复用缩放值归一与 DIP 转换，适配原生工作区和清单矩形 | 单屏 125% 拖动、缩放、重启确认，双屏待验 | 0.1.1 采用 |
| 中文发言日期和时间 | npm 精确锁定，按需加载中文模块 | [chrono-node 2.10.3](https://www.npmjs.com/package/chrono-node/v/2.10.3) | MIT，Wanasit Tanakitrungruang | 复用日期解析器，补充本项目的时间确定性、归属提示和手记确认 | 合成日期单测、Edge 与 Windows 输入复核 | 采用 |
| Windows 构建号 | Rust 直接依赖 | [windows-version 0.1.7](https://docs.rs/windows-version/0.1.7/windows_version/) | MIT 或 Apache-2.0，Microsoft | 复用已锁定的 OsVersion，不采集设备名 | Windows 诊断测试 | 采用 |
| 0.1.0 浮层几何与贴边交互 | **仅参考行为，自行实现** | Mintu `IslandController.ts`、desktop-todo-widget `geometry.rs`、Snapboard `PinWindow.xaml.cs`（均为 MIT） | 未复制源码，无归属义务；参考来源记在此行 | 参考的是「收起/展开状态与位置恢复」「逻辑坐标换算与回退」的行为；实现用 Tauri 窗口 API + 自写 Win32 标志（`WS_EX_NOACTIVATE`/`WS_EX_TOOLWINDOW`）与屏幕坐标取边。**自写理由**：上游是 Electron / C# XAML，跨栈无法直接移植，Windows 窗口标志也不在 Tauri 公共 API 内 | `platform/windows.rs` 与 `platform/win32.rs` 单测覆盖 6 参落位、迟滞判定、位置钳制、窗口标志位 | 采用 |
| 图标 | **未使用图标库** | — | — | 界面图标用 CSS 与内联 SVG 实现。注意：`package.json` 仍声明 `lucide-react` 但代码零引用，属待清理的冗余依赖 | — | 待清理 |

历史问题见 [原型复盘](../CHANGELOG.md#原型复盘)，开发 Agent 的入口见 [Goal Prompt](DEVELOPMENT.md#开发-agent-goal-prompt)。

## 构建与分发

只有组件需要独立复用时才建立单独构建产物和版本。使用项目锁定的工具，验证干净环境可复现、示例状态齐全、构建物不含个人数据或密钥。建立发布记录后随应用交付，外部注册表或公开示例需批准。实际桌面能力用目标 Windows 环境验证，组件样例与分发工程记录可独立复核。 [开发流程](DEVELOPMENT.md)


## 0.1.2 复核记录

数据来源见 [本机来源对照](SOURCE-012.md)，含指定四项和额外候选的固定版本、关键源码、限制与验证入口。回放见 [识别验收](REPLAY-ACCEPTANCE.md)。未增加微信进程访问、外部守护进程或云端转发。随包放入 THIRD-PARTY-NOTICES.md。

| 固定源码与许可 | 复核结果、选择和 Windows 验收 |
| --- | --- |
| [reqwest 0.12.24](https://github.com/seanmonstar/reqwest/tree/b126ca49da7897e5d676639cdbf67a0f6838b586) MIT 或 Apache-2.0 | 复用锁定的阻塞客户端、redirect::Policy::none 和回环无代理能力，避免授权内容被重定向。测试本机 307、308 和非服务响应。 |
| [desktop-todo-widget](https://github.com/alanfloyd-dev/desktop-todo-widget/tree/01aae73f0e8410b10c7e2fd1300e400017668dd6) MIT，2026-11-15 | 复查 product_window.rs 的窗口边缘和 DPI 换算。继续使用已有 geometry.rs 移植与版权，位置保存只在手势结束时发生。验证拖动和缩放后重开。 |
| [Widgeto](https://github.com/Mxqius/Widgeto/tree/7043799b03253de04a2d6489777705512fc79869) MIT，2026-12-06 | island.rs 的光标坐标和缩放换算可复用作对照。现有 Win32 区域裁剪避免新增指针轮询和事件穿透切换。实测四角和中心。 |
| [Snapboard](https://github.com/Flowdesktech/Snapboard/tree/379651086cd7ce6eb50733925ffe4c74f006fdab) MIT，2026-04-18 | PinWindow.xaml.cs 的自由拖动与置顶作为交互参考，按钮区域保留点击。无须增加 WPF 运行时。复验首张便签与清单互不遮挡。 |
| [ScreenPrompt](https://github.com/dan0dev/ScreenPrompt/tree/f2c07e37d3189fd00ce364c976e446b8e8b01557) MIT，2026-12-10 | windows_api.rs 的捕获排除及窗口样式可供诊断。继续调用 Tauri 的 set_content_protected，避免重复修改 WebView 合成样式。逐窗取回系统标志，另验采集。 |
| [dynamic-island-4win](https://github.com/souverth/dynamic-island-4win/tree/f0a1ad52dc6bd0d397c8e8a9d29d3957b0aa831c) GPL-3.0，2026-07-18 | 仅看 CompactIsland.tsx 的悬停信息切换与临时内容接替。未复制代码、样式或资产。动画使用现有 windows 0.62.2 的 DWM 与 CSS，按实际窗口逐帧核对。 |

日期为本机对应提交日期，不能保证日后维护。上述桌面参考仅 desktop-todo-widget 沿用已有移植，其余均未打包。保留原 Tauri、WebView2、React 运行时，无额外独立动效进程。

登录启动直接复用已有 [winreg 0.56.0](https://github.com/gentoo90/winreg-rs/tree/d14c8bd6758810ec679533ac4dc7b0420f598d23) 的当前用户注册表事务，MIT，许可随包。插件比选、读回和撤销范围见 [登录启动](STARTUP-012.md)。

系统通知直接使用 [tauri-winrt-notification 0.8.1](https://docs.rs/tauri-winrt-notification/0.8.1/tauri_winrt_notification/struct.Toast.html)（MIT 或 Apache-2.0，选 MIT）。这是已锁定的 notify-rust 4.19.0 使用的同一组件。对照[上游实现](https://github.com/tauri-apps/winrt-notification/blob/main/src/lib.rs)及随包 simple 示例，使用 `on_activated` 和 `show` 的同步提交结果，避免给每条通知创建等待线程。windows 0.62.2 查询 ToastNotifier.Setting。系统接受请求与横幅可见、点击结果分别记录。

长清单采用 [TanStack Virtual](https://github.com/TanStack/virtual/tree/0741dc6fc67a7103e7012d66fc7276d915bd7a8b)，MIT。锁定 @tanstack/react-virtual 3.14.34 与 virtual-core 3.20.0，npm 源码入口与双方标签所指提交的 SHA-256 一致。适配 React 19，使用 useVirtualizer、动态测量、任务 ID 键和分区滚动偏移。复查现有清单和已装依赖均没有虚拟滚动，原 CSS 只减少屏外绘制，打开时仍会创建全部 React 行。超过 60 行的分区按视口加载，前后各预渲染 6 行。小分区继续普通排版。依赖 WebView2 ResizeObserver，无后台进程。验收按千行、中文长标题、末项筛选、滚动后重开和键盘焦点检查。
