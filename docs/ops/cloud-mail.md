# Stone House 新加坡个人工作台

在电脑或手机打开个人工作台，输入工作台原密码和手机验证器的六位动态码。本人在 Mac 新增邮箱或飞书授权时，沿用 SSH 隧道下的 `localhost:5175` 连接管理。需要把邮件保存在 Mac 上时，使用独立的 `127.0.0.1:5174` 工作台。[个人工作台](https://stonehousedesk.cn/) · [私有连接管理（须先开隧道）](http://localhost:5175/connections) · [Mac 个人邮箱手册](../integrations/campus-and-mail/personal-mail.md)

## 云端邮箱最近一次核对

2026-11-20 的账号记录如下。在「连接管理」按邮箱查看最近成功同步时间。验收读取时，可用一封测试邮件核对列表、正文和原邮箱的未读标记。验收撤销时，另记服务商是否确认。[项目交接记录](production-status.md) · [测试邮件验收步骤](../integrations/campus-and-mail/personal-mail.md#4-用一封测试邮件验收)

| 来源 | 连接方式 | 新加坡个人工作台记录 |
| --- | --- | --- |
| Gmail | Google 用户 OAuth，整箱只读授权，工作台仅读取近 30 天收件箱 | 两个本人账号连接正常。 |
| QQ 邮箱 | `@qq.com` 或 `@foxmail.com` 的 IMAP 客户端授权码 | 一个账号连接正常。个人 QQ 聊天另有[接入记录](../archive/plans/2026-11-20-qq-wechat-native-chat.md)。 |
| 网易 163 | `@163.com` 的 IMAP 客户端授权码 | 连接入口已实现，真实账号结果待核。 |
| 深大学生邮箱 | `@mails.szu.edu.cn` 的腾讯企业邮客户端专用密码 | 入口已部署，上次验证被服务商拒绝，尚无成功同步记录。 |

**2026-11-21 22:14 补记。** 新加坡只读统计显示 Gmail 2 个、QQ 邮箱 1 个、深大学生邮箱 1 个正常连接，三个来源均有已同步的邮件记录。深大学生邮箱最近成功时间为 22:09。网易 163 尚无生产绑定。[当晚接入核对](production-status.md)

## 重新连接与恢复

Mac 重启、隧道断开或云服务器重启后，在本项目根目录执行以下命令并保持终端打开。云服务器正常运行时，关闭 Mac 不影响已授权邮箱的定时同步。云服务器重启后须先解锁数据卷。

```sh
./deploy/open-workbench.sh
```

程序从 Mac 登录钥匙串读取条目「Stone House Singapore LUKS」，经 SSH 解锁服务器上的邮箱 LUKS2 卷，再启动 Docker Compose。邮箱数据库、邮件全文索引、客户端配置和凭据加密密钥均在该卷内。服务器系统盘每天备份，保留 3 天。恢复该备份仍需要原卷密钥，请将这条钥匙串记录另存到你自己的加密密码管理器，并保留独立于此 Mac 的恢复方式。

2026-11-20 已用云端隔离的系统盘测试镜像做脱敏恢复演练。账号元数据可读，在镜像及空闲块中均未找到合成聊天标记。腾讯云生产快照的实际恢复和真实实例灾难恢复仍待演练。[项目恢复记录](production-status.md)

2026-11-21，在 Mac 的独立 Linux 虚拟机停止测试工作台、关闭 LUKS2，将同盘生成的合成加密镜像逐字节复制恢复。锁定时启动检查拒绝运行。提交测试密钥后 7 秒内，域名模式的密码与动态码登录成功，邮箱列表显示恢复前的测试邮件。这次演练未使用腾讯云生产备份点。[解锁脚本](../../deploy/unlock-volume.sh)

飞书聊天使用另一块独立加密盘。重连脚本检查聊天卷后选择 Compose 配置；聊天盘无法挂载或核验时，脚本仍会启动邮箱工作台。[启动脚本](../../deploy/start-workbench.sh) · [飞书存储与恢复](../integrations/messaging/feishu-chat.md#云盘恢复和保留期限)

## 发布与回退

从 Mac 项目根目录运行。此 Mac 已有名为 `stonehouse` 的 Colima 环境。首次从干净检出构建时，用 `npm --prefix backend ci`、`npm --prefix frontend ci`、`npm --prefix deploy/monitor ci` 安装锁定依赖。

```sh
colima start --profile stonehouse
export DOCKER_CONTEXT=colima-stonehouse
deploy/push-workbench.sh
```

脚本查询新加坡架构及正在启用的服务，在 Mac 完成类型检查、测试、前后端联调和 Linux 镜像构建。镜像、Compose 配置、QQ 接收器与 SHA-256 清单通过现有 SSH 传输。要复用已构建的包，可运行 `deploy/push-workbench.sh --bundle /path/to/package`。[构建脚本](../../deploy/build-release.sh) · [发布脚本](../../deploy/push-workbench.sh)

切换前，旧镜像在原邮箱 LUKS 卷内建立临时 SQLite 一致性副本。断网容器依次以旧版、新版、旧版打开该副本和独立的合成聊天库，核对会话、今天、任务、邮箱和消息读取。完成后删除临时文件。切换后检查运行镜像、实际聊天库、两种入口的健康和匿名权限，再验证广州接收器。新加坡保留已核验的上一版程序及配套配置，解锁后从最后确认的版本启动。[发布核验](../../deploy/workbench-release.py)

```sh
deploy/push-workbench.sh --rollback
```

这条命令切换新加坡和广州配套版本，业务数据继续使用原卷。首个旧版仅支持 QQ 接收协议 v1，早于手机通知功能。停留在该旧版期间，广州仍可使用已有设备登记，工作台的设备登记和撤销入口须等支持通知的版本恢复；手机可直接在系统设置里关闭通知。[广州告警与停用](outage-alerts.md)

如果 Mac 或 SSH 在两台主机切换之间中断，重新连接后运行 `deploy/push-workbench.sh --reconcile`。它读取新加坡已经确认的版本，令广州使用该版本归档的接收器并核对连接。日常发布和回退都可从同一入口恢复。

新加坡整机重启后，由本人用本手册的重新连接命令解锁。系统盘每日备份保留三天，恢复须使用同一实例及原卷密钥；实例销毁时备份点也随之删除。聊天盘独立，聊天历史可恢复的范围由当前聊天盘与平台原文决定。[腾讯云系统盘备份规则](https://cloud.tencent.com/document/product/1207/124012) · [聊天存储与恢复](../integrations/messaging/feishu-chat.md#云盘恢复和保留期限)

## Gmail

Google Cloud 项目为 Stone House Personal，客户端为 Stone House Singapore。Web 客户端登记的回调同时支持公网正式版与私有隧道入口：

```text
https://stonehousedesk.cn/v1/mail/oauth/google/callback
http://localhost:5175/v1/mail/oauth/google/callback
```

需要更换客户端时，从 Google Cloud 下载对应的客户端 JSON，在 Mac 上运行：

```sh
./deploy/import-google.sh "/客户端 JSON 的完整路径"
```

打开「连接管理 → 添加邮箱 → Gmail」。在同一浏览器确认 Google 展示的账号和只读权限。工作台仅同步最近 30 天收件箱，按需读取正文。External / Testing 下该授权的刷新令牌 7 天到期。可从连接管理重新授权或断开。[Google 授权管理](https://myaccount.google.com/connections)

## QQ 邮箱与网易 163

在「连接管理 → 添加邮箱」选择对应服务商，填完整邮箱地址和服务商生成的专用授权码。工作台用 TLS 以只读方式打开收件箱，验证成功后保存连接。可在「邮箱」按账号阅读和转待办，回复回到服务商网页。两家生成与撤销授权码的入口见[邮箱设置步骤](../integrations/campus-and-mail/personal-mail.md#3-用-imap-连接-qq网易-163-或深大学生邮箱)。

## 使用边界

用途为本人读取自己的生活邮件及转待办。若为单位、学校或客户处理资料，先核对相应授权、保密及跨境要求。公开接入他人邮箱前重新评估审核和安全评估要求。Google Workspace 数据的使用遵守 Google API 服务用户数据政策及有限使用要求。当前云端进程的外部 AI 提供商已关闭。[Google 用户数据政策](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) · [个人使用审核例外](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

## 个人域名与手机验证器

个人域名为 `stonehousedesk.cn`。2026-11-21，从新加坡查询两台权威 DNS 和公共递归 DNS，均返回 `43.156.91.27`，根记录 TTL 为 600 秒。新加坡生产镜像的隔离副本已用临时账号验证登录页、原密码加手机动态码、退出、旧私有会话隔离以及验证码防重用。真实手机绑定与公网 HTTPS 状态见[项目现状](production-status.md)。

11 月 21 日上线的镜像为 `stone-house-workbench:domain-20261121`（`9e52b72ab323`），基于原工作台 `9076fa494acb` 加入域名鉴权。原镜像已保留为 `stone-house-domain-base:9076fa494acb`。新加坡宿主机通过 `caddy.service` 运行 Ubuntu 提供的 Caddy，已启用开机自启。首张公网证书由 Let's Encrypt 签发，有效至 2027-02-19，续期由 Caddy 管理。

服务器管理员可以先通过 SSH 绑定手机，继续使用现有的私有入口。在 Mac 上从项目根目录运行 `npm --prefix backend run auth:enroll:web`，打开终端打印的本机地址。如果尚未安装开发依赖，先运行 `npm --prefix backend ci --include=dev`。页面有效期为 30 分钟，成功后会自动关闭。

在 iPhone 用 Microsoft Authenticator 的「+ → 其他帐户」扫描二维码。已有 Google Authenticator 也可扫码。若已在 iPhone 的「密码」里保存工作台条目，可用相机扫描后按提示为该条目添加验证码。把手机当前显示的六位验证码输入 Mac 上的绑定页面。验证通过后，密钥才经 SSH 写入服务器加密卷；已有绑定会保留。终端方式仍可双击 `deploy/bind-authenticator.command`，使用服务器已有的 `stone-house-public:candidate` 镜像。若遗失手机，通过 SSH 恢复管理权限，并在重新绑定前关闭公网入口和撤销现有会话。[Microsoft Authenticator（中国大陆 App Store）](https://apps.apple.com/cn/app/microsoft-authenticator/id983156458)

手机绑定成功后，在新加坡现有 `workbench` 服务启用 `STONE_HOUSE_DOMAIN_ACCESS=1`，将 `STONE_HOUSE_PUBLIC` 保持为 `0`。使用与现网相同的 Compose 文件、聊天卷核验和源代码版本部署。一个工作台进程处理两种入口。`localhost:5175` 沿用现有的 SSH 会话、广州节点接入及第三方授权回调。域名入口要求同一账号的工作台密码和手机六位动态码。访问邮件、会话及其他个人数据前，后端会核对域名会话是否完成双重验证。

在服务器回环地址分别用 `Host: localhost:5175` 和 `Host: stonehousedesk.cn` 核对 `/v1/health` 返回 200，再用域名核对匿名访问 `/v1/auth/session`、`/v1/mail` 均返回 401。将[项目 Caddyfile](../../deploy/Caddyfile)安装至 `/etc/caddy/Caddyfile`，运行 `caddy validate --config /etc/caddy/Caddyfile`。核对腾讯云 TCP 80、443 的入站规则后启动 Caddy。Caddy 自动申请和续签证书，将普通 HTTP 跳转到 HTTPS，固定发给工作台的 Host 为个人域名。工作台继续监听 `127.0.0.1:5175`。

外网验收使用系统默认的证书校验，打开域名查看登录页及静态资源，检查匿名访问个人数据返回 401。本人可在新浏览器输入原密码和验证器动态码，进入后退出并复查登录状态。回滚公网访问时先执行 `sudo systemctl disable --now caddy`，再将 `STONE_HOUSE_DOMAIN_ACCESS` 设为 `0`，用原 Compose 配置和保留的工作台镜像重建该服务。重新核对私有入口和原数据卷。

手机可在 Safari 中将已打开的网址添加到主屏幕。服务器整机重启后，管理员仍需解锁数据卷。

## 深圳大学学生邮箱

2024 级起使用腾讯企业邮的 `@mails.szu.edu.cn` 地址。在连接管理中选「深大学生邮箱」。使用企业微信的深圳大学身份登录腾讯企业邮，在「设置 → 邮箱绑定」获取客户端专用密码。授权码只填在工作台；请在学校允许的范围内同步。2026 年 11 月 20 日核对的[深大学生邮箱指南](https://www1.szu.edu.cn/nc/view.asp?id=632)支持第三方客户端。公开指南未说明境外服务器缓存。本次账号持有人已确认校方允许在其新加坡个人服务器上同步。

云端通过[腾讯企业邮境外 IMAP 服务](https://main.qcloudimg.com/raw/document/product/pdf/613_46019_cn.pdf)连接，验证 TLS 证书，以只读方式打开收件箱。工作台同步近 30 天的邮件列表，在打开邮件时获取正文。邮件、搜索索引及专用密码的密文存放在服务器加密卷，备份保留 3 天。回复沿用腾讯企业邮网页。遇到组织限制或异地验证时，在官方页面核实后再试；断开连接后可在邮箱绑定设置中单独撤销该专用密码。
