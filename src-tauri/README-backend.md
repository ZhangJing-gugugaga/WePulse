# WePulse 后端（src-tauri）说明

Tauri v2 + Rust 命令层，实现 CONTRACT.md 第 1 节全部 **16 个 `wp_` IPC 命令**，
原型阶段全部返回内置中文 mock 数据（`src/mock_data.rs` / `src/mock_insight.rs`），零网络请求。

## 一、环境事实（必读，不夸口）

- **本机无 Rust / cargo 工具链，以下代码未经过本机 `cargo check` 或 `cargo build` 编译验证。**
  代码为按 Tauri v2 官方规范编写的完整结构代码，并已做静态自查（见第五节），但**编译期问题（版本冲突、
  类型推断差异）无法在本机排除**。首次在有工具链的机器上编译时若报错，优先检查依赖版本解析结果。
- 前端在纯浏览器（Vite dev server）下可独立跑通全部界面与交互（走 `src/mock/data.js`），
  不依赖本目录编译成功；本目录仅在 `tauri dev/build` 时参与。

## 二、环境要求与编译命令

| 项 | 要求 |
|---|---|
| Rust | stable 1.77+（`rustup` 安装，含 `cargo`） |
| Node.js | 18+（前端构建用） |
| Windows | WebView2 Runtime（Win11 自带；Win10 由 NSIS 引导安装器补装，见 tauri.conf.json `webviewInstallMode`） |
| 系统 | Windows 10/11（PRD 目标平台） |

```bash
# 在项目根目录（E:/Desktop/work/WeChatHelper）
npm install                     # 安装前端依赖（含 @tauri-apps/cli）
npx tauri icon <1024源图.png>   # 首次必做：生成 icons/（见 icons/README.md）
npx tauri dev                   # 开发调试：拉起 Vite + Rust 窗口
npx tauri build                 # 产出 NSIS 安装包
```

首次编译会拉取并编译全部 crate（tauri/serde/chrono），耗时约 3-10 分钟，属正常。

## 三、文件结构

```
src-tauri/
├── Cargo.toml             # tauri 2.1 / serde / chrono，release 体积优化；无任何 tauri-plugin-*
├── build.rs               # tauri-build 构建钩子
├── tauri.conf.json        # productName WePulse / identifier com.wepulse.desktop / NSIS bundle
├── capabilities/
│   └── default.json       # 权限白名单：仅 core:default，无 fs/shell/http（进程边界最小权限）
├── icons/
│   └── README.md          # 占位说明：用 npx tauri icon 生成，不放伪造二进制
└── src/
    ├── main.rs            # 入口：仅声明 windows_subsystem + 调 run()，零业务
    ├── lib.rs             # 装配：manage 状态 + generate_handler 注册 16 命令
    ├── models.rs          # 契约第 2 节全部 struct/enum，serde 序列化，snake_case
    ├── commands.rs        # 16 个 #[tauri::command] + IPC 入口参数校验 + Mutex 状态
    ├── export.rs          # wp_export 的 md/html/csv 渲染（HTML 全字段转义防注入）
    ├── mock_data.rs       # mock：系统状态/待办/话题/周报/设置默认值
    └── mock_insight.rs    # mock：人物焦点/灵感墙/热力图/搜索语料
```

## 四、命令清单（与 CONTRACT.md 逐条对齐）

| 命令 | 状态管理 | 校验要点 |
|---|---|---|
| wp_get_status | 读 + 设置联动 | 月上限取自 Settings；消耗≥80% 上限托盘转黄（PRD 成本保护） |
| wp_scan_now | 无 | hours ∈ [1,168]，越界报错 |
| wp_list_todos | 读 | — |
| wp_update_todo | 写 | action 白名单 done/pin/not_mine/defer/archive；id 必须存在 |
| wp_add_todo | 写 | text 非空且 ≤200 字符 |
| wp_list_topics | 无 | — |
| wp_get_person | 读 | wxid 非空；未知 wxid 报「未找到」不返回推测数据 |
| wp_list_persons | 无 | — |
| wp_list_inspirations | 读 | — |
| wp_archive_inspiration | 写 | id 必须存在；置 archived=true |
| wp_get_heatmap | 无 | 程序化生成 14 天 × 4 群 × 9-21 点 |
| wp_search | 读 | q 非空 ≤100 字符；语料内大小写不敏感过滤，上限 50 条 |
| wp_export | 读 | ids 非空 ≤200 条且逐项合法；format 白名单 md/html/csv |
| wp_generate_report | 无 | period 白名单 week/month |
| wp_get_settings | 读 | — |
| wp_update_settings | 写 | opacity 20-100 / link_score_min 1-10 / 扫描时段 0-23 且开始<结束 / 月上限 (0,100000] / 关键词无空项 |

所有错误统一 `Result<T, String>` 中文文案归一化；Mutex 中毒报「内部状态异常，请重启应用」。

## 五、静态自查记录（本机可做的部分）

以下自检已通过脚本核对：

1. **命令数量与覆盖**：`#[tauri::command]` 定义 16 个，`generate_handler!` 注册 16 个，
   两者 diff 为空，且与契约表 16 命令逐一对上（脚本核对通过）。
2. **JSON 合法性**：tauri.conf.json 与 capabilities/default.json 均通过解析。
3. **字段一致性**：models.rs 全部 struct 字段名与契约第 2 节逐字段比对（snake_case，无 rename 需求）；
   枚举序列化值锁定：TodoStatus→「待我处理/需跟进/疑似完成/已归档」、Platform→「公众号/B站/新闻/研报」、
   TrayState→idle/thinking/alert/sleeping、DockMode→pet/island/tray_only、Sensitivity→lean/balanced/full。
4. **单文件规模**：全部源文件非空非注释行 ≤300（commands 249 / models 241 / mock_data 232 /
   mock_insight 174 / export 101 / lib 29 / main 4）。
5. **进程边界**：capabilities 仅 `core:default`；无任意 fs/exec/eval 通道；导出 HTML 全转义。

**未验证项（工具链缺失无法执行）**：cargo check / clippy / 实际 invoke 联调。前端联调时若遇
反序列化报错，先确认前端传参键名与第四节校验要点一致。

## 六、接真实 chatlog 只读底座的演进路径（接口位已留）

原型代码中所有 mock 种子函数均带 `TODO(chatlog)` 注释，替换点集中在数据层，命令签名与校验不动：

| 阶段 | 改动 |
|---|---|
| v0.1 采集 | 引入 sjzar/chatlog 只读复用代码解密本地微信库；`mock_data` / `mock_insight` 各函数改为查询封装（保留同名函数，命令层零改动） |
| v0.1 路由 | 四级智能路由（大任务/小任务/灵感/静默）的 AI 判定结果写入 `AppState.todos` 与灵感列表；每小时滑动窗口（12 分钟重合）增量扫描替代 `wp_scan_now` 的静态返回 |
| v0.1 搜索 | `mock_insight::search_corpus` → SQLite FTS5 索引（FTS5 + jieba 分词），支持关键词+发言人+群名+日期组合 |
| v0.1 灵感 | `seed_inspirations` → Jina Reader 正文抓取（`r.jina.ai`）+ 兴趣雷达打分 + Obsidian 兼容目录树落盘（`wp_archive_inspiration` 的 TODO(archive) 位） |
| v1.0 成本 | cost 字段改整数分内部记账，序列化边界换算元，防浮点累积；触顶自动降级停灵感抓取 |
| v1.0 持久化 | `AppState` 接 tauri-plugin-store 或本地 JSON 持久化（settings/todos 重启保留） |
| v1.0 通知 | 补 tauri-plugin-notification + 托盘三色图标（icons/README.md 已预留 tray_idle/thinking/alert 三图位） |
| 密钥 | API Key 用 Windows DPAPI 封装本地存储（复用 wechat-chatlog-plus 逻辑），绝不进前端 bundle、绝不打日志 |

安全底线不变：100% 本地只读、白名单硬隔离、聊天原文不出本地（语音/OCR 明确走云端时才出，且带前置过滤）。
