# WePulse · 微信多群只读 AI 助理（原型）

一座**安静的值班室**：100% 本地只读地巡检多个微信群，把真正需要你处理的事捞进待办，无事时彻底静默。

> 本仓库是**原型**（prototype）阶段的交付物，不是可发布的完整产品。前端可在浏览器完整预览；Rust/Tauri 侧为完整结构代码但**未在本机编译验证**（原因见下）。

---

## 一、这是什么

基于 `PRD：微信多群只读 AI 助理（Windows 桌面端 + MCP_Skill）` 制作的 Tauri v2 桌面端原型，覆盖 PRD 四大模块：

| 模块 | 原型实现 | 入口 |
|---|---|---|
| **待办看板 + 桌面浮层** | 待我处理 / 需跟进 / 疑似完成 / 已归档四档任务树；任务详情与原始聊天上下文；灵动岛/桌宠双形态浮层预览，四态（idle/thinking/alert/sleeping）可切换，收缩胶囊滚轮预览、单条 Pin 便签 | 侧栏「待办看板」/「运行台账」 |
| **话题洞察 + 人物焦点** | 话题卡片分别列出共识 / 分歧 / 风险；关键人物 chips 切换跨群焦点视图 | 侧栏「话题洞察」 |
| **灵感墙 + 知识库** | 灵感卡片含平台标签、评分、推荐语、一句启发、归档目录；归档动作生效 | 侧栏「灵感墙」 |
| **热力图 + 搜索 + 周报** | 日历×小时热力矩阵；跨群全文即时检索；周报/月报切换 + Markdown 预览 | 侧栏「热力与检索」 |

顶栏是全局状态台：托盘灯、已连/已扫群数、上次巡检、今日与当月消耗（¥）。设置抽屉可改常驻形态、透明度、录屏隐身、敏感度、巡检时段、月上限、兴趣雷达等。

所有数据都是内置中文 mock（真实业务感），**不发任何网络请求、不接真实微信数据库**——真实接入是后续版本的演进方向。

## 二、怎么跑（两条路）

### 路线 A：浏览器预览（本机已验证可用）

```bash
cd E:/Desktop/work/WeChatHelper
npm install
npm run dev
# 打开 http://localhost:5173
```

前端走 `src/mock/data.js`，界面与交互全部可点、有数据、有状态变化。已验证：
- `npm run build` 成功（2218 模块，335ms，零错误）
- dev server 首页 HTTP 200，中文标题与内联 SVG 图标正常
- 16 个契约命令在前端均有调用点；无 CDN 外链、无 emoji 图标

### 路线 B：Tauri 桌面壳（本机未验证）

需要**有 Rust 工具链的机器**：

```bash
rustup install stable          # 本机没有，需先装
npx tauri icon                 # 生成图标（bundle.icon 缺文件会构建失败）
npm run tauri dev              # 或 npm run tauri build
```

`src-tauri/` 是完整的 Tauri v2 + Rust 命令层，16 个 `#[tauri::command]` 已定义并注册，权限白名单仅 `core:default`（无任意 fs/shell/http）。

## 三、必须如实说明的限制

1. **本机无 Rust/cargo 工具链**：`rustc`、`cargo`、`cargo tauri` 均不存在。Rust 侧只做了静态自查（命令数量、字段对齐、JSON 合法性、行数门禁），**未做 `cargo check` / 编译验证**；编译期问题无法在本机排除。首次在有工具链的机器上编译若报错，优先看依赖版本解析。
2. **本机无 playwright**：界面视觉度量门禁的 9 条浏览器实测项（标题换行、首屏焦点、留白、侧栏占比等）未跑，改为静态估算 + 人工看截图验证；**跳过不等于通过**。
3. **设计门禁 `design_presence_check` 脚本崩溃**（ZeroDivisionError）：该脚本按 `.html` 里的 section 计数，Vite 单挂载点 index.html 无静态 section，属于工具对 SPA 的适配缺陷，非项目问题；`layout_variety_check` 已 PASS。
4. **复用映射已核验修正**（详见 `REUSE-AUDIT.md`）：PRD 中 `sebastian-wong0412/Moocha` 已 404 消失，`xiaohei366/TODOList-WindowsPet` 真实名为 `TODOList-DesktopPet`。桌宠四态状态机在本原型由前端自行实现。多个声称复用的项目 star 数仅 0–9，适合"抄思路"而非直接依赖。
5. **原型不含真实微信协议与解密**：`sjzar/chatlog` 等只读底座的接入是 v0.1+ 的演进工作，本原型只在 Rust 代码里留了接口位与 TODO。

## 四、目录结构

```
.
├── CONTRACT.md          # 前后端接口契约（唯一来源，16 命令 + 数据模型）
├── REUSE-AUDIT.md       # 开源复用核验记录
├── PROJECT_STATE.md     # 项目状态
├── index.html           # Vite 挂载点
├── vite.config.js
├── package.json
├── src/                 # 前端（原生 JS + CSS，无框架）
│   ├── main.js          # 入口、视图路由、顶栏
│   ├── styles.css       # 设计 token + 全部样式（深浅双主题）
│   ├── api/ipc.js       # IPC 适配层：Tauri 环境 invoke / 浏览器环境 mock
│   ├── mock/data.js     # 全命令中文 mock 数据
│   ├── views/           # dashboard / insights / inspiration / analytics / ledger
│   ├── components/      # overlay（桌宠/灵动岛四态浮层）/ settings（设置抽屉）
├── src-tauri/           # 后端（Tauri v2 + Rust）
│   ├── Cargo.toml / build.rs / tauri.conf.json
│   ├── capabilities/default.json
│   ├── src/{main,lib,models,commands,mock_data,mock_insight,export}.rs
│   └── README-backend.md
└── README-frontend.md   # 前端说明
```

## 五、前后端如何对接

`src/api/ipc.js` 是关键适配层：检测 `window.__TAURI__`，有则用 `@tauri-apps/api/core` 的 `invoke`，无则读 mock 返回同结构 Promise。上层视图只调 `api.wp_xxx(args)`，不感知运行在哪。契约字段与 Rust `struct` 严格 snake_case 对齐，枚举取值用 serde rename 锁定（如 TodoStatus 为中文四档）。

## 六、下一步（演进，不在本原型范围）

1. 装 Rust 工具链 + 生成图标 → 实机 `npm run tauri dev` 联调 16 个命令
2. 接入 `sjzar/chatlog` 只读底座（水位线增量 + 滑动窗口防截断 + 开机补扫）
3. 按 `REUSE-AUDIT.md` 的核验结论，替换已失效/低质复用目标，补齐桌宠四态状态机与 Pin 便签的真实交互
