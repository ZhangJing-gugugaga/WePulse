# WePulse 真机反馈三项修复 · UX 修复验证报告

- **验证基线**：HEAD = `eb138a3`（fix(fe): 按后端最终契约对齐路径指引与拖动上报）
- **工作树**：验证开始时 `git status --porcelain` 为空（两端已冻结停手）
- **验证角色**：QA（独立复跑，不采信口头结论）
- **验证日期**：2026-12-12
- **证据分类**：自动化测试 / 浏览器 mock（系统 Chrome headless 直驱）/ 真机路径探测（只读）

> 红线遵守：本文不含任何密钥、聊天内容或真实 wxid；真机路径只证「能否发现」，不打开任何聊天库。

---

## 一、构建与测试总览（均为本人真跑）

| 项 | 命令 | 结果 |
|---|---|---|
| 前端构建 | `npm run build` | ✅ tsc + vite 通过（75 modules，产出 dist） |
| Rust check（全目标，显式 target） | `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc --all-targets` | ✅ Finished，**0 warning** |
| Rust 全测试（显式 target） | `cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc --tests` | ✅ **227 passed / 0 failed / 2 ignored**（含新增 qa 隔离测试 4 通过 + 2 ignored；`ipc_contract` 7 通过含 53 命令锁） |
| 前端单测 | `npm run test:fe` | ✅ **37 passed / 0 failed**（最终口径 37，非早期声称的 40） |

后端自报 222/0；本人在加入隔离回归前复跑亦为 0 failed，加入 `qa_uxfix_probe`（4 通过 + 2 ignored）后合计 227/0/2。

---

## 二、三项痛点逐条结论

### 痛点 1：首次运行「0 指引，只见悬浮条」 → **PASS**

- **前端编排**：`onboardingLogic.shouldAutoOpenSettings`（firstRun=true 或 onboardStep=0 且未完成 → 自动打开设置窗；已完成永不弹；拿不到信息不弹）与 `useOnboarding`（同进程只弹一次）经单测覆盖。
- **浏览器 mock**：`?win=island` 首次进入，灵动岛渲染出显眼入口「还没设置好？点这里跟着做」（`island.hasEntry=true`）。
- **自动弹设置**：`settings_open` 走 `window.open`；headless 下无用户手势被浏览器弹窗拦截（`pagesAfter` 未增加），此项以「纯函数单测 + `useOnboarding` 调用链」为证据，真机 GUI 弹窗由主代理实机覆盖（按任务分工我未占 GUI）。
- 证据分类：自动化测试（`tests/fe/onboarding.test.ts`）+ 浏览器 mock（island 入口）。

### 痛点 2：灵动岛拖动「吸附抽搐、稍动就从上吸到下」 → **PASS**

- **根因已从两端根除**：
  - 前端彻底不再用 `window.innerWidth/innerHeight` 判距，也不再自行选边——`dragAnchor.ts` 已瘦为「只报窗口内 CSS 坐标 + 阈值」；单测**显式断言**旧选边函数（`pickAnchorWithHysteresis/pickOffset/nearestAnchor/edgeDistances`）**已不存在**，避免与后端权威值打架。
  - 后端为权威判定：`resolve_drag_layout` 用 `window.outer_position() + client*scale` 把「窗口内坐标」换算成屏幕坐标，再做 `decide_anchor`（迟滞死区 `ANCHOR_SWITCH_MARGIN_DIP=32 DIP`，上限 min(w,h)/4）+ `drag_offset_dip`（沿边滑动量，相对屏幕中心）+ 350ms 最小切换间隔 + `slide_path` 6 帧 × 20ms 缓出平滑（`ease_out_cubic`），`reduceMotion` 直接落位、新请求推进序号打断旧动画。
  - Rust 单测覆盖：缓动曲线首尾单调、分帧末帧命中且不越界、最近边四方向、迟滞阻止微动翻转、锚点防抖按最小间隔、拖动偏移换算夹紧、四锚点坐标、断屏拉回主屏。
- **浏览器 mock 实测**：合成指针序列（pointerdown→多次 pointermove→pointerup），`window.__wepulseMock.layoutLog` 由 3 增至 8（delta=5：3 次 `reportDrag` + 1 次 `commitDrag` + 1 次 commit 后 `cfg_get` 同步引发的布局上报），说明「移动上报坐标、松手 commit」链路真实触发；**拖动路径内无 `cfg_patch` 写 `display`**（代码级确认 `IslandShell` 拖动 effect 全程不含 `cfg_patch`）。
- **口径纠偏（重要）**：生产后端常量实为 **32 DIP 死区**；`contract.ts`/代码注释与 mock 中仍写「96 DIP」。这是**文档/ mock 保真度不一致**，不影响生产行为（生产 32 DIP 符合需求「32px 迟滞」）。建议后续统一文案（不阻塞）。
- 证据分类：自动化测试（FE `dragAnchor.test.ts` + Rust `windows.rs` 单测）+ 浏览器 mock（layoutLog 增量）。

### 痛点 3：设置页只显示「连接失败」→ 路径配置引导 → **主场景 PASS / 未登录边界 FAIL（Known Issue）**

- **路径配置指引页（主场景）PASS**：
  - `?win=settings&mock=needpath` 进入引导第 2 步 → 渲染 `PathSetupGuide`：`stepCount=5`、五步标题齐全（打开电脑版微信 / 三横线 / 设置 / 账号与存储 / 存储位置）、有「保存并开始读取」、占位符为中性示例 `D:\WeChat_files\Documents`、**无「连接失败」字样**。
  - 失败态均有「下一步」：`failEmpty / failShape / failNotFound / failNoFolder / failUnknown` 五态文案各异且都给具体动作；`NOT_FOUND→failNotFound`、`INVALID_ARG→failNoFolder(带 detail)`，覆盖后端真实错误码（后端 `wx_set_storage_root` 只会抛 `NOT_FOUND` 与 `INVALID_ARG`，不抛 `WX_NO_LOCAL_RECORD`）。
  - `notLoggedIn`（WX_NOT_LOGGED_IN + needPathSetup=false）→ 显示「位置没问题，只是微信还没登录」卡片（非路径页、非连接失败）。
- **未登录边界 FAIL（真后端）→ 见第四节 Known Issue**：
  浏览器 mock 的 `notlogged` 场景前端渲染正确（`hasNotLoggedMsg=true`、`pathGuideStepCount=0`、无输入框、无「连接失败」）；但**真实后端**在「数据根存在但没有任何帐号目录」时会把 `xwechat_files` 误当帐号，返回 `available=true`（假就绪），导致该分支在真机上永不触发、界面显示假帐号。此为后端 `probe` 缺陷，已路由 software-engineer。

---

## 三、契约对表（FE `contract.ts` ↔ BE `ipc` / `dto.rs`）—— 一致

| 项 | 前端 | 后端 | 结论 |
|---|---|---|---|
| 命令数 | `CommandMap` 53 条（含 `wx_set_storage_root`） | `COMMAND_NAMES.len()==53`；`ipc_contract.rs` 锁 53；`lib.rs generate_handler` 已注册 | ✅ 一致 |
| 有效事件数 | `EventMap` 9 条 | 发射点 9 条（island-view/toast/conn-changed/onboard-step + 5 个 read）；`open-detail` 无发射点（前端已移出 EventMap）；`tray-open-todos` 私有 | ✅ 不变=9 |
| `wx_set_storage_root` | `{ args:{path:string}; result:void }` | `fn wx_set_storage_root(State, path: String) -> Result<(),AppError>` | ✅ 名/键/返回一致 |
| 失败错误码 | 前端映射 `NOT_FOUND / INVALID_ARG`（另含防御性兜底） | 真实抛 `NOT_FOUND`（不存在）/ `INVALID_ARG`（结构不对） | ✅ 覆盖 |
| `WxDetectView` | `needPathSetup: boolean`（必填）+ `hint?: string` | `#[serde(rename_all="camelCase")]`；`need_path_setup: bool`（非 Option，恒序列化）+ `hint: Option`（skip） | ✅ 字段名/必填性/camelCase 一致 |
| `island_layout` | args `state, anchor?, width?, height?, offset?, dragX?, dragY?, commit?` | `state?, anchor?, width?, height?, offset?, drag_x?, drag_y?, commit?`（Tauri2 camel↔snake） | ✅ 一致 |
| 拖动口径 | 只报窗口内 `dragX/dragY` + `commit`，不写 `display` | `resolve_drag_layout` 用窗口 origin 换算屏幕坐标后权威判定 | ✅ 前后端口径对齐 |
| `compute_position` | — | 全仓调用点**已全 6 参**（含单测），无遗漏 5 参 | ✅ |

---

## 四、Known Issue（后端缺陷，已路由 software-engineer）

**症状**：数据根目录存在、但里面还没有任何帐号目录（fresh 安装 / 从未登录同步）时，探测把 `xwechat_files` 目录本身误当「帐号」。

**实测原文**（隔离测试 `qa_uxfix_probe.rs`，`--ignored --nocapture` 可得）：
```
DIAG noacct: storage_root=Some("…\WeChat_files\Documents")
             account_dir=Some("…\WeChat_files\Documents\xwechat_files")
             has_storage=true need_path_setup=false hint=None
```
**期望**：`storage_root=…\xwechat_files`、`account_dir=None`、`has_storage=false`（→ NoAccount / `WX_NOT_LOGGED_IN`）、`hint` 走「先登录」。

**根因**：
- `read_config_roots()` 对 ini 每行同时产出 `父目录\xwechat_files` 与 `父目录` 两个候选（probe.rs:291）。
- `pick_account()` 对「父目录 `…\Documents`」read_dir，只看到子目录 `xwechat_files`。
- `is_non_account_dir()` 的 SKIP 列表**缺 `xwechat_files`**（probe.rs:451-465），于是把它当帐号；`has_db=false` 仍被选中。
- `detect_ex` 走 `Some(account)` 分支 → `storage_root=父目录`、`account_dir=…\xwechat_files` → 假 `Ready`。

**影响**：仅「数据根在、无帐号」时触发；真机（有 4 个帐号目录，candidate1 先命中）不受影响，故真机掩盖此边界。受影响的是 team-lead 点名的 `notlogged` 真机分支。

**建议最小修法**：`is_non_account_dir` 的 SKIP 加入 `"xwechat_files"`；或 `pick_account` 只认「`wxid_*` 形态」或「含 `db_storage`」的目录。前者一行即可，修后「父目录候选」在 `pick_account` 返回 None，`state=NoAccount` 即成立。

**回归锚点**：`src-tauri/tests/qa_uxfix_probe.rs::已知缺陷_数据根空但存在时被误判为就绪`（当前 `#[ignore]`，含正确语义断言；修复后移除 ignore 转常规回归，复跑应绿）。

> 说明：该缺陷**不影响三大痛点中的「找不到路径 → 引导配置」主场景**（主场景 100% 可用）；只影响「已配置路径/已装微信但没登录」时的提示精度。是否本轮必修、抑或记 Known Issue 放行，由 team-lead 裁决。

---

## 五、真机路径探测（只读，未触碰任何聊天库）

- **外部事实（PowerShell 只读）**：`%APPDATA%\Tencent\xwechat\config` 下 2 个 `.ini`，首行「存储位置」父目录均为 `…\WeChat_files\Documents`；其下 `xwechat_files` 存在（子目录 4 个，含 all_users/Backup 等非帐号目录，probe 按 `db_storage` 结构筛真实帐号）。
- **代码发现能力（`--ignored` 测试，只读真实 ini、不扫盘、不开库）**：
  ```
  真机只读：storage_root_present=true need_path_setup=false candidates_tried=6 account_masked_present=true
  ```
  → 后端 `probe::detect_ex(None, 真实config目录, 不扫盘)` **能**从真实 ini 发现数据根，且帐号脱敏、未读任何聊天库。
- **隔离合成测试**（不依赖真实机、可入 CI）：造同构 ini + 假 `xwechat_files` 树，验证「从 ini 发现数据根」「手动指定三种输入规范化」「找不到路径必给选路径提示」「无帐号引导先登录（此条暴露上面 Known Issue）」「逐盘候选布局」。

---

## 六、证据分类汇总

| 结论 | 自动化测试 | 浏览器 mock | 真机只读 |
|---|---|---|---|
| 首次自动引导 / 入口 | onboarding 单测 | island 入口文案 ✅ | — |
| 拖动权威+平滑+迟滞 | FE dragAnchor 单测 + Rust windows 单测 | layoutLog 增量、无 cfg_patch ✅ | — |
| 路径配置指引五步/失败态/占位符 | labels 单测 | needpath：5 步、无「连接失败」、中性占位 ✅ | — |
| 未登录引导（前端） | needsPathSetup 单测 | notlogged：登录卡、无路径页、无「连接失败」 ✅ | — |
| 未登录（真后端） | `qa_uxfix_probe` 反例 ❌ 假就绪 | — | 真机有帐号未触发（掩盖） |
| ini 数据根发现 | `qa_uxfix_probe` 合成 ✅ | — | ✅ 只读发现成功 |
| 契约 53 命令 / 9 事件 / 字段一致 | `ipc_contract` ✅ | — | — |

---

## 七、交付门禁结论

- 三大痛点**主场景全部可交付**：首次有指引（自动弹 + 入口）、拖动不再抽搐（后端权威+32 DIP 迟滞+平滑、前端零选边）、找不到路径时走**路径配置引导而非「连接失败」**。
- 存在 **1 个后端边界缺陷**（未登录态被误判为就绪），仅影响 `notlogged` 真机分支，不影响主痛点；已附行号、复现、最小修法路由 software-engineer，并以 `#[ignore]` 反例固化待修。
- 建议：若本轮时间允许，让后端修该一行（SKIP 加 `xwechat_files`）后我 Round 2 复跑转绿再收口；否则以 Known Issue 记录放行。
