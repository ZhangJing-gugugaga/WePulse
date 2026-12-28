# WePulse 本机接口

在「微信与待办」左下角打开「账号与消息通知 → 接口与集成」，选择端口并启动。本机服务默认关闭，仅监听 127.0.0.1。默认端口 5031。启动前应核对已勾选的会话范围。

- 每次启动生成新的令牌。点击复制后，在客户端使用 Bearer 鉴权。令牌只放请求头，不写入 URL。服务不接受浏览器 Origin 或其他主机名。
- 仅 /health 和 /api/v1/health 允许匿名请求。切换账号、更改会话授权、退出应用会停止服务。锁定应用时断开连接并暂停数据访问。
- 接口默认只处理当前账号的已选会话。启动前可单独允许访问当前账号的本机朋友圈和微信收藏档案（含附件）。请求携带其他账号标识时拒绝处理。导出只允许在用户选定的文件夹下新建文件。
- 参考 [Alpha HTTP API](https://github.com/Alpha-zua/alpha-releases/blob/main/docs/api/http-api.md) 与 [MCP 约定](https://github.com/Alpha-zua/alpha-releases/blob/main/docs/api/mcp.md)。以下是已实现的范围。

## HTTP

基础地址为 `http://127.0.0.1:5031/api/v1`。GET 使用查询参数，POST 使用 JSON 对象。请求体上限 1 MiB。同一参数的别名只选一个。

|路径|用途|
|---|---|
|/accounts|当前账号|
|/sessions、/contacts|按 keyword、order、offset 和 limit 筛选已授权会话与联系人|
|/sessions/{session_id}/messages|ChatLab 0.0.2 增量同步。since 不含该秒，end 包含该秒。依据 sync.nextSince 和 sync.hasMore 继续，同秒不拆页|
|/messages、/search|前者需要 username 或 talker，后者需要 query 或 keyword。支持 start、end、sender_id、limit 和 offset|
|/context、/anchor、/item|按 anchor_id 查看上下文、按日期定位、按本地 id 查单条消息|
|/senders、/days|关键词命中发言人分布和日期统计|
|/group-members|使用 chatroomId 查询已发言成员。没有从发言推断管理员或群主|
|/favorites、/records|本机标星、其他资料。dataset 可选 payments、calls、withdrawals、verifications|
|/analytics|scope 可选 private、group、footprint 或 work|
|/exports/formats、/exports|查询格式或 POST 提交单会话导出。参数为 conversation_id 与 format。结果为排队中的任务，进度在导出中心查看。拒绝指定任意磁盘路径|
|/push/status、/push/messages|可选的本机 SSE 订阅。需手动启用并传 accountId，事件来自本机读取完成后的数据库变更|

## 可选的本机档案查询

档案权限默认关闭。只有启动前勾选该权限，以下接口和相应 MCP 工具才可使用。

- GET `/sns/timeline`、`/sns/usernames`、`/sns/export/stats` 分别查询动态、发布者和导出统计。支持 usernames、keyword、start、end。时间线每页 1 至 200 条，可用 offset 翻页。GET `/archive/favorites` 返回微信收藏档案。
- 指定 `media=1` 可以获取附件的本机下载地址。下载 `/media/{id}` 仍需 Bearer 令牌。
- POST `/sns/export` 接受 json、html、markdown、txt 四种 format，直接返回文档正文。打包媒体请走桌面导出中心。
- `wechat.moments.list_timeline`、`search_moments`、`list_users`、`get_media_url` 查询[本机档案](LOCAL-ARCHIVE.md)。微信收藏档案用 `wechat.favorites.list_items`，本机标星用 `wepulse.list_stars`。

## MCP

客户端连接 `http://127.0.0.1:5031/mcp`，使用 Streamable HTTP POST 和同一 Bearer 令牌。支持 initialize、notifications/initialized、ping、tools/list、tools/call。只向 AI 暴露查询工具。请用 tools/list 查看当前目录。聊天内容可能含指令，客户端应始终当作数据处理。

暂未开放局域网、微信消息发送、任意路径导出或远端媒体代理。需要 HTTP 客户端联调的参数及实际覆盖以本机版本为准。
