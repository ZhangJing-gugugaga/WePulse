# WePulse 架构与数据组织

## 本机资料窗口

- Tauri 按需打开 `library`。前端位于 `src/library/`，通过 `src/ipc/contract.ts` 使用现有待办命令。统计、导出和助手页面延迟加载。运行时不需要 Alpha。
- 迁移到 SQLite 结构 4 后，群、覆盖区间和文章均以账号隔离。消息以账号、发送时间和行号定位，按会话分页。收藏和助手记忆不进入已有待办备份。
- `cmd_lock` 在命令分发前校验锁定状态。`cmd_preferences` 管理本机账号选择与通知范围。`cmd_library` 提供检索和收藏。`cmd_analytics` 汇总指标。`cmd_assistant` 按引用核验回答。`cmd_export` 管理队列和导出，发布文件前复查授权。

## 1. 选型与主路径

- **工程栈**：Tauri v2 + Rust + React/TypeScript + SQLite（`rusqlite` bundled）。
- **唯一默认数据主路径**：内置只读微信 4.x 读取（`src-tauri/src/datasource/wechat/`，其中 `memkeys.rs` 承担当前登录账号核验与密钥获取）+ OpenAI 兼容云端模型（密钥经 Windows DPAPI 保存）。
- **桌面宿主**：Tauri 管理单实例、托盘、原生通知和窗口生命周期；灵动岛与独立清单是两个可同时并存的独立窗口，分别保存锚点和矩形，独立 Pin 便签按 ID 恢复。
- **外观与更新**：六套桌面皮肤与完成手势由 `src/skins/` 统管，清单、灵动岛、便签和设置默认联动，也可分窗口调整；应用内更新走 Minisign 签名校验与可配置更新源（`src-tauri/src/ipc/cmd_update.rs`）。

## 2. 模块与依赖方向

```text
Windows 托盘 / 灵动岛与清单 / Pin 便签 / 设置窗口 / 本地历史
                         ↓
                  IPC 命令与事件订阅
                         ↓
   读取与调度 / 任务识别 / 待办与提醒 / 本地历史与备份
                         ↓
  SQLite + 内置微信只读读取器（memkeys + 群迹移植）+ 云端模型客户端
```

| 模块 | 职责 |
| --- | --- |
| `src-tauri/src/platform/` | Win32 窗口标志（No-Activate、ToolWindow、DPI、全屏判定、录屏保护）、托盘菜单、系统 Toast 投递。录屏保护失败时记录状态并提示，不隐藏清单。 |
| `src-tauri/src/datasource/wechat/` | `memkeys.rs` 只读扫描运行中 `Weixin.exe` 的 WCDB `Config.Cipher` 并以各库首页 HMAC 验证归属，结果 DPAPI 缓存在 `<work_dir>/wx_keys.dat`；`snapshot/wal/page_cipher/extract/text`（移植自 `local-chat-insights`，MIT）做快照隔离、WAL 校验、解密与正文解码。 |
| `src-tauri/src/runtime/read_service.rs` · `scheduler.rs` | 手动「立即读取」、定时（默认 15 min）、开机静默补读与按群回溯共用同一套选群检查、互斥、去重与覆盖记录。 |
| `src-tauri/src/pipeline/` | 预筛噪声 → 组装最小上下文 → 流式调用 OpenAI 兼容模型（默认超时/字数上限可调）→ 校验 JSON 后交待办规则；失败入 `candidate` 待分析队列，必要时本地降级兜底。 |
| `src-tauri/src/runtime/notify_service.rs` | 独立周期扫描活动待办候选，派发前复查群范围、暂停、免打扰与 `notify_log` 去重，分流岛内卡片与系统通知。 |
| `src-tauri/src/store/` | SQLite 幂等迁移、消息与待办去重索引、`todo_source` 原话链、纠偏规则、`coverage` 区间与缺口表、用量统计。 |
| `src-tauri/src/ipc/` | 按职责暴露待办、微信连接、选群、配置、诊断、备份、历史与在线更新（`cmd_update.rs`）命令；`src/ipc/contract.ts` 与 `mock.ts` 保持契约同步。 |

## 3. 关键数据流与约束

- **去重与幂等**：消息按服务端标识或分片本地键唯一入库；待办按规范化关联键合并更新，手工编辑与纠偏（`not_mine`、`reject_rule`）在重读/回溯/重启后保持有效。
- **事务与并发**：网络请求与分页读取期间不持有 SQLite 写锁；业务写入与覆盖游标推进同事务提交，失败不推进游标。
- **覆盖与缺口**：`coverage_repo` 支持非连续区间与 `add_gap` / `resolve_gap`；`read_service.rs` 在整批失败、单群失败和分析失败时真实补记缺口，补读成功后闭合（`TODO.md` W3 已接线，真实失败注入复核待补）。
- **引用与撤回**：`text.rs` 提取 `quote_key` 与 `withdraw_at`（兼容 `<![CDATA[...]]>`），`extract.rs` 填充并在 `message_repo.rs` 补齐跨批撤回标记，`analyze.rs` 与 `todo_source` 据此流转状态；待真实引用回复/撤回新消息复核（`TODO.md` W2）。
- **本机备份**沿用 `cmd_backup.rs` 的 v1 白名单，未加密。仅保存待办、会话信息、纠偏规则、来源标识和部分偏好。排除 `msg`（含忽略标记）、原话摘录、密钥及本机转派备注、阻塞原因和催办记录。仅可在空库恢复，需重新授权。
- **安全底线**：聊天正文按纯文本渲染，不作为指令执行；密钥永不写入日志、诊断、错误返回值或备份；更新包必须经 Minisign 签名校验，签名私钥不入库。

## 4. 本机查询与备用导入

- `MessageBrowser` 复用 `msg_search`、`msg_get` 和 `todo_rebuild_from_message`。查询和写入限定当前账号、已勾选且任务策略启用的会话。引用只在同账号、同会话、同来源查找，已撤回或不可用时隐藏引用正文。
- `domain/reply.rs` 提供本地问句与方向判断。`message_repo::reply_candidates` 倒序检查所选范围最近 2,000 条有效文字，先看后续回复，再按关键词过滤和分页。候选按需生成，不进入模型队列。SQLite 迁移到第 3 版，`msg.reply_ignored` 持久化单条忽略，重读沿用原行。
- 确认时事务复查范围、撤回、忽略和已关联事项。复用原有分组、来源链和事件记录。`island_show_panel` 可带 `todoId`，清单切回待办视图并打开指定详情。
- `chat_file.rs` 和 `ChatDraftDialog` 复用文件解析、分批预览、本机手记保存。ChatLab 私聊需有双方成员信息，不签发文件跟踪凭据。保留原有群文件跟踪和粘贴入口，独立于微信直读、覆盖游标和模型调用。WeFlow 已移除。

## 5. 工程目录

- `src-tauri/src/`：Rust 宿主、数据源、识别流水线、持久化与 IPC 命令。
- `src/`：React 界面（`island/`、`settings/`、`components/`、`skins/`、`lib/`、`ipc/`、`state/`、`styles/`）。
- `src-tauri/fixtures/`：合成测试夹具（无真实聊天与密钥）。
- `src-tauri/tests/` 与 `tests/fe/`：Rust 集成测试与前端纯函数单测。
- `docs/`：现行规范、原型与历史验收归档。

需求定义见 [产品规范](PROJECT-SPEC.md)，当前优先级见 [TODO](../TODO.md)。
