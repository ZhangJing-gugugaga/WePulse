# 开源复用核验记录

> 原则：能复用绝不从 0 写。但复用映射必须真实——照抄 PRD 的仓库名会引入已消失或改名的项目。
> 核验方式：GitHub API 实查（`gh api repos/<repo>`），核验日期 2026-12-10。

## 核验结果

| PRD 中声称的仓库 | 真实状态 | Star | 最近推送 | 结论 |
|---|---|---|---|---|
| `sjzar/chatlog` | ✅ 存在、活跃 | 9173 | 2025-10-20 | 核心底座，真实可复用 |
| `Sherlock488/wechat-chatlog-plus` | ✅ 存在 | 3 | 2026-08-30 | 小项目，DPAPI 逻辑参考 |
| `minghchen/dailybot` | ✅ 存在 | 7 | 2025-10-05 | Jina Reader 上下文逻辑参考 |
| `Weihong-Liu/vx_chat_analysis` | ✅ 存在 | 7 | 2026-02-03 | 主题聚类 Prompt 参考 |
| `ronething/chatlog-summarizer` | ✅ 存在 | 9 | 2025-06-08 | JSON 摘要设计参考 |
| `sansan0/TrendRadar`（PRD 写作 `SANSAN0`） | ✅ 存在、很活跃 | 64260 | 2026-12-06 | 兴趣雷达打分逻辑参考；注意仓库名大小写 |
| `HuseynDeveloper/Mintu` | ✅ 存在 | 5 | 2026-11-29 | Tauri 双形态窗口骨架参考 |
| `sebastian-wong0412/Moocha` | ❌ **404 未找到** | — | — | **PRD 引用失效**，四态表情需自研或另找替代 |
| `xiaohei366/TODOList-WindowsPet` | ⚠️ **真实名为 `xiaohei366/TODOList-DesktopPet`** | 0 | 2026-10-27 | PRD 仓库名写错，已更正 |
| `alanfloyd-dev/desktop-todo-widget` 等 4 个悬浮窗项目 | ✅ 存在 | 低 | — | 悬停/吸附/滚动预览逻辑参考 |
| `scarylasers/HopperDock` | ✅ 存在 | — | — | 侧边让位设计参考 |
| `Flowdesktech/Snapboard` | ✅ 存在 | 19 | 2026-04-19 | 录屏隐身 + Pin 便签参考 |
| `dan0dev/ScreenPrompt` | ✅ 存在 | 49 | 2026-12-09 | WDA_EXCLUDEFROMCAPTURE 封装参考 |
| `hicccc77/WeFlow` | ✅ 存在、活跃 | 16596 | 2026-12-09 | 看板布局 + 热力图参考 |
| `allen7u/wechat-history-dashboard` | ✅ 存在 | 0 | 2026-04-26 | 看板布局参考 |
| `LonglongLab/liaoji` | ✅ 存在 | 9 | 2026-12-09 | SQLite FTS 搜索参考 |
| `dengzi111/wechat-chat-export` | ✅ 存在 | 3 | 2026-10-04 | 多格式导出参考 |

## 需要如实告知用户的两点

1. **Moocha 项目已消失**（GitHub 返回 404）：PRD 中"直接采用其状态机设计与表情映射代码"无法执行。桌宠四态状态机在本原型中由前端自行实现（状态机本身不复杂，属于合理的"不得不写"）。后续真实版本需另寻替代仓库或自研。
2. **多个复用目标 star 数极低（0–9）**：`minghchen/dailybot`、`Weihong-Liu/vx_chat_analysis`、`ronething/chatlog-summarizer` 等均为个人小项目，代码质量与维护性未经社区验证，适合"抄思路"而非"直接依赖"。真正值得直接集成的成熟项目是 `sjzar/chatlog`（9.1k star）、`sansan0/TrendRadar`（64k）、`hicccc77/WeFlow`（16.6k）。

## 原型阶段的复用落地

本轮是原型，不可能把十几个仓库真正拉下来拼装（那属于 v0.1–v1.5 的真实系统阶段）。原型里"能复用绝不从0写"的落地方式是：
- 图标用成熟的 lucide 线性图标方案，不手绘 SVG 路径
- 前端无框架依赖（符合 PRD 原生偏好），热力图/搜索用现成算法思路而非重复造轮子
- Rust 侧用 serde/tauri 官方 crate，不手写序列化与 IPC
- 每个模块在 README 里标注未来真实接入哪个仓库
