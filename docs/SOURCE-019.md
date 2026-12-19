# 只有电脑版微信时怎样验证消息来源（历史记录）

> 2026-12-19 补记：本文保留 0.1.9 调研记录；0.1.15 起已通过独立实现的 `memkeys.rs` 只读直读跑通 Weixin 4.2.1.53，当前主路径与规则见 [PROJECT-SPEC.md](PROJECT-SPEC.md) 和 [真机与真实模型验收](ACCEPTANCE-20261216-REAL-MODEL.md)。

> 2026-12-14 补记。下文保留 0.1.9 调研时的发行页信息。0.1.10 已取得并内置 WeFlow Lite 1.5.0 Windows x64 运行包，本机服务未就绪，[单群同步验收失败](WEFLOW.md)。

2026-12-13，Windows 10 x64，WePulse 0.1.9。复核 T04、T16。从 Windows 桌面打开「连接微信」，预期用户能选定本人工作群，最小化微信后不必再操作。需要从该群实际收到新消息，断线后可回查，能确认任务和提醒归属。

**本机最后能证明的是客户端运行、存储位置存在。** 运行 [source_evidence](../src-tauri/tests/source_evidence.rs) 的 Windows 元数据检查，结果为 4.2.1.53、两个候选目录、`verified=false`、`available=false`、`WxKeyUnavailable`。未获取聊天内容。没有正在运行的 WeFlow 或 TraceMemo，也没有发现 WeFlow 默认端口上的服务。群样本仍为零。

[账号检查](../src-tauri/src/datasource/wechat/probe.rs#L115) 要求当前会话的账号目录已被核实。生产探测中没有赋值给 `verified_account_dir` 的来源。[读取检查](../src-tauri/src/datasource/wechat/mod.rs#L64) 到这里已返回。此时错误码不代表已打开某个聊天库并发现口令错误。即使通过选择器让用户声明账号或群，也还需能按账号和群读取正文的服务。

## 官方选群入口能提供什么

以下为实际访问的微信开放文档及 GitHub 固定版本，未注册应用、调用真实账号或发送消息。

| 入口 | 公开契约 | 对本项目的判断 |
| --- | --- | --- |
| [PC OpenSDK](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_PC_APIs/guideline.html) | 网站应用获批后可拉起或分享 PC 小程序 | 这些权限不包含按群读个人微信聊天历史 |
| [聊天工具开放模式](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/chatToolOpenMode.html) 和 [enterChatToolMode](https://developers.weixin.qq.com/miniprogram/dev/api/chattool/wx.enterChatToolMode.html) | 可让用户选择一个或多个聊天室 | 可供小程序绑定用户选择的聊天室，未提供普通发言流 |
| [getChatToolInfo](https://developers.weixin.qq.com/miniprogram/dev/api/chattool/wx.getChatToolInfo.html) | 返回 opengid、group_openid 等聊天室与成员标识 | 未见映射到 Windows 登录会话和本机消息分片的契约，返回结果不含历史消息 |
| [动态卡片](https://developers.weixin.qq.com/miniprogram/dev/server/API/mp-message-management/updatable-message/api_setchattoolmsg.html) 和 [群任务提醒](https://developers.weixin.qq.com/miniprogram/dev/api/chattool/wx.notifyGroupMembers.html) | 更新特定小程序活动卡片的完成状态，或提醒成员 | 依赖事先使用卡片或应用任务，无法发现大家在自然聊天中安排的事项 |
| [客服事件](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/customer-message/receive.html) 和 [选择文件](https://developers.weixin.qq.com/miniprogram/dev/api/media/image/wx.chooseMessageFile.html) | 客服会话事件，或用户主动选择会话文件 | 不能用来持续获取指定工作群的普通发言 |

对照[微信小程序 API 定义](https://github.com/wechat-miniprogram/api-typings/blob/f0ebbc3392b6abd50d1edf5f7bd1784d4f62137f/types/wx/lib.wx.api.d.ts#L25404-L25451)（MIT）和[服务端 API 目录](https://developers.weixin.qq.com/miniprogram/dev/server/API/)，未找到可按上述标识订阅或补读普通群消息的接口。没有据此增加一个选完群却读不到记录的按钮。

## 机器人接口、Windows 注册和已有服务

- [腾讯 openclaw-weixin](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/LICENSE)（MIT）的[消息结构](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/api/types.ts#L193-L229)有可选 group_id。[查询](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/api/api.ts#L457-L496)按机器人更新游标获取消息，[入站处理](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/src/messaging/inbound.ts#L285-L296)将会话设为 direct。未见列出用户已有群和回查其历史的操作。不能只看 group_id 就推断目标群可读。
- Windows Search 服务正在运行。按微信相关名称检查 32/64 位搜索协议处理程序、同步根注册、当前用户 AppX 包和注册应用，未发现对应的消息查询提供方。`weixin` URL 协议注册为将参数交给微信程序的打开命令。未触发协议，未检索系统索引内容。该检查不能排除使用其他名称的扩展。
- [WeFlow Lite 1.5.0](https://github.com/hicccc77/WeFlow/releases/tag/v1.5.0) 在本次复核时只列出 macOS ARM64 包和校验文件。[1.4.1](https://github.com/hicccc77/WeFlow/releases/tag/v1.4.1) 列有 Windows x64 安装包。用 GitHub Git Trees 比较 [1.4.1](https://github.com/hicccc77/WeFlow/tree/494dc4f1f2eaa8618e0367d6d56a83ae6c7502d9) 与 [1.5.0](https://github.com/hicccc77/WeFlow/tree/477956c6b5bb97131dbac02a65afd3cea01801cf) 的桌面端集成代码。七个主进程 integration-* 模块、共享类型、集成测试及 onboarding-connection.ts 的文件 SHA 均相同。未据此推断原生引擎相同或已通过本机验证。许可为 CC BY-NC-SA 4.0，接入方式见[已有记录](WEFLOW.md)。应用授权只控制 WePulse 能从 WeFlow 查询什么，前提仍是 WeFlow 自己能持续看到该群。
- 对 GitHub 版本号、群聊、官方接口、聊天工具、Windows Search、应用服务等多组查询的结果逐类筛选。相同的 4.2.1.53 在结果中也可能是 macOS 微信版本或机器人自身版本。未将这类命中计入 Windows 兼容性。普通关键词搜索无法覆盖全部项目。

## 恢复验证的条件

需要可核对的本机来源在当前账号下持续提供目标群的新增与历史记录，例如已有服务能展示该群并授予只读查询权限，或平台增加可直接使用的接口。不能用正在运行的微信进程、声明账号、指定文件夹或一个静态文件来推断这个条件成立。没有要求用户提交凭据、原文或额外修改微信设置。

条件具备后，先核对实际账号、同名群标识和授权时间。对照微信已同步、来源可查、WePulse 读到、任务成立、Windows 通知五个时间点。使用真实自然发言验证未 @ 本人、本人承诺、他人任务、取消和改期。核对静音、断网、重登、换号、重启、完成后回查、暂停和撤权。原始消息和个人标识仅在获准的本机处理。此前[合成回放和手动导入](ACCEPTANCE-019.md)不能为这些项目提供通过结论。
