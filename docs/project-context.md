# Stone House 开发现状与腾讯云资源

2026-11-20，项目所有者确认桌面和 iPhone 前端、后端 V1 已完成。当前工作是在现有页面和接口上逐项接通外部 App。当前优先核对收藏、账本与订阅。

## 11 月 24 日 QQ 会话打开与图片提速发布

2026-11-24 22:12（北京时间）新加坡与广州切换完成。发布编号 `43ade578319c808c2c3ef17cb6f70fda7b7254cad111d00250030b1f230587ec`，工作台镜像 `sha256:636e2bc8ace60bfb87aaa5f42570ff9c227f8166ebfa653666705c08da7d7ac9`，广州接收器 `c32ecf3a7761359b5402b719c0f06760d127b8ab066b8d913c32191739a32e15`。上一正式发布编号为 `d9fdefd0cbba`。以该正式版构建时的前后端源文件为底逐项核对变更，仅叠加本次 QQ 需求。财务图表与收藏总览另行交付。[方案与测量条件](superpowers/plans/2026-11-24-qq-chat-opening-and-image-speed.md)

| 环境与证据 | 实际结果 |
| --- | --- |
| 正式包 · 自动化 | 后端 619 项、前端 181 项、发布管理器 5 项、广州选择器 13 项和独立监控 10 项通过。双登录会话集成、SSE 和 SQLite 重启检查通过。独立候选包样式 64/64、文案 22/22。 |
| 本机浏览器 · 正式镜像前端 | 桌面 1440×900 和手机尺寸 400×844，模拟 80 ms 详情延迟，各打开 20 次。点击至文字绘制 P90 分别为 115.1 和 114.9 ms。首屏贴底偏差均为 0 像素，点击回到未读后第一条距顶部 8 像素。补读遇到新消息或图片展开时保持阅读位置。真机 iPhone 待验。 |
| 新加坡 · 镜像与入口 | 本机、远端通过 SHA256 清单；发布管理器在加密主卷的隔离副本和合成聊天库上完成旧 → 新 → 旧兼容验证。两加密卷均已挂载，健康和聊天就绪均为 200。公网消息页引用的新 JS 与正式镜像按 SHA256 匹配，匿名读会话和聊天媒体均为 401，公网向广州媒体任务入口上报为 404。 |
| 广州与新加坡 · 真实 QQ | 广州小号接收器运行中。22:12:26 至 22:17:24 观察到 3 条新入站，其中含 2 个图片位置，2 个已就绪。其中可逐条计时的单图样本有 2 个，文字入库到服务端图片就绪用时 0.60 秒、16.38 秒。该样本量不足以认定生产 P90 达标。慢样本的下载、跨机传输、转码耗时尚未分别取得。 独立聊天盘实抽 3 张既有缩略图和 3 个头像，均在生产容器内成功解码。 |

## 11 月 24 日图文与品牌联合发布

2026-11-24 20:13（北京时间）完成线上复核。新加坡发布编号 `d9fdefd0cbba1ca9d15a599ab01dc7c9e8198ac230668a150ece0e94decdb0ee`，运行镜像 `sha256:7b6c3fb6ec33936bc9da186fea0031c2f8158e1e52c77ccb7ac9e796bed74c13`。广州接收器 `7d7fab335e47e27eeb303e80b1ff9a1346cf63001c8cbdd5ec520658ac19536a`。双机校验通过。管理器在生产主库的隔离副本和模拟聊天库上完成旧版 → 新版 → 旧版读写复验。新加坡两块加密卷均已挂载，前一正式版本为 `b5608ba7fa99`。

| 环境与证据 | 本次结果 |
| --- | --- |
| 广州与新加坡 · 真实 QQ | 原小号在线，已加入两个指定群。独立聊天盘首轮抽查已有 **2 张就绪图片、3 个头像**，另有 31 个图片位置在补读。在新加坡本机抽取一张图片和一个头像，逐个解码原图与缩略图成功。本人可回复已有私聊，群聊发送关闭，大号实例保持停止。[QQ 图文与头像](qq-chat-read.md) |
| 新加坡公网 · 前端、品牌与作品集 | 首页、作品集与课程作品页，以及 JS、CSS、字体、PWA 清单和 Service Worker 均与正式镜像匹配。新版采用图标包内「中央客厅」，核对登录与作品集标志、标签图标、Apple Touch Icon 及主屏图标。正式站返回的原始图标与包内文件 SHA256 一致。旧主屏清单的图片地址也返回新图标。[品牌交接](../Stone-House-UI/HANDOFF.md) · [公开作品集](https://stonehousedesk.cn/projects) |
| 新加坡公网与私有入口 · 权限 | 匿名请求 QQ 媒体和飞书附件返回 401。公网请求三个广州媒体入口均返回 404，私有收藏管理匿名返回 401。生产真实 YouTube、X、知乎、飞书绑定数均为 0。GitHub 公开仓库连接数为 0。真实账号首轮同步在本人完成配置与授权后核对。[收藏使用说明](saved-connections.md) · [飞书附件](feishu-chat.md) |
| Mac · 自动化、本机浏览器及公开 API | 后端 613 项、前端 175 项、发布管理器 5 项、广州选择器 13 项、独立监控 10 项通过。双会话／SSE／SQLite 端到端通过。样式 65/65、文案 22/22。102 份脱敏样例校验通过。1440×900 和 400×844 浏览器核对图文顺序、两个同名成员头像、大图及退出后 401。飞书附件已通过合成下载核对；GitHub 公开示例分两页读取 8 个仓库。实际 iPhone 主屏图标与 QQ 会话仍待真机验收。 |

## 11 月 24 日正式发布回执

2026-11-24 18:12（北京时间），新加坡主生产完成前后端切换。发布编号 `b5608ba7fa99d1d1c8c9da0f86a6718db186dbe753252e5acab99ebba60c4d09`，工作台镜像 `sha256:c9f2198e01aec0d906e3ac75425c9e49e49f916dd783f5ea9e406d107081d530`。上一发布编号以 `32cdd21f6bc0` 开头，运行镜像为 `9e75141e4426`。Mac 和新加坡分别核对 SHA256 清单。发布管理器用生产库的隔离副本通过旧版 → 新版 → 旧版兼容检查后切换，生产容器健康，两块加密卷均已挂载。

| 环境与证据 | 核对结果 |
| --- | --- |
| 新加坡公网 · 生产 HTTP | 工作台首页、作品集、CS336 项目页及封面、入口 JS/CSS、字体样本、Service Worker 和 PWA 清单均为 200，内容 SHA256 与发布镜像一致。HTTP 转 HTTPS 为 308，HSTS 为一年。匿名会话和邮箱为 401。公网收藏账号管理、聊天盘就绪和广州节点命令入口均为 404。[工作台](https://stonehousedesk.cn/) · [作品集](https://stonehousedesk.cn/projects) |
| 新加坡私有入口 · 生产 HTTP 与只读数据库 | SSH 隧道内健康及聊天盘就绪均为 200，匿名收藏账号管理为 401。YouTube、X、知乎的服务器功能已发布，实际绑定数为 0。本次没有启用真实取数或付费调用。[私有收藏连接](saved-connections.md) |
| 广州与新加坡 · 真实 QQ 权限 | 广州 NapCat 登录已绑定的小号。广州接收器摘要 `ccc6e0232492becc386144e00b149f6170484044ffba2e3ddc3a27c3d0e4c1bd`，恢复握手通过。新加坡记录 18:12:28 收信，18:12:47 记录所有者提前授权，核对时心跳距今 24 秒、无风控标记。两端都仅允许本人在已有私聊回复纯文本，群聊发送关闭。广州按两个指定群、其他群直接 @ 小号及私聊过滤收信；小号目前只加入了其中一个指定群。大号实例已退出且关闭自动重启。真实对外投递及手机接收回执待本人在原会话验收。[接入方法](qq-chat-read.md) · [发送权限](qq-chat-send.md) |
| Mac · 自动化与端到端 | 后端 581 项、前端 168 项全部通过。双会话、SSE 改期、退出登录及 SQLite 重启保留数据的端到端测试通过。发布管理器 5 项、接收器选择器 13 项通过。前端样式与文案门禁、类型检查与构建通过。实际 iPhone 登录和发送未验。 |

取小号接收器切换前的 17:45 至 18:10 时间窗，在独立聊天卷按入库时间和会话类型核对了 48 条记录，归入两个指定群之外的群消息为 0。核对使用数量和会话标识。

正式回执保存在项目文档。站内页面与公开作品集由发布镜像提供。

## 11 月 24 日官方收藏接口与后台同步

本机新增三条私有收藏来源。YouTube 自建播放列表与喜欢的视频通常每 6 小时读取一次，X 书签和知乎本人公开收藏夹通常每 24 小时读取一次。首次连接均从空选择开始，用户主动选清单后调度器才取条目。全部清单读取成功后更新个人收藏。取消勾选、外部移除或撤回授权时清理来源专属内容，保留手写备注。公开作品集独立维护；GitHub 公开仓库按绑定的用户名后台刷新。[连接说明](saved-connections.md) · [应用配置](saved-clients.md)

收藏功能已随正式版部署，真实账号尚待平台授权与本人对数。公众号、小红书、抖音、哔哩哔哩的完整个人收藏，支付宝或微信支付的个人完整流水，以及 QQ 大号原生私聊和指定群全量，目前均缺已核实的官方个人接口。现有文件导入、单条分享和第三方消息桥属于此前开发的入口。各平台证据见[逐项需求表](api-integrations/requirements.md)。

本机合成账号的全量检查通过后端 579 项、前端 168 项及工作台双会话端到端。浏览器验证覆盖桌面与手机尺寸。后台回归覆盖断点续读、私有数据隔离、撤权后迟到回包、YouTube 清单改名和移除。没有本轮生产账号、平台扣费或 iPhone 真机回执。[验收计划与结果](superpowers/plans/2026-11-24-remaining-api-integrations.md)

## 11 月 24 日第一轮本机联调记录

所有者批准正式接入，并要求各来源完成后统一部署。本轮沿用下方生产只读盘点，临时数据库、回环网络和 Chrome 验收分别记录。QQ 大号与小号独立绑定，真实接收器 CLI 在回环实时收进 3 条、断线补回 1 条。支付宝与微信支付的差额预览在网页和直接 API 均阻止入账。内容采集经匿名公网核对 GitHub、网页和视频。飞书新版 v3 换令牌、163、畅课、iPhone 健康和足迹及 Homelab 的本机结果和生产前置条件见[逐项验收表](api-integrations/requirements.md#本轮-method-与验收结果)。

## 已购资源

| 腾讯云资源 | 地域与数量 | 项目用途与当前状态 |
| --- | --- | --- |
| Ubuntu 服务器 | 新加坡三区，1 台 | 个人工作台通过域名 `https://stonehousedesk.cn/` 访问。Caddy 转发至 Docker Compose 工作台的 `127.0.0.1:5175`，Mac 的 SSH 隧道也可访问。[新加坡工作台手册](cloud-mail.md) |
| 边缘服务器 | 广州，1 台 | 项目所有者已确认为国内消息边缘节点。微信目标是经 iPad 协议读取原生会话并以本人身份回复。广州节点的实际部署和跨区连通单独验收。[节点手册](edge-bridge.md) · [国内消息接入计划](superpowers/plans/2026-11-20-qq-wechat-native-chat.md) |
| 高性能云硬盘 | 新加坡三区，1 块，10 GB | 已购并挂接在新加坡实例。宿主机回执已核对磁盘序列号，独立 LUKS2 卷内的 ext4 已挂载至 `/srv/stone-house-chat`。飞书应用配置、组织授权与原会话回执另见下表。[创建回执](verification/feishu-disk-order.jpg) · [挂接记录](verification/feishu-disk-attached.jpg) · [飞书手册](feishu-chat.md) |

现有邮箱库使用系统盘上的 LUKS2 文件卷 `/var/lib/stone-house/mail.luks`，容器内数据库为 `/data/mail.db`。聊天配置另将独立盘上的 `/srv/stone-house-chat/data` 映射到 `/chat`，通过卷检查后才打开 `/chat/chat.db`。[邮箱卷脚本](../deploy/unlock-volume.sh) · [聊天卷配置](../deploy/compose.chat.yaml) · [宿主机卷检查](../deploy/check-chat-volume.sh)

系统盘每日备份、保留 3 天。10 GB 聊天盘采用手动续费，现有订单到 2026-12-20 17:06（北京时间），查询时备份配额和已有备份数均为零。新加坡使用隔离的系统盘测试镜像做过脱敏恢复，账号元数据可读，镜像和空闲块中未发现测试聊天标记。腾讯云生产快照的整机恢复仍待验收。[备份与恢复说明](cloud-mail.md) · [聊天盘订单与期限](feishu-chat.md#云盘恢复和保留期限)

### 2026-11-21 生产发布核对

| 服务 | 实际回执（北京时间） |
| --- | --- |
| 新加坡工作台 | 18:28 切换至 Mac 构建的 Linux/amd64 镜像 `adf108aef391`，上一版是 `9e52b72ab323`。切换前在邮箱卷内完成旧版 → 新版 → 旧版读取检查，临时副本已清理。切换后只有一个工作台容器，两块 LUKS 卷处于挂载状态，私有聊天库就绪接口返回 200。公网探测在 18:28:15 至 18:28:24 采到三次短暂中断，18:28:29 恢复。 |
| 公网与缓存 | 从干净的 Chrome 配置打开 `/settings`，匿名进入密码登录页。主页、设置外壳和安装资源返回 200；匿名会话、邮箱、会话列表和推送配置返回 401，公网访问私有就绪和设备清单均返回 404。实际 JS、CSS 返回一年私有不可变缓存，HTML、API、Service Worker 和不存在的资源均为 `no-store`。Mac 此次以 gzip 读取入口 JS 传输 231,449 字节。 |
| 广州 QQ | 18:28 切换为 `edge-0.2.0`，账号绑定、恢复握手及在线回执通过。新加坡记录 1 个已绑定小号，`can_read=1`、`can_send_as_self=0`。重复核对选中版本时无需重建进程。NapCat 容器启动时间与切换前相同，SSH 隧道在线。此时新绑定的会话游标数为 0，各会话从首次收到已核对的消息起建立游标。此前的真实小号收信证据见来源表。 |
| 广州故障通知 | 从 18:29:53 至 18:31:53，三个连续分钟的公网 HTTPS 探测及隧道内订阅同步成功，失败计数 0。后两次发生在 Mac 构建虚拟机关闭之后。重复安装保留原监控容器与推送身份。在广州用断网临时容器、合成订阅与独立状态库另跑 7 项测试，全部通过。 |
| 本人 iPhone 通知 | 18:37:57，新加坡登记库和广州监控均确认 1 台有效设备。18:37:58，广州向该设备发送 1 条测试推送，Apple 返回 HTTP 201。本人在 iPhone 上确认收到「Stone House 状态有更新」。 |

发布和回退使用现有两台主机。管理命令、iPhone 安装入口及备份边界见[发布与回退](cloud-mail.md#发布与回退)、[QQ 版本选择](edge-bridge.md)和[告警手册](outage-alerts.md)。

## 开发从哪里开始

桌面和 iPhone 共用 React、TypeScript 和 Vite 前端，通过同源 `/v1` 调用 Fastify，业务数据存入 SQLite。按页面编号从实际路由进入对应的页面和 API 客户端，再看后端注册的适配器及接口样例。49 个编号覆盖页面与独立状态，桌面和 iPhone 各有 49 张设计图。[前端路由](../frontend/src/App.tsx) · [后端装配](../backend/src/app.ts) · [接口契约与样例](../contracts/README.md) · [设计交接](../Stone-House-UI/HANDOFF.md)

日常开发按项目目录的页面说明和交接资料工作。根目录 `Stone-House-UI.zip` 保存 2026-11-19 首版。[当前页面清单](../Stone-House-UI/pages.json) · [当前设计图册](../Stone-House-UI/index.html)

- **本机模拟联调**用 `npm --prefix frontend run dev` 启动，地址以终端输出为准，默认端口为 `5173`。业务时钟固定在北京时间 2026-11-19 13:40，适合复现老师改期、消息回执和邮件转待办。畅课、聊天和 GitHub 使用模拟来源，外部 AI 默认关闭。[启动与复验流程](../README.md)
- **Mac 个人邮箱**使用端口 `5174`、独立数据库和 macOS 钥匙串。真实邮箱授权从「连接管理」进入。新加坡工作台使用上表的 SSH 入口。[本机邮箱手册](personal-mail.md)

## 来源接入现状

### 11 月 24 日生产只读盘点

北京时间约 14:09。新加坡运行中的工作台镜像 ID 为 `9e75141e4426`，发布记录编号前缀为 `32cdd21f6bc0`。经既有 SSH 查询运行容器、广州隧道和新加坡工作台 SQLite（`mode=ro`，仅计数、状态及时间）。本次未触发同步、登录第三方、重启容器或读取消息正文。

| 来源 | 生产证据 | 对本轮接入的影响 |
| --- | --- | --- |
| Gmail、QQ 邮箱、深大学生邮箱 | 2 + 1 + 1 个非演示连接均为 `ok`，最近成功时间均为 14:06 | 已接入，搁置。163 在该库未见绑定，按本人是否需要单列 |
| 深大教务课表、畅课 | 教务快照 9 门课、12 个时段。畅课长期账号表 0 行 | 课表已接入；畅课长期读取是另一项需求 |
| Calends | 1 个 `calends-mcp` 只读连接为 `ok`，最近成功 10:36，工作台有 3 条 Calends 来源订阅 | 已接入，待完善功能留作独立需求 |
| QQ | 新加坡现有 1 个 QQ 连接，可读、本人发送关闭，状态 `error / EDGE_OFFLINE`，最后成功 08:52，节点最后轮询 10:10。广州隧道 active，NapCat 小号容器运行，边缘接收器已退出（137）；另有已退出（143）的大号 NapCat 容器 | 小号有历史实收回执，本次记录离线。大号容器说明已有部署痕迹，大号身份与成功收信仍待核实。退出原因与账号风控均未由此次巡检判定 |
| AI、故障推送 | 工作台有 2 条标为 `ok / deepseek-flash` 的运行记录；推送登记有效设备 1 台，另有 11 月 21 日本人到机记录 | 已有成功记录的能力搁置。Anthropic 和各 AI 入口须按各自证据判定 |
| 收藏、账单及 GitHub | 运行镜像已含收藏预览／保存、iPhone 分享目标声明、账单导入／确认及 GitHub 公开适配器。收藏 0 条，账单导入 0 批且无这两种来源的交易，仓库 0 条 | 路径已随镜像交付，尚缺真实使用回执。条目为空不构成新增接口依据 |
| 飞书、健康、足迹与 Homelab | 未见非演示飞书连接、Apple 健康汇总或快捷指令足迹；设备、应用、网络通路、tailnet 节点、事件及自定义采样均为 0 | 飞书待绑定。上报类已有接收接口，来源配置与真实上报另核 |

### 11 月 21 日历史盘点与本地回归

下列记录保留当时版本与验收安排。当前安排以本节前面的 11 月 24 日服务器盘点及[逐项需求表](api-integrations/requirements.md)为准。

**2026-11-21 22:14–22:15（北京时间）新加坡生产只读核对；2026-11-24（北京时间）本地源码已完成全部 34 份接入任务、账单 0 分精准自动化、Calends 订阅只读同步、DeepSeek V4.1 Flash 分级 AI 助手、微信边缘节点 W1、公开作品集 `/projects` 以及前端 Claude 风格视觉与 AI 入口重构（`PR-2a`、`PR-0`–`PR-10` + 演示页内联样式清理），并通过全量隔离回归（尚未发版至生产，仍待发版与真机/真实账号核对）。** 以下为 11 月 21 日的生产记录。当时新加坡运行 `adf108aef391`，公网健康与私有聊天库就绪检查均通过；同机 Calends 容器（`127.0.0.1:8787`）已部署。对现有加密卷中的工作台库以 SQLite 只读连接按来源统计，Gmail 2 个、QQ 邮箱 1 个、深大学生邮箱 1 个均为 `ok`，三个服务商均有已同步的邮件记录。另有 1 个可读、关闭本人发送的 QQ 小号，以及 1 台有效推送设备。运行镜像含飞书 v2 换令牌端点和 `code_verifier`，飞书账号数为零。运行容器未启用长期畅课服务，`szu_profile` 为空。广州隧道、QQ 接收器及监控均在运行。[全部来源、下一步与 Antigravity 任务](api-integrations/README.md) · [HTTP 接口逐项索引](api-integrations/http-api.md) · [前端 Claude 风格重构记录](superpowers/plans/2026-11-23-frontend-claude-style-refresh.md)

| 来源与用户动作 | 生产现状与 2026-11-24 本地源码进展 | 最近的真实结果或下一项验收 |
| --- | --- | --- |
| Gmail、QQ 邮箱 → 阅读 / 转待办 | Gmail 用只读 OAuth，QQ 邮箱用只读 IMAP。2026-11-22 本地源码已补齐大邮箱分页、原未读保持、转待办与撤权状态流转的隔离回归。 | 新加坡生产 2 个 Gmail 和 1 个 QQ 邮箱连接正常；本地改动待发版后按真账号补验测试邮件与撤权。[云端邮箱手册](cloud-mail.md) |
| 网易 163、深大学生邮箱 → 收信 | 两者已有 IMAP 专用密码或授权码入口（深大为腾讯企业邮）。2026-11-22 本地源码已补齐 163 IMAP 适配、企业邮异常重连与双端一致性回归。 | 生产无网易绑定；深大邮箱 11-21 22:09 最近同步成功、库内有邮件。本地改动待发版后实测网易首次授权与深大双端复验。[本机邮箱手册](personal-mail.md) · [深大邮箱配置](cloud-mail.md#深圳大学学生邮箱) |
| 深大教务课表 → 今天 / 周课表 | ICS 走预览和确认。深大教务 PNG 配合课程卡原文在本机转换后，复用同一导入流程。 | 新加坡个人账户首次导入 9 门课、12 个排课时段。导入同一文件第二次新增为零，刷新后「今天」与周课表一致。[课表导入入口](../frontend/src/live/SzuImageImport.tsx) |
| 深大畅课 → 课程、作业与截止 | 11-20 临时浏览器曾读到 9 门课、24 条作业（7 项待交 DDL 一致）。2026-11-22 本地源码已完成长期只读采集、180 分钟最小间隔门禁与跨天续期隔离回归（30 项单测）。 | 生产运行容器未启用长期采集，无长期账号。待本人确认生产启用后发版，从「校园账号与来源」完成长期连接、首轮同步及跨天续期。[畅课核验记录](szu-changke.md) |
| 飞书 → 单聊、群聊、话题回复 | 飞书用户 OAuth、分权限读取及本人回复已部署到新加坡私有工作台（组织允许获准会话保留最多 30 天）。2026-11-22 本地源码已完成只读同步、本人回复与话题回执状态机加固及隔离回归。 | 生产运行镜像含 v2 换令牌端点与 verifier、聊天库就绪，绑定数仍为 0（此前曾遇 20049/20027）。待从 Mac 私有回调重验只读授权，再按组织批准范围验收本人回复。[只读授权页](verification/feishu-read-consent.jpg) · [上次回调](verification/feishu-callback-result.jpg) · [版本审核回执](verification/feishu-release-private-review.jpg) · [飞书手册](feishu-chat.md) |
| QQ 聊天 → 原会话阅读 / 本人回复 | 广州 NapCat 登录小号经 SSH 隧道同步至新加坡，生产仅开放只读。2026-11-22 本地源码已补齐 iPhone 到机核对、本人发送单聊/群聊分层门禁与失联回执状态机回归。 | 生产 11-21 五项收信实测与 Mac 关机收信均已通过（0.230–1.532 秒入库），观察期至 11-27 18:27。待发版后验收 iPhone Stone House，本人发送仅在另获许可后启用。[QQ 只读手册](qq-chat-read.md) · [QQ 本人发送手册](qq-chat-send.md) · [实测与恢复记录](superpowers/plans/2026-11-20-qq-secondary-receive-only.md#4-五项真实收信验收) · [节点程序](../deploy/edge/agent.mjs) |
| 微信 → 原生会话阅读 / 本人回复 | 目标走广州边缘节点 iPad 协议方案。2026-11-23 本人确认小号先行、广州固定出口、驱动在自托管与 PadLocal 两类中选；独立微信节点程序 `wechat-agent.mjs`、模拟驱动与 `recallOf` 撤回全链路已完成，2026-11-24 Mac Vitest 20/20 通过（[微信节点手册](wechat-edge.md)）。 | 生产尚无真实微信账号绑定，W2 驱动选型、48 小时小号只读试用与真实往返待确定并发版验收。[微信只读手册](wechat-chat-read.md) · [微信本人发送手册](wechat-chat-send.md) · [工作台桥接接口](../backend/src/modules/bridge/routes.ts) |
| 公开网页、博客、社交视频与 iPhone 分享 → 收藏 / 阅读 | 2026-11-22 本地源码已加固公开网页及小红书、抖音、B 站、X、微信公众号、YouTube、知乎的链接规范化/受限降级/跨端阅读位置持久化，并补齐 iPhone PWA 分享入口衔接与回归。 | 生产当前收藏条目为 0。待发版后按各平台真实链接及 iPhone 真机系统分享菜单逐项核对。[iPhone 分享手册](ios-share.md) · [正文提取](../backend/src/modules/collections/extract.ts) · [收藏接入样例](../contracts/samples/23-link-only.json) |
| GitHub 公开仓库 & 公开作品集 `/projects` | 2026-11-22 已接入真实 `github-public` 适配器、分页拉取、个人工作台用户名表单及可见性变化处理；2026-11-23 新增免登录公开作品集展示页 `/projects`（静态托管 `frontend/public/projects/`，已收 CS336 作业一）。 | 生产当前仓库行数为 0。待发版后用本人真实 GitHub 账号核对公开仓库清单、同步与可见性变化，并核对公网 `/projects` 展示页。[作品集接口](../backend/src/modules/portfolio/routes.ts) · [公开作品集页](../frontend/src/pages/PublicPortfolioPage.tsx) |
| 支付宝、微信支付 → 账单（0 分精准自动化） | 2026-11-22 本地源码已完成 CSV/XLSX/GBK/加密 ZIP 内存解压、官方汇总 0 分精准对账（`incomeCents`/`incomeLabel`/`reconciliation`）、来源交易号去重及本机监听自动导入（`deploy/bills-agent`，差 1 分即暂停不自动确认）与契约同步。 | 生产当前无导入批次。待发版后用本人真实导出账单文件核对 0 分对账、重复导入与自动监听。[账单自动化手册](bills-automation.md) · [账单解析](../backend/src/modules/ledger/csv.ts) |
| Calends → 订阅日历只读同步 | 2026-11-22 完成无状态 MCP 只读同步（4 个接口，默认同机 `127.0.0.1:8787/mcp`），与工作台个人续费提醒解耦；2026-11-24 前端配置卡片已移入 `/connections`（`CalendsConnection.tsx`）。新加坡已部署 `calends-calends-1` 环回容器。 | 生产运行镜像尚不含 Calends 路由。待发版后在 `/connections` 填入只读 MCP 令牌并核对订阅列表与续费分组。[Calends 适配器](../backend/src/connectors/calends/client.ts) · [Compose 配置](../deploy/compose.calends.yaml) |
| Apple 健康、足迹 → 工作台 | 2026-11-22 本地源码已加固 `health`/`footprints` 范围令牌私有入口鉴权、按日步数/活动分钟幂等重放与 `externalRef` 去重回归。 | 生产无 Apple 健康与快捷指令足迹记录。待发版后用本人 iPhone 快捷指令做真机授权、对数与重放验收。[Apple 健康手册](apple-health.md) · [iPhone 足迹手册](ios-footprints.md) · [设备上报接口](../backend/src/modules/ingest/routes.ts) |
| Homelab、网络通路、Tailscale 与告警 → 设备 / 事件 | 2026-11-22 本地源码已完成 `deploy/homelab-agent` 心跳/应用探针、自定义指标、通用事件、网络通路、Tailscale/DERP 采集端，以及 Alertmanager/Uptime Kuma Webhook 归并恢复与故障告警隔离演练回归。 | 生产设备、应用、自定义指标、通路及告警事件均为 0（广州故障推送已验 Apple HTTP 201 到机）。待发版后逐个接真实节点、tailnet 与监控源验收。[心跳](homelab-heartbeat.md) · [指标](homelab-samples.md) · [事件](homelab-events.md) · [网络通路](network-paths.md) · [Tailscale/DERP](tailscale-derp.md) · [Alertmanager](alertmanager.md) · [Uptime Kuma](uptime-kuma.md) · [故障告警](outage-alerts.md) |
| AI 助手 & 内联建议（DeepSeek V4.1 Flash / Anthropic） | 2026-11-22 完成停靠式工作台 AI 助手（7 个接口，DeepSeek V4.1 Flash + Anthropic + 本地降级，L0 只读 / L1 可撤销 / L2 强制确认 / L3 后端硬阻断、预算与审计）；2026-11-23 前端完成 `⌘J` 停靠右侧面板与 `/settings#ai` 治理页。真实邮件及私有聊天严格禁止外发模型。 | 生产无调用记录。脚本模型评测 6/6 通过（费用为零）；真实外部模型的事实引用、延迟与费用需在获准密钥和预算后单独验收。[AI 助手](../backend/src/modules/ai/assistant.ts) · [内联建议](../backend/src/modules/ai/service.ts) · [评测脚本](../backend/scripts/ai-eval.ts) |

2026-11-21 11:13（北京时间），腾讯云 DNSPod 已为本人注册的 `stonehousedesk.cn` 保存根域名 A 记录 `43.156.91.27`，TTL 为 600 秒。两台权威 DNS 与 Cloudflare 公共 DNS 查到同一地址。本人在 Mac 提交手机验证码后，新加坡加密卷确认绑定成功。腾讯云已有 TCP 80 入站规则，本次增加 TCP 443。

11:34，在 Mac 用公网域名实际打开 Stone House 登录页。HTTP 返回 308 并跳转到 HTTPS，系统证书校验通过（Let's Encrypt），主页、前端资源和健康接口返回 200，匿名访问会话和邮箱均返回 401。新加坡仍以一个工作台进程打开原邮箱库和独立聊天库。SSH 私有入口健康检查返回 200。隔离账号已验证密码加动态码登录、验证码防重用和退出；iPhone 公网实机登录另行记录。[代理配置](../deploy/Caddyfile) · [公网启用与回滚](cloud-mail.md#个人域名与手机验证器)

飞书组织审批、本人授权页与上次真实回调的记录截至 2026-11-20 18:45（北京时间）。运行镜像与绑定数已在 11 月 21 日 22:15 核对。后续部署或账号状态有变化时，在对应行更新日期、环境与实际结果。

## 最近一次本地复验

**2026-11-24（北京时间）全仓库本地隔离回归。** 在完成 Calends 订阅同步、DeepSeek V4.1 Flash 分级 AI 助手、微信边缘节点 W1 及前端 Claude 风格视觉与 AI 入口重构（`PR-2a`、`PR-0`–`PR-10` + 演示页内联样式清理）后，在 Mac 本机实跑全量验证，全部通过（尚未发版至新加坡/广州生产）：

| 验证项 | 执行命令 | 实跑结果 |
| --- | --- | --- |
| OpenAPI 契约与样例统计 | `contracts/openapi.json` | **161 条路径、190 个 HTTP 操作**（关闭开发路由后 **152 条路径、180 个操作** + 3 个私有运维接口；2026-11-24 新增续费日程、月度趋势与收藏库概览），样例见[当前契约](../contracts/README.md)。 |
| 后端类型检查与全量单测 | `cd backend && npm run typecheck && npm test` | 类型检查通过；单测 **34/34 个测试文件、469/469 项通过**（含 `wechat-edge.test.ts` 20/20、`ai-assistant.test.ts`、`calends.test.ts`）。 |
| AI 评测回归 | `npm --prefix backend run ai:eval` | **6/6 通过**（脚本模型，模型调用 5 次，外部费用 0）。 |
| 前端类型检查、门禁与全量单测 | `cd frontend && npm run typecheck && npm run check:styles && npm run check:copy && npm test` | 类型检查通过；`check:styles` **65/65**（目标 `< 100`）；`check:copy` **22/22**（白名单 9 处）；单测 **22/22 个测试文件、152/152 项通过**（0 失败）。 |
| 边缘与采集端 Node 单测 | `node --test deploy/homelab-agent/collector.test.mjs deploy/bills-agent/watch-bills.test.mjs deploy/monitor/monitor.test.mjs` | **32/32 通过**（0 失败）。 |
| 深大畅课与发布脚本 Python 单测 | `python3 -B -m unittest discover -s deploy -p 'test_szu_changke_*.py'`、`deploy/test_workbench_release.py`、`deploy/edge/test_receiver_release.py` | **30/30** + **4/4** + **10/10** 全部通过（OK）。 |

### 2026-11-22 本地隔离回归

**2026-11-22 15:21–15:22（北京时间）全仓库本地隔离回归。** 在完成全部 34 份接入任务与账单 0 分精准自动化专项改动后，从项目根目录实跑契约同步与全量验证，全部通过（以下均在本地隔离环境完成，尚未发布至新加坡/广州生产）：

| 验证项 | 执行命令 | 实跑结果 |
| --- | --- | --- |
| OpenAPI 契约与样例同步 | `npm --prefix backend run contracts` | 通过。已同步 `contracts/openapi.json`（137 条路径、164 个操作）、`contracts/api-types.ts` 与 `contracts/samples/30-import-preview.json`（含 `incomeCents`/`incomeLabel`/`reconciliation`，共 96 份样例）。 |
| 后端类型检查与构建 | `npm --prefix backend run typecheck`、`npm --prefix backend run build` | 通过（退出码 0）。 |
| 后端全量单测 | `npm --prefix backend test` | **31/31 个测试文件、437/437 项通过**（0 失败）。 |
| AI 评测回归 | `npm --prefix backend run ai:eval` | **6/6 通过**（脚本模型，模型调用 5 次，外部费用 0）。 |
| 前端类型检查、单测与构建 | `cd frontend && npm run typecheck && npm test && npm run build` | 类型检查与 Vite 生产构建通过；单测 **16/16 个测试文件、133/133 项通过**（0 失败）。 |
| 边缘与采集端 Node 单测 | `node --test deploy/homelab-agent/collector.test.mjs deploy/bills-agent/watch-bills.test.mjs deploy/monitor/monitor.test.mjs` | **32/32 通过**（0 失败）。 |
| 深大畅课 Python 单测 | `python3 -B -m unittest discover -s deploy -p 'test_szu_changke_*.py'` | **30/30 通过**（OK）。 |
| 工作台发布脚本单测 | `python3 -B deploy/test_workbench_release.py` | **4/4 通过**（OK）。 |
| 边缘接收器发布脚本单测 | `python3 -B -m unittest deploy/edge/test_receiver_release.py` | **10/10 通过**（OK）。 |

### 此前本地复验记录

2026-11-21，Mac 上为新加坡构建了 Linux/amd64 工作台镜像。用两版实际容器及各自 Compose 配置，在独立虚拟机的合成邮箱卷上完成升级和回退。回退后仍能用密码和动态码读到原测试邮件。另一次冷恢复复制了已锁定的合成 LUKS2 镜像，从提交密钥到读到邮件共 7 秒。腾讯云生产系统盘备份点、独立聊天盘损毁和 iPhone 到机回执分别验收。[恢复与发布手册](cloud-mail.md#发布与回退)

同日最终发布源码通过后端 293 项、前端 118 项及正常入口联调。浏览器在 1440 × 900、400 × 844 视口从「今天」进入「设置」，核对通知登记和撤销；另从「消息」中的 QQ 来源进入连接详情。强制结束广州接收器的隔离进程后，两条指定合成消息各入库一次。告警的 7 项模拟回归含重启、连续三次失败、恢复和订阅失效。[QQ 节点回归](../backend/test/bridge.test.ts) · [告警回归](../deploy/monitor/monitor.test.mjs)

2026-11-20 17:36（北京时间）在本机取工作区源码的隔离副本，用 Node.js 26.13.1、合成数据和临时 SQLite 复验。表中的命令从项目根目录运行。

| 验证项 | 命令或依据 | 本次结果 |
| --- | --- | --- |
| 前后端类型与构建 | `npm --prefix frontend run typecheck`、`npm --prefix backend run typecheck`、`npm --prefix backend run build`。前端生产构建包含在下方联调命令。 | 两端类型检查和构建均通过。 |
| 组件与后端回归 | `npm --prefix frontend test`、`npm --prefix backend test` | 前端 83/83，后端 250/250。前端与多套构建并发时出现等待超时，单独重跑同一命令通过。较早快照中的两项飞书断言已在此轮后端全量复测中通过。 |
| 生产前端入口与数据恢复 | `npm --prefix frontend run test:integration` | 通过。24 个主要页面入口命中对应 API。两个独立 jsdom 会话连接共享 SQLite 的 Fastify 实例，核对老师改期、SSE 推送、偏好、退出和重启恢复。 |
| HTTP 契约与样例 | 对照当前运行时导出、生成类型及样例响应结构。[契约核验](../contracts/README.md) | 完整开发配置为 128 个路径、154 个操作。96 份脱敏样例通过对应响应结构检查。生产模式隐藏开发路由。 |
| AI 回归 | `npm --prefix backend run ai:eval` | 脚本模型 6/6，覆盖来源、关键事实与手动处理。真实外部模型调用另行验收。 |

消息页另以 Chrome 的 400 × 844 视口测过回复、发送、核对、重试四个触控区域。iPhone 真机输入法及软键盘另行验收。[前端验收补记](../Stone-House-Frontend-Review-20261119.md)

### 当天较早的定向复验

2026-11-20 17:08（北京时间）从项目根目录运行以下两组测试。后端 40 项通过，覆盖校园、邮箱与飞书授权、独立聊天卷检查和数据隔离。前端 30 项通过，覆盖校园与消息的 SQLite 联调、邮箱和飞书连接组件。

```sh
npm --prefix backend test -- test/campus.test.ts test/mail-accounts.test.ts test/feishu-accounts.test.ts test/feishu-cloud.test.ts test/chat-storage.test.ts
npm --prefix frontend test -- src/test/campus-live.test.jsx src/test/Messaging.sqlite.test.jsx src/live/ChatConnections.test.tsx src/live/RealMail.test.tsx
```
