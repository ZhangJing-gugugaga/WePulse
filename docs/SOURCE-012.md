# WePulse 0.1.2 · 微信本机来源复核（历史记录）

> **2026-12-19 状态更新**：本文保留 2026-12-13（0.1.2）调研与当时的限制背景。文中“当前不能启用真实群读取”“不符合静默读取安全边界”等旧限制已于 0.1.15 起废止——产品现已由 `src-tauri/src/datasource/wechat/memkeys.rs` 内置只读扫描 `Weixin.exe` 的 WCDB `Config.Cipher` 并以首页 HMAC 验证、DPAPI 本机缓存，实测见 [真机与真实模型验收](ACCEPTANCE-20261216-REAL-MODEL.md)。当前产品规则以 [PROJECT-SPEC.md](PROJECT-SPEC.md) 为准。

2026-12-13，Windows 10 19045 x64。对应 T04、T06、T11、T16，业务目标是让用户在其他应用输入时，静默检查选定工作群，并从提醒追溯原话。

**当前不能启用真实群读取。** 已检测到运行中的个人微信 4.2.1.53、数据根和两个候选账号目录。微信是否已登录、哪一个账号处于登录状态均未核实。现有适配器没有可验证的本机授权提供方。未选择或打开任何真实群，未读取聊天数据库、截取聊天画面、操作微信窗口、提取进程凭据、发送消息或调用在线识别。

## 九项证据

| 步骤 | 本轮观察 | 允许得出的结论 |
| --- | --- | --- |
| 1 安装 | Windows 进程映像存在，版本资源为 4.2.1.53 | 检测到客户端。不能证明该版本已受读取器支持 |
| 2 运行并登录 | 检测到微信进程 | 运行已确认。微信登录状态未知 |
| 3 数据位置 | 发现本机记录目录，有两个候选账号目录 | 可定位存储位置。不能从目录推断登录态 |
| 4 当前账号 | 未获得受支持的当前身份凭证 | 不按修改时间、历史选项或同名昵称选择 |
| 5 可用授权 | 访问检查返回 WX_KEY_UNAVAILABLE | 不打开数据库。重新选择同一目录、测试模型密钥都不能解决 |
| 6 发现群 | 群发现与检测共用访问检查 | 未核实群 ID、显示名和成员，不按名称猜选 |
| 7 读取指定群 | 无当前身份和来源授权 | 本轮获得的真实样本为零 |
| 8 新增消息与恢复 | 未进入真实读取 | 最小化、退出重登、睡眠、断网与重启补扫均未验证 |
| 9 识别与提醒 | 没有可对照的真实消息或人工标注 | 未同步、未读取、识别失败、通知失败各自数量未知。精确率、漏报率、重复、复活、误扰和时延均不可计算 |

可以继续使用个人手记。多账号时可在微信中自行核对存储位置和目标账号，重新检测或复制诊断信息。如目录仍有多个候选，不要移动、删除旧记录或反复换密钥。当前版本不能单凭用户在本地选择一个文件夹来确认登录身份。

## 调研与采用判断

以下仓库按指定 SHA 读取公开业务源码、依赖及许可文件，复核时默认分支 HEAD 与各项所列提交一致。日期是提交日期，不能据此推断继续维护或真实兼容。没有下载运行第三方收集器，没有引入新的常驻进程或外发通道。

| 候选与固定版本 | 核对到的实现 | 与 WePulse 的关系 |
| --- | --- | --- |
| [群迹](https://github.com/WenNinghan/local-chat-insights/tree/7e38e74520b16988a987b5938a07f32963df1e78) · 2026-11-16 · MIT | 本机同提交副本的 [SnapshotReader](https://github.com/WenNinghan/local-chat-insights/blob/7e38e74520b16988a987b5938a07f32963df1e78/core/wechat.py#L94-L177) 检查回滚日志、复制前后文件状态、已提交事务与 SQLite 完整性。上游按库要求已有授权缓存。依赖 Python ≥3.10，微信相关可选包为 cryptography 50.0.2、zstandard 0.25.0 | 延续既有 Rust 移植，按同一口径补强整批快照、错误传播与验证。未打包 Python、服务端或前端。旧版单个技术凭据与按库授权并不等价。不能由该项目完成首次账号授权。[许可与本地差异](../src-tauri/src/datasource/wechat/README.md) |
| [msg-distill](https://github.com/lysvien/msg-distill/tree/2f475f70f1464976c7ca160ef0d15dba126469d0) · 2026-12-10 · MIT | [状态迁移与原子替换](https://github.com/lysvien/msg-distill/blob/2f475f70f1464976c7ca160ef0d15dba126469d0/collector.py#L387-L467) 检查损坏及未来游标。[增量处理](https://github.com/lysvien/msg-distill/blob/2f475f70f1464976c7ca160ef0d15dba126469d0/collector.py#L670-L813) 按分片记录时间和本地行号，重叠默认 1800 秒、至少 300 秒，空轮不推进。批次上传成功后保留最近 1000 个推送键。[测试](https://github.com/lysvien/msg-distill/blob/2f475f70f1464976c7ca160ef0d15dba126469d0/tests/test_collector.py#L23-L198) 覆盖延迟回填、空轮、状态损坏和群匹配 | 参考稳定身份、分片去重、空轮与迟到消息场景。已有 SQLite 事务和逐群游标可复用。收集器依赖 Python、cryptography、zstandard、requests，另有 Windows 看护脚本。排除上传、看护程序与历史技术凭据依赖。上游按行号补读仍须受用户授权时间约束 |
| [imldy/chatlog](https://github.com/imldy/chatlog/tree/a7162bca9454fa43b5950a2414670983fe180e56) · 2025-10-14 · Apache-2.0 | [消息结构](https://github.com/imldy/chatlog/blob/a7162bca9454fa43b5950a2414670983fe180e56/internal/model/message.go) 区分群、发送人、本人、时间、序号、类型和正文。[Webhook](https://github.com/imldy/chatlog/blob/a7162bca9454fa43b5950a2414670983fe180e56/internal/chatlog/webhook/webhook.go#L88-L198) 合并文件事件，进程内进度从当前时间开始，在投递成功前推进到末条消息后一秒，日志包含请求正文 | 同秒迟到消息、投递失败和重启均有漏查风险。最多参考事件唤醒和消息字段，仍须落盘去重、重叠补查与失败重试。未采用 Go 1.24、fsnotify 1.9.0、go-sqlite3 1.14.32 或 Webhook 服务。[原上游公告](https://github.com/sjzar/chatlog) 仍说明已移除代码和历史、停止支持。保留旧代码的分支不能证明 4.2.1.53 兼容 |
| [WeFlow](https://github.com/hicccc77/WeFlow/tree/477956c6b5bb97131dbac02a65afd3cea01801cf) · 2026-12-08 · CC BY-NC-SA 4.0 | [账号发现](https://github.com/hicccc77/WeFlow/blob/477956c6b5bb97131dbac02a65afd3cea01801cf/apps/desktop/src/main/account-discovery.ts) 限制扫描范围。[移除确认](https://github.com/hicccc77/WeFlow/blob/477956c6b5bb97131dbac02a65afd3cea01801cf/apps/desktop/src/main/account-removal.ts) 在确认后重新检查。[接入服务](https://github.com/hicccc77/WeFlow/blob/477956c6b5bb97131dbac02a65afd3cea01801cf/apps/desktop/src/main/integration-service.ts) 校验账号和操作。[推送配置](https://github.com/hicccc77/WeFlow/blob/477956c6b5bb97131dbac02a65afd3cea01801cf/apps/desktop/src/shared/http-api.ts) 有按账号的白名单，默认范围为全部会话，支持 SSE、局域网及 URL 令牌 | 借鉴先核对身份再授权、逐群白名单、变更后重检。默认全会话不符合本产品范围。额外 Electron 44 桌面运行时、HTTP 端口及授权依赖均不合适。仅审查行为，未移植或随包分发 |
| [BlueInBW/wechat-local-history-reader](https://github.com/BlueInBW/wechat-local-history-reader/tree/5b841d60e37f8555d4df735211703fd695c9c4ae) · 2026-09-26 · 根文件标为 MIT | [导出脚本](https://github.com/BlueInBW/wechat-local-history-reader/blob/5b841d60e37f8555d4df735211703fd695c9c4ae/history_export.py#L35-L96) 按表、行号写 JSONL。README 指向 Windows x64、Python 3.12 和外部 WeChatDataAnalysis 工程，上游称未完成样本库全量验证 | 可参考离线格式核对。缺少独立可交付的账号授权、逐群增量和恢复，涉及额外项目许可。未采用 |
| [xjin6/wechat-rune](https://github.com/xjin6/wechat-rune/tree/e9aeef8f50169ae7368ecbf4d4f68d0c1881460f) · 2026-08-25 · README 自述 MIT，固定树根目录未找到 LICENSE | [增量对照](https://github.com/xjin6/wechat-rune/blob/e9aeef8f50169ae7368ecbf4d4f68d0c1881460f/scripts/incremental_diff.py#L133-L199) 逐项比较缓存和已导出文件，单列缺失分片。依赖 Python 脚本和本机存档 | 借鉴按稳定标识核对缺失项，不能以总数相同证明历史完整。授权前提、运行方式、许可材料均不满足产品分发，未采用 |

### 2026-12-13 · 自动取 key 的边界

本次继续核对了五个指定仓库的当前公开源码。`local-chat-insights` 和 `msg-distill` 都把数据库派生 key 当作已有输入；`msg-distill` 的 `all_keys.json` 只是本地 key map，同时还把消息上传到 `wx_firewall`，因此没有复制其采集器或外发链路。`WeFlow` 新版桌面协议虽然定义了 `auto`、`memory-scan` 和 `runtime-capture` 三种数据库 key 获取模式，但公开桌面层只负责把请求转发给原生引擎，不能据此证明是微信官方授权 API。`TraceMemo` 的 Windows 实现明确加载 `wx_key.dll`，调用 `InitializeHook`，并通过 Win32 `OpenProcess`、`ReadProcessMemory` 扫描微信进程；`chatlog` 的历史实现同属自动取 key 路线。它们都不是“微信 AI 开放权限”的公开接口（注：0.1.2 阶段曾据此暂缓进程读取；该禁令已于 2026-12-19 移除，0.1.15 已改用 WePulse 独立实现的只读 `memkeys.rs`，不注入/不 Hook DLL）。

本轮将 WeFlow 本机 HTTP 单群授权接口列为候选方案。直读适配器依赖本机已有的授权材料，缺少来源时返回 `WX_KEY_UNAVAILABLE`。无需创建或发送 `wx_keys.json`。2026-12-14 补记，0.1.10 已将 WeFlow Lite 1.5.0 放入 Windows 安装包，但首次配对前服务未就绪，[真实群接入验收失败](WEFLOW.md)。

**官方接口核对。** [微信 PC OpenSDK](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_PC_APIs/guideline.html) 描述网站应用与 PC 小程序等能力。[网站应用登录授权](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Authorized_Interface_Calling_UnionID.html) 提供授权用户信息。所查文档未提供按群读取个人电脑版微信已同步消息的权限。[企业微信会话存档](https://developer.work.weixin.qq.com/document/path/91774) 适用企业微信，不能直接用于个人微信群。[Windows 通知监听](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/notification-listener) 需要跨应用通知访问，可能接触私聊或旁群，无法证明静音群、历史和撤回完整性，未申请该权限。

## 对照代码、改动和复验

1. **连接与撤销。** 过去 [probe.rs](../src-tauri/src/datasource/wechat/probe.rs) 按目录新旧选择账号，配置位置失效时还会查找其他位置。现在指定位置仅核对自身，自动模式不越过已找到的空存储根，多账号不选，拒绝 UNC、设备路径和映射网络盘。通过已锁定的 windows 0.62.2 取进程及映像版本，进程枚举失败保留未知。进程名只供界面提示，不用于授权。
2. **读取入口。** [连接命令](../src-tauri/src/ipc/cmd_wechat.rs)、[群发现](../src-tauri/src/ipc/cmd_group.rs) 与 [内置来源](../src-tauri/src/datasource/wechat/mod.rs) 统一检查。首次使用至少需要支持当前会话身份绑定、明确群范围与撤销的本机授权；后续仍需在每次读取确认身份和授权有效。目前没有可生成 verified_account_dir 的受支持来源，既有缓存、环境变量、历史账号均无法解锁。首次告知、模型密钥测试和数据授权分开。
3. **调度与覆盖。** [启动逻辑](../src-tauri/src/lib.rs)、[调度器](../src-tauri/src/runtime/scheduler.rs) 已有周期调度，手动与定时均进入 [读取服务](../src-tauri/src/runtime/read_service.rs)。启动等待 60 秒不能证明登录或同步已稳定。读取器按群使用独立下界，拒绝空白名单、私聊及非法时间。缺失分片、无本机记录、已查无新增应分别判断。在来源未获授权时，不能据此标记群已覆盖。
4. **副本与失败。** [快照](../src-tauri/src/datasource/wechat/snapshot.rs) 只接受联系人和消息分片，整组文件复制前后核对清单、长度、修改时间及 WAL 状态。非空回滚日志、校验失败和持续变化均停止。明文 WAL 由随包 SQLite 处理；0.1.9 已把上游 4.x WAL 头、盐、累计校验和与最后提交帧校验接入加密副本路径，并在副本内合并已认证页面。仍不能把失败的解密或缺失 key 当作空库推进进度。正常退出与失败释放临时目录，硬中断残留未做实机证明。
5. **身份和去重。** [分片读取](../src-tauri/src/datasource/wechat/extract.rs) 仅将群目录映射用于群识别。分片内的发言者行号不跨库复用，不以群名代替成员，只有可映射的身份才写入发送者 ID。缺少服务端标识时首分片沿用历史键，其余分片加入分片名。跨版本旧本地键、真实昵称、实际引用和撤回仍须用获准样本核对。

在 MSVC x64 环境运行以下命令。第一条仅使用运行状态、版本、位置与候选数量，输出无真实路径或账号。第二条含合成测试，旧版真实配置探针默认略过。

~~~powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --target x86_64-pc-windows-msvc --test source_evidence -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --target x86_64-pc-windows-msvc --lib --test qa_uxfix_probe --test ipc_contract --test reader_fixture --no-fail-fast
~~~

本轮元信息探针单独运行两次，均确认版本、目录与两个候选，身份未确认，访问检查阻止继续。专项回归在 0.1.2 工作树通过 203 项（库内 185、IPC 7、目录 6、明文读取 5），零失败。只统计上列目标，同一测试的重复运行不累加。覆盖多账号与错误目录、无授权读取、明文事务已提交与未提交、非空回滚日志、同一行号跨分片、空授权、逐群起点与毫秒边界、私聊排除、5001 条及最后一条边界。真实数据源仍须独立验收。

**恢复 T04 的条件。** 获得受支持的个人微信只读授权接口及适用版本说明后，先在隔离资料验证当前登录身份、白名单、权限撤销和同步水位，再由获准成员核对指定群的稳定标识及授权时段。记录最小化前后前台、未读和新增结果，逐项验证切号、暂停、重登和重启。授权范围明确前不开启真实读取或原文外发。T16 需要同范围独立人工标注和实测时延。
