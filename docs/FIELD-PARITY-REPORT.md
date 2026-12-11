# 前后端字段对表与首轮交付验证报告（QA）

> 验证人：严过关（QA）· 基线：前端 `d9cfe63`/`30ea467`，后端 `d1c1717`/`6950986`/`395f54b`
> 结论口径：**不以「两边都能跑」代替「两边字段一致」**；本报告的每一条「一致」都来自对
> `src/ipc/contract.ts`（TS 侧唯一事实源）、`src-tauri/src/ipc/dto.rs`（Rust 侧序列化形状）与
> `src-tauri/src/lib.rs` 的实际注册表逐项比对，而不是只看测试是否绿。

---

## 1. 方法与证据来源

| 证据 | 获取方式 | 说明 |
| --- | --- | --- |
| 命令注册表 | 读 `src-tauri/src/lib.rs` 的 `generate_handler![...]` | 实际能被 `invoke` 命中的清单，不是手写常量 |
| 命令名清单（测试用） | `src-tauri/src/ipc/mod.rs::COMMAND_NAMES`（52 条） | 与注册表逐条比对，52/52 相同 |
| DTO 字段名 | 读 `dto.rs` 等结构体的 `#[serde(rename_all = "camelCase")]` + 字段声明 | 只有 `skip_serializing_if` 的字段才算可选 |
| 序列化快照 | `cargo test --test ipc_contract -- --nocapture` → 6 passed | 快照仅锁定部分 DTO（见 §4 缺口） |
| 前端调用实参 | grep `src/**` 的 `invokeCmd(...)` 调用点（共 52 个命令的实际入参对象） | 校验 JS 侧键名与 Rust 侧形参名一一对应 |
| 事件链路 | 比对 `contract.ts::EventMap`、`src/ipc/mod.rs::events`、实际 `emit(...)` 调用点 | 事件名 + 载荷字段 |

---

## 2. 52 条命令逐条对表

> 判定口径：**一致** = 命令名、入参键名、返回 DTO 字段名与 camelCase 大小写三项全对得上。
> 入参列写的是前端实际传的键（= Rust 形参的 camelCase 名）。

### 2.1 配置与信息（3/3 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `cfg_get` | `{}` | `ConfigView` | 一致 |
| `cfg_patch` | `{patch: ConfigPatch}` | `ConfigView` | 一致（`usage.capDailyCalls?/capMonthlyCalls?` 已被 `UsageSettingsPatch` 接收，快照测试 `设置补丁能接收用量上限` 覆盖；`advanced.keySource` 传入被忽略，符合契约「patch 里出现即忽略」） |
| `app_info` | `{}` | `AppInfoView{version,wxVersion?,winVersion,mode,firstRun}` | 一致 |

### 2.2 微信连接与密钥（4/4 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `wx_detect` | `{}` | `WxDetectView{available,wxVersion?,accountMasked?,storageRoot?,hasLocalRecord,lastOkReadAt?,reason?}` | 一致 |
| `key_status` | `{}` | `KeyStatusView{present,lastResult?}` | 一致（**无任何密钥字段**，`cmd_wechat` 单测 `密钥状态结构不含密钥字段` 断言） |
| `key_test_and_save` | `{secret}` | `TestResult{ok,kind,message,nextAction,latencyMs?,model?}` | 一致（`kind` 枚举 `rename_all=camelCase` → `badModel` 与 TS 字面量相同） |
| `key_clear` | `{}` | `void` | 一致 |

### 2.3 群与选群（5/5 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `groups_discover` | `{}` | `GroupView[]` | 一致（`async` 命令，长活不占 IPC 线程） |
| `groups_list` | `{}` | `GroupView[]` | 一致 |
| `groups_apply` | `{selections: GroupSelection[]}` | `GroupView[]` | 一致（`GroupSelection{groupId,selected?,paused?,policy?,myAliases?}` 逐字段同形） |
| `groups_purge_preview` | `{groupId}` | `PurgePreviewView{todos,messages,gaps,runs}` | 字段一致；**取数口径有缺陷，见 §4.1-B** |
| `groups_remove` | `{groupId,purge}` | `PurgeResultView{removed,purged:{todos,messages}}` | 字段一致；**`purge='derived'` 语义与契约相反，见 §4.1-C** |

### 2.4 读取与覆盖（5/5 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `read_start` | `{trigger,groupIds?,from?,to?}` | `{runId}` | 一致（Rust 侧 `trigger` 为 `Option`，比 TS 的必填更宽松，不构成漂移） |
| `read_cancel` | `{runId}` | `void` | 一致 |
| `read_state` | `{}` | `ReadStateView{running,runId?,trigger?,startedAt?,totalGroups,doneGroups,perGroup[],pendingAnalysis}` | 一致 |
| `coverage_list` | `{}` | `CoverageView[]` | 一致 |
| `import_fixture` | `{path}` | `{runId}` | 一致 |

`perGroup[]` 的 `GroupProgress` 专项核对（设计文档第 8 节点名的字段）：

| TS `GroupProgress` | Rust `runtime::read_service::GroupProgress` | 结果 |
| --- | --- | --- |
| `groupId` | `group_id` | 一致 |
| `groupName` | `group_name` | 一致 |
| `phase: GroupPhase`（8 态） | `phase: String`，实际写入 `queued/snapshot/decrypt/extract/persist/analyze/done/failed` | 一致（8 态全覆盖，`read_snapshot` 断言随阶段推进） |
| `readTo?` | `read_to: Option` | 一致（`None` 省略） |
| `inserted` / `skipped` | `inserted` / `skipped` | 一致 |
| `error?: AppError` | `error: Option<AppError>` | 一致 |

### 2.5 待办（20/20 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `todo_list` | `{bucket?,includeDone?,limit?,offset?}` | `TodoListResultView{items,total,counts,overdueCount}` | 一致 |
| `todo_get` | `{id}` | `TodoDetailView`（flatten `TodoItemView` + `events,messageChain,canUndo,canReopen`） | 一致（TS `TodoDetail extends TodoItem`，flatten 正好等价） |
| `todo_complete` | `{id,mode?}` | `TodoDetail` | 一致 |
| `todo_undo` | `{id}` | `TodoDetail` | 一致 |
| `todo_reopen` | `{id}` | `TodoDetail` | 一致 |
| `todo_close` | `{id}` | `TodoDetail` | 一致 |
| `todo_postpone` | `{id,preset?,until?}` | `TodoDetail` | 一致 |
| `todo_set_not_mine` | `{id}` | `{ruleId}` | 一致（语义缺陷见 §4.1-A） |
| `todo_ignore_kind` | `{id,scope}` | `{ruleId,scope,affectedCount}` | 一致 |
| `todo_revoke_rule` | `{ruleId}` | `void` | 一致 |
| `rules_list` | `{}` | `{items: RejectRuleView[]}` | 一致（含已撤销，`revokedAt` 非空即已撤销） |
| `todo_accept_transfer` | `{id}` | `TodoDetail` | 一致 |
| `todo_reject_transfer` | `{id}` | `TodoDetail` | 一致 |
| `todo_create_manual` | `{title,dueAtLocal?,dueHasClock?,note?}` | `TodoDetail` | 一致 |
| `todo_update` | `{id,patch{title?,dueAtLocal?,dueHasClock?,ownerKind?,note?,pinToTop?}}` | `TodoDetail` | 一致（`note` 落到 `actionText`） |
| `todo_set_pinned_note` | `{id,pinned}` | `TodoDetail` | 一致 |
| `todo_reorder` | `{ids}` | `void` | 一致 |
| `todo_rebuild_from_message` | `{messageId,title,dueAtLocal?,dueHasClock?}` | `TodoDetail` | 一致 |
| `todo_archive_before` | `{beforeLocal}` | `{archived}` | 一致 |
| `todo_canned_text` | `{id,kind}` | `{text}` | 一致 |

`RejectRuleView` 专项核对（设计文档第 8 节点名「含已撤销」）：

| TS | Rust | 结果 |
| --- | --- | --- |
| `id` | `id` | 一致 |
| `kind: 'not_mine_msg'\|'not_mine_pattern'\|'ignore_kind'\|'transfer_out'` | `kind: String`（`rule_repo::kind::*` 四个常量） | 一致 |
| `groupId?` / `groupName?` | `group_id` / `group_name`（群名尽力补齐） | 一致 |
| `pattern?` | `pattern` | 一致 |
| `scope: 'single'\|'group'\|'account'` | `scope` | 一致 |
| `createdAt` / `revokedAt?` | `created_at` / `revoked_at` | 一致（`revoked_at=None` 时字段省略，快照断言 `revokedAt` 缺省） |

### 2.6 消息（2/2 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `msg_search` | `{groupId?,from?,to?,keyword?,limit?,offset?}` | `MsgSearchResultView{items,total}` | 一致 |
| `msg_get` | `{id}` | `MsgDetailView`（flatten `MsgItemView` + `senderId?,typeCode,quote?,todos[]`） | 一致 |

### 2.7 灵动岛与窗口（9/9 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `island_state` | `{}` | `IslandView` | 一致（12 字段 + `topPriority{kind,text,tone}` 全对） |
| `island_layout` | `{state,anchor?,width?,height?,offset?}` | `void` | 一致（Rust 用**扁平形参**而非单对象，JS 侧传的正是这 5 个顶层键，等价） |
| `island_set_pinned` | `{pinned}` | `void` | 一致 |
| `island_set_mode` | `{mode:'island'\|'trayOnly'}` | `void` | 一致（后端白名单校验同两值） |
| `island_show_panel` / `island_hide` | `{}` | `void` | 一致 |
| `note_open` / `note_close` | `{todoId}` | `void` | 一致 |
| `settings_open` | `{section?}` | `void` | 一致 |

### 2.8 提醒与诊断（4/4 一致）

| 命令 | 入参 | 返回 | 结果 |
| --- | --- | --- | --- |
| `notify_pause` | `{minutes?}` | `{paused,until?}` | 一致 |
| `notify_resume` | `{}` | `{paused}` | 一致 |
| `notify_status` | `{}` | `{paused,until?,enabled}` | 一致 |
| `diag_text` | `{}` | `{text}` | 一致 |

### 2.9 命令清单合计

**52 条命令：命令名一致 52/52，入参键名一致 52/52，返回 DTO 字段一致 52/52，事件名一致 10/10（另有 1 条后端私有事件，见 §4.2）。**

---

## 3. 最近新增/变更字段专项核对（设计文档第 8 节点名项）

| 项目 | 契约（TS） | 后端实际 | 结论 |
| --- | --- | --- | --- |
| `ConfigView.advanced.keySource` | `'env'\|'dpapi'\|'none'` | `AdvancedSettingsView.key_source: String` ← `state.key_source().as_str()`，取值恰为三态 | **一致**；`ipc_contract::密钥只报来源且全链路脱敏` 对三态各跑一遍并断言序列化文本不含 `sk-`/`bearer`/`api_key`/`secret`/`token` |
| `ConfigPatch.usage` | 仅 `capDailyCalls?`、`capMonthlyCalls?` | `UsageSettingsPatch` 只有这两个字段 | **一致**；`todayCalls/monthCalls/*EstMicro` 即使传入也被忽略（与契约「只有两个 cap* 可写」相同） |
| `ConfigPatch.advanced` | 仅 `model?`、`baseUrl?` | `AdvancedSettingsPatch` 只有这两个字段，无 `deny_unknown_fields` → `keySource` 传入被静默忽略 | **一致** |
| `rules_list` | `{items: RejectRuleView[]}`，含已撤销 | `RulesListResult{items}` ← `rule_repo::list_all`（含 `revoked_at` 非空行） | **一致**（字段层面）；业务语义缺陷见 §4.1-A |
| `read_state.perGroup[]` | 见 §2.4 表 | 见 §2.4 表 | **一致** |
| 事件 `wp://` 前缀 | 10 条 | 10 条同名 | **一致** |

---

## 4. 差异清单（区分源码侧 / 测试侧）与路由

### 4.1 源码侧（后端，路由：软件工程师 Alex）

**A. 【缺陷·高】「不是我的任务」在再次读取后会复现，A4 核心断言不成立**

- 复现证据：新增断言 `src-tauri/tests/rule_reread.rs::非我任务规则应使再次读取不复现`，实测 **FAILED**（`created=1`，期望 `0`；`total=1` 期望再次读取后仍 1 条 → 实际变成 2 条）。
- 根因（`src-tauri/src/ipc/cmd_todo.rs:218-225` + `src-tauri/src/pipeline/prefilter.rs:47-52` + `src-tauri/src/store/schema.rs:92`）：
  1. `todo_set_not_mine` 落 `not_mine_msg` 规则时，`pattern` 取的是**模型生成的标题**（`truncate_chars(&todo.title, 60)`）；
  2. 预筛匹配用的是 `message.text.contains(pattern)`（原文包含匹配），而标题通常不是原文的子串 → 规则命中不了；
  3. `ux_todo_dedupe` 唯一索引把 `rejected` 状态排除在外，所以再次读取同一消息不会撞唯一键，直接新建第二条。
- 期望行为：点过「不是我的任务」后，同一 `msgDedupeKey`（或同一原文）在后续读取中**不得再生成待办**；撤销规则后才恢复。
- 建议修法（任选其一，不要两处都改）：① `not_mine_msg` 规则按**消息去重键**而不是标题记录，并在分析前按 `msgDedupeKey` 过滤；② 若坚持按原文，规则 `pattern` 应存**归一原文**（`normalize_title(&message.text)`）而不是标题，并把匹配改成归一后包含/相等。

**B. 【缺陷·中】`groups_purge_preview.gaps` 未按群统计**

- 位置：`src-tauri/src/ipc/cmd_group.rs:196` 调 `coverage_repo::gap_total(&state.db)`，SQL 为 `SELECT COUNT(*) FROM coverage_gap WHERE resolved_at IS NULL`（**无 group 过滤**）。
- 影响：S16「先显示影响范围」的缺口数字会把**其他群**的缺口算进当前群，用户高估损失；`todos/messages/runs` 三项均已按群统计，只有 `gaps` 漏了。
- 期望：`gaps` 应为「该群未解决缺口数」。**`coverage_repo::gap_total_of_group` 已经存在**（`coverage_repo.rs:167`），修法只是把调用换成它，改动一行。

**C. 【缺陷·中高·数据安全】`groups_remove` 的 `purge='derived'` 语义与契约错位（删错对象）**

契约（设计文档 5.1 `groups_remove` 段）：
- `'none'`：只停止后续读取与处理、**保留已有待办**；
- `'derived'`：**清除原文、索引与衍生数据，保留手工待办**；
- `'all'`：一并清除该群待办。

实现（`cmd_group.rs:221-232`）：

```rust
if purge != "none" {
    purged.todos = todo_repo::delete_by_group(&state.db, &group_id)?; // ← 无条件删全部待办
    coverage_repo::delete_by_group(&state.db, &group_id)?;
    queue_repo::drop_by_group(&state.db, &group_id)?;
}
if purge == "all" {
    purged.messages = message_repo::delete_by_group(&state.db, &group_id)?; // ← 原文只在 all 才删
}
```

两处与契约相反：
1. **`'derived'` 把手待办一起删了**：`delete_by_group` 是全量 `DELETE ... WHERE group_id`，不区分 `origin='manual'/'rebuilt'`，用户选「清衍生数据、留手工待办」会连手工待办一起丢；
2. **`'derived'` 反而不删原文**：契约说清除「原文」，实现只在 `'all'` 删 `msg` 行，`'derived'` 会留着聊天原文，与「清衍生数据」的用户预期相反（且与隐私诉求冲突）。

期望：`'derived'` → 删 `msg` 原文 + 覆盖/缺口/排队 + 仅删 `origin IN ('assigned','myPromise','followUp','rebuilt'?)` 的机器生成待办，保留 `origin='manual'`；`'all'` → 再删剩余待办。返回的 `purged.todos/messages` 要如实反映实际删除条数。

### 4.2 契约声明 vs 实际发射（源码侧，路由：软件工程师 Alex，判定「补实现或改契约」二选一）

| 事件 | 契约声明 | 后端实际 | 影响 |
| --- | --- | --- | --- |
| `wp://open-detail` | 声明「托盘/通知点击要求打开详情」，前端 `store.tsx` **已监听** | 全仓 grep 只有常量定义 `ipc/mod.rs:46`，**无任何 `emit` 调用点** | 事件永不到达；当前托盘点了会走 `windows::show_panel` 直接展开面板，功能未断，但契约里这条是空头承诺。要么托盘/通知点击补 `emit`，要么从契约与前端监听里删除 |
| `wp://todos-changed` | 载荷 `{reason, changedIds, counts}` | `ipc/mod.rs::emit_todos_changed` 发全三字段；但 `runtime/read_service.rs:406` 与 `:595` 只发 `{reason}` | 前端两个消费点（`store.tsx`、`NoteApp.tsx`）都只用它当「该回查了」的信号、不读载荷 → **无行为影响**，属载荷形状不统一；建议 `read_service` 复用 `ipc::emit_todos_changed` 的完整载荷 |

> 另：后端私有事件 `wp://tray-open-todos`（`tray.rs` 两处 emit）不在 `EventMap` 里，前端也不监听。它不影响功能（托盘同时调了 `show_panel`），但属「多余事件」，建议补进契约注释或删除，避免下轮误读。

### 4.3 测试侧（路由：QA 自修，已完成）

- 无。本轮未发现「测试断言本身写错」的情况；`ipc_contract` 现有 6 个用例断言口径均与设计文档 5.1/4.2 一致，未做修改。

---

## 5. 构建与测试实测记录（本机原文结论）

| # | 命令 | 实测结果 |
| --- | --- | --- |
| 1 | `npm run build`（`tsc -b && vite build`） | **通过**：`✓ 69 modules transformed`，`✓ built in 489ms`，`dist/index.html` 存在（481 B） |
| 2 | `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc` | **通过**：`Finished dev profile in 2.29s` |
| 3 | `cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc --tests` | 基线（未含本报告新增文件）：**全绿**，各 target 逐个 `ok`（详见 §5.1 计数）；新增 `rule_reread` 后 **2 passed / 1 failed**，失败项即 §4.1-A 的缺陷证据 |
| 4 | `npm run test:fe`（`node --test`） | **19/19 通过**（format 6 + labels 6 + statusPriority 7），`# fail 0` |
| 5 | `npm run app:build`（`npm run build && tauri build --bundles nsis`） | 见 §5.2 |

> 所有 cargo 命令均**显式带 `--target x86_64-pc-windows-msvc`**：Git Bash 的 `/usr/bin/link.exe` 会遮蔽 MSVC `link`（设计文档风险 R7）。

### 5.1 测试计数口径

- `cargo test --tests` 的 target 包括 `wepulse` lib 内嵌单测（`src/**` 的 `#[cfg(test)]`）+ `tests/*.rs` 集成测试。
- 本轮自带 `--tests` 全量跑通；`rule_reread` 是本报告新增的**独立断言文件**，单独运行可复现缺陷，不影响既有 target 全绿。

### 5.2 NSIS 打包

- 命令：`npm run app:build`（等价 `npm run build && tauri build --bundles nsis`），`bundle.targets=["nsis"]`。
- 结果见本轮回传（成功则记录产物路径与大小；若打包工具缺依赖，按纪律只记一次原因后跳过，不重复重试）。

---

## 6. A1–A6 自动化覆盖矩阵

> 口径：只列**真能证明断言**的测试函数名；实现存在但无自动化断言的一律标「未覆盖」，不臆造。

### A1 初次上手（安装→连接微信→填密钥→选群→首次读取→说出第一条待办在哪、来自哪句话）

| 验收点 | 覆盖测试 | 覆盖度 |
| --- | --- | --- |
| `cfg.onboardStep` 持久化 / 回读 | `ipc/cmd_config.rs::补丁写入后回读一致`、`::默认设置视图字段齐全` | 部分（后端读写有断言；**5 步引导的「中途关闭从未完成步骤继续」无自动化**） |
| 引导页五步走通 | `tests/fe/labels.test.ts`（仅文案层） | 未覆盖（UI 流程无自动化，需真机） |
| 选群/别名不被重探测覆盖 | `ipc/cmd_group.rs::重新探测不覆盖用户选群设置`、`store/group_repo.rs::重新探测不覆盖用户选群与别名` | 覆盖 |
| 首读范围默认 3 天 | 无（`Defaults::FIRST_DAYS` 无断言） | 未覆盖 |
| 覆盖到哪（coverage_list） | `tests/read_snapshot.rs::两群读取结束后快照仍可回查`、`coverage_repo.rs::缺口记录后可读回` | 覆盖 |
| 出错复制诊断信息 | `ipc/cmd_diag.rs::诊断文本不含敏感内容`、`runtime/diagnostics.rs::诊断文本不含群名原文与密钥` | 覆盖 |

### A2 工作中处理（关设置后仍工作、两次点击内看到来源原话、普通事项不抢焦点、符合条件提醒送达）

| 验收点 | 覆盖测试 | 覆盖度 |
| --- | --- | --- |
| 关设置不退出进程 | 无（`lib.rs` 的 `RunEvent::ExitRequested → prevent_exit` 无自动化） | 未覆盖（真机项） |
| 两次点击内看到来源原话 | `dto::detail_of` 组装 `messageChain` 无断言 | 未覆盖 |
| 不抢焦点（No-Activate） | `platform/win32.rs::扩展样式位判定` | 部分（只验样式位常量，真机焦点未验） |
| 提醒送达 | `domain/notify_rules.rs`（5 例）、`runtime/notify_service.rs::到点提醒只派发一次/暂停期间不派发` | 覆盖（规则层） |
| 高时效走岛内卡片、岛不可见回退系统 | `domain/notify_rules.rs::高时效走岛内卡片岛不可见回退系统` | 覆盖 |

### A3 改期与重复读取（「今晚发报价」→「改明早」仍一条、重复读取/回溯/重启后仍一条、推迟/完成/撤销可复验）

| 验收点 | 覆盖测试 | 覆盖度 |
| --- | --- | --- |
| 改期合并成一条 | `tests/domain_merge.rs::模型目标有效时优先合并并改期`、`::模型目标不可信时退回同哈希` | 覆盖 |
| 重复读取不重复 | `tests/store_migration.rs::消息按去重键幂等落库`、`store/todo_repo.rs::活跃态去重索引生效且完成后可复用` | 覆盖 |
| 重启后仍一条 | 未覆盖（无「关库重开」场景断言；SQLite 持久化 + 唯一索引可推证，但无断言） | 未覆盖 |
| 推迟 | 无（`todo_postpone` 无直接断言） | 未覆盖 |
| 完成/撤销可复验 | `ipc/cmd_todo.rs::完成与撤销可往返` | 覆盖 |
| 时间显示「明早」 | `domain/timeparse.rs::表达式表二十八条`、`::时段词带默认钟点` | 覆盖 |

### A4 归属与纠偏（指派/我的承诺/需跟进/待确认分组正确；非我任务不再复现；补建不重复；疑似完成必须确认）

| 验收点 | 覆盖测试 | 覆盖度 |
| --- | --- | --- |
| 四类归属分组 | `tests/domain_rules.rs::状态优先于来源决定分桶`、`domain/attribution.rs`（点名/拍一拍/承诺/他人/待确认 5 例） | 覆盖 |
| **非我任务再次读取不复现** | `tests/rule_reread.rs::非我任务规则应使再次读取不复现` | **实测失败 → 缺陷 §4.1-A** |
| 忽略此类跨读取丢弃原文 | `tests/rule_reread.rs::忽略此类规则应使再次读取丢弃原文` | 覆盖（PASS） |
| 撤销规则后恢复 | `tests/rule_reread.rs::撤销规则后再次读取会重新建待办`、`store/rule_repo.rs::规则可撤销且按作用域命中` | 覆盖（PASS） |
| 补建不重复 | 无（`todo_rebuild_from_message` 的 `dedupe_hash` 口径无断言） | 未覆盖 |
| 疑似完成必须经用户确认 | 无（`analyze.rs:195` 置 `SuspectDone`、`todo_complete(mode='confirmSuspected')` 均无断言；`todo_repo.rs:297` 把 `suspectDone` 归 `mine` 桶） | 未覆盖 |

### A5 覆盖与降级（完整/缺段/微信升级失效各有状态；模型超时/触顶/恢复时待分析数、降级标注、积压合并正确）

| 验收点 | 覆盖测试 | 覆盖度 |
| --- | --- | --- |
| 覆盖完整/缺段 | `coverage_repo.rs::成功读取后游标前移失败不前移`、`tests/read_snapshot.rs::未选群时快照保持为空且不丢上次结果` | 覆盖 |
| 微信升级/无记录降级 | `datasource/wechat/{mod,snapshot,keysource}.rs` 的 `WX_KEY_UNAVAILABLE`/`WX_NO_LOCAL_RECORD` 断言、`extract.rs::没有群表时报无本地记录` | 覆盖 |
| 模型超时/限流/余额/本机上限 → 降级 + 待分析 | `tests/pipeline_degrade.rs::四类可重试错误都降级并留在待分析队列`（断言 `modelConfirmed=false` + 队列 ≥1） | 覆盖 |
| 恢复后按序合并、队列清空 | `tests/pipeline_degrade.rs::恢复后按同哈希合并成一条并转为模型确认` | 覆盖 |
| 输出不可用降级不丢消息 | `tests/pipeline_degrade.rs::输出不可用时降级而不是丢消息`、`pipeline/validate.rs`（4 例） | 覆盖 |
| 本机上限生效 | `runtime/usage.rs::上限生效后不再放行`、`::上限为零视为不限`、`store/usage_repo.rs::累计用量与上限判定` | 覆盖 |

### A6 运行边界（全屏让位、多屏找回、录屏、显式退出、移除群后停止处理、过期与沉底）

| 验收点 | 覆盖测试 | 覆盖度 |
| --- | --- | --- |
| 全屏让位 vs 最大化不让位 | `platform/win32.rs::全屏判定含容差`、`::交集判定` | 覆盖（纯函数注入矩形） |
| 多屏找回/位置钳制 | `platform/windows.rs::四态尺寸与钳制`、`::四个锚点位置`、`::断屏位置被拉回主屏`、`win32.rs::位置钳制不越界` | 覆盖 |
| 显式退出无残留 | `runtime/scheduler.rs::停止后线程不残留且标记停止`、`::取消标志可复位` | 部分（调度线程有断言；进程级无残留未验，真机项） |
| 移除群后停止处理与清理 | **无测试**（`groups_remove` 的 `purge` 三态落库无断言，另有 §4.1-B 口径缺陷） | 未覆盖（高风险：S16 核心） |
| 过期置顶 / 沉底 / 排序键 | `tests/domain_rules.rs::状态优先于来源决定分桶`、`::无截止且长期无动作沉到较早`、`::排序键分级`、`::过期判定与分钟数`、`todo_rules.rs::过期排最前且计算分钟数` | 覆盖 |
| 录屏表现 | 无 | 未覆盖（真机项，非自动化可达） |

### 覆盖缺口汇总（按风险排序）

1. **移除群清理（S16）无任何自动化**（A6，含 §4.1-B 的数字口径缺陷）——最高风险。
2. **疑似完成必须经用户确认无断言**（A4）——规则正确性风险。
3. **补建待办不重复无断言**（A4）——重复待办风险。
4. **推迟（`todo_postpone`）无断言**（A3）——S10 核心动作。
5. **5 步引导中途关闭续跑无自动化**（A1）、**关设置不退出/托盘六项**（A2）、**真实窗口四态**（A6）——只能真机复核，本轮不在 QA 范围。

---

## 7. 真实 API 通道（不回显、不落盘）

- 本机 `E:/Desktop/.env` 内**没有** `WEPULSE_API_KEY` 键（只查键名，未读取任何值），进程环境也无该变量；`%APPDATA%/com.wepulse.desktop/credential.bin`（DPAPI 密文）**不存在**。
- 因此本轮**无法**在不写入密钥的前提下构造 env / dpapi 任一通道，未做真实调用复验。
- 结论沿用前置证据：**真实通道由主代理此前 HTTP 200 + 正常回复已验证**（`base_url=https://aiping.cn/api/v1`，`model=Hy4-Flash`），**本轮未重复**。Rust 侧与真实服务的一致性由 `pipeline/model_client.rs` 单测（状态码映射、输出解析、无密钥不发起网络）+ `preset.json` 解析测试守住，未做真实网络断言。

---

## 8. 结论

- **字段对表：命令 52/52 一致，DTO 字段 52/52 一致，事件名 10/10 一致，keySource 三态、usage.cap*、advanced 只写、rules_list 含已撤销、perGroup 字段全部对得上。**
- **未发现「测试侧写错」的断言**；发现 **3 处后端源码缺陷**（A4 非我任务跨读取失效＝高，S16 缺口预览未按群统计＝中，S16 `purge='derived'` 删错对象＝中高/数据安全）与 **1 处契约/实现不一致**（`wp://open-detail` 从不发射）。
- 「字段对表通过」**不等于**「功能可用」：本轮最有价值的两条结论（A4 复现、S16 语义错位）都不是靠编译或测试变绿发现的，而是靠逐行读实现 + 补断言 + 按契约文本反推。
- 构建 4/5 项实测通过，第 5 项（NSIS）结果见回传。前端 19 项单测全绿。
- 缺陷已按「源码 bug → 交后端工程师」路由，修完进入第 2 轮回归（最多 2 轮，不再扩轮）。
