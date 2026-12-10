# WePulse 前后端接口契约（原型阶段 · 锁定版）

> 本文件是前后端并行开发的唯一契约来源。任何一端不得单方面改签名；需要改必须先改本文件并通知对方。
> 契约稳定，两端才能并行；契约一变，并行就变成互相等待。

## 0. 技术形态（已与用户确认）

- 桌面壳：Tauri v2 + Rust（`src-tauri/`）
- 前端：Vite + 原生 JS（无 React/Vue 框架依赖，PRD 明确偏好原生）+ CSS
- 环境事实：本机**无 Rust 工具链**，前端须能在纯浏览器（Vite dev server）下独立跑通全部界面与交互，走 mock 数据；Rust 侧产出完整可编译结构代码，但**不承诺本机编译验证**，须在 README 标注。
- 数据隔离：100% 本地只读。原型阶段所有数据均为内置 mock，不接真实微信数据库、不发网络请求（Jina/AI 仅留接口位与注释）。

## 1. IPC 命令清单（Rust `#[tauri::command]` ↔ 前端 `invoke`）

统一前缀 `wp_`。所有命令输入为 JSON 对象，输出为 JSON（`Result<T, String>`，Rust 侧错误转 String）。

| 命令 | 输入 | 输出类型 | 说明 |
|---|---|---|---|
| `wp_get_status` | `{}` | `SystemStatus` | 巡检状态/托盘灯/健康度/今日消耗 |
| `wp_scan_now` | `{hours:number}` | `ScanResult` | 手动回溯扫描（触发 loading 态） |
| `wp_list_todos` | `{}` | `Todo[]` | 待办看板全部卡片 |
| `wp_update_todo` | `{id:string,action:"done"\|"pin"\|"not_mine"\|"defer"\|"archive"}` | `Todo` | 单条待办消项/纠偏 |
| `wp_add_todo` | `{text:string}` | `Todo` | 手动新增待办 |
| `wp_list_topics` | `{}` | `Topic[]` | 话题聚合（共识/分歧/风险） |
| `wp_get_person` | `{wxid:string}` | `PersonFocus` | 单人跨群焦点 |
| `wp_list_persons` | `{}` | `Person[]` | 关键人物列表 |
| `wp_list_inspirations` | `{}` | `Inspiration[]` | 灵感墙卡片 |
| `wp_archive_inspiration` | `{id:string}` | `Inspiration` | 归档到知识库 |
| `wp_get_heatmap` | `{}` | `HeatCell[]` | 活跃度热力图 |
| `wp_search` | `{q:string}` | `SearchHit[]` | 跨群全文搜索（mock 内过滤） |
| `wp_export` | `{ids:string[],format:"md"\|"html"\|"csv"}` | `{filename:string,content:string}` | 导出片段 |
| `wp_generate_report` | `{period:"week"\|"month"}` | `Report` | 周报/月报 |
| `wp_get_settings` | `{}` | `Settings` | 设置中心 |
| `wp_update_settings` | `{patch:Partial<Settings>}` | `Settings` | 更新设置 |

## 2. 数据模型（TypeScript 风格，两端据此各自定义 struct / interface）

```ts
type TrayState = "idle" | "thinking" | "alert" | "sleeping"; // 绿/黄/红/免打扰

interface SystemStatus {
  tray: TrayState;
  wechat_connected: boolean;
  scanned_groups: number;
  scanned_messages: number;
  last_scan: string;          // ISO 时间
  cost_today: number;         // 人民币元
  cost_month: number;
  cost_limit_month: number;
  version: string;
}

interface ScanResult {
  new_todos: number;
  scanned_messages: number;
  window_overlap_min: number; // 滑动窗口重合分钟
  skipped_silent: boolean;    // 本小时无事→静默
}

type TodoStatus = "待我处理" | "需跟进" | "疑似完成" | "已归档";

interface Todo {
  id: string;
  title: string;
  detail: string;
  status: TodoStatus;
  source_group: string;
  source_sender: string;
  priority: "high" | "normal" | "low";
  ddl: string | null;
  pinned: boolean;
  context: { sender: string; time: string; text: string }[]; // 原始上下文
}

interface Topic {
  id: string;
  title: string;
  group: string;
  consensus: string[];
  disagreements: string[];
  risks: string[];
  heat: number;      // 0-100
  updated: string;
}

interface Person { wxid: string; name: string; groups: string[]; mentions: number; }

interface PersonFocus {
  wxid: string;
  name: string;
  repeated: { text: string; group: string; count: number }[];
  todos: string[];
}

interface Inspiration {
  id: string;
  title: string;
  platform: "公众号" | "B站" | "新闻" | "研报";
  url: string;
  score: number;      // 1-10
  recommend_by: string;
  recommend_quote: string;
  insight: string;
  topic_dir: string;  // 归档目录
  archived: boolean;
}

interface HeatCell { date: string; hour: number; group: string; count: number; }

interface SearchHit {
  id: string; group: string; sender: string; time: string; text: string;
}

interface Report {
  period: "week" | "month";
  range: string;
  done: string[];
  conclusions: string[];
  top_collaborators: { name: string; count: number }[];
  markdown: string;
}

interface Settings {
  dock_mode: "pet" | "island" | "tray_only";
  opacity: number;         // 20-100
  screen_shield: boolean;
  sensitivity: "lean" | "balanced" | "full";
  scan_start: number;      // 小时
  scan_end: number;
  cost_limit_month: number;
  interest_radar: string;
  link_score_min: number;  // 1-10
  keyword_must: string[];
  keyword_block: string[];
}
```

## 3. 前端目录与职责边界

- 前端只写：`index.html`、`vite.config.js`、`package.json`、`src/**`（含 `src/mock/data.js`、`src/api/ipc.js` 适配层）、`README-frontend.md`
- 后端只写：`src-tauri/**`（Cargo.toml、tauri.conf.json、capabilities、src/*.rs）、`README-backend.md`
- **禁止跨边界写文件**

- `src/api/ipc.js` 是适配层关键：检测 `window.__TAURI__`：
  - 有 → 用 `@tauri-apps/api/core` 的 `invoke('wp_xxx', args)`
  - 无（纯浏览器）→ 直接读 `src/mock/data.js` 并返回同结构 Promise，保证界面全功能可预览
  - 两端对上层 view 暴露同一组 `api.wp_xxx(args)` 方法，view 不感知运行在哪

## 4. 视觉主张（前端必守，来自 P0 与 PRD 气质）

- 主张：**"安静值班室"** —— 一个安静巡检、无事不打扰的个人情报台。信息密度高但分层清晰；绿点是常态，红点才告警。
- 禁 emoji 图标（用内联 SVG / lucide 风格线性图标）；禁紫粉渐变。
- 主色走冷静的墨蓝/石板灰 + 单一强调色（琥珀/青，代表"有新情报"）；三色托盘灯（idle 绿 / thinking 黄 / alert 红）严格按 PRD。
- 字号只用 8 档：12/14/16/20/28/40/56/72；正文≥14px；标题与正文比≥3。
- 间距 4 的倍数；主容器 ≥900px 居中；节间 72/112 交替。
- 深浅对比 ≥4.5:1；所有状态（加载/空/有数据/错误/禁用）都要有可见呈现。
- 布局家族≥4 种：不做成一水儿卡片网格。可用：满宽状态条、左导航+右内容分栏、热力矩阵、编号列表、表格、抽屉浮层。

## 5. 四模块视图（前端必须全部覆盖）

1. **待办看板 + 桌面浮层**：左侧任务树（待我处理/需跟进/疑似完成/已归档四档），右侧详情+原始上下文；一个可切换的"灵动岛/桌宠"浮层预览组件（含 idle/thinking/alert/sleeping 四态 + 收缩胶囊滚轮预览 + 单条 Pin 便签）；四态切换可点。
2. **话题洞察 + 人物焦点**：话题卡片展示共识/分歧/风险三栏；关键人物 chips 点击切换 PersonFocus。
3. **灵感墙 + 知识库**：灵感卡片带平台标签/评分/推荐语/启发；归档动作；知识库目录树。
4. **热力图 + 搜索 + 周报**：日历×小时热力矩阵（色阶）；搜索框即时过滤；周报/月报切换与 Markdown 预览。
5. **顶栏 + 设置中心 + 台账**：全局状态条（托盘灯/巡检统计/今日消耗/手动回溯按钮）+ 设置抽屉（表单控件，从 wp_get_settings 读）。

## 6. 验收标准（自证，交给 QA 前必须自检）

- 浏览器 `npm i && npm run dev` 能打开，五个视图全部可点、有数据、有状态变化。
- 每个 IPC 命令在前端都有对应调用点（哪怕只是初始化拉取）。
- Rust 侧每个 command 都有 `#[tauri::command]` 且与本表签名一致，mock 数据来自 `src-tauri/src/mock_data.rs` 或内联。
- 前端无任何外链 CDN，图标内联。
- 两端各自写 `README-frontend.md` / `README-backend.md`，说清启动方式与环境限制。
