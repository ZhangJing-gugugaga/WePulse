# WePulse 系统实现设计与任务分解（首轮 [M] 闭环）

> **历史设计**　下文中的四态、锁定和失焦收起仅描述早期方案。新开发请执行 [当前 Goal Prompt](DEVELOPMENT.md#开发-agent-goal-prompt) 和 [桌面交互规范](../DESIGN.md)。
>
> 基线：2026-12-11 产品文档基线（`docs/PROJECT-SPEC.md`、`DESIGN.md`、`docs/PAGE-STRUCTURE.md`、`docs/ARCHITECTURE.md`、`docs/REGISTRY.md`、`TODO.md`、`CHANGELOG.md`、`docs/DEVELOPMENT.md`）
> 架构负责人：高见远（Gao）· 角色：架构师
> 本文件只做设计与任务分解，不含业务实现代码。Rust 实现由软件工程师负责，Web 实现由前端工程师负责。
> 早期优先级：**功能完整与规则正确 > Windows 窗口行为真实可用 > 视觉手感**。不做过度工程。

---

## 0. 本机环境实测结论（先看这一节，它决定工程怎么起）

| 项 | 实测结果 | 对工程的含义 |
| --- | --- | --- |
| Rust | `rustc 1.100.1` / `cargo 1.100.1`，默认 host `x86_64-pc-windows-msvc` | 直接用默认工具链，**不要**切 GNU |
| 已装 toolchain | `stable-x86_64-pc-windows-gnu` 与 `stable-x86_64-pc-windows-msvc` 并存，默认 msvc | 存在误切风险，见风险 R7 |
| MSVC 编译器 | **已安装**：`D:\dev-tools\vs-buildtools`，MSVC `14.44.35207`，`cl.exe` 报 `19.44.35230` | 「cl.exe 未找到」是 **PATH 假象**，不是缺工具 |
| Windows SDK | `C:\Program Files (x86)\Windows Kits\10\Bin\10.0.22621.0\x64\rc.exe` 存在 | 资源编译（tauri-build 生成 .res）可用 |
| WebView2 Runtime | `158.0.4370.61` 已装（`C:\Program Files (x86)\Microsoft\EdgeWebView\Application\158.0.4370.61`） | 开发态可直接跑 WebView；打包需带离线安装器 |
| Node / npm | `v22.23.4` / `10.9.9` | 可用 Vite 8 |
| NSIS 缓存 | `%LOCALAPPDATA%\tauri\NSIS-3.13` 已存在 | **打包走 NSIS 可离线**；WiX/MSI 未安装，不要选 msi |
| 微信 | `D:\Tencent\Weixin` 版本 `4.2.0.53` 已安装，但后续已发现自定义目录，尚无真实数据访问方案 | 真实读取链路无法在本机端到端验证 → 必须走夹具 + 明确降级（风险 R3） |
| 识别服务 | **真实可用**：`https://aiping.cn/api/v1/chat/completions`，模型 `Hy4-Flash`，OpenAI 兼容 SSE 流式；2026-12-11 23:48 本机 `urllib` 实测 **HTTP 200 + 正常文本** | 默认识别通道走真实服务（风险 R4 已消除）；密钥来源优先级见第 11A 节 |

**四条构建实测的命令与结论（原文摘录见第 13 节「MSVC 降级验证记录」）**

1. 最小 Rust 程序 MSVC 链接：**通过**（`msvc-ok`）
2. `rusqlite 0.32 (bundled)` 编译 C 源码（`cc` → `cl.exe` 链路）：**通过**（`sqlite-ok 3.46.0`）
3. `aes 0.8 + cbc 0.1 + hmac 0.12 + sha2 0.10 + pbkdf2 0.12 + zstd 0.13`：**通过**（`crypto-stack-ok`）
4. Tauri `2.13.0` + `notification/window-state/single-instance` 插件 + `rusqlite` 完整 `cargo check`：**通过**

结论：**构建工具风险已消除，不需要 winget 安装、不需要 GNU target 降级。** 唯一需要工程化处理的是「`cl.exe` 不在 PATH」这一表象：cargo 通过 `vswhere` 自动定位，**任何脚本都不要手写 `PATH` 注入 cl.exe**；如果确实需要（如外部脚本调用 `cl`），只允许在构建脚本里调用 `vswhere` 动态取值。

---

## 1. 实现方案与框架选型

### 1.1 核心难点与判断

| 难点 | 判断与方案 |
| --- | --- |
| Windows 浮层「不抢焦点 + 不进任务栏/Alt+Tab」 | Tauri 窗口配置只能覆盖一半，必须用 Win32 扩展样式：`WS_EX_NOACTIVATE` + `WS_EX_TOOLWINDOW`。封装在 `platform/win32.rs`，一处设置、三处复用（岛、通知卡、Pin 便签）。 |
| 「最大化不让位 / 真全屏让位」 | 用**矩形比较法**判定，而不是猜窗口样式：前台窗口矩形 == 显示器 **工作区** → 最大化（不让位）；== 显示器 **完整边界** → 真全屏（让位）。桌面/Shell 窗口与自身窗口排除。可被自动化测试（注入矩形）验证。 |
| 微信 4.x 只读读取 | 移植群迹 `core/wechat.py`（MIT）到 Rust：稳定快照 → WAL 提交边界校验 → 按页 HMAC 认证 + AES-CBC 解密 → 联系人与群发现 → 分片提取 → 类型/XML/压缩解析。**密钥获取是明确缺口**，独立封装并在缺失时明确降级。 |
| 加密栈选择 | 纯 Rust RustCrypto（`aes`/`cbc`/`hmac`/`sha2`/`pbkdf2`），避免 OpenSSL 类 C 依赖；`zstd` 用于消息体解压（`0x28 B5 2F FD` 前缀）。已实测可编译。 |
| 云端模型的不确定性 | `ModelClient` trait 三实现：`OpenAiCompat`（**默认真实通道**，OpenAI 兼容 SSE 流式，端点/模型来自 `preset.json`）、`MockModel`（**仅自动化测试夹具**）、`LocalRulesOnly`（S17 降级）。输出必须过 `validate.rs` 结构校验，不合格进「待分析」队列。密钥来源优先级见第 11A 节。 |
| 前端四态动效 | 不使用动画库/不引入 Tailwind：单个窗口通过 **Rust 侧改窗口尺寸 + CSS 过渡**实现「原地生长」，减少状态同步复杂度。样式用手写 CSS + 设计变量。 |
| 前后端并行 | 以本文件第 5 节 IPC 契约为唯一接口事实源。前端先接 `src/ipc/mock.ts`，契约不变即无需返工。 |

### 1.2 选型（锁定版本，均已核对可获取）

| 层 | 选择 | 理由 |
| --- | --- | --- |
| 桌面宿主 | Tauri `2.13.0` + `tauri-build 2.8.0` | 文档已确认方向；本机实测可编译；已有 WebView2 时复用，离线安装器随包分发 |
| 前端构建 | Vite `8.4.2` + `@vitejs/plugin-react 6.3.1` | 与 Tauri 官方模板一致，HMR 快 |
| 前端框架 | React `19.3.1` + `react-dom 19.3.1` | 四态 + 列表 + 详情状态机清晰；团队生态最稳 |
| 语言 | TypeScript `5.9.3`（**不用 7.x**） | TS 7 是新的原生编译器线，首轮不冒进 |
| 样式 | **手写 CSS + CSS 变量**（不用 Tailwind） | 毛玻璃/贴边/四态尺寸需要逐像素控制；少一个原生依赖（Lightning CSS），少一类构建风险 |
| 图标 | `lucide-react 1.90.0` | REGISTRY 已登记候选，MIT，按需 tree-shake |
| 本地存储 | `rusqlite 0.32`（`bundled`） | REGISTRY 首选；实测 C 编译通过；`bundled` 免装 SQLite |
| 序列化 | `serde 1` + `serde_json 1` | ARCHITECTURE 指定 |
| 时间 | `chrono 0.4`（`serde`,`clock`） | 本地时区/偏移换算；**所有时间入库同时存 UTC 与本地 ISO** |
| 加密 | `aes 0.8` + `cbc 0.1` + `hmac 0.12` + `sha2 0.10` + `pbkdf2 0.12` | 纯 Rust；这五个版本族互相兼容（digest 0.10 / cipher 0.4），已实测 |
| 解压 | `zstd 0.13` | 微信 4.x 消息体 zstd 压缩；已实测 |
| HTTP | `reqwest 0.12`（`json`,`native-tls`,`rustls 不用`） | 默认走 Windows Schannel，**不引入 ring/aws-lc/cmake/nasm** 这类原生依赖风险 |
| 错误 | `thiserror 2` | 派生错误枚举，映射到统一 `AppError` |
| ID | `uuid 1`（`v4`） | 待办稳定身份 |
| Tauri 插件 | `notification 2.8.1`、`window-state 2.5.1`、`single-instance 2.5.5`、`dialog 2.9.0`、`clipboard-manager 2.5.0` | 官方插件，`docs/REGISTRY.md` 已列；不引入 fs/shell/http 插件（进程边界最小化） |
| 原生补强 | `windows` crate（`Win32_Foundation`,`Win32_UI_WindowsAndMessaging`,`Win32_Graphics_Dwm`,`Win32_Security_Cryptography`） | No-Activate、全屏检测、多屏、Acrylic、DPAPI |
| 桌面表面 | CSS 实色底与轻渐变 | 透明范围限于窗体外角，避免底层文字穿透清单、菜单和便签 |

**许可证兼容**：Tauri(MIT/Apache-2.0)、React(MIT)、Vite(MIT)、lucide(ISC)、rusqlite(MIT)、serde(MIT/Apache)、RustCrypto(MIT/Apache)、zstd(MIT)、reqwest(MIT/Apache)、window-vibrancy(MIT/Apache)。群迹移植自 MIT 源码，**必须**在 `src-tauri/src/datasource/wechat/README.md` 与仓库 `THIRD-PARTY-NOTICES.md` 保留上游署名、固定提交 `7e38e74` 与改动说明。**不得**引入 GPL-3.0 源码（HopperDock、dynamic-island-4win、TrendRadar 仅借鉴行为）。

### 1.3 架构形态

分层 + 端口适配（六边形轻量版），依赖方向单向向内：

```
[Windows 宿主: 托盘 / 灵动岛 / 通知卡 / Pin 便签 / 设置窗口]
                          ↓  tauri::command（IPC 契约，第 5 节）
[ipc/*]  DTO 转换、错误映射、事件广播
                          ↓
[runtime/*]  调度、读取编排、提醒、诊断、用量
                          ↓
[domain/*]   归属 / 时间 / 合并 / 状态机   ← 纯函数，无 IO，单测主战场
                          ↓
[store/*]    SQLite 仓储        [datasource/*] 消息源端口     [pipeline/*] 模型端口
                                     ↑                              ↑
                    wechat(内置只读) / json_import / playback      OpenAiCompat / Mock / LocalRules
```

**硬约束（工程师必须遵守）**

1. `domain/*` 不允许出现 `tauri`、`rusqlite`、`reqwest` 的 import —— 保证能用纯单测覆盖 A1–A6 的核心断言。
2. 所有跨进程数据进出都走 `ipc/dto.rs`，DTO 字段一律 `camelCase`（`#[serde(rename_all = "camelCase")]`），与 `src/ipc/contract.ts` **逐字段同名同义**。
3. 群消息正文与模型输出一律视为**不可信数据**：不得参与任何控制流分支判断（不 eval、不当作命令、不拼 SQL）。
4. 写入任何阶段失败必须可单独重试；覆盖游标只在结果落盘后才前移。

---

## 2. 文件清单（相对仓库根 `E:/Desktop/work/WeChatHelper`）

### 2.1 仓库根与工程配置

| 路径 | 职责 |
| --- | --- |
| `package.json` | 依赖与脚本（`dev` / `build` / `tauri` / `mock`） |
| `package-lock.json` | 锁文件（入库） |
| `vite.config.ts` | Vite 配置：`server.port=5173`、`clearScreen:false`、`build.target=chrome110`、别名 `@/` |
| `tsconfig.json` / `tsconfig.node.json` | TS 严格模式；`noUncheckedIndexedAccess: true` |
| `index.html` | 单入口；挂载点 `#root` |
| `.gitignore` | **本次已重建**（见第 10 节） |
| `README.md` / `docs/DEVELOPMENT.md` | 补「启动 / 测试 / 打包」实测命令 |
| `THIRD-PARTY-NOTICES.md` | 群迹（MIT，`7e38e74`）与各依赖许可证、署名 |
| `docs/IMPLEMENTATION-DESIGN.md` | 本文件 |
| `docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid` | 图表源文件 |

### 2.2 Rust 侧 `src-tauri/`

| 路径 | 职责 |
| --- | --- |
| `Cargo.toml` / `Cargo.lock` | 依赖（第 7 节固定版本）；`Cargo.lock` 入库 |
| `build.rs` | `tauri_build::build()` |
| `tauri.conf.json` | 窗口初始配置、`bundle.targets=["nsis"]`、`frontendDist="../dist"`、CSP |
| `capabilities/default.json` | 权限白名单：`core:*`、`notification:default`、`window-state:default`、`dialog:allow-open`、`clipboard-manager:allow-write-text`、`core:window:allow-set-size`、`allow-set-position`、`allow-start-dragging`、`allow-current-monitor` |
| `icons/icon.ico` + `icon.png` + `32x32.png` + `128x128.png` + `128x128@2x.png` | **必需**：缺 `icon.ico` 时 `tauri-build` 直接失败（已实测） |
| `resources/preset.json` | 团队预置：服务地址 `https://aiping.cn/api/v1`、默认模型 `Hy4-Flash`、超时、价目。**只含服务地址与模型名，绝不含密钥** |
| `src/main.rs` | 进程入口，仅 `wepulse_lib::run()` |
| `src/lib.rs` | `Builder`：插件注册、`AppState` 注入、命令注册表、托盘与窗口初始化、`RunEvent::ExitRequested` 拦截 |
| `src/error.rs` | `AppError` + `ErrCode` 枚举 + 每个码的「日常用语 + 唯一下一步」映射表 |
| `src/config.rs` | 预置配置加载（`include_str!`）与可覆盖项、默认设置值 |
| `src/state.rs` | `AppState`：`Db`、模型客户端工厂、调度句柄、缓存、`AppHandle` |
| `src/platform/mod.rs` | 平台能力出口（对外只暴露 trait 化函数，便于测试替身） |
| `src/platform/win32.rs` | `set_no_activate` / `set_tool_window` / `is_foreground_fullscreen` / `monitor_work_area` / `clamp_to_monitor` / `dpapi_protect` / `dpapi_unprotect` |
| `src/platform/tray.rs` | 托盘图标与菜单（打开待办/立即读取/连接与设置/暂停或恢复提醒/复制诊断信息/打开历史(禁用)/退出） |
| `src/platform/windows.rs` | 创建与布局 `island` / `settings` / `note-<id>`；四态尺寸、贴边吸附、DPI 逻辑坐标换算、断屏回退 |
| `src/platform/notify.rs` | 系统 Toast（`notification` 插件）+ 岛内通知卡；按 `todo_id+event` 去重 |
| `src/store/mod.rs` | 仓储对外门面 |
| `src/store/schema.rs` | DDL + `PRAGMA user_version` 迁移（第 4.1 节 SQL 全量落地在此） |
| `src/store/db.rs` | 连接、`journal_mode=WAL`、`busy_timeout=5000`、事务助手 |
| `src/store/settings_repo.rs` | 键值设置（含 JSON 结构项） |
| `src/store/account_repo.rs` | 帐号与微信版本 |
| `src/store/group_repo.rs` | 群、选群、暂停、策略、本人昵称 |
| `src/store/message_repo.rs` | 消息写入（按 `dedupe_key` 幂等）、按群时间查询 |
| `src/store/coverage_repo.rs` | 覆盖区间、游标、缺口 |
| `src/store/todo_repo.rs` | 待办 CRUD、分组、排序、过期/沉底、`todo_source`、`todo_event` |
| `src/store/queue_repo.rs` | `candidate` 待分析队列、`analysis_batch` |
| `src/store/rule_repo.rs` | `reject_rule`（非我任务/忽略此类） |
| `src/store/usage_repo.rs` | 本机估算消耗（日/月） |
| `src/store/diag_repo.rs` | 诊断快照 |
| `src/domain/mod.rs` | 出口 |
| `src/domain/model.rs` | 全部领域结构体（第 4.2 节） |
| `src/domain/timeparse.rs` | 中文时间解析（第 3.7 节表达式表），输出 `ParsedDue` |
| `src/domain/attribution.rs` | 归属判定 → `mine / followUp / confirm` |
| `src/domain/merge.rs` | 去重键、合并、改期、转派、撤回、一句话拆多条 |
| `src/domain/todo_rules.rs` | 状态机、过期置顶、7 天沉底、30 天保留、排序键 |
| `src/domain/notify_rules.rs` | 提醒节奏、优先级、免打扰与暂停 |
| `src/datasource/mod.rs` | `MessageSource` trait；统一 `RawMessage`；`dedupe_key` 生成 |
| `src/datasource/playback.rs` | 内置合成回放（`fixtures/playback/*.json`），界面标「回放」 |
| `src/datasource/json_import.rs` | 群迹标准 JSON 导入（高级设置），校验 `metadata` + 字段类型 |
| `src/datasource/wechat/mod.rs` | 内置只读读取器门面（`detect` / `read`） |
| `src/datasource/wechat/probe.rs` | 只读探测：目录、`Weixin.exe` 版本、帐号目录、最近写入时间 |
| `src/datasource/wechat/snapshot.rs` | 三次稳定快照 + rollback journal 检查 + `quick_check` + manifest |
| `src/datasource/wechat/wal.rs` | WAL 头/帧校验、提交边界、checksum 形态选择（移植 `wal_frames`） |
| `src/datasource/wechat/page_cipher.rs` | `PageCipher`：PBKDF2-HMAC-SHA512 mac_key、逐页 HMAC 认证、AES-256-CBC、4096/80 profile |
| `src/datasource/wechat/extract.rs` | 联系人/群发现、`Msg_<md5>` 分片、列校验、类型解析、去重 |
| `src/datasource/wechat/text.rs` | zstd 解压、XML 卡片正文提取、占位符、脱敏正则（移植 `redact`） |
| `src/datasource/wechat/keysource.rs` | 密钥获取：`keysource` trait；内置实现（DPAPI 缓存密钥文件、只读探测）；**失败必须返回明确 `WX_KEY_UNAVAILABLE`** |
| `src/datasource/wechat/README.md` | 上游署名（MIT，`7e38e74`）、移植范围、对照方法、不支持范围 |
| `src/pipeline/mod.rs` | 出口 |
| `src/pipeline/prefilter.rs` | 本地预筛：纯表情/系统通知/暂停群/超长折叠/已排除规则 |
| `src/pipeline/context.rs` | 最小上下文：前后各 N 条、发言人、本人昵称、引用必要信息 |
| `src/pipeline/model_client.rs` | `ModelClient` trait + `OpenAiCompat`（`/chat/completions`，`stream: true` **SSE 流式**，边收边拼 JSON 后整体校验）+ `MockModel`（测试夹具）+ `resolve_credential()`（密钥来源优先级见第 11A 节） |
| `src/pipeline/validate.rs` | 输出结构校验（字段、枚举、置信度范围、未知 message id 拒绝） |
| `src/pipeline/analyze.rs` | 批处理编排、失败入队、恢复后顺序重放并合并 |
| `src/runtime/mod.rs` | 出口 |
| `src/runtime/read_service.rs` | 读取主流程：选群检查 → 读取 → 归一 → 去重落库 → 覆盖/缺口 → 触发分析 |
| `src/runtime/scheduler.rs` | 手动/定时(15min)/开机补读(静默 60s)/回溯；互斥与可取消 |
| `src/runtime/notify_service.rs` | 提醒触发、免打扰、临时通知卡派发 |
| `src/runtime/diagnostics.rs` | 脱敏诊断文本（无群名、无原文、无密钥） |
| `src/runtime/usage.rs` | 本机估算消耗与上限判定 |
| `src/ipc/mod.rs` | 命令总注册 + 事件常量 |
| `src/ipc/dto.rs` | 全部入参/出参 DTO（与 `src/ipc/contract.ts` 对齐） |
| `src/ipc/cmd_backup.rs` | `backup_transfer` |
| `src/ipc/cmd_config.rs` | `cfg_get` `cfg_patch` `app_info` |
| `src/ipc/cmd_wechat.rs` | `wx_detect` `wx_set_storage_root` `key_status` `key_test_and_save` `key_clear` |
| `src/ipc/cmd_group.rs` | `groups_list` `groups_apply` `groups_discover` `groups_purge_preview` `groups_remove` |
| `src/ipc/cmd_read.rs` | `read_start` `read_cancel` `read_state` `coverage_list` `import_fixture` |
| `src/ipc/cmd_todo.rs` | 待办全部命令（第 5.1 节） |
| `src/ipc/cmd_message.rs` | `msg_search` `msg_get` |
| `src/ipc/cmd_island.rs` | `island_state` `island_layout` `island_set_pinned` `island_set_mode` `island_show_panel` `island_hide` `note_open` `note_close` `settings_open` |
| `src/ipc/cmd_notify.rs` | `notify_pause` `notify_resume` `notify_status` |
| `src/ipc/cmd_diag.rs` | `diag_text`（同时写剪贴板由前端调用插件完成） |
| `fixtures/playback/*.json` | 合成回放样本（S01–S12、S15–S17 各至少一条路径） |
| `fixtures/wechat/` | 只读读取器对照夹具（合成明文库 + 预期输出 JSON） |
| `tests/domain_timeparse.rs` | 时间解析表驱动测试 |
| `tests/domain_merge.rs` | 合并/改期/转派/撤回/拆条 |
| `tests/domain_rules.rs` | 过期/沉底/保留/排序/状态机 |
| `tests/reader_fixture.rs` | 读取器对照夹具 |
| `tests/pipeline_degrade.rs` | 超时/限流/余额/上限/恢复合并 |
| `tests/ipc_contract.rs` | 命令出入参序列化快照（防契约漂移） |

### 2.3 Web 侧 `src/`

| 路径 | 职责 |
| --- | --- |
| `src/main.tsx` | 挂载；`?win=` 路由；全局错误边界 |
| `src/router.tsx` | `win=island|settings|note` → 对应 App |
| `src/ipc/contract.ts` | **契约唯一事实源（TS 侧）**：命令名常量、事件名常量、全部 DTO 类型 |
| `src/ipc/client.ts` | `invoke` 封装：超时、错误归一为 `AppError`、开发期日志 |
| `src/ipc/mock.ts` | `VITE_USE_MOCK=1` 时的内存实现（含四态样例、S01 场景数据），**契约与真实后端一致** |
| `src/ipc/events.ts` | `listen` 封装与取消 |
| `src/state/store.tsx` | Context + `useReducer`（island 视图/待办集合/状态灯/读取进度） |
| `src/state/queries.ts` | 拉取与增量刷新（事件驱动，不轮询） |
| `src/island/IslandShell.tsx` | 四态容器：尺寸上报、状态优先级、贴边、拖动、锁定展开、失焦收起、Esc |
| `src/island/Strip.tsx` | 静默细条态（悬停 180–250ms 延时展开） |
| `src/island/Capsule.tsx` | 轻胶囊态（状态灯 + 单一主信息 + 滚轮/箭头预览） |
| `src/island/Panel.tsx` | 展开面板（顶部分组+图钉、中部列表、底部快速新增+立即读取） |
| `src/island/ToastCard.tsx` | 临时通知卡（完成/稍后/忽略，不抢焦点） |
| `src/island/statusPriority.ts` | 优先级纯函数：异常 > 过期 > 读取中 > 待办数/标题 > 已暂停 |
| `src/components/TodoList.tsx` | 分组列表、过期置顶、「较早」入口、已完成回看 |
| `src/components/TodoRow.tsx` | 单行：标题、时效文字、行内双按钮、完成勾选 |
| `src/components/TodoDetail.tsx` | 详情：原话、引用链、依据、变化历史、纠偏动作 |
| `src/components/GroupTabs.tsx` | 待我处理/需跟进/待确认/较早/已完成 |
| `src/components/QuickAdd.tsx` | 底部快速新增 |
| `src/components/PostponeMenu.tsx` | 1 小时后/今天下班前/明天上午/自定义 |
| `src/components/ConfirmPair.tsx` | 「确认完成/还在做」「是我的/非我任务」「确认移出/还在我这儿」 |
| `src/components/StatusLamp.tsx` | 状态灯 + 可读文字 |
| `src/components/UndoBar.tsx` | 完成/撤销轻量条（保持滚动与焦点） |
| `src/components/EmptyState.tsx` | 「暂无待办」+ 覆盖到的时间点 + 缺口说明 |
| `src/components/ReadProgress.tsx` | 读取中：已读范围 + 未读完的群 |
| `src/components/DiagnosticCopy.tsx` | 一键复制诊断信息 |
| `src/components/MessageBrowser.tsx` | 首轮最小原话浏览 + 「补建为待办」 |
| `src/settings/SettingsShell.tsx` | 设置外壳 + 六个分组 + 折叠「高级设置」 |
| `src/settings/onboarding/*.tsx` | 五步指引：`StepExample` `StepWeChat` `StepKey` `StepGroups` `StepDone` |
| `src/settings/sections/WeChatRead.tsx` | 微信与读取（检测、选群、昵称、回溯、覆盖） |
| `src/settings/sections/KeyUsage.tsx` | 密钥测试 + 本机估算用量 |
| `src/settings/sections/IdentityRules.tsx` | 身份、分群策略、忽略规则可撤回 |
| `src/settings/sections/Reminders.tsx` | 提醒节奏、免打扰、下班时间 |
| `src/settings/sections/DesktopDisplay.tsx` | 灵动岛/仅托盘、位置、锁定、减少动效 |
| `src/settings/sections/PrivacyBackup.tsx` | 外发告知、移除群与清理范围确认、本机备份与空库恢复 |
| `src/settings/sections/Advanced.tsx` | 管理员可更换模型和隔离校验 JSON 夹具 |
| `src/note/NoteApp.tsx` | 单条 Pin 便签窗口 |
| `src/lib/format.ts` | 时间显示：今天/明天/已过期 X 分钟/仅日期 |
| `src/lib/labels.ts` | 全部日常用语文案（一处维护） |
| `src/lib/clipboard.ts` | 剪贴板写入（插件） |
| `src/styles/tokens.css` | 颜色/字号/间距/圆角/阴影变量；明暗跟随 |
| `src/styles/base.css` | 重置、排版、滚动条 |
| `src/styles/island.css` | 细条/胶囊/面板/通知卡 + 过渡 + `prefers-reduced-motion` |
| `src/styles/settings.css` | 设置与引导样式 |

---

## 3. 数据流与关键设计决策（工程师按此实现，不要另起方案）

### 3.1 消息与去重
- 统一 `RawMessage` 字段见 4.2。`dedupe_key` 规则（**唯一**）：
  - `server_id` 非空且不为 `"0"` → `s:<server_id>`
  - 否则 → `l:<source>:<group_id>:<local_key>`（`local_key` 形如 `message_1.db#101`）
- 数据库唯一约束 `UNIQUE(account_id, dedupe_key)`，写入用 `INSERT ... ON CONFLICT DO NOTHING`，并统计 `inserted / skipped`。
- **覆盖游标只在「该批消息全部落库 + 分析入队成功」后前移**；失败时保留旧游标，可单独重试该群。

### 3.2 待办合并（`domain/merge.rs` 的确定性算法，可单测）
优先级从高到低：
1. 模型返回 `mergeTargetTodoId`（候选来自上下文，本地校验该 id 存在且同群/同人）→ 合并进该待办。
2. `dedupe_hash` 完全相同 → 同一待办（`dedupe_hash = sha256(normalize(group_id + owner_kind + 标题归一) )`）。
3. 跨群相同文本（`sha256(原文归一)` 相同 且 `sent_at` 相差 ≤ 30 分钟 且 同一发送人）→ 合并，追加第二条 `todo_source`（「两处来源」）。
4. 否则新建。
- **改期**：命中 2/3 且模型给出新时间 → 更新 `due_*` + 追加 `todo_source(role='reschedule')`，**保留两次原话**。
- **一句话拆多条**：模型返回多条 item，每条独立生成待办，各自 `todo_source(role='primary')` 指向同一 `msg`。
- **转派**：模型给出 `transferOut` → `status='suspectTransferred'` + 追加 `role='transfer'` 证据；用户确认才移出。
- **撤回**：`msg.withdraw_at` 非空 → 其作为 `primary` 的待办标记证据变化（`status` 不变，`evidence` 降级并在详情显式提示）；证据不足时进入 `confirmPending`。

### 3.3 待办分组与状态机
`bucket` 由 `status` 与 `due` 派生（不要冗余改）：
- `mine`（待我处理）：`origin ∈ {assigned, myPromise, manual, rebuilt}` 且 `status='open'`
- `followUp`（需跟进）：`origin='followUp'` 且 `status='open'`
- `confirm`（待确认）：`status='confirmPending'` 或（`owner_kind='unknown'`）
- 行内确认态：`suspectDone` / `suspectTransferred` 仍显示在所属分组，带双按钮
- `earlier`（较早）：无 `due` 且 `last_action_at` 超过 7 天
- `archived`：`archive_before` 归档或已完成超 30 天

`sort_key`（越小越前）：`过期(0) → 有钟点今天(1) → 有日期(2) → 时间未知(3) → 较早(4)`，同组按 `due_at_utc` 升序、再按 `created_at` 升序。

### 3.4 时间基准
- 相对时间基准 = **消息 `sent_at`（带本地偏移）的日期**，不是「现在」。
- 只有日期无钟点 → `due_has_clock=0`，前端只显示日期，**不得编造钟点**。
- 「上班前」→ `settings.workStart`（默认 09:00）；「下班前」→ `settings.offWork`（默认 18:00）；「尽快」→ 今天、无钟点、保留原词。
- 入库同时写 `due_at_utc` 与 `due_at_local`（ISO 带偏移），跨夏令时/换机不歧义。

### 3.5 灵动岛四态与尺寸（`platform/windows.rs` 单一事实源）
| 态 | 逻辑尺寸（DIP） | 触发 |
| --- | --- | --- |
| `strip` | 120 × 6（侧边 6 × 120） | 0 待办无异常 / 鼠标移开且 0 待办 |
| `capsule` | 320 × 40 | 有待办或异常；细条悬停 200ms |
| `panel` | 380 × min(内容高, 工作区高 55%) | 点击细条、胶囊或托盘打开 |
| `toast` | 340 × 112 | 高时效提醒到达且岛可见 |

- 持久化上、下、左、右锚点及沿边偏移。离边留白 8 DIP。拖动时宿主读取系统光标和抓取点，松手时候选边至少近 32 DIP 才切换。
- 面板沿锚点向工作区内展开。窗口尺寸变化直接落位，内容按方向进入。相同尺寸下换边可中断缓动。减少动态效果时直接落位。
- 悬停、通知卡与全屏恢复采用非激活显示。主动点击展开后获得键盘焦点，快速新增可直接输入。设置正常激活。仅托盘模式下收起清单同时隐藏原生窗口。
- 每 250 ms 检查所在屏幕是否有前台全屏窗口，隐藏浮层及便签。离开全屏后恢复，遵守仅托盘设置。窗口失去所在显示器时重新应用岛布局或将便签居中，混合缩放和拔屏仍待验证。

### 3.6 提醒

- 桌面启动约 10 秒后第一次扫描，随后每约 10 秒扫描一次。推迟时间优先，提醒关闭、暂停或免打扰时不派发。
- 「待我处理」有钟点时默认提前 30 分钟发出系统通知。「需跟进」到时间提示一次。逾期置顶，避免重复弹窗。派发调用成功后写入 `notify_log`，普通截止提醒的去重键包含截止时间。
- 开启高时效卡片后每轮最多展示一张。其余事项下轮重新判断。清单展开、岛不可见或仅托盘时使用系统通知。系统通知返回成功不代表用户已看到。

### 3.7 时间解析表达式表（`domain/timeparse.rs` 必须支持，超出此表的输入一律走「原词保留 + 待确认」）

基准 `D` = 消息 `sent_at` 的本地日期；`workStart`=09:00，`offWork`=18:00（可在设置改）。

| 输入片段 | 解析结果 | `hasClock` | 备注 |
| --- | --- | --- | --- |
| `今天` / `今晚` / `今早` | D | 否（`今晚`→20:00、`今早`→09:00） | 「今晚」有默认钟点，属于产品约定 |
| `明天` / `明日` | D+1 | 否 | |
| `明早` / `明天早上` | D+1 09:00 | 是 | S01 场景派生 |
| `明晚` | D+1 20:00 | 是 | |
| `后天` / `大后天` | D+2 / D+3 | 否 | |
| `昨天` / `前天` | D−1 / D−2 | 否 | 生成即过期，置顶 |
| `周三` / `星期三` / `礼拜三` | 本周最近的下一个周三（含今天） | 否 | 跨周取未来 |
| `下周三` | 下一周的周三 | 否 | |
| `本周三` / `这周三` | 本自然周周三（可为过去） | 否 | |
| `上午十点` / `十点` / `10:00` / `10点` | 10:00 | 是 | 中文数字→阿拉伯 |
| `下午三点` / `下午3点` | 15:00 | 是 | 12 小时制换算 |
| `中午` | 12:00 | 是 | |
| `晚上八点` | 20:00 | 是 | ≥6 且「晚上」→ +12 |
| `早上九点半` | 09:30 | 是 | 支持「X 点半」 |
| `明天上午十点前` | D+1 10:00 | 是 | 「前」不影响钟点，只作截止语气 |
| `十点前` | D 10:00（已过则提示过期） | 是 | S03 场景 |
| `上班前` | D `workStart` | 是 | S04 场景 |
| `下班前` | D `offWork` | 是 | |
| `尽快` / `马上` / `尽快处理` | D | 否 | 保留原词，不当钟点 |
| `7 天内` / `三天内` | D+7 / D+3 | 否 | |
| `12月12日` / `12/12` | 该日期（跨年取未来） | 否 | 无钟点**不得**补 |
| `12月12日10点` | 该日期 10:00 | 是 | |
| 其他（含只有星期不确定/相对量模糊） | 原文保留，`bucket='confirm'` | 否 | S11「无法确定的星期或日期显示原词，放入待确认」 |

规则：
- 只解析出日期时 `hasClock=false`，前端只显示日期；**绝不编造钟点**（PRD 硬要求）。
- 解析结果必须 `<= now` 时仍保留（进入过期置顶），不改写。
- 模型返回的 `dueDate/dueTime` 与本地解析冲突时，**以本地解析为准**，并把 `dueRaw` 一起存下便于用户核对。

### 3.8 识别服务调用契约

默认服务来自 `preset.json`，用户配置覆盖预置。Chat Completions 保留流式请求。其他三种协议使用完整 JSON 响应，统一拒绝截断、拒答、空正文和工具调用。Responses 使用 `/responses` 且关闭存储，Anthropic 使用 `/messages`，Gemini 使用 `/models/{model}:generateContent`。实际路径、鉴权及响应字段由 `pipeline/model_client/protocol.rs` 统一处理。

```
POST {baseUrl}/chat/completions          // baseUrl = https://aiping.cn/api/v1
Authorization: Bearer <resolve_credential() 取得的密钥>
Content-Type: application/json
Accept: text/event-stream

{ "model": "Hy4-Flash", "stream": true, "temperature": 0,
  "messages": [ {"role":"system","content":"<固定提示词，要求只输出 JSON>"},
                {"role":"user","content":"<最小上下文 JSON>"} ],
  "max_tokens": 8192 }
```

**SSE 解析契约（`OpenAiCompatClient`）**
- 逐行读取；忽略空行与以 `:` 开头的注释行。
- 有效行以 `data: ` 开头：内容为 `[DONE]` → 结束；否则 `serde_json` 解析增量，取 `choices[0].delta.content`（可能缺字段，缺则跳过），**追加到同一个字符串缓冲**。
- 终止条件：收到 `[DONE]`、流 EOF、或累计超过 `timeoutMs`（默认 20000）→ 超时映射 `MODEL_TIMEOUT`。
- 流结束后对**完整拼接的字符串**做一次 `serde_json` 解析为 `ModelOutput`，再交 `validate.rs`。**不要**对单个 delta 片段做校验（片段必然不是合法 JSON）。
- 非 SSE（服务端忽略 `stream`）时 `content-type` 为 `application/json`：整包解析 `choices[0].message.content` 再转 `ModelOutput`。两条路径都要实现，同一解析出口。
- HTTP 状态映射：`401/403 → MODEL_AUTH`；`402/429 → MODEL_BALANCE / MODEL_RATE_LIMIT`（按服务端 message 关键词区分，无法区分时按 `MODEL_RATE_LIMIT` 计可重试）；`5xx/连接失败 → MODEL_TIMEOUT`（可重试）；`200` 但内容为空或解析失败 → `MODEL_BAD_OUTPUT`（进「待分析」）。
- **密钥绝不写入日志**：请求头在 `tracing` 中只打印 `Authorization: Bearer [REDACTED_KEY]`。
- `key_test_and_save` 先核对当前服务地址、协议与模型，再用界面输入的密钥发送不含业务上下文的验证请求。更换地址或协议使旧验证、凭据来源与模型授权失效。旧请求即使成功也不能写回。重新测试成功后只允许该次验证的来源生效。

---

## 4. 数据结构定义

### 4.1 SQLite 表结构（`src/store/schema.rs` 全量落地）

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA user_version = 1;           -- 迁移基准

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS setting (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY, display_name TEXT NOT NULL, wx_version TEXT,
  storage_root TEXT, detected_at TEXT NOT NULL, last_ok_read_at TEXT);

CREATE TABLE IF NOT EXISTS chat_group (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, remark TEXT,
  member_count INTEGER, selected INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0, policy TEXT NOT NULL DEFAULT 'all',
  my_aliases TEXT NOT NULL DEFAULT '[]',        -- JSON: string[]
  first_seen_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS msg (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL, group_id TEXT NOT NULL,
  source TEXT NOT NULL,                          -- builtin|import|playback
  dedupe_key TEXT NOT NULL, server_id TEXT, local_key TEXT,
  sent_at TEXT NOT NULL,                         -- ISO8601 + 本地偏移
  sent_at_utc TEXT NOT NULL,                      -- ISO8601 Z（排序/比较）
  sender_id TEXT, sender_name TEXT,
  type_code INTEGER NOT NULL, type_full INTEGER,
  is_system INTEGER NOT NULL DEFAULT 0, is_pat INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL, text_decoded INTEGER NOT NULL DEFAULT 1,
  quote_msg_key TEXT, withdraw_at TEXT, raw_meta TEXT,
  inserted_at TEXT NOT NULL,
  UNIQUE(account_id, dedupe_key));
CREATE INDEX IF NOT EXISTS idx_msg_group_time ON msg(group_id, sent_at_utc);
CREATE INDEX IF NOT EXISTS idx_msg_time ON msg(sent_at_utc);

CREATE TABLE IF NOT EXISTS scan_run (
  id TEXT PRIMARY KEY, account_id TEXT, trigger TEXT NOT NULL,
  group_ids TEXT NOT NULL DEFAULT '[]', range_from TEXT, range_to TEXT,
  started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
  stats TEXT NOT NULL DEFAULT '{}');

CREATE TABLE IF NOT EXISTS scan_coverage (
  group_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, source TEXT NOT NULL,
  covered_from TEXT, covered_to TEXT, last_ok_at TEXT,
  last_error_code TEXT, last_error_at TEXT,
  cursor_utc TEXT, cursor_server_id TEXT, gap_count INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS coverage_gap (
  id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL,
  from_utc TEXT NOT NULL, to_utc TEXT NOT NULL, reason TEXT NOT NULL,
  detected_at TEXT NOT NULL, resolved_at TEXT);

CREATE TABLE IF NOT EXISTS candidate (           -- 待分析队列
  id INTEGER PRIMARY KEY AUTOINCREMENT, msg_id INTEGER NOT NULL,
  group_id TEXT NOT NULL, run_id TEXT, stage TEXT NOT NULL,   -- filtered|queued|analyzed|failed|dropped
  attempt INTEGER NOT NULL DEFAULT 0, error_code TEXT, batch_key TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(msg_id));
CREATE INDEX IF NOT EXISTS idx_candidate_stage ON candidate(stage, created_at);

CREATE TABLE IF NOT EXISTS todo (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, group_id TEXT,
  title TEXT NOT NULL, action_text TEXT,
  origin TEXT NOT NULL,        -- assigned|myPromise|followUp|manual|rebuilt
  owner_kind TEXT NOT NULL,    -- me|other|unknown
  owner_name TEXT,
  status TEXT NOT NULL,        -- open|confirmPending|suspectDone|suspectTransferred|done|closed|rejected|archived
  bucket TEXT NOT NULL,        -- mine|followUp|confirm|earlier|archived
  due_at_utc TEXT, due_at_local TEXT,
  due_has_clock INTEGER NOT NULL DEFAULT 0, due_raw TEXT,
  remind_at_utc TEXT, postpone_until_utc TEXT,
  urgency TEXT NOT NULL DEFAULT 'normal',      -- normal|high
  priority INTEGER NOT NULL DEFAULT 0, must_read INTEGER NOT NULL DEFAULT 0,
  model_confirmed INTEGER NOT NULL DEFAULT 0, confidence REAL,
  merge_key TEXT, dedupe_hash TEXT NOT NULL,
  pinned_note INTEGER NOT NULL DEFAULT 0, sort_key REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  done_at TEXT, done_by TEXT, last_action_at TEXT NOT NULL,
  archive_before TEXT, merged_into TEXT, closed_reason TEXT);
CREATE INDEX IF NOT EXISTS idx_todo_bucket ON todo(account_id, bucket, sort_key);
CREATE INDEX IF NOT EXISTS idx_todo_due ON todo(due_at_utc);
CREATE UNIQUE INDEX IF NOT EXISTS ux_todo_dedupe ON todo(account_id, dedupe_hash)
  WHERE status NOT IN ('done','closed','rejected','archived');

CREATE TABLE IF NOT EXISTS todo_source (
  id INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL,
  msg_id INTEGER, msg_dedupe_key TEXT NOT NULL,
  role TEXT NOT NULL,          -- primary|reschedule|completion|transfer|withdraw|rebuilt
  quote_text TEXT, sent_at_utc TEXT, added_at TEXT NOT NULL,
  UNIQUE(todo_id, msg_dedupe_key, role));
CREATE INDEX IF NOT EXISTS idx_todo_source_msg ON todo_source(msg_dedupe_key);

CREATE TABLE IF NOT EXISTS todo_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL,
  kind TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS reject_rule (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, group_id TEXT,
  kind TEXT NOT NULL,          -- not_mine_msg|not_mine_pattern|ignore_kind|transfer_out
  pattern TEXT, scope TEXT NOT NULL DEFAULT 'single',
  created_at TEXT NOT NULL, revoked_at TEXT);

CREATE TABLE IF NOT EXISTS analysis_batch (
  id TEXT PRIMARY KEY, group_id TEXT NOT NULL, batch_key TEXT NOT NULL,
  msg_ids TEXT NOT NULL, status TEXT NOT NULL,   -- pending|running|ok|invalid|failed
  attempt INTEGER NOT NULL DEFAULT 0, model TEXT, error_code TEXT,
  tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS usage_counter (
  day TEXT PRIMARY KEY, calls INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
  est_cost_micro INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS notify_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, todo_id TEXT NOT NULL,
  event TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, fired_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS diag_snapshot (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT NOT NULL);
```

**数据落盘位置**：`%APPDATA%\com.wepulse.desktop\wepulse.db`（Tauri `app_data_dir`）。导出/备份目录由用户选。

### 4.2 核心 Rust 结构（语义清单；字段名 = TS 字段名，序列化 `camelCase`）

```text
// ---- 消息源 ----
RawMessage      { id, serverId?, groupId, groupName, sentAt, sentAtUtc, senderId?, senderName?,
                  typeCode, typeFull?, isSystem, isPat, text, textDecoded, quoteKey?, withdrawAt?,
                  dedupeKey, source, localKey? }
MessageSource   trait: fn detect() -> SourceStatus; fn read(req: ReadRequest) -> SourceBatch
SourceStatus    { available, kind, accountMasked?, wxVersion?, storageRoot?, reason?: AppError }
SourceBatch     { messages: Vec<RawMessage>, perGroup: Vec<GroupBatch>, gaps: Vec<Gap> }
ReadRequest     { groupIds, fromUtc?, toUtc?, overlapMinutes(=5) }

// ---- 识别 ----
Prefilter       fn keep(&RawMessage, &[GroupRule]) -> bool
Context         { messages: Vec<RawMessage>, myAliases, groupName, windowRadius(=4) }
ModelClient     trait: async fn analyze(&Context) -> Result<ModelOutput, AppError>
ModelOutput     { items: Vec<ModelItem>, completions: Vec<Completion>, notes? }
ModelItem       { action, ownerKind, ownerName?, attribution, dueRaw?, dueDate?, dueTime?,
                  dueConfidence, urgency, mustRead, primaryMsgDedupeKey,
                  evidenceMsgDedupeKeys[], mergeTargetTodoId?, mergeHint, confidence }
Completion      { todoId, evidenceMsgDedupeKey, confidence }
MergeHint       = new | reschedule | duplicate | complete | transfer_out | split

// ---- 领域 ----
ParsedDue       { date: NaiveDate, time?: NaiveTime, hasClock, raw, confidence }
Attribution     = Assigned | MyPromise | FollowUp | Confirm
Todo            { 对应 todo 表；+ sources: Vec<TodoSource>, events: Vec<TodoEvent> }
TodoSource      { msgDedupeKey, role, quoteText, sentAtUtc }
TodoEvent       { kind, at, payload }
GroupRule       { groupId, selected, paused, policy, myAliases }
RejectRule      { kind, pattern?, scope, groupId?, createdAt }

// ---- 运行时 ----
AppState        { db: Db, preset: Preset, model: Box<dyn ModelClient>, sched: SchedulerHandle,
                  island: IslandCache, app: AppHandle }
ReadRun         { id, trigger, status, startedAt, finishedAt?, perGroup: Vec<GroupProgress>, gaps }
GroupProgress   { groupId, groupName, phase: Queued|Snapshot|Decrypt|Extract|Persist|Analyze|Done|Failed,
                  readTo?, inserted, skipped, error?: AppError }
IslandView      { state: strip|capsule|panel|toast, anchor, pendingCount, mineCount, followUpCount,
                  confirmCount, overdueCount, reading: bool, paused: bool,
                  topPriority: { kind, text, tone }, modelPending, connState }
```

### 4.3 前端 TS 类型（`src/ipc/contract.ts`，字段与 4.2 一一对应）

```ts
export type IsoLocal = string;   // "2026-12-12T10:00:00+08:00"
export type IsoUtc   = string;   // "2026-12-12T02:00:00Z"
export type Uuid     = string;

export type ErrCode =
  | 'WX_NOT_LOGGED_IN' | 'WX_VERSION_UNSUPPORTED' | 'WX_KEY_UNAVAILABLE'
  | 'WX_DB_LOCKED' | 'WX_SNAPSHOT_FAILED' | 'WX_SCHEMA_UNSUPPORTED'
  | 'WX_BLOCKED_BY_SECURITY' | 'WX_NO_LOCAL_RECORD'
  | 'MODEL_NO_KEY' | 'MODEL_AUTH' | 'MODEL_BALANCE' | 'MODEL_RATE_LIMIT'
  | 'MODEL_TIMEOUT' | 'MODEL_BAD_OUTPUT' | 'QUOTA_LOCAL_CAP'
  | 'DB_ERROR' | 'NOT_FOUND' | 'INVALID_ARG' | 'CANCELLED' | 'UNKNOWN';

export interface AppError {
  code: ErrCode; userMessage: string; nextAction: string;
  detail?: string; retryable: boolean;
}

export type Bucket = 'mine' | 'followUp' | 'confirm' | 'earlier' | 'archived';
export type TodoStatus = 'open' | 'confirmPending' | 'suspectDone'
  | 'suspectTransferred' | 'done' | 'closed' | 'rejected' | 'archived';
export type Origin = 'assigned' | 'myPromise' | 'followUp' | 'manual' | 'rebuilt';
export type OwnerKind = 'me' | 'other' | 'unknown';
export type Urgency = 'normal' | 'high';

export interface TodoSource { msgDedupeKey: string; role: 'primary'|'reschedule'|'completion'
  |'transfer'|'withdraw'|'rebuilt'; quoteText?: string; sentAtUtc?: IsoUtc }

export interface TodoItem {
  id: Uuid; groupId?: string; groupName?: string; title: string; actionText?: string;
  origin: Origin; ownerKind: OwnerKind; ownerName?: string; status: TodoStatus; bucket: Bucket;
  dueAtLocal?: IsoLocal; dueHasClock: boolean; dueRaw?: string;
  remindAt?: IsoUtc; postponeUntil?: IsoUtc; urgency: Urgency;
  mustRead: boolean; modelConfirmed: boolean; confidence?: number;
  pinnedNote: boolean; createdAt: IsoUtc; updatedAt: IsoUtc;
  doneAt?: IsoUtc; overdueMinutes?: number; sources: TodoSource[];
}
export interface TodoDetail extends TodoItem {
  events: { kind: string; at: IsoUtc; payload: unknown }[];
  messageChain: { id: number; senderName?: string; sentAtLocal: IsoLocal; text: string;
                  textDecoded: boolean; isSystem: boolean; withdrawn: boolean }[];
  canUndo: boolean; canReopen: boolean;
}
```

---

## 5. IPC 命令与事件契约（**前后端并行开发的唯一接口事实源**）

通用约定：
- 命令名 `snake_case`；参数为**单个对象**（便于加字段）；返回 `Result<T, AppError>`，失败时 `invoke` reject 出 `AppError` 对象。
- 所有时间出参用 `IsoLocal`（带本地偏移），比较字段额外给 `IsoUtc`。
- 所有命令幂等（同参数重复调用结果一致），除 `read_start` 会因运行中而返回同一 `runId`。
- 前端不得假设字段存在，可选字段一律 `?`。

### 5.1 命令清单

> **本节共 54 个命令**（配置 3 + 备份 1 + 微信/密钥/群 10 + 读取 5 + 待办 20 + 消息 2 + 灵动岛/窗口 9 + 提醒 3 + 诊断 1）。「读取」含 `import_fixture`，「待办」含 `rules_list`。改契约时必须同步更新此计数，`tests/ipc_contract.rs` 快照会独立拦住漂移。

**配置与信息**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `cfg_get` | `{}` | `ConfigView` | `DB_ERROR` |
| `cfg_patch` | `{ patch: ConfigPatch }` | `ConfigView` | `INVALID_ARG` `DB_ERROR` |
| `backup_transfer` | `{ restoreFile: boolean }` | `number`（待办数，取消返回 null） | 仅设置窗口可打开系统文件对话框，恢复失败整批回滚 |
| `app_info` | `{}` | `{ version, wxVersion?, winVersion, mode, firstRun }` | — |

`ConfigView`：
```ts
{ onboardStep: 0..5, onboardDone: boolean, localList?: boolean,
  account?: { maskedId: string; wxVersion?: string; lastOkReadAt?: IsoUtc },
  groups: GroupView[],
  read: { mode: 'manual'|'scheduled'; intervalMinutes: number; firstDays: number },
  identity: { myAliases: string[] },
  reminders: { enabled: boolean; leadMinutes: number; highUrgencyCard: boolean;
               dndFrom?: string; dndTo?: string; workStart: string; offWork: string },
  display: { mode: 'island'|'trayOnly'; pinned: boolean; reduceMotion: boolean; protect: boolean;
             anchor: 'top'|'left'|'right'|'bottom'; offset: number },
  privacy: { modelNoticeAccepted: boolean; wxRiskAccepted: boolean },
  usage: { todayCalls: number; monthCalls: number; todayEstMicro: number;
           monthEstMicro: number; capDailyCalls?: number; capMonthlyCalls?: number },
  advanced: { model: string;        // 默认 "Hy4-Flash"
              baseUrl: string,      // 默认 "https://aiping.cn/api/v1"
              keySource: 'env'|'dpapi'|'none' } }   // 只报来源，绝不回显密钥
```

> `advanced.baseUrl` / `advanced.model` 的默认值来自内嵌 `preset.json`（`https://aiping.cn/api/v1` + `Hy4-Flash`）；管理员改模型通过 `cfg_patch({advanced:{model}})` 覆盖并存 `setting`。`keySource` 由第 11A 节的 `resolve_credential()` 决定，设置页只显示「已从环境注入 / 已保存 / 未设置」，**不显示密钥任何字符**。

`ConfigPatch`（`cfg_patch` 的入参，**全部字段可选、只传要改的**）：
```ts
interface ConfigPatch {
  onboardStep?: number; onboardDone?: boolean; localList?: boolean;
  read?: { mode?: 'manual'|'scheduled'; intervalMinutes?: number; firstDays?: number };
  identity?: { myAliases?: string[] };
  reminders?: { enabled?: boolean; leadMinutes?: number; highUrgencyCard?: boolean;
                dndFrom?: string; dndTo?: string; workStart?: string; offWork?: string };
  display?: { mode?: 'island'|'trayOnly'; pinned?: boolean; reduceMotion?: boolean; protect?: boolean;
              anchor?: 'top'|'left'|'right'|'bottom'; offset?: number };
  privacy?: { modelNoticeAccepted?: boolean; wxRiskAccepted?: boolean };
  usage?: { capDailyCalls?: number; capMonthlyCalls?: number };   // 只调本机估算上限
  advanced?: { model?: string; baseUrl?: string };                // keySource 只读，不可 patch
}
```

> `ConfigPatch.usage` 与 `ConfigView.usage.capDailyCalls?/capMonthlyCalls?` **对读**：`usage` 段中 `todayCalls/monthCalls/todayEstMicro/monthEstMicro` 由 `usage_counter` 表实时计算、**不可 patch**；只有两个 `cap*` 是用户可写的上限，`cfg_patch` 忽略 `usage` 段里的其他字段。`advanced.keySource` 为只读派生值，patch 里出现即忽略（不报错）。

**微信连接与密钥**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `wx_set_storage_root` | `{ path: string }` | `void` | 路径不可用时提示重新选择 |
| `wx_detect` | `{}` | `WxDetect` | 不抛错，`available:false` + `reason` |
| `key_status` | `{}` | `{ present: boolean; lastResult?: TestResult }` | `DB_ERROR` |
| `key_test_and_save` | `{ secret, baseUrl, model, protocol }` | `TestResult` | 服务结果看 `kind`，配置变化时拒绝过期验证 |
| `key_clear` | `{}` | `void` | `DB_ERROR` |

```ts
interface WxDetect { available: boolean; wxVersion?: string; accountMasked?: string;
  storageRoot?: string; hasLocalRecord: boolean; lastOkReadAt?: IsoUtc;
  reason?: AppError; }
type TestKind = 'ok'|'auth'|'balance'|'network'|'badModel'|'unknown';
interface TestResult { ok: boolean; kind: TestKind; message: string; nextAction: string;
  latencyMs?: number; model?: string }
```

**群与选群**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `groups_discover` | `{}` | `GroupView[]` | `WX_*`（读不到时返回上次缓存） |
| `groups_list` | `{}` | `GroupView[]` | `DB_ERROR` |
| `groups_apply` | `{ selections: GroupSelection[] }` | `GroupView[]` | `INVALID_ARG` |
| `groups_purge_preview` | `{ groupId: string }` | `{ todos: number; messages: number; gaps: number; runs: number }` | `NOT_FOUND` |
| `groups_remove` | `{ groupId: string; purge: 'none'\|'derived'\|'all' }` | `{ removed: true; purged: { todos: number; messages: number } }` | `NOT_FOUND` `INVALID_ARG` |

> `groups_remove`（S16）：`purge='none'` 只停止后续读取与处理、保留已有待办；`'derived'` 清除原文、索引与衍生数据、保留手工待办；`'all'` 一并清除该群待办。**先调 `groups_purge_preview` 把影响范围显示给用户确认**，确认后才执行；同时停掉该群排队中的外发（`candidate.stage='dropped'`）。

```ts
interface GroupView { id: string; name: string; memberCount?: number; selected: boolean;
  paused: boolean; policy: 'all'|'taskOnly'|'intelOnly'|'paused';
  myAliases: string[]; coverage?: CoverageView }
interface GroupSelection { groupId: string; selected?: boolean; paused?: boolean;
  policy?: GroupView['policy']; myAliases?: string[] }
```

**读取与覆盖**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `read_start` | `{ trigger: 'manual'\|'scheduled'\|'boot'\|'backfill'; groupIds?: string[]; from?: IsoLocal; to?: IsoLocal }` | `{ runId: string }` | `WX_*` `INVALID_ARG`（运行中则返回同一 runId，不报错） |
| `read_cancel` | `{ runId: string }` | `void` | `NOT_FOUND` |
| `read_state` | `{}` | `ReadStateView` | — |
| `coverage_list` | `{}` | `CoverageView[]` | `DB_ERROR` |
| `import_fixture` | `{ path: string }` | `{ runId: string; count: number }`，内存校验，不写入业务库 | `INVALID_ARG`（格式不合规时带字段名） |

```ts
interface CoverageView { groupId: string; groupName: string; source: 'builtin'|'import'|'playback';
  coveredFrom?: IsoLocal; coveredTo?: IsoLocal; lastOkAt?: IsoUtc;
  lastError?: AppError; gaps: { from: IsoLocal; to: IsoLocal; reason: string }[] }
interface ReadStateView { running: boolean; runId?: string; trigger?: string;
  startedAt?: IsoUtc; totalGroups: number; doneGroups: number;
  perGroup: { groupId: string; groupName: string; phase: string; readTo?: IsoLocal;
              inserted: number; skipped: number; error?: AppError }[];
  pendingAnalysis: number }
```

**待办**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `todo_list` | `{ bucket?: Bucket; includeDone?: boolean; limit?: number; offset?: number }` | `{ items: TodoItem[]; total: number; counts: Record<Bucket, number>; overdueCount: number }` | `DB_ERROR` |
| `todo_get` | `{ id }` | `TodoDetail` | `NOT_FOUND` |
| `todo_complete` | `{ id; mode?: 'user'\|'confirmSuspected' }` | `TodoDetail` | `NOT_FOUND` `INVALID_ARG` |
| `todo_undo` | `{ id }` | `TodoDetail` | `NOT_FOUND`（不可撤销时 `INVALID_ARG`） |
| `todo_reopen` | `{ id }` | `TodoDetail` | `NOT_FOUND` |
| `todo_close` | `{ id }` | `TodoDetail` | `NOT_FOUND`（「直接关闭」，与完成区分统计） |
| `todo_postpone` | `{ id; preset?: '1h'\|'offWork'\|'tomorrowMorning'; until?: IsoLocal }` | `TodoDetail` | `INVALID_ARG`（两者都缺） |
| `todo_set_not_mine` | `{ id }` | `{ ruleId: string }` | `NOT_FOUND` |
| `todo_ignore_kind` | `{ id; scope: 'group'\|'account' }` | `{ ruleId: string; scope: string; affectedCount: number }` | `NOT_FOUND`（`affectedCount` 用于「先确认规则的影响范围」） |
| `todo_revoke_rule` | `{ ruleId }` | `void` | `NOT_FOUND` |
| `rules_list` | `{}` | `{ items: RejectRuleView[] }` | `DB_ERROR`（设置「身份与规则」列出全部拒绝/忽略规则，**含已撤销**，与 `todo_revoke_rule` 配套） |
| `todo_accept_transfer` | `{ id }` | `TodoDetail` | `NOT_FOUND` |
| `todo_reject_transfer` | `{ id }` | `TodoDetail` | `NOT_FOUND` |
| `todo_create_manual` | `{ title; dueAtLocal?; dueHasClock?; note? }` | `TodoDetail` | `INVALID_ARG`（标题空/超长>120） |
| `todo_update` | `{ id; patch: { title?; dueAtLocal?; dueHasClock?; ownerKind?; note?; pinToTop? } }` | `TodoDetail` | `NOT_FOUND` `INVALID_ARG`（`pinToTop:true` 用于 S11「把它放回首屏」：刷新 `last_action_at` 并清 `earlier` 沉底） |
| `todo_set_pinned_note` | `{ id; pinned: boolean }` | `TodoDetail` | `NOT_FOUND` |
| `todo_reorder` | `{ ids: string[] }` | `void` | `INVALID_ARG` |
| `todo_rebuild_from_message` | `{ messageId: number; title; dueAtLocal?; dueHasClock? }` | `TodoDetail` | `NOT_FOUND` `INVALID_ARG` |
| `todo_archive_before` | `{ beforeLocal: IsoLocal }` | `{ archived: number }` | `INVALID_ARG` |
| `todo_canned_text` | `{ id; kind: 'group'\|'urge' }` | `{ text: string }` | `NOT_FOUND`（剪贴板由前端插件写入） |

```ts
interface RejectRuleView {
  id: string;
  kind: 'not_mine_msg' | 'not_mine_pattern' | 'ignore_kind' | 'transfer_out';
  groupId?: string;            // 缺省 = 账号级
  groupName?: string;
  pattern?: string;            // kind='not_mine_pattern' 时的匹配表达式，原样回显供用户核对
  scope: 'single' | 'group' | 'account';
  createdAt: IsoUtc;
  revokedAt?: IsoUtc;          // 非空 = 已撤销（列表仍返回，界面置灰并允许查看）
}
```

> `rules_list` 返回全部规则、**含已撤销**：设置页需要让用户看到「这条规则曾经生效过、现在已撤销」，否则无法解释历史行为。撤销用 `todo_revoke_rule`（写 `revoked_at`，不删行）。

**消息（首轮最小）**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `msg_search` | `{ groupId?: string; from?: IsoLocal; to?: IsoLocal; keyword?: string; limit?: number; offset?: number }` | `{ items: MsgItem[]; total: number }` | `INVALID_ARG` |
| `msg_get` | `{ id: number }` | `MsgDetail` | `NOT_FOUND` |

```ts
interface MsgItem { id: number; groupId: string; senderName?: string; sentAtLocal: IsoLocal;
  text: string; textDecoded: boolean; isSystem: boolean; withdrawn: boolean;
  hasTodo: boolean }
interface MsgDetail extends MsgItem { senderId?: string; typeCode: number;
  quote?: { senderName?: string; text: string }; todos: { id: string; title: string }[] }
```

**灵动岛与窗口**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `island_state` | `{}` | `IslandView` | — |
| `island_layout` | `{ state: 'strip'\|'capsule'\|'panel'\|'toast'; anchor?: 'top'\|'left'\|'right'\|'bottom'; width?: number; height?: number; offset?: number }` | `void` | `INVALID_ARG`（尺寸越界时钳制，不报错） |
| `island_set_pinned` | `{ pinned: boolean }` | `void` | — |
| `island_set_mode` | `{ mode: 'island'\|'trayOnly' }` | `void` | — |
| `island_show_panel` | `{}` | `void` | — |
| `island_hide` | `{}` | `void` | — |
| `note_open` | `{ todoId }` | `void` | `NOT_FOUND` |
| `note_close` | `{ todoId }` | `void` | `NOT_FOUND` |
| `settings_open` | `{ section?: string }` | `void` | — |

```ts
interface IslandView { state: 'strip'|'capsule'|'panel'|'toast'; anchor: 'top'|'left'|'right'|'bottom';
  pendingCount: number; mineCount: number; followUpCount: number; confirmCount: number;
  overdueCount: number; reading: boolean; paused: boolean; modelPending: number;
  conn: 'ok'|'disconnected'|'unsupported'|'noKey'|'balance';
  topPriority: { kind: 'error'|'overdue'|'reading'|'todo'|'paused'|'empty';
                 text: string; tone: 'neutral'|'warn'|'danger' } }
```

**提醒与诊断**

| 命令 | 参数 | 返回 | 错误态 |
| --- | --- | --- | --- |
| `notify_pause` | `{ minutes?: number }` | `{ paused: boolean; until?: IsoUtc }` | — |
| `notify_resume` | `{}` | `{ paused: boolean }` | — |
| `notify_status` | `{}` | `{ paused: boolean; until?: IsoUtc; enabled: boolean }` | — |
| `diag_text` | `{}` | `{ text: string }` | — |

### 5.2 事件清单（Rust → Web，`emit`；前端 `listen`）

| 事件名 | 载荷 | 触发时机 |
| --- | --- | --- |
| `wp://todos-changed` | `{ reason: string; changedIds: string[]; counts: Record<Bucket, number> }` | 任何待办增删改后（合并批量，≤ 每 200ms 一次） |
| `wp://island-view` | `IslandView` | 状态优先级/计数变化 |
| `wp://read-progress` | `{ runId; perGroup: [...]; doneGroups; totalGroups }` | 每群阶段变化（节流 300ms） |
| `wp://read-finished` | `{ runId; ok: boolean; gaps: number; inserted: number }` | 读取结束 |
| `wp://coverage-changed` | `{ groups: string[] }` | 覆盖或缺口变化 |
| `wp://toast` | `{ todoId; title; dueText?: string; urgency: Urgency }` | 高时效提醒到达（岛内卡片） |
| `wp://usage-changed` | `{ todayCalls; monthCalls; pendingAnalysis: number }` | 调用模型后 |
| `wp://conn-changed` | `{ conn: IslandView['conn']; reason?: AppError }` | 微信/模型状态变化 |
| `wp://open-detail` | `{ todoId: string }` | **暂未启用（见下方说明）** —— 原设想为「托盘/通知点击要求打开详情」 |
| `wp://onboard-step` | `{ step: number }` | 首次引导步骤变化（设置窗口内自管，主用一致性） |

> **`wp://open-detail` 首轮暂未启用（2026-12-11 裁定）**：后端无合法发射点、前端不监听，**不计入已实现的事件契约**。
> - 原因：通知插件 `builder().show()` 无点击回调，拿不到 `todoId`；托盘「打开待办」的语义是**展开列表**，不是打开某条详情。没有真实触发源的「已声明契约」会在前后端对表时被误判成缺口。
> - 现状：清单内进入详情走 `IslandShell` 本地 `openDetail` 直调，不经事件；代码中仅保留「暂未启用」注释，非死代码。
> - 恢复条件：具备通知点击回调（拿到 `todoId`）或托盘子项需要定位单条时再接回。届时需同时补：契约表登记 + 后端发射点 + 前端 `EventMap`/`EVT` 条目 + `ipc_contract` 快照。
> - **本节有效事件为 9 条**（上表 10 行中 `wp://open-detail` 暂未启用）。

### 5.3 错误码 → 日常用语（`src/lib/labels.ts` 与 `error.rs` 双向同源）

| 码 | 界面文案（日常用语） | 唯一下一步 |
| --- | --- | --- |
| `WX_NOT_LOGGED_IN` | 请先打开并登录电脑版微信 | 登录后点「重新检测」 |
| `WX_VERSION_UNSUPPORTED` | 当前微信版本暂不支持 | 复制诊断信息发给管理员 |
| `WX_KEY_UNAVAILABLE` | 当前环境暂不支持自动读取微信记录 | 复制诊断信息发给管理员 |
| `WX_BLOCKED_BY_SECURITY` | 读取被系统安全软件拦截 | 复制诊断信息发给管理员（手工待办不受影响） |
| `WX_NO_LOCAL_RECORD` | 本机还没有这个群的记录 | 先在电脑版微信里打开该群，等同步后重试 |
| `MODEL_NO_KEY` | 还没有填写密钥 | 到「密钥与用量」粘贴密钥并点「测试」 |
| `MODEL_AUTH` | 密钥不对 | 重新复制密钥后再试 |
| `MODEL_BALANCE` | API 余额不足，请充值后重试 | 充值后点「重试待分析」 |
| `MODEL_RATE_LIMIT` | 识别服务太忙，稍后自动重试 | 无需操作，积压会自动补 |
| `MODEL_TIMEOUT` | 识别服务没有响应 | 稍后自动重试 |
| `QUOTA_LOCAL_CAP` | 已达到今日估算上限 | 调整上限或明天自动恢复 |
| `MODEL_BAD_OUTPUT` | 识别结果不可用，已转本地规则 | 无需操作，可点「重试待分析」 |

---

## 6. 程序调用流程（关键路径时序）

### 6.1 立即读取 → 去重 → 识别 → 待办落库 → 灵动岛刷新

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FE as IslandApp(前端)
    participant IPC as ipc/cmd_read
    participant RS as runtime/read_service
    participant SC as runtime/scheduler
    participant SRC as datasource/wechat (内置只读)
    participant DB as store (SQLite)
    participant AN as pipeline/analyze
    participant MD as pipeline/model_client
    participant IS as platform/windows + notify
    participant EV as runtime/events

    U->>FE: 点击「立即读取」/ 托盘菜单
    FE->>IPC: read_start({trigger:'manual'})
    IPC->>SC: acquire(groupIds)
    SC->>SC: 若运行中 → 复用 runId 直接返回
    SC->>DB: insert scan_run(status=running)
    SC-->>IPC: runId
    IPC-->>FE: {runId}
    FE->>FE: 进入「正在读取」态（状态灯=reading）

    RS->>DB: 读 chat_group(selected=1,paused=0) + scan_coverage.cursor
    RS->>SRC: detect() → SourceStatus
    alt 微信不可用 / 版本不支持 / 无密钥
        SRC-->>RS: Err(WX_*)
        RS->>DB: 更新 scan_coverage.last_error_*
        RS->>EV: emit conn-changed / read-finished{ok:false}
        EV-->>FE: 显示日常用语 + 唯一下一步
    else 可读
        loop 每个群
            RS->>SRC: read(ReadRequest{from: cursor-5min, to: now})
            SRC->>SRC: 稳定快照 → WAL 提交边界 → 逐页认证解密 → 分片提取
            SRC-->>RS: SourceBatch{messages, gaps}
            RS->>DB: INSERT msg ON CONFLICT(dedupe_key) DO NOTHING（统计 inserted/skipped）
            RS->>DB: 写 coverage_gap + 暂存 cursor（不提交）
            RS->>AN: enqueue(messages → candidate.status=queued)
            opt 该群本批全部落库成功
                RS->>DB: 提交 cursor_utc/cursor_server_id 前移
            end
            RS->>EV: emit read-progress{phase=Persist/Done}
            EV-->>FE: 更新已读范围与未读完的群
        end
        RS->>AN: run_batches()
        AN->>MD: analyze(Context)（prefilter 后）
        alt 模型成功
            MD-->>AN: ModelOutput
            AN->>AN: validate(output) 结构校验
            alt 校验通过
                AN->>DB: 落地 todo + todo_source + todo_event（合并/改期/转派规则见 3.2）
            else 校验失败
                AN->>DB: candidate.stage=failed, error=MODEL_BAD_OUTPUT
            end
        else 超时/限流/余额/本机上限
            MD-->>AN: Err(MODEL_*)
            AN->>DB: candidate 保持 queued（等待恢复）
            AN->>AN: 本地降级：仅「明确@本人且含时间」生成 todo，model_confirmed=0
        end
        AN->>DB: 更新 usage_counter、candidate.stage
        RS->>DB: scan_run.status=ok|partial
        RS->>EV: emit read-finished + todos-changed + usage-changed
        EV->>IS: 重算 IslandView，必要时 resize(strip→capsule)
        IS->>FE: emit island-view
        FE->>FE: 丝滑过渡到轻胶囊（若为 0 条 → 静默细条）
    end
```

### 6.2 完成 / 撤销 / 改期

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FE as Panel/TodoRow
    participant IPC as ipc/cmd_todo
    participant DM as domain/todo_rules + merge
    participant DB as store/todo_repo
    participant EV as runtime/events
    participant IS as platform/windows

    Note over U,FE: 勾选完成
    U->>FE: 点击勾选
    FE->>FE: 乐观更新 + 显示撤销条（滚动与焦点保持）
    FE->>IPC: todo_complete({id, mode:'user'})
    IPC->>DM: can_complete?
    DM->>DB: 事务：status=done, done_at, done_by=user, last_action_at
    DM->>DB: insert todo_event(kind=complete)
    DM-->>IPC: TodoDetail
    IPC->>EV: emit todos-changed
    EV->>IS: 若 0 条待办 → 收缩为细条
    IPC-->>FE: TodoDetail（失败则回滚乐观更新 + 显示原因）

    Note over U,FE: 撤销
    U->>FE: 点撤销条
    FE->>IPC: todo_undo({id})
    IPC->>DM: 读取最近 complete 事件
    DM->>DB: status=open, done_at=NULL, insert todo_event(kind=undo)
    IPC-->>FE: TodoDetail

    Note over U,FE: 推迟（不改截止时间）
    U->>FE: 推迟 → 「1 小时后」
    FE->>IPC: todo_postpone({id, preset:'1h'})
    IPC->>DM: 计算 postpone_until = now+1h；due_* 不变
    DM->>DB: 更新 postpone_until_utc/remind_at_utc, todo_event(postpone)
    DM-->>IPC: TodoDetail

    Note over U,FE: 改期（模型带来的时间变化）
    U->>FE: 详情看到「改期证据」
    FE->>IPC: todo_get({id})
    IPC-->>FE: sources 含 primary + reschedule 两条原话
```

### 6.3 托盘显式退出（必须停止调度、无残留）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant TR as platform/tray
    participant LB as lib.rs RunEvent
    participant SC as runtime/scheduler
    participant RS as runtime/read_service
    participant WN as platform/windows
    participant EV as runtime/events

    U->>TR: 右键托盘 → 退出
    TR->>LB: app.exit(0)（绕过 ExitRequested 拦截）
    LB->>SC: shutdown() → 取消 timer + 取消在飞读取（read_cancel）
    SC->>RS: await cancel_join(≤3s)
    RS->>RS: 回滚未提交 cursor，scan_run.status=cancelled
    LB->>WN: 逐个 close island / toast / note-* / settings
    LB->>EV: 停止事件发送
    LB-->>U: 进程退出（无残留窗口/线程/端口）

    Note over U,LB: 关闭设置窗口 ≠ 退出
    U->>WN: 点设置窗口 X
    WN->>LB: WindowEvent::CloseRequested → api.prevent_close(); hide()
    LB-->>U: 托盘与灵动岛继续工作
```

### 6.4 首次分步引导

```mermaid
sequenceDiagram
    autonumber
    actor U as 新成员
    participant ST as SettingsApp/Onboarding
    participant IPC
    participant RS as read_service
    U->>ST: 首次启动 → Step1 看示例
    ST->>IPC: todo_create_manual({title:'【示例】…', note:'示例数据'})
    U->>ST: Step2 连接微信 → 检测
    ST->>IPC: wx_detect()
    IPC-->>ST: WxDetect{available/reason}
    U->>ST: 确认账号风险提示
    ST->>IPC: cfg_patch({privacy:{wxRiskAccepted:true}})
    U->>ST: Step3 粘贴密钥 → 测试
    ST->>IPC: key_test_and_save({secret,baseUrl,model,protocol})
    IPC-->>ST: TestResult{kind: ok|auth|balance|network}
    U->>ST: Step4 选群 + 确认本人昵称 + 首读范围(3天)
    ST->>IPC: groups_discover() → groups_apply(selections)
    U->>ST: 开始读取
    ST->>IPC: read_start({trigger:'manual', from: now-3d})
    ST->>IPC: read_state() 轮询 + listen(read-progress)
    IPC-->>ST: perGroup 进度
    U->>ST: Step5 打开待办
    ST->>IPC: island_show_panel()
    ST->>IPC: todo_list({bucket:'mine'})
    IPC-->>ST: 结果（旧事项按天折叠，提供「归档今天之前的」）
```

---

## 7. 依赖包清单（固定版本）

**Rust（`src-tauri/Cargo.toml`）**
```toml
[build-dependencies]
tauri-build = { version = "=2.8.0", features = [] }

[dependencies]
tauri = { version = "=2.13.0", features = ["tray-icon", "image-png"] }
tauri-plugin-notification = "=2.8.1"
tauri-plugin-window-state = "=2.5.1"
tauri-plugin-single-instance = "=2.5.5"
tauri-plugin-dialog = "=2.9.0"
tauri-plugin-clipboard-manager = "=2.5.0"
serde = { version = "=1.0.230", features = ["derive"] }
serde_json = "=1.0.157"
chrono = { version = "=0.4.46", features = ["serde", "clock"] }
rusqlite = { version = "=0.32.1", features = ["bundled"] }
aes = "=0.8.4"
cbc = { version = "=0.1.2", features = ["alloc"] }
hmac = "=0.12.1"
sha2 = "=0.10.9"
pbkdf2 = "=0.12.2"
zstd = "=0.13.3"
reqwest = { version = "=0.12.24", default-features = false, features = ["json", "native-tls", "gzip", "http2", "stream"] }
futures-util = "=0.3.31"     # 消费 SSE 流（bytes_stream + StreamExt）
tokio = { version = "=1.54.1", features = ["rt-multi-thread", "macros", "sync", "time"] }
thiserror = "=2.0.21"
uuid = { version = "=1.18.1", features = ["v4"] }
md-5 = "=0.10.6"            # 生成 Msg_<md5(group)> 表名，与上游一致
windows = { version = "=0.61.3", features = [
  "Win32_Foundation", "Win32_UI_WindowsAndMessaging",
  "Win32_Graphics_Dwm", "Win32_Security_Cryptography" ] }
window-vibrancy = "=0.6.0"   # 可选，失败自动降级
tracing = "=0.1.43"
tracing-subscriber = "=0.3.20"
```
> 说明：`rusqlite 0.32.1` 是回归验证过的版本；如后续要升到 0.4x，必须先重跑 `cargo test` 与 `bundled` 编译验证，不允许“顺手升级”。`windows` 版本若与 tauri 依赖的 `windows` 版本冲突导致重复编译，允许降低到与 tauri 相同的次版本，但必须在 `Cargo.toml` 注释里记原因。

> **SSE 实现的两种等价形态（2026-12-11 裁定，二者均合规）**
> - **形态 1（本节原列）**：`reqwest` async + `bytes_stream()` + `futures-util`，`async` 命令内驱动。
> - **形态 2（实际采用）**：`reqwest::blocking` + `BufReader::lines()`，在专用后台线程内逐行读取；命令层只入队并立即返回。features 用 `blocking`（`stream` 可留可去，`blocking` 下非必需）。
> 判合规的**硬条件**（形态 2 必须同时满足，否则退回形态 1）：
> 1. 阻塞调用**只能**发生在后台线程（`std::thread::spawn` 的读取线程 / 专用分析 worker），**不得**在任何 `#[tauri::command]` 体内直接发起——Tauri 的同步命令在主线程执行，网络阻塞会卡住原生侧交互；需要就地阻塞的命令必须改成 `#[tauri::command(async)]` 或 `async fn`。
> 2. 客户端必须设总超时（`ClientBuilder::timeout`），超时映射 `MODEL_TIMEOUT`；长流另有累计超时兜底。
> 3. 退出流程**不得 join** 该后台线程（否则 20s 超时会把「显式退出」拖住）；线程为 detached，进程退出即回收。
> 4. 字节级行为仍以 **3.8 节**为准：逐行、忽略空行与 `:` 注释、`trim` 掉 `\r`、`data:` 前后允许无空格、`[DONE]` 结束、单帧非法 JSON 跳过、流结束后对完整拼接串**一次性**解析、非 SSE 整包兜底。
> 备注：`blocking` 模式下 tokio 仍会被 reqwest 传递引入（见 `Cargo.lock`），因此「形态 2 更省依赖」只成立在**直接依赖与手写流解析**层面，不是运行时体积的实质差异——这不影响裁定，仅避免后人误信。

**Web（`package.json`）**
```json
{
  "dependencies": {
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "@tauri-apps/api": "2.13.0",
    "@tauri-apps/plugin-notification": "2.8.1",
    "@tauri-apps/plugin-window-state": "2.5.1",
    "@tauri-apps/plugin-dialog": "2.9.0",
    "@tauri-apps/plugin-clipboard-manager": "2.5.0",
    "lucide-react": "1.90.0"
  },
  "devDependencies": {
    "vite": "8.4.2",
    "@vitejs/plugin-react": "6.3.1",
    "typescript": "5.9.3",
    "@types/react": "19.3.3",
    "@types/react-dom": "19.3.0",
    "@tauri-apps/cli": "2.13.0"
  }
}
```

**脚本约定**
```json
{ "scripts": {
  "dev": "vite",
  "build": "tsc -b && vite build",
  "mock": "VITE_USE_MOCK=1 vite --port 5173",
  "tauri": "tauri",
  "app:dev": "npm run build && tauri dev",
  "app:build": "npm run build && tauri build --bundles nsis",
  "test:fe": "node --test"    // 仅契约快照与纯函数；组件级手测为主，不引入重型测试栈
} }
```

---

## 8. 有序任务列表（供主代理下发给工程师与前端工程师）

> 硬约束：**共 5 个任务**。每个任务 ≥3 个相关文件，按功能模块分组，配置文件不进独立任务。

### T01 · 项目基础设施与工程骨架（P0，无依赖，先做）

- **产物文件**：`package.json`、`package-lock.json`、`vite.config.ts`、`tsconfig.json`、`tsconfig.node.json`、`index.html`、`src/main.tsx`（占位壳）、`src-tauri/Cargo.toml`、`src-tauri/build.rs`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/icons/*`（含必需的 `icon.ico`）、`src-tauri/src/main.rs`、`src-tauri/src/lib.rs`（最小可启动：托盘 + island 窗口显示 `Hello`）、`src-tauri/resources/preset.json`、`.env.sample`（**仅键名 `WEPULSE_API_KEY`，无值**）、`src/styles/tokens.css`、`src/styles/base.css`、`.gitignore`（已重建，勿覆盖）、`THIRD-PARTY-NOTICES.md`
- **`preset.json` 内容约定（唯一定义）**：
  ```json
  { "baseUrl": "https://aiping.cn/api/v1",
    "model": "Hy4-Flash",
    "timeoutMs": 20000,
    "pricingMicroPer1kIn": 0, "pricingMicroPer1kOut": 0 }
  ```
  **只含服务地址与模型名（及超时/价目），绝不含密钥**；密钥解析走第 11A 节 `resolve_credential()`，不得在 `preset.json` 留任何占位密钥字段。
- **验收标准**
  1. `npm ci && npm run build` 成功，`dist/index.html` 存在；
  2. `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc` 成功；
  3. `npm run tauri dev` 能起真实 Windows 窗口（透明、无边框、置顶、不进任务栏）与托盘图标；
  4. `tauri.conf.json` 里 `bundle.targets=["nsis"]`、`frontendDist="../dist"`、`beforeBuildCommand="npm run build"`；
  5. 托盘「退出」能真正结束进程（任务管理器无残留）；
  6. `preset.json` 的 `baseUrl` = `https://aiping.cn/api/v1`、`model` = `Hy4-Flash`，且**文件中不含任何密钥字段/值**（`grep -iE "key|token|secret|sk-"` 无命中，`WEPULSE_API_KEY` 除外——它只允许出现在 `.env.sample` 的键名位置）。
- **风险提示（已实测）**：缺 `icons/icon.ico` 时 `tauri-build` 直接失败；`frontendDist` 目录不存在时 `generate_context!` 宏 panic。所以**先 `npm run build` 再 `cargo check`**。

### T02 · 存储层 + 数据源 + 微信只读读取器（P0，依赖 T01，Rust）

- **产物文件**：`src/store/*`（8 个文件）、`src/domain/model.rs`、`src/datasource/mod.rs`、`src/datasource/playback.rs`、`src/datasource/json_import.rs`、`src/datasource/wechat/*`（8 个文件含 `README.md`）、`src/platform/win32.rs`（先落 DPAPI 部分）、`fixtures/playback/*.json`、`fixtures/wechat/*`、`tests/reader_fixture.rs`、`tests/store_migration.rs`
- **验收标准**
  1. `schema.rs` 建库 + `user_version=1` 迁移可重复执行；`cargo test store_migration` 通过；
  2. `MessageSource` 三个实现（builtin/import/playback）产出同一 `RawMessage` 结构，同一夹具走三条路径后 `dedupe_key` 集合完全一致；
  3. 读取器对照夹具通过：合成明文 SQLite 夹具 → `extract` 输出与 `fixtures/wechat/expected.json` 逐字段一致（消息数、id、时间、发送人、文本、`text_decoded`）；
  4. WAL 校验单测覆盖：正常提交链、`partial_frame`、`stale_salt`、`checksum_mismatch` 四种结局；
  5. `PageCipher` 单测覆盖：正确密钥解密成功、错误密钥触发 `Page authentication failed`、非 4096 页报错；
  6. 未登录/无 `xwechat_files`/无密钥时 `detect()` 返回 `available:false` + 正确 `ErrCode`，**不 panic、不重试**；
  7. `keysource.rs` 明确记录「本机密钥获取不可用」的结论并返回 `WX_KEY_UNAVAILABLE`；`README.md` 含 MIT 署名与上游提交号。
- **禁止**：修改 `E:/Desktop/work/WxProject` 下任何文件；把真实聊天内容或密钥写入仓库。

### T03 · 识别管线 + 业务规则 + 运行时/IPC/窗口托盘（P0，依赖 T02，Rust）

- **产物文件**：`src/pipeline/*`（6 个）、`src/domain/`（`timeparse.rs`、`attribution.rs`、`merge.rs`、`todo_rules.rs`、`notify_rules.rs`）、`src/runtime/*`（5 个）、`src/ipc/*`（9 个）、`src/platform/windows.rs`、`src/platform/tray.rs`、`src/platform/notify.rs`、`src/error.rs`、`src/config.rs`、`src/state.rs`、`src/lib.rs`（补全注册）、`tests/domain_timeparse.rs`、`tests/domain_merge.rs`、`tests/domain_rules.rs`、`tests/pipeline_degrade.rs`、`tests/ipc_contract.rs`
- **验收标准**
  1. **第 5 节全部命令可调用**，`tests/ipc_contract.rs` 用序列化快照锁定 DTO 字段名（防与前端漂移）；
  2. 时间解析：第 3.7 节表达式表全通过（含「明天上午十点前」相对消息日期、「下班前」→18:00、「上班前」→09:00、「明早」→次日 09:00、「周三」跨周、「尽快」→今天无钟点）；
  3. 合并/改期/拆条/转派/撤回：`tests/domain_merge.rs` 覆盖 A3、A4、S10 全部断言；
  4. 状态机与沉底：过期置顶、7 天沉底、30 天保留、`sort_key` 单调性；
  5. 识别通道：**默认真实流式调用**（`OpenAiCompat` + SSE，端点/模型来自 `preset.json`）；`MockModel` 仅在测试里被显式注入（`WEPULSE_MODEL=mock` 或测试构造），**不得**作为「密钥缺失」时的运行时兜底。模拟超时/限流/余额/本机上限 → 进「待分析」+ 本地规则降级标注 `modelConfirmed=false`；恢复后顺序重放并合并；
  6. 密钥：`resolve_credential()` 三态（env > dpapi > none）单测覆盖，且 **env 优先级命中时不覆盖 DPAPI 已存值**；
  7. 灵动岛四态：`island_layout` 改变真实窗口尺寸与位置；`strip/capsule/panel/toast` 四态可被手工触发；全屏让位与最大化不让位的判定函数有单测（注入矩形）；
  8. No-Activate：新待办到达时前台窗口焦点不变（真机验证，记录窗口标题变化）；
  9. 托盘六项全部有真实入口；关闭设置窗口后进程存活；托盘「退出」后无残留进程；
  10. `diag_text` 输出中不含群名、聊天原文、密钥（单测断言关键词不出现）。

### T04 · Web 灵动岛四态 + 待办清单/详情/操作（P0，依赖 T01；契约可用 mock 与 T02/T03 并行）

- **产物文件**：`src/router.tsx`、`src/ipc/contract.ts`、`src/ipc/client.ts`、`src/ipc/mock.ts`、`src/ipc/events.ts`、`src/state/store.tsx`、`src/state/queries.ts`、`src/island/*`（6 个）、`src/components/TodoList.tsx`、`TodoRow.tsx`、`TodoDetail.tsx`、`GroupTabs.tsx`、`QuickAdd.tsx`、`PostponeMenu.tsx`、`ConfirmPair.tsx`、`StatusLamp.tsx`、`UndoBar.tsx`、`EmptyState.tsx`、`ReadProgress.tsx`、`src/lib/format.ts`、`src/lib/labels.ts`、`src/styles/island.css`
- **验收标准**
  1. `VITE_USE_MOCK=1 npm run dev` 浏览器内可独立走完：细条 → 悬停 200ms → 胶囊 → 点击 → 面板 → 详情 → 完成 → 撤销 → 推迟；
  2. 状态优先级纯函数 `statusPriority.ts` 单测：异常 > 过期 > 读取中 > 待办数 > 已暂停；0 条无异常 → `strip`；
  3. `island_layout` 在四态切换时被正确调用（尺寸与 anchor 一致），DOM 过渡不抖动；
  4. 锁定展开（图钉）后失焦不收起；未锁定时点外部/`Esc` 收起，编辑中保留草稿；
  5. 长中文标题（>40 字）单行省略 + tooltip；过期事项显示「已过期 X 小时」；
  6. `prefers-reduced-motion` 下退化为直接切换但仍显式可读；
  7. 键盘可用但不强求：`Esc` 收起、`↑↓` 切换、`Enter` 打开（快捷键仅加速）。
- **并行约定**：本任务的 `contract.ts` 与第 5 节完全一致；`client.ts` 通过 `VITE_USE_MOCK` 切换后端，切真实后端时**不改组件**。

### T05 · Web 设置/首次引导/降级状态 + 历史补建 + 集成收尾（P0，依赖 T01；与 T04 可并行）

- **产物文件**：`src/settings/SettingsShell.tsx`、`src/settings/onboarding/*.tsx`（5 个）、`src/settings/sections/*.tsx`（6 个）、`src/components/DiagnosticCopy.tsx`、`src/components/MessageBrowser.tsx`、`src/note/NoteApp.tsx`、`src/lib/clipboard.ts`、`src/styles/settings.css`、`src/main.tsx`（多窗口路由收尾）、`README.md`（启动/测试/打包实测命令）、`docs/DEVELOPMENT.md`（追加实测命令）
- **验收标准**
  1. 五步引导可完整走通、可返回修改、中途关闭后从未完成步骤继续（`cfg.onboardStep` 持久化）；
  2. 密钥测试四种结果（可用/密钥不对/余额不足/网络不通）各有独立文案与唯一下一步；
  3. 无微信/无密钥/无 API 时，界面显示日常用语 + 「复制诊断信息」，**不出现技术术语**（`模型`/`Token`/`数据库` 等词在用户可见文案中不出现，单测或 grep 断言）；
  4. 选群列表支持搜索、勾选、暂停、本人昵称；首读范围默认 3 天；首读后旧事项按天折叠 + 「归档今天之前的」一键生效；
  5. **移除群（S16）**：先显示影响范围（待办/原文/衍生数据/排队外发）→ 用户确认后执行；移除后新消息不再读取，其余群照常，设置里能看到最终处理范围；
  6. `MessageBrowser` 可按群+时间浏览原话，并「补建为待办」后该待办进入合并与去重（重读不重复）；
  7. Pin 便签窗口：单条待办、同步更新、明确关闭、不因失焦收起、不进任务栏；
  8. 设置窗口关闭不退出进程；仅托盘模式下清单仍可从托盘打开；
  9. 全链路真机复核：`回放` 数据跑通 S01、S03–S12、S15–S17、S25 软件侧；证据分别标记「自动化测试 / 回放验证 / Windows 窗口实测」。

**可并行标记**
- T02 与 T04、T05 **完全可并行**（前端用 mock，契约不变）。
- T03 依赖 T02；T04 与 T05 之间可并行（建议同一前端工程师按 T04 → T05 顺序，另一人可接手 T05）。
- 关键路径：`T01 → T02 → T03 → 集成`。前端不在关键路径上。

---

## 9. 共享知识与跨文件约定（工程师必须遵守）

### 9.1 命名与序列化
- Rust 结构字段 `snake_case`，DTO 一律 `#[serde(rename_all = "camelCase")]`。TS 侧 `camelCase`。
- 枚举序列化用 `#[serde(rename_all = "camelCase")]`，**不用**数字判别值（防止前后端错位）。
- **枚举的存储值也一律 camelCase**（如 `followUp`、`confirmPending`、`suspectDone`），即**数据库列值 = JSON 值 = TS 联合类型字面量**，中间**不加映射层**。只有列名本身是 `snake_case`。
- 命令名 `snake_case`；事件名 `wp://kebab-case`。
- 数据库列 `snake_case`；ISO 时间列统一后缀 `_utc` 或 `_local`（本地 ISO 也放 `_local`）。

### 9.2 时间基准
- 入库同时写 UTC 与本地 ISO；**比较只用 UTC**，显示只用本地。
- 相对时间基准 = 消息 `sent_at` 的本地日期（不是 now）。
- 时区取 Windows 本地时区；`chrono::Local`。

### 9.3 去重键（唯一定义，不得另立）
- 消息：`s:<server_id>` 或 `l:<source>:<group_id>:<local_key>`。
- 待办：`dedupe_hash = sha256(normalize(group_id) | owner_kind | normalize(title))`，`normalize` 去掉标点与空白并小写。
- 通知：`todo:<todo_id>:<event>`。

### 9.4 脱敏规则（诊断与日志）
- 绝不输出：API 密钥、数据库密钥、群名、聊天原文、完整微信号。
- 微信号脱敏：保留前 2 字符 + `***`。
- 群以 `group#<序号>` 表示，序号由诊断生成时的排序决定，不落库。
- 复用群迹 `redact` 正则集（`sk-`、`key=`、`aeskey`、`bearer` 等）用于日志。

### 9.5 文案与用词
- 用户可见文案集中在 `src/lib/labels.ts` 与 Rust `error.rs`，**同一码同一句**。
- 禁用术语（用户可见）：模型、Token、API、数据库、SQLite、进程、端口、解密、密钥（对成员说「密钥」是可以的，因 PRD 明确「成员只粘贴自己的密钥」，但不对成员说「Token/AES/DPAPI」）。
- 每个错误只给**一个**下一步。

### 9.6 状态与事件顺序
- 任何写操作：先落库提交 → 再 emit 事件 → 再返回结果（前端乐观更新失败时以事件为准回滚）。
- `todos-changed` 节流 ≤ 200ms 合并；`read-progress` 节流 ≤ 300ms。

### 9.7 微信只读边界（硬红线）
- 只读：不写微信文件、不发送消息、不读进程内存、不修改注册表。
- 快照必须复制到 `%LOCALAPPDATA%\wepulse\work\snapshot-<uuid>\`，且与源目录**不重叠**（`ensure_separate` 语义）。
- 每次读取新建快照目录，不复用旧快照宣称最新。
- 源数据根与工作根互相包含 → 立即报错，不继续。

### 9.8 权限与授权
- 群内容外发模型：首次配置告知一次（`privacy.modelNoticeAccepted`），不逐条确认。告知文案需包含实际服务地址与模型（`https://aiping.cn/api/v1`、`Hy4-Flash`），以及「发送字段 = 消息正文、发言人、时间、必要前后文」。
- 外发范围硬约束：只发已选且未暂停群的成员消息；私聊、未选群、暂停群**一律不发**；发送前再过一次 `prefilter`。
- 语音/OCR/链接/飞书/邮件：首轮不做，**不要**顺手实现。
- 密钥：见第 11A 节，任何情况下不得外发、落盘明文、写日志或回显。

---

## 10. `.gitignore` 重建结果（本次已落地）

文件：`E:/Desktop/work/WeChatHelper/.gitignore`（覆盖 `node_modules/`、`target/`、`**/target/`、`dist/`、`src-tauri/gen/`、`.workbuddy/`、`*.local`、`keys.json`、`secrets.json`、`credentials.json`、`*.db`/`*.db-wal`/`*.db-shm`、`snapshots/`、`work/`、`*.log`、`bundle/`、`*.msi`、`*.nsis.zip`、`coverage/`、`playwright-report/`、`test-results/` 等），并保留合成夹具可入库：

```gitignore
!fixtures/
!**/fixtures/**
!**/fixtures/**/*.db
!**/fixtures/**/*.json
```

**实测验证**（`git check-ignore`）

| 路径 | 结果 |
| --- | --- |
| `node_modules/x` | IGNORED |
| `target/debug/a` | IGNORED |
| `src-tauri/target/a` | IGNORED |
| `dist/index.js` | IGNORED |
| `.workbuddy/agent-log.txt` | IGNORED |
| `keys.json` / `secrets.json` / `foo.local` / `app.db` | IGNORED |
| `tests/fixtures/msg.db` | **可入库**（预期） |
| `docs/IMPLEMENTATION-DESIGN.md` | 可入库 |

`git status --short` 在重建后只剩 `?? .gitignore`（此前误报的 `?? .workbuddy/` 已消失）。

---

## 11. 已知风险与降级预案

| ID | 风险 | 等级 | 现状与实测 | 降级预案（已定，不需再讨论） |
| --- | --- | --- | --- | --- |
| R1 | MSVC 编译器缺失，Tauri 无法构建 | **已消除** | 实测 `D:\dev-tools\vs-buildtools` 含 MSVC 14.44 + `cl.exe 19.44`；`rc.exe`（SDK 10.0.22621）存在；cargo 经 `vswhere` 自动定位 | 若换机器缺工具：仅允许 `winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`；失败则记录阻塞，改用 `stable-x86_64-pc-windows-gnu`（需同时移除 `rusqlite bundled` 依赖的 MSVC 假设并验证，属高风险兜底，非首选） |
| R2 | Tauri 2.13 在本机 rustc 1.100 上编译失败 | **已消除** | 完整 `cargo check`（tauri + 3 插件 + rusqlite + tray-icon feature）通过 | 若换版本后失败：回退 `tauri = "=2.12.7"`，`tauri-build = "=2.7.6"`（已验证同族可编） |
| R3 | 微信数据库密钥获取条件不具备 | **高（未消除）** | 本机有 `Weixin 4.2.0.53` 但尚无可交付的数据库访问方案，无法端到端验证真实读取 | **首轮按既定降级交付**：① 只读读取器完整实现并用合成夹具对照（含 WAL/解密/提取单测）；② `detect()` 返回 `WX_KEY_UNAVAILABLE`，UI 显示「当前环境暂不支持自动读取微信记录」+「复制诊断信息」；③ 规则闭环用隔离测试，设置里的标准 JSON 只做内存校验；④ 在 `keysource.rs` 与 `wechat/README.md` 记录一次清晰的技术阻塞结论，**不再重复探测** |
| R4 | 真实识别服务可用性与密钥来源 | **已消除（真实服务已验证）** | **已验证真实服务可用**：端点 `https://aiping.cn/api/v1/chat/completions`，模型 `Hy4-Flash`，OpenAI 兼容 **SSE 流式**；2026-12-11 23:48 用本机 `urllib` 实测 **HTTP 200 且返回正常文本**。密钥值不入库、不入文档、不回显 | **默认识别通道 = 真实 OpenAI 兼容流式调用**（`OpenAiCompatClient`，走 `preset.json` 的地址与模型）。**仅当**无密钥 / 超时 / 限流 / 余额不足 / 达到本机估算上限时，进入 S17 的「待分析队列 + 本地规则降级（明确 @本人且含时间，标注未经模型确认）+ 恢复后按序合并」。`MockModel` **保留为自动化测试夹具**（覆盖 S01/S03/S04/S06/S10 场景），**不再是产品默认策略**、不再作为「无密钥时」的产品行为。密钥来源优先级见第 11A 节。 |
| R5 | 打包：WiX 未安装，`msi` 会失败 | **中** | `%LOCALAPPDATA%\tauri\NSIS-3.13` 已缓存，WiX 无 | `bundle.targets = ["nsis"]`，只出 NSIS 安装包；首轮不追求签名（S25 说明里解释未签名原因） |
| R6 | `rusqlite`/`zstd` 的 C 编译在别的机器上失败 | 低 | 本机通过（`cc` → `cl.exe`） | 换机后若 `cc` 找不到 `cl`：设置 `LIBSQLITE3_SYS_USE_PKG_CONFIG=0` 无效时，用 `vswhere` 输出的路径设置 `VCINSTALLDIR` 后重试一次；仍失败则该子项记录阻塞并跳过（不重复重试） |
| R7 | 误用 GNU target 导致链接诡异错误（Git Bash 的 `/usr/bin/link.exe` 会遮蔽 MSVC link） | 中 | 已观察到 `/usr/bin/link.exe` 存在（coreutils 的 `link`，非 MSVC） | **构建命令固定显式写 `--target x86_64-pc-windows-msvc`**；不要调用裸 `link`；不要 `rustup default gnu` |
| R8 | 前端与后端 DTO 漂移 | 中 | — | `tests/ipc_contract.rs` 序列化快照 + `src/ipc/contract.ts` 单点定义；T03 与 T04 完成时做一次字段对表 |
| R9 | 全屏让位判定误判（把最大化当成全屏） | 中 | 算法已确定（工作区 vs 完整边界） | 判定函数纯化 + 注入矩形单测；真机用「浏览器最大化」「PPT 放映」「视频全屏」三个场景各验一次，记录证据 |
| R10 | No-Activate 失效导致抢焦点 | 中 | 需真机验证 | 若 `WS_EX_NOACTIVATE` 在 WebView2 下仍抢焦点：退化为「显示后立即把焦点还给原窗口」（`SetForegroundWindow(prev_hwnd)`），并在 CHANGELOG 记录限制 |
| R11 | `windows` crate 与 tauri 内部版本冲突导致重复编译/类型不匹配 | 低 | 未验证 | 优先复用 `tauri::window` 已有的 Win32 句柄 API；确需 `windows` crate 时对齐 tauri 的次版本，冲突则降级为 `windows-sys` 直接 FFI |

---

## 11A. 密钥来源优先级（`pipeline::model_client::resolve_credential`）

识别服务的 API 密钥按以下**固定优先级**解析，实现为一个函数，三处（测试、真实调用、设置页状态）共用，不得各写一套：

| 优先级 | 来源 | 使用场景 | 读法 | 是否落盘 |
| --- | --- | --- | --- | --- |
| ① | **运行时环境变量 `WEPULSE_API_KEY`** | 开发与自动化验证期（启动进程时从本机 `.env` **在内存中注入**，进程退出即消失） | `std::env::var("WEPULSE_API_KEY")`，仅当非空且长度 ≥ 8 时采用 | **不落盘**、不进数据库、不写日志、不回显 |
| ② | **Windows DPAPI 保护存储** | 生产路径（成员在设置向导第 3 步粘贴后保存） | 密文文件 `%APPDATA%\com.wepulse.desktop\credential.bin`，`CryptProtectData`/`CryptUnprotectData`（当前用户作用域） | 只存**密文**；明文仅存在于进程内存 |
| ③ | **两者皆无** | 首次使用 / 已清除 | `resolve_credential()` 返回 `None` | — |

**行为约定**
- ① 命中时不读写 DPAPI，**不覆盖**用户已保存的 ②；两者同时存在时以 ① 为准，并在 `key_status` 返回 `source: "env"`，设置页显示「当前使用开发环境注入的密钥」中性提示，**不显示密钥任何字符**。
- ③ 命中时 `ModelClient` 不构造真实客户端：`key_status` 返回 `present:false`，`key_test_and_save` 返回 `MODEL_NO_KEY`，界面按 S02 第 3 步给出唯一入口（粘贴密钥 → 测试）。
- 优先级只在**启动时与 `key_test_and_save` 后**判定一次，结果缓存在 `AppState`；改环境变量需重启进程（测试脚本自行重启，不做热加载）。

**红线（工程师必须遵守，测试需断言）**
- 密钥**不得**出现于：源码与注释、`preset.json`、`fixtures/**`、任何测试与快照、日志（`tracing`）、`diag_text()` 输出、错误 `detail` 字段、`git` 仓库任何文件（含历史）、前端 `localStorage`/`sessionStorage`、`window` 全局变量、URL/query、剪贴板。
- 日志与诊断中出现的密钥形态一律经 `redact()` 替换为 `[REDACTED_KEY]`；`diag_text()` 单测断言输出中不含密钥前缀、不含密钥长度片段。
- `.env` 已在 `.gitignore` 中；仓库只允许提交 `.env.sample`（仅键名，无值）。
- 违反上述任一条视为交付不合格，需回退该提交。

---

## 12. 待明确事项（仅真实阻塞）

| # | 事项 | 为什么阻塞 | 影响 | 当前处置 |
| --- | --- | --- | --- | --- |
| Q1 | **微信数据库密钥获取方案** | PRD 开放项明确「由可行性验证确定」，需要真实登录的微信 4.x 账号与杀软环境 | 决定 S01/S02 的真实读取能否交付 | **非阻塞开发**：按 R3 降级交付；真实结论留待人工在已登录微信的机器上验证后回填 `PROJECT-SPEC.md#开放项` |
| Q2 | 默认识别模型选型与真实服务地址 | — | — | **已定（不再阻塞）**：服务地址 `https://aiping.cn/api/v1`、默认模型 `Hy4-Flash`，见 **R4**；管理员仍可在高级设置中更换模型（`cfg_patch` → `advanced.model`） |
| Q3 | 语音/视频是否支持 | PRD 标注「待确认」 | 首轮不做多模态，无影响 | 首轮忽略，代码不留多模态分支 |
| Q4 | 录屏保护在具体 Windows 版本与采集方式下的实际效果 | 需真机+会议软件实测 | 影响 S15 的证据口径 | 首轮实现 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`，失败静默降级，按 R9 方式记录实测结论 |

> 除上表外，本设计不含其他待明确项；一切可逆技术细节已在本文件中定稿。

---

## 13. 附：MSVC 降级验证记录（实测原文）

### 13.1 工具链定位

```text
$ rustup show
Default host: x86_64-pc-windows-msvc
installed toolchains
  stable-x86_64-pc-windows-gnu
  stable-x86_64-pc-windows-msvc (active, default)
installed targets:
  x86_64-pc-windows-msvc

$ which cl.exe
which: no cl.exe in (...)          ← 表面「缺失」，实为 PATH 未注入

$ ls "/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
→ 存在

$ vswhere -all -prerelease -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
D:\dev-tools\vs-buildtools          ← MSVC 实际安装位置

$ ls D:\dev-tools\vs-buildtools\VC\Tools\MSVC
14.44.35207

$ "D:\dev-tools\vs-buildtools\VC\Tools\MSVC\14.44.35207\bin\Hostx64\x64\cl.exe"
用于 x64 的 Microsoft (R) C/C++ 优化编译器 19.44.35230 版

$ ls "/c/Program Files (x86)/Windows Kits/10/Bin/10.0.22621.0/x64/rc.exe"
→ 存在（资源编译可用）
```

### 13.2 实测构建（四条，全部通过）

| # | 内容 | 命令要点 | 结果 |
| --- | --- | --- | --- |
| 1 | 最小 Rust 程序 | `cargo build --target x86_64-pc-windows-msvc` | `Finished dev ... in 31.20s` → 运行输出 `msvc-ok` |
| 2 | `rusqlite 0.32 (bundled)`（C 源码编译，验证 `cc`→`cl.exe`） | 同上 | `Finished ... 1m 37s` → `sqlite-ok 3.46.0` |
| 3 | 加密栈 `aes/cbc/hmac/sha2/pbkdf2 + zstd` | 同上 | `Finished ... 1m 04s` → `pbkdf2/hmac/aes-cbc/zstd` 全通过 → `crypto-stack-ok` |
| 4 | Tauri `2.13.0` + `notification/window-state/single-instance` + `rusqlite` | `cargo check --target x86_64-pc-windows-msvc` | `Finished dev profile ... ` 无 error（仅 unused dependency 警告） |

### 13.3 由此固化的三条工程规则

1. **不要**为了「找 cl.exe」去改 PATH 或安装 winget 包 —— 工具已存在，cargo 自动定位。
2. **必须**显式写 `--target x86_64-pc-windows-msvc`，避免 Git Bash 的 `/usr/bin/link.exe` 与 GNU 工具链干扰。
3. `cargo check` / `tauri dev` 前**必须**先有 `dist/`（或 `beforeDevCommand`/`beforeBuildCommand` 生效）且 `src-tauri/icons/icon.ico` 存在，否则报「frontendDist 不存在」/「icon.ico 不存在」这两个**非工具链**错误。
