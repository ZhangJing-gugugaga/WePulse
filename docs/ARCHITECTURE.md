# WePulse 架构与数据组织

## 1. 选型与主路径

- **工程栈**：Tauri v2 + Rust + React/TypeScript + SQLite（`rusqlite` bundled）。
- **唯一默认数据主路径**：内置只读微信 4.x 读取（`src-tauri/src/datasource/wechat/`，其中 `memkeys.rs` 承担当前登录账号核验与密钥获取）+ OpenAI 兼容云端模型（密钥经 Windows DPAPI 保存）。
- **桌面宿主**：Tauri 管理单实例、托盘、原生通知和窗口生命周期；灵动岛与独立清单分别保存锚点和矩形，互斥显示，独立 Pin 便签按 ID 恢复。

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
| `src-tauri/src/ipc/` | 按职责暴露待办、微信连接、选群、配置、诊断、备份与历史命令；`src/ipc/contract.ts` 与 `mock.ts` 保持契约同步。 |

## 3. 关键数据流与约束

- **去重与幂等**：消息按服务端标识或分片本地键唯一入库；待办按规范化关联键合并更新，手工编辑与纠偏（`not_mine`、`reject_rule`）在重读/回溯/重启后保持有效。
- **事务与并发**：网络请求与分页读取期间不持有 SQLite 写锁；业务写入与覆盖游标推进同事务提交，失败不推进游标。
- **覆盖与缺口**：`coverage_repo` 支持非连续区间与 `add_gap` / `resolve_gap`；需由 `read_service.rs` 在失败、分片缺失或补读完成后真实调用（见 `TODO.md` W3）。
- **引用与撤回**：`analyze.rs` 与 `todo_source` 已支持基于引用与撤回的状态流转；`extract.rs` 尚需从微信 DB 提取 `quote_key` 与 `withdraw_at`（见 `TODO.md` W2）。
- **本机备份**：未加密 `.wepulse` JSON 导出待办、手记、群元数据、纠偏规则与偏好；目标口径为**排除 `msg` 表、原话摘录与密钥，保留用户待办标题**（当前 `cmd_backup.rs` 仍带过度子串脱敏，待按 `TODO.md` W5 简化）。
- **安全底线**：聊天正文按纯文本渲染，不作为指令执行；密钥永不写入日志、诊断、错误返回值或备份。

## 4. 历史遗留模块（非主路径，暂不扩建）

以下模块保留在仓库中仅作历史参考或备用，不进入默认引导与主架构演进：

| 模块 | 原用途 |
| --- | --- |
| `datasource/weflow.rs` · `runtime/weflow_host.rs` · `runtime/flow_watch.rs` | 旧版 WeFlow Lite 托管与 HTTP 单群查询 |
| `datasource/wechat/copy_source.rs` | 独立已授权账号目录副本读取 |
| `datasource/chat_file.rs` · `runtime/chat_watch.rs` | 单群 ZIP/TXT/JSON/JSONL 导入与 30s 文件跟踪 |
| 前端 `suggestPastedTasks` + `chrono-node` | 手动粘贴多日聊天文字整理 |

## 5. 工程目录

- `src-tauri/src/`：Rust 宿主、数据源、识别流水线、持久化与 IPC 命令。
- `src/`：React 界面（`island/`、`settings/`、`components/`、`ipc/`、`state/`、`styles/`）。
- `src-tauri/fixtures/`：合成测试夹具（无真实聊天与密钥）。
- `src-tauri/tests/` 与 `tests/fe/`：Rust 集成测试与前端纯函数单测。
- `docs/`：现行规范与历史验收归档。

需求定义见 [产品规范](PROJECT-SPEC.md)，当前优先级见 [TODO](../TODO.md)。
