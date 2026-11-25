# 在 Stone House 收发飞书消息

**生产进度 · 2026-11-24 20:13（北京时间）**　新加坡正式版已部署本人只读接入和指定群附件按需下载，飞书本人绑定数为 0。首次实际会话与资源读取等待组织许可及本人授权。[正式发布回执](../../ops/production-status.md)

## 在消息里查看附件

飞书本人账号同步后，原消息可显示文件名、图片和富文本中的附件标识。「在飞书中打开」回到原会话。若需从工作台直接下载群附件，先由组织批准应用机器人及相应资源权限，将机器人加入获准群，再把该群的 chat ID 加入私有加密飞书客户端配置的 `resourceChatIds` 数组。此配置默认空。下载还要求本人授权群读取，并已在工作台确认群范围。

本人点下载时，工作台先以本人身份重新读取原消息，再用同一应用的租户身份读取该群资源。权限收回或消息撤回后停止提供附件。文件仅在请求过程中缓存在内存，每个最多 16 MiB，最多同时处理两项。下载失败或文件过大时可回到原飞书会话。本机已用合成授权、真实 HTTP 和浏览器核对文件字节；组织账号、实际群和附件需在首次授权后验收。[飞书消息资源接口](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md)

## 首次本人只读授权

1. 在已有 SSH 隧道的 Mac 上，用同一浏览器登录新加坡私有工作台，打开「连接管理 → 添加飞书」。核对组织许可仍适用于本人账号、限定会话和新加坡最长 30 天的处理范围，勾选组织许可，点击 **「仅授权读取」**。[私有连接页](http://localhost:5175/connections)
2. 在飞书选择获准的组织和本人账号，核对本次请求的权限，确认后让原浏览器自动返回工作台。若出现 `im:message.send_as_user`，取消并从「仅授权读取」重开。登记的私有回调是 `http://localhost:5175/v1/chat/oauth/feishu/callback`。授权码有效期为 5 分钟且只能用一次。[飞书授权说明](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code.md)
3. 返回连接页后，确认新增一条本人飞书连接、私聊或群聊至少一项已授权，且显示「本人发送未授权」。进入「查看消息」，用一条近期已有、组织许可核对的会话，对照原飞书与工作台的消息时间。按实际获准的单聊和群聊分别记录结果。绑定成功、同步成功、桌面及真机 iPhone 首次可见时间各记一项，验收记录只留能力开关、计数、时间及必要的错误阶段和编号。[连接页实现](../../../frontend/src/live/ChatConnections.tsx)

**权限与续期。** 飞书会累积本人历次同意的权限。工作台在授权页、换取凭据、刷新时都显式限定范围，并校验飞书实际返回的范围。单聊和群聊各需要基础读取权限及对应的用户身份权限。只获得其中一类时，按该类验收。持续刷新还需要已启用并在授权页请求的 `offline_access` 及飞书签发的刷新凭据；缺少它时，本次可读权限可用到访问凭据到期，再从同一连接重新授权。[授权范围](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code.md) · [按会话类型读取](https://open.feishu.cn/document/server-docs/im-v1/message/list.md) · [刷新条件](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)

**遇到阻塞。** 飞书授权页出现 20027 时，请组织审核人核对已发布版本中对应的用户权限和本人可用范围。20029 需核对已登记的回调。工作台返回 PKCE 校验失败时，从连接页重新发起一次。若仍失败，让维护者核对换令牌阶段和 20049。[飞书授权说明](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code.md)

**11 月 24 日本地 v3 迁移。** 授权页仍使用飞书 v1，携带 S256 challenge 和绑定当前工作台会话的一次性 state。授权码交换与刷新均向 `https://accounts.feishu.cn/oauth/v3/token` 提交 `application/x-www-form-urlencoded` 表单，两种请求都显式提交本次允许的 scope。交换时带上原回调和对应的 `code_verifier`。刷新时提交当前刷新令牌，权限上限取既有授权与当前配置的交集。工作台核对返回的 Bearer 类型及实际 scope，发现越权即终止。[v3 获取令牌](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3) · [v3 刷新令牌](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)

已有 v2 连接在下一次到期刷新时会将现存令牌提交到 v3，真实令牌的接受结果待本人授权后核对。成功后工作台加密保存新令牌，后续刷新使用新值，已有 SQLite 连接无需迁移。遇到已撤销、已使用的令牌，或请求中断而刷新结果不明时，工作台停用原凭据，请本人从原连接重新授权。明确限流时等待后再试。本机已用合成 HTTP 响应和隔离 SQLite 核对旧令牌轮换、权限收窄及撤权后的停止读取。版本已部署，首次真实交换与刷新分开验收。[传输测试](../../../backend/test/feishu-provider.test.ts) · [旧令牌与撤权测试](../../../backend/test/feishu-accounts.test.ts)

**本机合成验收。** 若飞书实际授予的范围无法读任何单聊或群聊，首次只读回调显示权限不符，此时不会新增账号。已绑定的同一身份重授或刷新后失去全部消息能力，工作台停用旧凭据并要求重新授权。用户在授权页取消、或使用另一组织的身份返回时，原连接保留。以上结果来自本机 HTTP 路由、SQLite 与合成飞书回执；代码已随联合版本发布。[账号生命周期测试](../../../backend/test/feishu-accounts.test.ts) · [合成双会话联调](../../../backend/test/feishu-roundtrip.test.ts)

## 2026-11-20 接入记录

| 核对位置 | 可确认的结果 |
| --- | --- |
| 新加坡主机 | 10 GB 云盘已挂接并配置为独立 LUKS2 卷。Ubuntu 的 SSH 检查显示 `/dev/mapper/stone-house-chat` 内的 ext4 已挂载到 `/srv/stone-house-chat`，数据目录已创建。[创建回执](../../ops/verification/feishu-disk-order.jpg) · [云盘挂接记录](../../ops/verification/feishu-disk-attached.jpg) · [主机核验记录](../../ops/production-status.md) |
| 飞书开放平台 | 「谱岸科技」已确认允许本人获准读取的会话在新加坡保留最多 30 天。Stone House 自建应用已启用机器人基础能力，1.0.0 的可用范围只有本人。飞书权限页中，6 项个人用户权限显示「已添加」，本人发送显示「审核中」。11 月 20 日版本页显示 `Under Review`。本人已在飞书确认六项只读授权。随后打开同一授权页，飞书将这六项列为已授予。[本人只读授权页](../../ops/verification/feishu-read-consent.jpg) · [逐项权限](../../ops/verification/feishu-user-scopes.jpg) · [版本审核回执](../../ops/verification/feishu-release-private-review.jpg) · [项目交接记录](../../ops/production-status.md) |
| 新加坡工作台连接页 | 飞书版本已部署，应用凭据已加密导入。用 Mac 现有 SSH 隧道和本人已登录的浏览器打开「连接管理 → 添加飞书」，页面显示存储、限流、撤权和本人代发说明。生产 `GET /v1/chat/setup` 返回 `storageReady: true`、`appConfigured: true` 和 `accounts: []`。匿名请求返回 401。个人微信和个人 QQ 都显示「个人会话未接入」。[线上授权页](../../ops/verification/feishu-live-form.jpg) · [生产接口回执](../../ops/verification/feishu-private-setup.jpg) · [Mac 连接管理](http://localhost:5175/connections) |
| 真实只读回调 | 飞书返回授权码，工作台在交换凭据时收到平台错误 20049（PKCE 校验失败）。当前生产环境尚未绑定飞书账号。按照授权页文档，本地已配套使用 v2 JSON 令牌接口，保留 S256、一次性授权码、登录会话绑定和明确的权限上限。修复等待新加坡部署和真实复验。[工作台返回](../../ops/verification/feishu-callback-result.jpg) · [飞书授权码与 PKCE 配套说明](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code) · [令牌接口](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token) |
| 本地联调 | 合成飞书服务和两个独立登录会话覆盖私聊、群聊和话题回复。浏览器截图展示虚构会话。私聊及群聊的新消息、真实联系人在原会话收到本人回复、iPhone 真机与到达时间仍需分别验收。[双会话联调用例](../../../backend/test/feishu-roundtrip.test.ts) · [桌面截图](../../ops/verification/feishu-desktop.png) · [手机尺寸截图](../../ops/verification/feishu-iphone.png) |

本轮 Mac 回归通过前端 98 项、后端 280 项，前后端类型检查和生产构建均通过。`npm --prefix frontend run test:integration` 通过了生产前端入口、两个独立登录会话、SSE 和重启恢复。新加坡 Linux 镜像通过了 SQLite 写入中断后的日志清理测试。真实平台在请求本人发送时返回 20027，只读回调在换取凭据时返回 20049。消息投递条数、发送人和耗时仍待组织账号实测。[存储回归](../../../backend/test/private-journal.test.ts) · [飞书真实验收步骤](#真实验收)

## 组织准备

**2026-11-21 22:15 部署补记。** 新加坡运行镜像 `adf108aef391` 已含 `authen/v2/oauth/token` 与 `code_verifier`，应用配置文件存在，私有聊天库就绪检查返回 200。真实飞书绑定数仍为零。下一次复验从原私有回调发起只读 OAuth。[只读复验任务](../../archive/prompts/feishu-read.md)

1. 当前飞书账号能进入开发者后台。2026-11-20 实测组织管理后台提示该账号没有「谱岸科技」的管理权限。由组织指定审核人从飞书的应用审核通知打开 Stone House 1.0.0，核对用户权限与仅本人可用的范围后决定是否发布。组织的应用策略、地域和成员范围会影响实际授权。应用可能触发管理员审批、异地验证、API 限流或停用。[飞书开发者后台](https://open.feishu.cn/app) · [组织审核](https://www.feishu.cn/hc/zh-CN/articles/374230668270)
2. 当前新加坡私有部署使用 `http://localhost:5175/v1/chat/oauth/feishu/callback`。本人选择先配置工作台，再办理域名。已将飞书安全设置改为上述唯一回调，并将同一版本按原范围重新送审。重新从 Mac 的连接管理发起 OAuth 后，飞书返回 20027，指出 `im:message.send_as_user` 尚未生效；修改前同一路径返回的回调错误为 20029。审核发布后，须使用发起授权的同一浏览器和工作台账号完成返回。[已登记的私有回调](../../ops/verification/feishu-private-callback.jpg) · [版本状态](https://open.feishu.cn/app/cli_ab8aaf1a9d385c14/version/7710184655123368942) · [Mac 连接管理](http://localhost:5175/connections)
3. 将组织批准的用户权限提供给部署管理员。默认请求 `offline_access`、`im:chat:read`、`search:message`、`im:message`、`im:message.p2p_msg:get_as_user`、`im:message.group_msg:get_as_user`、`im:message.send_as_user`。只批准私聊读取时，可配置 `["offline_access","im:chat:read","im:message:readonly","im:message.p2p_msg:get_as_user"]`。获准使用消息搜索时，可另加 `search:message`。工作台按实际返回的范围启用操作。发送使用用户访问令牌，联系人在原会话看到本人账号及飞书的「应用代发」标识。[读取消息](https://open.feishu.cn/document/server-docs/im-v1/message/list.md) · [发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create) · [应用代发](https://www.feishu.cn/hc/zh-CN/articles/672688096581)
4. 部署管理员使用 `deploy/import-feishu.sh < /安全位置/飞书应用.json` 导入配置。文件包含 `appId`、`appSecret`，可含 `scopes`。密钥从标准输入送入服务端，写入加密配置。本人通过页面授权之前，先确认该组织允许这些会话在新加坡处理和存储。涉及境内人员信息时，由组织核对其适用的数据出境条件与告知流程。[个人信息保护法第三章](https://www.cac.gov.cn/2021-08/20/c_1631050028355286.htm)

## 读取和回复

消息页可见时，桌面和手机约每 10 秒通知同一云端调度器。后端合并请求，发现新会话并通过 SSE 通知各端。15 秒是正常网络下待实测的目标。未打开消息页时云端仍定期同步。首次同步回填近 30 天，历史消息保持已读。列表显示部分失败的范围和上次成功时间。

在会话里输入文字，等「草稿已同步」可在另一端继续编辑。离线期间的改动留在当前标签页内存。群话题可选择「在话题中回复」。平台返回发送结果、发送者、目标会话和消息编号后，原气泡变为「已发送」。超时保留待确认，可以进入原飞书会话人工核对。重复点击或核对沿用同一发送编号。相同文字不足以确认投递。有本人发送授权时，连接页提供「设为仅读」或「开放回复」。断开连接会移除工作台凭据，远端撤权需要在飞书内确认。[连接操作](../../../frontend/src/live/ChatConnections.tsx) · [账号断开接口](../../../backend/src/modules/feishu/accounts.ts)

## 云盘、恢复和保留期限

本实例使用新加坡三区单独的高性能盘。腾讯云账号报价为一块 10 GB、一个月总计 ¥3.50。已购盘设置为手动续费，2026-12-20 17:06（北京时间）到期。2026-11-20 查询时数据盘备份点配额和备份数均为零。[定价](https://cloud.tencent.com/document/product/1207/73452) · [云盘规格](https://cloud.tencent.com/document/product/1207/63920)

真实正文、聊天标题、预览、草稿、搜索索引和聊天写入的 HTTP 回执使用 `/srv/stone-house-chat/data` 下的独立 LUKS2 卷。系统库记录连接状态、必要账号和来源编号以及加密后的 OAuth 凭据。令牌更新、撤权和本人发送开关还与独立卷内的授权记录核对。转待办只生成通用标题和原消息入口，自己编辑的待办继续保留。外部 AI 不接收真实聊天。30 天从平台原始消息时间计算，最近查询或重新同步不会重置。用户草稿从最近编辑时间计算。

启动 `deploy/open-workbench.sh` 会先解锁原工作台卷，随后由 `deploy/start-workbench.sh` 核查聊天卷。管理员可单独运行 `sudo deploy/check-chat-volume.sh` 核对 LUKS2、独立块设备及系统盘和工作台盘的关系。例行重启须先解锁原工作台加密卷。正在运行的云端工作台独立于 Mac。计划锁盘前先停止使用该卷的工作台进程。首次部署使用 `deploy/initialize-chat-volume.sh`，仅对控制台刚购入并匹配编号、容量的空数据盘运行。

系统盘恢复应先以隔离方式载入测试副本，关闭外部网络与同步，检查系统库、数据库日志及索引中是否出现脱敏测试标记。重新连接聊天卷时核对授权记录和发送开关。向飞书撤销授权能使已签发的凭据失效。遇到私有授权记录不一致，应从连接管理重新授权。真实实例恢复演练须有独立恢复目标。操作系统盘快照之前，应再次确认聊天数据盘的备份点、快照策略和其他备份任务均排除该盘。

2026-11-20 已在云端用隔离的系统盘测试镜像做脱敏恢复演练。恢复后账号元数据可读，在测试镜像及空闲块中均未找到合成聊天标记。腾讯云生产快照恢复和真实实例灾难恢复仍待演练。[项目恢复记录](../../ops/production-status.md)

## 真实验收

只读验收以「首次本人只读授权」为准。桌面与真实 iPhone 登录同一工作台账号，按实际获准范围比对已有单聊、新出现的单聊和群聊的自然到达记录，分别记录原文时间及两端可见时间。若某类会话目前无样本，记为待验。限流、部分群无权读取、撤回和撤权各自记录。

本人发送另行审批与验收。组织批准本人发送、且所有者明确选择启用后，才从同一账号「重新授权」进入「授权读取和本人发送」。届时可由接收方在原会话核对发送者、文字、条数和话题位置。
