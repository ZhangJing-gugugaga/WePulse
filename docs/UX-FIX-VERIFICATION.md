# WePulse 真机反馈三项修复 · UX 修复验证报告（Round 2 终稿）

- **验证链**：Round 1 基线 `eb138a3` → 修复提交 `ba14524`（probe 未登录误判） → QA 产物 `e1ba721`
- **终验 HEAD**：`e1ba721`（工作树干净，未 push）
- **角色**：QA 独立复跑，不采信口头结论
- **日期**：2026-12-12
- **证据分类**：自动化测试 / 浏览器 mock（系统 Chrome headless 直驱）/ 真机路径探测（只读）

> 红线：本文不含密钥、聊天内容或真实 wxid；真机路径只证「能否发现」，关盘扫描关闭、不打开任何聊天库。

---

## 0. 结论速览

- 三大痛点**主场景全部通过**；Round 1 发现的「未登录态被误判为就绪」后端缺陷已在 `ba14524` 修复并回归防护，**Round 2 无遗留缺陷**。
- 构建/测试全绿：`npm run build` ✓；`cargo check --all-targets` 0 warning；`cargo test` **229 passed / 0 failed / 1 ignored**；`npm run test:fe` **37 passed / 0 failed**。
- 真机只读探测：修复后仍 `storage_root_present=true / need_path_setup=false / candidates_tried=6 / account_masked_present=true`（ready 路径无回归）。

---

## 1. 勘误 / 口径（重要，避免下轮被注释误导）

| 项 | 值 | 说明 |
|---|---|---|
| **换边迟滞死区（生产权威）** | **32 DIP** | 代码常量 `ANCHOR_SWITCH_MARGIN_DIP = 32`；规则=候选边需比当前边**近 ≥32 DIP** 才换边；另有 350ms 最小切换间隔。**以代码常量为准。** |
| `dragAnchor.ts` JSDoc / `contract.ts` 注释中的「96 DIP」 | 过期注释 | 前端选边逻辑已移交后端，注释未同步；**不影响运行**，冻结期不改。 |
| `src/ipc/mock.ts` 的 `island_layout` 死区 | **96 DIP**（mock 保真度偏差） | mock 未同步到 32，且未模拟 350ms。**浏览器 mock 只验结构行为，不验具体换边距离。** |
| 真机 vs mock「过中线多少才换边」 | 真机 ≈**16 DIP** / mock ≈**48 DIP** | 因 gain-based：`dist当前 - dist候选 ≥ 32`，上下对称时 `2δ≥32 → δ≥16`；mock 96 → δ≈48。**换边距离以真机 32 DIP 为准**，由 `windows.rs` 11 个单测背书。 |

---

## 2. 构建与测试（本人真跑）

| 项 | 命令 | 结果 |
|---|---|---|
| 前端构建 | `npm run build` | ✅ tsc + vite 通过 |
| Rust check（全目标） | `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc --all-targets` | ✅ Finished，**0 warning** |
| Rust 全测试 | `cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc --tests` | ✅ **229 passed / 0 failed / 1 ignored**（含 `ipc_contract` 7 通过/53 命令锁；lib 含 `父目录候选里的xwechat_files不能被当成帐号`） |
| QA 隔离测试（默认） | `cargo test ... --test qa_uxfix_probe` | ✅ 6 passed / 0 failed / 1 ignored（ignore = 真机只读） |
| QA 隔离测试（含真机） | `... --test qa_uxfix_probe -- --include-ignored` | ✅ 7 passed / 0 failed / 0 ignored |
| 前端单测 | `npm run test:fe` | ✅ **37 passed / 0 failed** |

> 项数说明（FE 已确认）：40→37 为主动调整，非遗漏——`dragAnchor.test.ts` 8→3（判边归后端，-5）、`onboarding.test.ts` 13→15（+未登录判定、+失败态，+2），其余 19 不变。

---

## 3. 三项痛点逐条结论

### 痛点 1：首次运行「0 指引」 → **PASS**
- `shouldAutoOpenSettings`（firstRun 或 step0 未完成自动弹，完成永不弹，取不到信息不弹）+ `useOnboarding`（同进程只弹一次）单测覆盖。
- 浏览器 mock：`?win=island` 渲染入口「还没设置好？点这里跟着做」（`island.hasEntry=true`）。headless 无手势导致 `window.open` 被拦（pages 未增），自动弹窗以单测+调用链为证；真机弹窗归主代理 GUI 复核。

### 痛点 2：拖动「吸附抽搐、稍动即上下瞬移」 → **PASS**
- 前端 `dragAnchor.ts` 已瘦为「只报窗口内 `dragX/dragY` + 阈值」，且单测**反向断言**旧选边函数（`pickAnchorWithHysteresis/pickOffset/nearestAnchor/edgeDistances`）不得再导出，防止前端重长一套选边逻辑。
- 后端权威：`resolve_drag_layout` 用 `window.outer_position()+client*scale` 换算屏幕坐标 → `decide_anchor`（32 DIP 死区 + 350ms 防抖）+ `drag_offset_dip`（沿边滑动量，相对屏幕中心）+ `slide_path` 6 帧×20ms 缓出平滑（`reduceMotion` 直接落位、序号打断旧动画）。`windows.rs` 单测覆盖缓动单调、分帧末帧命中、四方向最近边、迟滞、防抖、偏移夹紧。
- 浏览器 mock：合成指针（pointerdown→move×3→up），`layoutLog` 3→8（delta=5：3×`reportDrag`+1×`commitDrag`+1×commit 后 `cfg_get` 同步布局）；拖动路径**全程无 `cfg_patch` 写 `display`**。

### 痛点 3：设置页只显示「连接失败」→ 路径配置引导 → **PASS（含未登录边界）**
- **路径配置指引（主场景）**：`?win=settings&mock=needpath` → 引导第 2 步渲染 `PathSetupGuide`：`stepCount=5`、五步标题齐全、有「保存并开始读取」、占位符中性 `D:\WeChat_files\Documents`、**无「连接失败」**。失败五态（空/形状/不存在/无记录/未知）各带具体「下一步」；`NOT_FOUND→failNotFound`、`INVALID_ARG→failNoFolder(detail)`，覆盖后端真实错误码（后端只抛 `NOT_FOUND`/`INVALID_ARG`）。
- **未登录态**：`?mock=notlogged` → 「位置没问题，只是微信还没登录」卡片（`pathGuideStepCount=0`、无输入框、无「连接失败」）。**真后端**在 `ba14524` 修复后能正确产出该态（见第 5 节）。

---

## 4. 契约对表（FE `contract.ts` ↔ BE `ipc`/`dto.rs`）—— 一致

| 项 | 前端 | 后端 | 结论 |
|---|---|---|---|
| 命令数 | `CommandMap` 53 | `COMMAND_NAMES==53` + `ipc_contract` 锁 + `generate_handler` 注册 | ✅ |
| 有效事件 | `EventMap` 9 | 发射点 9（open-detail 无发射点、前端已移除；tray-open-todos 私有） | ✅ 不变=9 |
| `wx_set_storage_root` | `{path}→void` | `fn(State, path:String)->Result<(),AppError>` | ✅ |
| 失败错误码 | 映射 `NOT_FOUND`/`INVALID_ARG` | 真实抛 `NOT_FOUND`/`INVALID_ARG` | ✅ |
| `WxDetectView` | `needPathSetup: boolean`（必填）+ `hint?` | `need_path_setup: bool`（非 Option 恒序列化）+ `hint:Option`(skip)，camelCase | ✅ |
| `island_layout` | `state,anchor?,width?,height?,offset?,dragX?,dragY?,commit?` | `state?,anchor?,width?,height?,offset?,drag_x?,drag_y?,commit?` | ✅ |
| 拖动口径 | 只报窗口内坐标 + commit，不写 display | `resolve_drag_layout` 换算屏幕坐标后权威判定 | ✅ |
| `compute_position` | — | 全仓调用点**已全 6 参**，无遗漏 5 参 | ✅ |

---

## 5. 未登录缺陷：发现 → 修复 → 复验（Round 1→2 闭环）

**Round 1 发现（eb138a3）**，隔离测试 `qa_uxfix_probe` 报红：
```
DIAG: storage_root=…\Documents  account_dir=Some(…\Documents\xwechat_files)
      has_storage=true  need_path_setup=false  hint=None      # 假就绪，available=true
```
根因：`read_config_roots` 同时产出「父目录」候选；`pick_account` 对父目录 read_dir 只看到 `xwechat_files`；`is_non_account_dir` 的 SKIP 缺 `xwechat_files` → 被当帐号。

**Round 2 修复（`ba14524`，仅改 probe.rs，双保险）**：
① `is_non_account_dir` SKIP 加 `xwechat_files/wechat_files/documents`；
② `pick_account` 只接受「`wxid_*` 命名」或「含 `db_storage`」的目录。
新增后端单测 `父目录候选里的xwechat_files不能被当成帐号`。

**Round 2 复验（本人真跑，`--include-ignored`）**：
```
DIAG: storage_root=…\xwechat_files  account_dir=None
      has_storage=false  need_path_setup=false
      hint=Some("已找到微信数据目录，但里面还没有账号记录。请先打开电脑版微信登录一次，再点「重新检测」。")
```
`storage_root` 已停在 `…\xwechat_files`（不再退回父目录）、`account_dir=None`、`has_storage=false` → `state=NoAccount` → 前端「先登录」分支成立。

**回归防护（已从「已知缺陷」转正为常规回归）**：
- `qa_uxfix_probe::回归防护_数据根空但存在时不再误判为就绪`
- `qa_uxfix_probe::父目录里的无关子目录也不被当成帐号`（新增，堵相邻边界）

---

## 6. 真机路径探测（只读，未触碰聊天库）

- **外部事实**：`%APPDATA%\Tencent\xwechat\config` 下 2 个 `.ini`，首行「存储位置」父目录均 `…\WeChat_files\Documents`，其下 `xwechat_files` 存在。
- **代码发现（修复后复测）**：
  ```
  真机只读：storage_root_present=true need_path_setup=false candidates_tried=6 account_masked_present=true
  ```
  → `probe::detect_ex(None, 真实config目录, 不扫盘)` 能从真实 ini 发现数据根，帐号脱敏，未读聊天库；ready 路径无回归。
- **合成隔离测试（可入 CI）**：同构 ini + 假 `xwechat_files` 树，验证「从 ini 发现数据根 / 三种手动输入规范化 / 找不到路径必给选路径提示 / 无帐号引导登录（含无关子目录反例）/ 逐盘候选布局」。

---

## 7. 证据分类汇总

| 结论 | 自动化测试 | 浏览器 mock | 真机只读 |
|---|---|---|---|
| 首次自动引导/入口 | onboarding 单测 | island 入口文案 ✅ | — |
| 拖动权威+平滑+32DIP 迟滞 | FE dragAnchor 单测 + Rust windows 11 单测 | layoutLog 增量、无 cfg_patch ✅ | — |
| 路径指引五步/失败态/占位符 | labels 单测 | needpath：5 步、无「连接失败」✅ | — |
| 未登录引导（前端） | needsPathSetup 单测 | notlogged：登录卡、无路径页 ✅ | — |
| 未登录（真后端语义） | qa 回归防护 ✅（ba14524 修复） | — | 真机 ready 无回归 ✅ |
| ini 数据根发现 | qa 合成 ✅ | — | ✅ |
| 契约 53 命令 / 9 事件 / 字段一致 | ipc_contract ✅ | — | — |

---

## 8. 交付门禁结论

- 三大痛点**主场景全部可交付**；Round 1 的后端边界缺陷已在 `ba14524` 修复并经 Round 2 复验转绿、转正为常规回归，**无遗留缺陷**。
- 唯一「已知偏差」为 mock 96 DIP 与注释 96（真机 32 DIP），**不影响生产**，解冻后统一文案即可。
- 产物：本报告 + `src-tauri/tests/qa_uxfix_probe.rs`；未 push。
