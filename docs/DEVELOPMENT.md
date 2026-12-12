# WePulse 开发与发布流程

## 开发 Agent Goal Prompt

**2026-12-13 · T13 桌面主交互重做**　把下方整段交给开发 Agent。四项决定已确认，当前候选版仍是旧交互。旧脚手架提示已移到 [历史版本](https://github.com/ZhangJing-gugugaga/WePulse/blob/5f1e92afdd796bc4460a111e757e1b9edeb0017e/docs/DEVELOPMENT.md)。

```text
在 WePulse 现有 Windows 项目中完成 T13，并验证涉及的 T15 窗口行为。交付能从 Windows 桌面直接使用的应用。用户写文档时只想瞥一眼提醒，开始做事后要把清单放在自己习惯的位置，边回微信边处理任务。以这两个场景验收设计和手感。桌宠暂不排期。

开工
读 AGENTS.md、README.md、TODO.md、CHANGELOG.md 的原型复盘及 2026-12-13 决定。核对 docs/PROJECT-SPEC.md 的 S01、S07、S08、S15、A2、A6，DESIGN.md、docs/PAGE-STRUCTURE.md、docs/ARCHITECTURE.md 和 docs/ISLAND-ACCEPTANCE.md。先看 git status，保护现有修改。沿用 Tauri v2、Rust、React、SQLite。优先检查 src/island/IslandShell.tsx、Panel.tsx、src-tauri/src/ipc/cmd_island.rs 和 platform/windows.rs 的布局、失焦、焦点与位置保存。可重做旧视觉和窗口组织，保留现有任务数据和功能。新增依赖按 docs/REGISTRY.md 核验。

四项已确认的产品决定
1. 灵动岛负责极简状态、快速通知和临时预览。待办清单承载主要操作。两者独立记忆位置，稳定状态互斥，清单打开时岛消失，主动收起后岛回原位。跨屏也遵守此规则。单条 Pin 便签仍可独立存在。
2. 清单是一张可自由拖动、调整大小的悬浮便笺。第一次打开默认在屏幕可用工作区左上角，小巧如书签，直接看见可操作的任务。以后优先恢复上次清单所在屏幕、位置和大小。岛默认顶部居中，可单独拖动贴边。禁止用岛的锚点定位清单。
3. 清单默认保持展开。点外部、切换应用、对照微信、打开设置都不自动收起。移除依赖“锁定展开”的操作。提供明确的收起按钮，Esc 从菜单、详情逐层返回。保护未提交草稿，收起再开保留分组与阅读位置。
4. 近距离用连续位移和轮廓变化过渡到目标位置，收起时反向过渡。远距离或跨屏时，起点轻缩，目标位置同步舒展，避免大面板横穿屏幕。减少动态效果时直接切换。按实际 Windows 表现调节距离、时长与缓动。禁止原位硬撑开、瞬移后补动画、白闪或残留透明点击区域。

按此顺序实现并实测
一、先用本机手记走通悬停预览、打开、拖动、缩放、切应用、主动收起、重开和重启。分别移动岛和清单，检查两套位置互不覆盖。旧配置只有岛位置时清单走首次默认值。托盘“打开待办”找回同一张清单，仅托盘模式收起后回到托盘。
二、在写字时触发普通新增、急事和免打扰。悬停只预览，可滚轮浏览，离开回到静息。通知不抢焦点、不强开清单。清单已开时新任务就地更新，不弹第二个岛，不重复打扰，不挤走当前编辑行。保留原有通知策略及隐私边界。
三、验证中文输入回车、两次点击内看原话、推迟、完成撤销、独立便签和长列表。快速反向切换、重复点击托盘、拔屏、混合缩放、全屏恢复都应找得回当前界面。只有可见控件接收点击，界面外的桌面照常可用。关闭设置仍常驻，明确退出无残留。
四、补状态切换、坐标恢复与焦点回归测试。执行 npm run test:fe、npm run build 和 Windows Rust 测试，按下方构建说明启动真实 Tauri 程序。用隔离数据从正常入口复测，记录近距、远距来回切换的连续画面或带时间的窗口轨迹，另核对键盘焦点与鼠标命中。静态截图无法证明动效手感。

交付
按 TODO.md 的 T13 和 T15 分项报告提交、环境、操作、实际结果及未验项。更新验收记录、TODO 和 CHANGELOG。把自动测试、本机 Windows、消息回放、真实群及安装分别记录。缺少双屏等环境时如实保留对应待验项，继续完成可测部分。无需真实微信、付费服务或用户数据库即可做本轮桌面工作。T01–T12 的业务风险继续单列，不能因完成桌面交互而宣布可正式使用。检查差异后提交并推送当前工作分支，不发布或部署。
```

## 工作顺序

1. 先以 [项目规范](PROJECT-SPEC.md) 的一条验收场景确定范围，记录输入、入口与用户完成条件。新做桌面交互时先对照 [设计规范](../DESIGN.md) 和 [窗口结构](PAGE-STRUCTURE.md)。
2. 沿用当前工程和锁文件，核对 Node、Rust、Tauri 和 Windows 构建工具版本后安装依赖，把启动、测试和打包命令记录在此页。当前工作树的快速开始以 [文档索引](../README.md) 为准。
3. 桌面交互先用本机手记从真实 Windows 窗口验证，涉及群任务时再补隔离消息回放。修改逻辑时覆盖来源、改期、覆盖不全、断线重试、撤销与重启。采用符合权限范围的样本，记录输入模式。
4. 真实试用要从授权、连接和正常入口走完，并确认任务与扫描状态能持久化。单独记录 Windows 和微信版本、多屏条件、记录到的漏报和误报、失败原因及未覆盖类型。
5. 后续模块按 [TODO](../TODO.md) 分期。变更影响放入对应规范，确认后的移除或重大取舍进入 [CHANGELOG](../CHANGELOG.md)。

## 本机实测：启动 / 测试 / 构建

2026-12-12 在本机（Windows 10 `10.0.19045`、Node v22.23.4、npm 10.9.9、rustc 1.100.1、MSVC 14.44.35207、Windows SDK 10.0.22621.0）实测通过的命令与结果。下表保留早期联调时的结果。后续测试数量和离线包重打记录以 [灵动岛验收](ISLAND-ACCEPTANCE.md) 为准。常用命令见 [README](../README.md#本机实测命令)。

| 用途 | 命令 | 实测结果 |
| --- | --- | --- |
| 浏览器内演示（内存 mock） | `npm run mock` | 以 `--mode mock` 启动，等价于 `VITE_USE_MOCK=1`；端口被占用时用 `npx vite --port 5174 --mode mock` |
| 真实后端联调 | `npm run dev` | 走 Tauri `invoke` |
| 类型检查 + 打包 | `npm run build` | `tsc -b && vite build` 通过，产物 `dist/index.html` 存在 |
| 前端单测 | `npm run test:fe` | `node --test` 跑 `tests/fe/*.test.ts`，**37 项全绿** |
| 后端编译检查 | `cargo check --all-targets --target x86_64-pc-windows-msvc` | 0 error / 0 warning |
| 后端全量测试 | `cargo test --tests --target x86_64-pc-windows-msvc` | **229 passed / 0 failed / 1 ignored** |
| 打包 | `npm run app:build` | NSIS 安装包产出到 `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/` |

构建注意事项：

- **必须在 MSVC 环境里构建，并且显式写 `--target x86_64-pc-windows-msvc`。** Git Bash 的 `/usr/bin/link.exe` 会抢在 MSVC linker 前面，报错形态与真实的编译错误很容易混淆。本机 MSVC 在 `D:\dev-tools\vs-buildtools`，需要用 vsWhere 定位后导 `PATH` / `INCLUDE` / `LIB`。
- **构建顺序有硬依赖**：`generate_context!` 在 `dist/` 不存在时 panic，`tauri-build` 在缺 `src-tauri/icons/icon.ico` 时直接失败。先 `npm run build`，再 `cargo check`。
- 全量测试里有 1 项 `#[ignore]`，是需要真实微信库的真机只读探针；加 `-- --include-ignored` 才会执行，执行结果只输出数据根是否命中、候选数与账号掩码，不输出路径以外的账号内容。

说明：

- Windows 上 npm 脚本由 cmd.exe 执行，不能写 `VITE_USE_MOCK=1 vite` 这种 POSIX 前缀赋值，
  因此由 `vite.config.ts` 的 `define` 按 `--mode mock` 注入 `import.meta.env.VITE_USE_MOCK`。
- 前端单测只覆盖纯函数（状态优先级、四态尺寸、时间显示、用户可见文案禁用术语、首次引导判定、路径指引判定、拖动阈值）；
  四态切换、清单操作、引导、移除群、补建与便签的浏览器内验证脚本不属于仓库内容，
  由前端工程师在验收时临时执行并回报结果。
- 窗口入口按 `?win=` 分发：`island`（默认）、`settings`、`note&todoId=<id>`、`history`。
- 演示场景 `?mock=`：`ok`（默认）、`empty`、`nowx`、`wxversion`、`security`、`nokey`、`balance`、`envkey`（密钥来源为开发环境注入）、`needpath`（数据根找不到 → 路径指引）、`notlogged`（数据根在但未登录 → 登录引导）。
- 密钥来源三态由 `cfg_get` 的 `advanced.keySource` 报告（`env` / `dpapi` / `none`），只报来源、不携带密钥任何字符；
  前端只按来源显示日常用语，不回显、不写入本地存储。

## 验证证据

| 验证 | 提交证据 |
| --- | --- |
| 组件检查 | 键盘、焦点、空态、失败态、系统明暗、长文本及缩放。可用浏览器辅助。 |
| Windows 交互样机 | 展开收起、退出和重开、关设置后仍常驻、全屏、多屏、系统 Toast。保存对应窗口和流程记录。 |
| 业务流程 | 标注回放或授权真实样本，提供操作步骤、预期与观察结果，覆盖重试、重复、改期和权限变动。 |
| 发布候选 | 源码版本、候选包版本和哈希、系统矩阵、干净环境安装与升级结果。细节见 [部署说明](DEPLOYMENT.md)。 |

开发进程启动后记录所属项目和端口。收尾按本次进程范围核对父子进程、端口和窗口是否确实退出。自动化、协作者和构建工具的通过记录应能追溯到实际产物与复现步骤。

## 组件发布流程

组件通常随 Windows 应用交付。若需独立分发，先在 [组件仓库](REGISTRY.md) 登记用途、接口、依赖、许可证和版本，再验证样例与 Windows 实际入口。然后生成可重复的发布产物，记录变更、影响范围与校验结果。外部发布的目标、版本与产物由用户明确批准后执行。
