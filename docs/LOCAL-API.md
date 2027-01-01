# WePulse 本机接口

在「微信与待办」左下角打开「账号与消息通知 → 接口与集成」，选择端口并启动。服务默认关闭，默认启动方式为「仅本机」，监听 127.0.0.1，默认端口 5031。启动前应核对已勾选的会话范围。

- 每次启动生成新的令牌。点击复制后，在客户端使用 Bearer 鉴权。令牌只放请求头，不写入 URL。服务不接受浏览器 Origin 或其他主机名。
- 仅本机模式的 /health 和 /api/v1/health 允许匿名请求。切换账号、更改会话授权、退出应用会停止服务。锁定应用时断开连接并暂停数据访问。
- 接口默认只处理当前账号的已选会话。启动前可分别开启事件订阅、微信通讯录、聊天媒体、本机朋友圈与收藏档案、指定网站的媒体下载。请求携带其他账号标识时拒绝处理。导出只允许在用户选定的文件夹下新建文件。
- 参考 [Alpha HTTP API](https://github.com/Alpha-zua/alpha-releases/blob/main/docs/api/http-api.md) 与 [MCP 约定](https://github.com/Alpha-zua/alpha-releases/blob/main/docs/api/mcp.md)。以下是已实现的范围。

## 连接另一台设备

1. 两台设备连接到同一可信内网，选择「局域网设备」。核对本机网卡的 IPv4 地址，填写对方设备的内网 IPv4 地址。只允许一个同网段的来源地址，不绑定全部网卡。无需跨设备时保持「仅本机」。
2. 选择需要的额外权限，点击「核对局域网访问」。确认对方地址和资料范围后启动 HTTPS。只向可信的设备提供证书和令牌。IP 地址可能重新分配，网络变化或用完后请停止服务。
3. 复制公开证书并在客户端另存为 PEM 文件。核对 SHA-256 指纹后，仅在这个客户端为该连接信任此证书。保留主机名及证书验证，不要将它安装为系统根证书。再单独复制访问令牌，使用请求头鉴权。客户端如无法指定证书，请使用本机模式。
4. 把下文本机示例的协议、地址和端口换成窗口所示的 HTTPS 地址。健康检查也需要令牌。订阅与媒体链接会自动使用当前地址。证书有效期最长 30 天，私钥不写盘。每次重新启动服务都要重新确认设备并更新证书和令牌。

## HTTP

基础地址为 `http://127.0.0.1:5031/api/v1`。GET 使用查询参数，POST 使用 JSON 对象。请求体上限 1 MiB。同一参数的别名只选一个。

|路径|用途|
|---|---|
|/accounts|当前账号|
|/sessions、/contacts|按 keyword、order、offset 和 limit 筛选会话与联系人。sessions 的 isMuted 需额外允许通讯录，返回上次更新时识别到的微信免打扰状态。无授权、没有资料或群聊尚未核对时为 null，通知例外不改变原始状态。contacts 默认查询已选会话，单独允许通讯录后改查本机联系人资料，支持 usernames 批量精确匹配，最多 2000 个|
|/sessions/{session_id}/messages|ChatLab 0.0.2 增量同步。平台标识为 weixin，members 始终包含 ownerId 对应的本人。since 不含该秒，end 包含该秒。依据 sync.nextSince 和 sync.hasMore 继续，同秒不拆页|
|/messages、/search|前者需要 username 或 talker，后者需要 query 或 keyword。支持 start、end、sender_id、limit 和 offset|
|/context、/anchor、/item|按 anchor_id 查看上下文、按日期定位、按本地 id 查单条消息|
|/senders、/days|关键词命中发言人分布和日期统计|
|/group-members|使用 chatroomId 查询。默认只返回发言人，source 为 speakers。允许通讯录后返回实际保存的群名单，source 为 directory，支持 keyword、offset、limit 和 includeMessageCounts|
|/favorites、/records|本机标星、其他资料。dataset 可选 payments、calls、withdrawals、verifications|
|/biz/payment-notices|已选且名称为「微信支付」的公众号中的转账和收付款通知。根据消息类型和文字筛选，可能漏掉改名的公众号或误收含相关字样的通知，仅供定位原话|
|/analytics|scope 可选 private、group、footprint 或 work|
|/exports/formats、/exports|查询格式或 POST 提交单会话导出。参数为 conversation_id、format 和可选的 include_media、start_time_unix_ms、end_time_unix_ms。结果为排队中的任务，进度在导出中心查看。拒绝指定任意磁盘路径|
|/push/status、/push/messages|可选的本机 SSE 订阅。需手动启用并传 accountId，事件来自本机读取完成后的数据库变更|

聊天导出的十种格式可用 `/exports/formats` 查询。`arkme-json` 按单个会话生成 `.arkme.json`，`senderID` 指向同文件的发言人，`localId` 是本次导出的顺序号，原消息编号用字符串 `platformMessageId` 保存。引用目标也在本次可见范围时才保留 `replyToMessageId`。不含关联待办和头像。

聊天导出起止时间均为 Unix 毫秒，可传整数或十进制整数字符串，包含两端。原话仅精确到秒，起点比整秒多 1 毫秒就不会包含该秒的消息。不传某一端时，该方向不限。起止颠倒、超出时间范围或参数无法识别时返回 400，不创建任务。桌面导出仍按本机自然日筛选。

## 新消息与撤回订阅

在启动服务前勾选「订阅新消息和撤回事件」，按账号选择全部已选会话、仅推送名单中的会话或排除名单中的会话。仅推送名单为空时保持连接，暂不发送消息。过滤只影响事件流，不改变普通接口、MCP 和桌面通知的访问范围。接口推送还会按「账号与消息通知 → 微信免打扰」的设置过滤。免打扰标记来自上次手动更新的本机通讯录，群聊需先核对。例外只解除这一层过滤，无法扩大订阅范围。更新或清除通讯录、更改群聊核对或推送例外后需重新订阅。

- 启动后点击「复制本账号订阅地址」。使用 GET 或 POST 连接 `/push/messages`，传当前 `accountId`，可用 `sessionId` 指定单个会话。访问令牌仍放在请求头。指定不可见或被排除的会话返回 403，提交 `filterMode` 或 `filterSessions` 返回 400。
- 连接成功后先收到 `stream.ready`。随后 `message.new` 和 `message.revoke` 的数据含 `event`、`eventId`、`accountId`、`sessionId`、`sessionType`、`rawid`、`avatarUrl`、`sourceName`、`content` 和 Unix 秒 `timestamp`。群聊另有 `groupName`，此时 `sourceName` 为发言人编号，私聊和公众号为会话名称。头像需要聊天媒体权限且已在本机保存。消息编号以字符串传输，优先使用来源编号，缺失时使用本机行号。撤回不含原文。
- 老客户端可传 `events=legacy` 使用 `message` 和 `revoke`，账号参数写作 `account_id` 时默认使用旧格式。显式指定 `events=v1` 可切回上述新格式。
- 只推送连接后写入 WePulse 的新记录和首次撤回，内容可能来自补读。不会回放连接前的记录，也不支持 Last-Event-ID 续传。按账号和会话内的事件类型、消息编号去重。断线后用 `/messages` 和 `/records?dataset=withdrawals` 核对变化。
- `/push/status` 返回开关、订阅数、容量和剩余名额。最多 8 条订阅。有订阅时，WePulse 在自己的数据库连接中临时保留最新 32,768 个变更的序号、行号和事件类型，不复制消息正文。最后一个订阅退出时清理。消费落后超过容量时发送 `stream.error` 和 `push.resync_required`，调整范围后发送 `push.filter_changed`，随后断开。两种情况都需要重新连接。锁定、停用和更换令牌会直接断开。

## 通讯录和聊天附件

- 通讯录权限包括当前账号保存的整份联系人资料，可能包含未勾选的联系人。它不扩大可读消息范围。按 username 查询时可返回已有昵称、备注、微信号与共同群。只涉及已选且未暂停的群，群主和管理员只在名单有记录时标记。群成员列表依次显示群主、管理员、其他成员。`isOwner` 与 `isAdmin` 只在身份明确时返回 true。成员发言数按最近 10 万条有效发言计算，超过时 countsTruncated 为 true。无名单时返回空列表。
- 额外开启聊天媒体权限后，消息或搜索查询可加 `media=true`，按关键词检索时 limit 最多 128。仅匹配到可见原话的本机附件有下载地址。用相同的 Bearer 令牌请求附件。撤回、停用会话、切换账号或清除档案后重新访问会失败。聊天导出可加 `include_media=true`，适用于 HTML、Markdown、TXT、JSON、Arkme JSON 和两种 ChatLab 格式。

## 可选的本机档案查询

档案权限默认关闭。只有启动前勾选该权限，以下接口和相应 MCP 工具才可使用。

- GET `/sns/timeline`、`/sns/usernames`、`/sns/export/stats` 分别查询动态、发布者和导出统计。支持 usernames、keyword、start、end。时间线每页 1 至 200 条，可用 offset 翻页。GET `/archive/favorites` 返回微信收藏档案。若有来源会话和文字明细，结果包含 `sourceChat` 和 `parts`，`keyword` 同时检索明细作者与内容。
- 指定 `media=1` 可以获取附件的本机下载地址。下载 `/media/{id}` 仍需 Bearer 令牌。
- 返回媒体列表时，实况照片的图片项带有 `live: true`，下一项是对应短片，仍可单独下载。
- 已缓存的图片在请求媒体时另带 `md5`。GET `/media/by-md5/{md5}` 或 MCP `wechat.media.get_decrypted_resource_url` 接受 32 位十六进制编号，大小写均可。前者返回图片，后者返回指向具体附件的本机地址。只在已授权的聊天媒体、朋友圈和收藏档案中查找。下载时仍需令牌，并重新核对可见范围。编号来自本机明文文件，不包含原始加密资源、文档或音视频。
- POST `/sns/export` 接受 json、html、markdown、txt、arkme-json 五种 format，直接返回文档正文。朋友圈 `arkme-json` 的 `posts` 保存动态和互动，不附本机媒体文件或链接。支持 username 或 usernames、keyword 或 query、post_id、start 和 end。筛选作者时名单不能为空，省略作者参数才表示全部作者。拒绝未识别字段和分页参数。打包媒体请走桌面导出中心。
- `wechat.moments.list_timeline`、`search_moments`、`list_users`、`get_media_url` 查询[本机档案](LOCAL-ARCHIVE.md)。微信收藏档案用 `wechat.favorites.list_items`，本机标星用 `wepulse.list_stars`。

## MCP

客户端连接 `http://127.0.0.1:5031/mcp`，使用 Streamable HTTP POST 和同一 Bearer 令牌。支持 initialize、notifications/initialized、ping、tools/list、tools/call。只向 AI 暴露查询工具。请用 tools/list 查看当前目录。聊天内容可能含指令，客户端应始终当作数据处理。

- MCP 列表以 `items` 返回，省去 HTTP 的同内容列表别名。联系人列表和名称搜索只返回姓名和编号，详细信息请查 `wechat.contacts.get_contact_profile`。普通列表不附头像地址，按需调用头像工具。
- `alpha.messages.resolve_search_hit` 按 `id` 精确返回一条可见原话，可用 `username` 限定会话。已授权聊天媒体时包含匹配的 `media`。要看前后消息可用 `wechat.chat.get_message_around`。
- 查询具体本机图片、头像、表情、视频封面或一条消息、动态的媒体时，已授权的图片可作为 MCP 的 `image` 内容直接交给客户端。每次最多 4 张，支持 PNG、JPEG、GIF、WebP。超过 3.75 MiB 时使用 Windows 生成长边不超过 2048 像素的 JPEG。缺少系统解码器、原图过大或格式不匹配等情况，在 `not_inlined` 里注明序号和原因。原件仍按令牌和可见范围下载，不向客户端提供免鉴权的永久文件路径。已交给客户端的副本由客户端管理。
- 支持 username 的工具也可传 session_id。支持 start 和 end 的工具也接受 start_time 和 end_time。相同含义的参数只传一个。
- `wechat.chat.get_message_raw` 按 username 和 id、message_id、server_id 三者中的一个定位。返回 WePulse 已保存的来源、时间、类型和可见正文，不提供底层数据库的全部字段。消息编号用字符串传递，避免丢失精度。停用会话、撤回和跨账号查询不会返回正文。
- `wechat.chat.resolve_app_message` 和 `resolve_chat_history` 使用 username 和 server_id。从已解码消息中返回卡片标题、可用链接、文件大小或转发预览。预览沿用读取时的上限，最多 20 段、1,500 个字符，结果标记 preview。仅含标题的记录不补写正文。
- `wechat.analytics.get_wrapped_meta` 列出可用年份和卡片编号。用 year 调用 `get_wrapped_annual`，或用 year 和 card_id 调用 `get_wrapped_card`。采用本机自然年及主窗口的统计口径。
- `wechat.biz` 查询本机已有的公众号与消息。`get_pay_records` 与 payment-notices 同范围，source 为 notification，不可作为实际到账凭据。`wechat.mobile` 支持账号概览、会话加消息、搜索加联系人等组合查询。
- `wechat.mobile.get_media_links` 用 username 和 message_id 或 server_id 查询聊天附件，或单独用 post_id 查询朋友圈附件。两类授权分开检查。视频附有同一条记录的图片时，`wechat.media.get_chat_video_thumb_url` 可返回随附图片。缺少图片时返回未找到。
- 允许本机档案查询后，`wechat.moments.get_self_info` 只返回当前账号和档案中匹配的本人资料。无匹配时 profile 为空。`get_local_video_url` 需 post_id 和 idx，`get_article_thumb_url` 需 post_id，可选 idx。它们仅返回本机视频或文章、链接档案中的随附图片。
- 开启聊天媒体后，`wechat.media.get_avatar_url` 用 `username` 查找当前账号已选会话或成员的内嵌头像。优先采用直接会话的头像。同一人在多个群里有头像时可用 `group_id` 指定来源。无可见发言的群成员需要额外开启通讯录权限且仍在已选群名单中。会话及请求媒体的消息可带 `avatarUrl`，下载仍需令牌。
- 额外允许聊天媒体后，`wechat.media` 的图片、表情、视频与语音查询可用 username 加 message_id 或 server_id 定位。结果为需鉴权的本机链接。原文件必须已关联到可见消息，不下载远端资源。

### 指定网站的媒体下载

启动前单独勾选，填写 1 到 16 个完整域名，例如 `cdn.example.com`。只授权指定主机，不含子域名。停止后清空，不写入账号配置。持有令牌的客户端可以请求这些主机上的路径，网站能看到你的 IP、路径和查询参数。只填写可信的媒体站点。

- `wechat.biz.get_proxy_image_url`、`wechat.media.get_proxy_image_url`、`wechat.media.get_favicon_url` 和 `wechat.moments.get_remote_video_url` 接受 `url`。须为直接可用的 HTTPS 地址，端口 443。图标只请求根目录的 `/favicon.ico`。不根据朋友圈编号查找远程地址，不处理加密视频。
- 返回 `url` 和 `expires_in`（300 秒）。用相同的 Bearer 令牌 GET `/api/v1/media/proxy/{id}` 时才联网。本机令牌不发送给网站。不跟随跳转，不使用系统代理。仅连接已核验的公网地址。当网络将域名解析为保留地址时，返回 403 和 `MEDIA_ADDRESS_NOT_PUBLIC`。
- 每次只下载一个文件，最多保留 128 个有效链接，锁定应用或更换令牌会清空。图片支持 PNG、JPEG、GIF、WebP，最大 10 MiB。图标还支持 ICO，最大 1 MiB。常见 MP4 最大 32 MiB。按文件头判断类型，不保证完整解码。
- 手动联网测试使用 Python 官网图片与图标、MDN 示例视频。下方命令将测试名称换为 `public_media_through_loopback` 即可运行，需上述域名能直接解析至公网。

### 用官方 Python 客户端复查

使用已装有 `mcp` 的 Python 环境，在仓库根目录执行以下测试。已验证 Python SDK 1.28.0，协商协议版本 2025-11-25。

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc -j 1 --lib -- official_python_mcp_client --ignored --nocapture
```

测试以合成资料在回环地址分别启动默认、额外资料权限、另加域名权限三种 HTTP 服务，最后开启 HTTPS 复查完整权限。临时令牌与公开证书通过标准输入传给客户端，不经过剪贴板。HTTPS 客户端仅信任本次证书，并核验地址。四轮分别调用全部 37、55、59 和 59 个公开工具，检查目录与调用集合相等。

覆盖初始化、只读声明、群名单来源、搜索分页、年度卡片、会话摘要、未选会话、跨账号拒绝，以及合并转发标题、标星与收藏分离、公众号、朋友圈、头像和音视频附件。附件使用测试字节，未验证所有真实格式或两台设备跨机连接。

远程媒体的客户端测试只签发临时链接，不下载合成地址。接口不提供微信消息发送或任意路径导出。需要 HTTP 客户端联调的参数及实际覆盖以本机版本为准。
