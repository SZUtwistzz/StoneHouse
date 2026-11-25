# 广州边缘节点与 QQ、微信本人消息接入

**11 月 24 日账号选择。** 所有者确认广州使用自托管 NapCat，并在大号登录核对后改为原 QQ 小号。大号实例已停；小号沿用原绑定，广州按两个指定群、其他群直接 @ 小号、本人私聊过滤实时与补读消息。工作台与广州分别限制本人回复至已有私聊。[账号与部署记录](../integrations/messaging/qq-chat-read.md) · [小号发送权限](../integrations/messaging/qq-chat-send.md)

**2026-11-24 14:09 生产巡检。** 广州隧道在线，小号 NapCat 运行，接收器已退出，大号 NapCat 容器也已停止。小号历史接入与新提出的大号只读需求分别记录。[服务器盘点](production-status.md)

**此前的交接记录。** 广州 QQ 小号已验只读收信（观察期至 11-27，台内本人发送关闭）；微信独立节点程序 `deploy/edge/wechat-agent.mjs`（W1 + 模拟驱动 + `recallOf` 撤回）已于 2026-11-23 完成并在 2026-11-24 通过 Mac Vitest 全链路复验（20/20），尚未在广州部署或登录真实微信账号，详见 [微信节点手册](../integrations/messaging/wechat-edge.md)。

**2026-11-21 交接。** 广州 QQ 小号只读收信已验收，台内本人发送关闭，微信仍待接入。22:14 广州隧道、接收器与 NapCat 均在运行。[逐项任务与现况](../integrations/README.md) · [QQ 小号实测](../archive/plans/2026-11-20-qq-secondary-receive-only.md)

2026-11-20 的准备记录。最终工作台在新加坡，已购的广州服务器作为边缘节点。QQ 已有节点程序，工作台桥接接口及模拟往返已验证。微信的目标是通过 iPad 协议在 Stone House 查阅本人原生会话、以本人身份回复，具体服务商与节点适配待接。现有「消息」和「连接管理」仍显示 QQ、微信「个人会话未接入」，第 46 页的节点管理区域待接入。[已购资源与部署记录](production-status.md) · [接入计划与验收条件](../archive/plans/2026-11-20-qq-wechat-native-chat.md)

**QQ 部署记录 · 2026-11-20 19:31（北京时间）。** 广州从腾讯云缓存拉取了与 NapCat v4.18.42 对应的 Ubuntu 官方基础层，再按摘要拉取 NapCat。Linux/amd64 镜像清单为 `sha256:6c1b1a2736588060f484ea273a190309bdeca32c15d6a9c61325d3499ee091fa`，本机 8 层均已核对。广州隧道已启用开机自启，转发程序运行中，从广州访问新加坡健康接口返回 200。新加坡已收到节点轮询，QQ 渠道为 `unverified / connecting`，本人发送关闭。

**11 月 20 日首次评估时的主号状态。** 项目所有者确认暂无腾讯对该主号第三方读取私聊、群聊的授权。NapCat 容器尚未启动，扫码及真实会话验收暂停。核查该镜像发现，首次使用默认密码时会生成 WebUI 密码，并在 QQ 登录后发给本人。私聊、群聊提及、手机回复及去重目前只有脱敏样例验证。[QQ 软件许可及服务协议，第 8.2.2 条](https://ti.qq.com/agreement/index.html)

**小号首次登录前的配置核对 · 2026-11-20。** 上述固定镜像中，`/app/NapCat.Shell.zip` 内的 `napcat.mjs` 第 74126–74132 行先处理环境变量的密码覆盖。如果没有覆盖，且配置密码为空或为内置默认值，程序会生成密码并登记待发。第 86066–86093 行在 OneBot 登录初始化时检查该标记，只有标记有值才向本人会话发送密码。广州已按上游文件配置方式预设 256 位随机密码，`/opt/stonehouse-edge/napcat/config/webui.json` 权限为 `0600`。已用固定镜像的运行用户在隔离环境检查挂载文件的可读性。小号尚未扫码。这个镜像的 `/app/entrypoint.sh` 自第 68 行起还会尝试隐藏容器环境，此段没有读取应用配置或提供关闭开关。当前仅转发程序和隧道运行，两个 NapCat 端口均未监听。[上游 WebUI 配置](https://napneko.pages.dev/config/basic)

新加坡本次保留的回滚镜像为 `stone-house-workbench:qq-rollback-32bbc4665083`，已从镜像核对编译后的 QQ 路由及桥接模块。当天核对时，通用 `:previous` 指向 17:51 构建的镜像，早于约定的 18:19 基线。共享工作台执行回滚前，先与飞书和畅课部署会话协调。

```text
广州边缘节点                                                       新加坡工作台（独立聊天卷）
NapCat（你的 QQ）─OneBot WS─ edge 节点程序 ─HTTP 长轮询─ SSH 隧道 ──▶ 127.0.0.1:5175/v1/bridge/*
                                                                   └▶ 消息状态机 · SSE → 桌面 / iPhone
```

广州节点与 Mac 私有管理入口均经 SSH 隧道访问新加坡工作台。广州的 systemd 服务 `stonehouse-tunnel` 用节点自己的密钥登录新加坡的 `stonehouse-edge` 账号；该账号没有 shell，`authorized_keys` 限定为 `restrict,port-forwarding,permitopen="127.0.0.1:5175"`。节点程序访问 `http://localhost:5175`（明文只允许发往回环地址，即隧道入口），用专用节点令牌请求 `/v1/bridge/*`。广州不开放端口，NapCat 的 6099 和 3001 只绑定回环地址。2026-11-21 已验收的公网域名服务本人浏览器，机器路由由后端限制为私有入口。广州 `STONEHOUSE_URL` 继续使用现有隧道回环地址。[安装模板](../../deploy/edge/installer.template.sh) · [节点 Compose](../../deploy/edge/compose.yaml) · [隧道授权](../../deploy/edge-authorize.sh) · [新加坡入口](cloud-mail.md)

## 小号离线启动验证

在广州用上述 v4.18.42 固定镜像创建临时容器。容器只有回环网卡，无宿主端口映射，根文件系统只读，工作目录和测试凭据仅放在内存中。程序以 UID 1000 运行，使用全新的空账号目录。启动前后核对了 Docker 标识、控制组和挂载表，结果一致。

| 验证对象 | 实测结果 |
| --- | --- |
| WebUI 页面及鉴权 | 在内存副本中仅替换最后的启动调用，直接启动发行包的 WebUI 服务，使用广州已有的 Node.js 22.23.5。两个新进程分别在 0.82 秒、0.81 秒后返回 HTTP 200。HTML 和实际加载的 JavaScript 均与原包一致。两次匿名鉴权均返回应用码 `-1`，使用各自的临时密码后均返回 `0`。监听地址为容器内的 `127.0.0.1:6099`。 |
| 完整连接器 | 镜像内置运行时在本次隔离配置下遇到命名空间权限错误。用普通 Node 直接运行原始模块时，程序按当前可执行文件位置查找 QQ 的 `resources/app/package.json`，返回 `ENOENT`，在开启 WebUI 前退出。QQ 预登录流程、OneBot 接通和五项真实收信验收仍待验证。 |

临时容器已回收。复核时广州生产转发程序仍在原容器中运行，隧道为 `active / enabled`，Mac 和广州访问新加坡健康接口均返回 200。生产 NapCat 尚未启动，6099 和 3001 均未监听。

**原版 QQ 离线对照。** 从腾讯取得与广州镜像同版本的 `linuxqq 3.2.34-53644`（amd64），大小为 187,185,496 字节，实测 SHA-256 为 `436c65e1dd28422e128a21cbddb5fe4e2e6c079d7f27fec2541e014d38cc336e`。包内 1,536 项文件校验全部匹配，应用入口 `application.asar/app_launcher/index.js` 的内置 SHA-256 也匹配。测试使用包内原版文件，广州生产镜像里的 `package.json` 指向另一个入口。[本次腾讯安装包](https://qqdl.gtimg.cn/qqfile/QQNT/9.9.36/beta/9ee04bef/linuxqq_3.2.34-53644_amd64.deb) · [腾讯 Linux QQ](https://im.qq.com/linuxqq/index.shtml)

断网临时容器中，普通用户通过 X11 创建对照窗口成功，私有 D-Bus 调用成功。直接启动 `/opt/QQ/qq` 后，进程在 0.61 秒收到 `SIGTRAP`，X11 记录到 0 个应用窗口。QQ 报告 SUID 沙箱助手配置异常。此次只解包，助手权限为 `0755`，腾讯包的 `postinst` 在正常安装时将它设为 `4755`。完整安装状态下能否出现未登录窗口仍待实测。本次未登录账号。临时容器和两个匿名数据卷均已回收，广州生产转发容器 ID 与回收前一致。

**广州完整 NapCat 启动复核。** 分开初始化后，普通用户已解开固定发布包并核验全部 810 个条目。完整程序在 Chromium 创建新命名空间时收到权限拒绝，0.31 秒后退出，尚未到达扫码页。临时实例已回收，生产 edge 和隧道正常。[小号部署计划与实测记录](../archive/plans/2026-11-20-qq-secondary-receive-only.md)

## 1. 部署步骤（给你）

以下命令在 Mac 的项目根目录运行。

1. **更新现有两台主机。** 在 Mac 构建 Linux 镜像，用 `deploy/push-workbench.sh` 发布。脚本先在广州准备对应接收器，新加坡完成数据库兼容性与运行检查后，再切换广州进程。需要独立聊天卷已解锁。两地成对切换回前版的命令是 `deploy/push-workbench.sh --rollback`。[发布与恢复](cloud-mail.md#发布与回退)
2. **签发节点令牌**：`deploy/edge-token.sh create qq`。终端打印节点 ID 和 `she_` 开头的令牌，令牌只显示这一次。换发：`deploy/edge-token.sh token <节点 ID>`，旧令牌立即失效。
3. **安装广州节点**：`scp deploy/edge/install-edge.sh stone-house-gz:~ && ssh -t stone-house-gz 'sudo bash ~/install-edge.sh'`，按提示粘贴令牌。脚本创建 swap、用腾讯云镜像装 Docker、生成隧道密钥并安装 `stonehouse-tunnel`、启动 NapCat 和节点程序，最后打印新加坡主机指纹，请与 Mac 上 `ssh-keygen -lF 43.156.91.27` 对照。
4. **授权隧道**：`ssh stone-house-gz 'sudo cat /opt/stonehouse-edge/ssh/id_ed25519.pub' | deploy/edge-authorize.sh`。若新加坡防火墙只放行你的 Mac，需加一条允许广州 `129.204.16.185` 访问 22 端口的规则。广州上 `sudo systemctl status stonehouse-tunnel` 应为 running。
5. **扫码登录 QQ。** `ssh -L 6099:127.0.0.1:6099 stone-house-gz` 后打开 `http://127.0.0.1:6099/webui`，手机 QQ 扫码，新建 WebSocket 服务器（端口 3001、开启「上报自身消息」、填脚本给出的 Token）。
6. **核对连接和实际收信。** `sudo docker compose -f /opt/stonehouse-edge/compose.yaml logs -f edge` 中的 `"state":"online"` 记录节点上报的状态。用已登录工作台的 `GET /v1/bridge/edges` 查看节点最近联系时间 `lastSeenAt` 和各渠道的 `channelState`、`lastSuccessAt`。真实只读验收还需用一条测试消息核对平台原会话、工作台两端的账号、内容和到达时间。
7. **观察期与本人回复。** 后端默认留出 7 天只读观察期，期间拒绝开启本人发送，返回 `EDGE_OBSERVATION_PERIOD`。普通权限开关检查观察期。若所有者提前授权已绑定的小号，须在私有主机按[小号发送手册](../integrations/messaging/qq-chat-send.md)核对账号和风控状态。工作台和广州接收器分别检查私聊、群聊权限。真实写入验收时，由原会话接收方核对发送人、文字和条数。[连接权限接口](../../backend/src/modules/connections/routes.ts)

后端的 `POST /v1/bridge/edges/:id/revoke` 会撤销节点令牌、作废未取走的指令并断开该节点的工作台连接。连接页按钮待接入，广州进程和平台登录态的停用效果须分别验收。[节点路由](../../backend/src/modules/bridge/routes.ts)

## 2. 主号保护（已在后端实现）

| 规则 | 实现 |
| --- | --- |
| 先只读观察 | 新建节点时 `observationDays` 默认 7，期满前不能开启本人发送 |
| 限速 | 每个渠道每 3 秒最多 1 条、每小时最多 60 条，超出时本地拦截（`RATE_LIMITED`），不会发到平台 |
| 风控信号立即停 | 节点回报 `risk`，或发送被拒且 `riskSignal: true` → 连接变「异常」并关闭本人发送；重新上线也**不会**自动恢复，需要你手动重开 |
| 发送超时 | 指令已取走且结果不明时进入「发送结果待确认」，消息服务向节点查询。当前 QQ 查询窗口与同文回声的限制见文末，真实重试需核清原会话。 |
| 节点离线 | 90 秒无轮询即视为离线：缓存可读，发送直接失败（`BRIDGE_OFFLINE`，消息没有离开工作台） |
| 只回已有会话、只发文本 | 节点只能对已出现在工作台的会话发送；v1 不发图片和文件 |

## 3. 给 Neon：前端要做的

接口均在 `contracts/openapi.json`（`bridge` 标签）。样例在 `contracts/samples/`：`46-edge-*`、`edge-*`、`07-edge-message-sent`、`08-edge-offline-failed`。

**46 连接页 · 国内节点卡片**（`GET /v1/bridge/edges`）

- 节点：`statusLabel`（「在线 · 刚刚」「离线 · 3 分钟前」「尚未连接」「已停用」）、`agentVersion`。
- 每个渠道 `connections[]`：沿用现有连接视图字段，另有 `channel`、`channelState`（`connecting` / `online` / `logged_out` / `risk`）、`channelDetail`（可直接展示的说明）、`observationEndsAt`。
- `note` 已包含如实说明（经广州节点、非官方接口、微信经第三方服务商），请原样展示，不要省略。
- 「以本人身份回复」开关仍用 `PUT /v1/connections/:id/permissions`。可能的 409：`EDGE_OBSERVATION_PERIOD`（展示到期日期）、`EDGE_CHANNEL_NOT_ONLINE`、`EDGE_REVOKED`。
- `channelState = risk` 时用醒目样式，文案：「平台出现风控信号，已关闭本人发送。请先在手机上确认账号状态，再决定是否重新开启。」
- 「签发令牌」：`POST /v1/bridge/edges/:id/token`，**请求体传 `{}`**（空 body 带 JSON 头会被拒）。201 才有明文 `token`，只展示一次并提供复制；200 表示重放，不再有明文。提示「旧令牌立即失效」。
- 「停用节点」：`POST /v1/bridge/edges/:id/revoke`，需要二次确认。

**07 / 08 消息页**：新增的失败代码，`failure.message` 可直接展示。

| code | 含义 | 可重试 |
| --- | --- | --- |
| `BRIDGE_OFFLINE` | 广州节点离线或未取走指令，消息未发出 | 是 |
| `RATE_LIMITED` | 发送过快被本地拦截，消息未发出 | 是 |
| `RISK_SIGNAL` | 平台风控拒绝，已关闭本人发送 | 否，`nextAction` 指向连接页 |

会话、草稿和发送状态可复用消息接口，QQ 的 `channel` 为 `qq`，微信为 `wechat`。真实工作台目前在来源栏和连接页显示「个人会话未接入」。接入时需让这些入口展示真实连接，并在桌面和 iPhone 复验到原会话的路径。[现有消息与连接页](../../frontend/src/live/Messaging.tsx)

## 4. 节点协议（edge ↔ 工作台）

下表中的节点请求使用 `Authorization: Bearer she_…`。工作台所有者管理节点时使用自己的登录会话，写操作沿用工作台的幂等约定。[节点路由](../../backend/src/modules/bridge/routes.ts)

| 接口 | 作用 |
| --- | --- |
| `GET /v1/bridge/commands?waitMs=25000&agentVersion=…` | 长轮询取指令，同时作为心跳。每条指令至多交付一次。响应丢失后进入核对，结果可以仍为待确认。 |
| `POST /v1/bridge/commands/:id/result` | `send`：`accepted {externalMessageId, at}` 或 `rejected {code, message, retryable, riskSignal}`；`lookup`：`delivered` / `not_delivered` / `unknown`。相同结果可重复回报；结果不明时**不要回报**，工作台会发起核对 |
| `POST /v1/bridge/inbound` | 推送消息（最多 200 条），按平台消息 ID 去重，可放心重放。`direction: out` 为本人发出的消息：与待确认的气泡合并，或作为「手机上已回复」清除待回复 |
| `POST /v1/bridge/status` | `online` / `connecting` / `logged_out` / `risk`，可附 `accountLabel`、`detail` |

指令发出后 8 秒内没被取走即作废（确定未发出）；被取走后 12 秒内没有结果，消息转为「待确认」。迟到的 `accepted` 会直接确认那条消息。

## 5. 验证记录

- `backend/test/bridge.test.ts`：16 个用例，覆盖令牌只显示一次、观察期、去重与两个账户同 ID、手机回复、私聊内容不落系统盘、一次逻辑发送只投递一次、节点离线、指令未被取走、回执丢失与迟到回执、核对未送达、回声先于回执、手机上打了相同文字、风控、限速、离线恢复、停用。用例同时断言本地记录与模拟平台的实际投递次数。
- `backend/test/edge-agent.test.ts`：8 个用例，覆盖节点程序的消息转换、群聊发送、风控措辞、超时不回报、原会话核对，以及历史记录没覆盖发送时间时只报「不确定」。
- 端到端：真实节点程序 `deploy/edge/agent.mjs` + 运行中的后端（HTTP）+ 模拟 NapCat。私聊和群聊 @我 进入工作台约 0.1 秒；回复经 `send_private_msg` 发出约 0.2 秒；NapCat 回声与已发送气泡合并，没有重复。
- 初次节点联调在 Linux 虚拟机中使用 `node --test` 加 Vitest 兼容层。上述 0.1 秒、0.2 秒来自模拟 NapCat。11 月 20 日 17:35 在 Mac 上运行 `npm --prefix backend test -- test/bridge.test.ts test/edge-agent.test.ts`，两个文件共 24 项通过。广州真实 QQ、微信、iPhone 真机和生产延迟各自待验。[项目复验记录](production-status.md)

## 6. 防误判的两条规则

- **相同文字的回声。** 后端仅在同一会话两分钟内有唯一同文待确认候选，且节点已取走对应发送指令时合并回声。其余情况保留原发送，等待回执或核对。手机另发同文时，真实验收仍需在接收方原会话对齐编号和条数。[回声处理](../../backend/src/modules/bridge/service.ts) · [桥接用例](../../backend/test/bridge.test.ts)
- **历史覆盖。** 节点最多取原会话最近 50 条，在其中查找发送时刻起本人发出的相同文字。查无匹配且返回不足 50 条，或历史中已有早于发送时刻的记录，节点判定时间范围已覆盖并报告未送达。若查满 50 条仍未覆盖发送时刻，则报告不确定，工作台保留待确认。[节点查询](../../deploy/edge/agent.mjs) · [繁忙会话用例](../../backend/test/edge-agent.test.ts)

## 7. 已知限制

- 节点进程重启会清空内存队列。重新连接后，广州根据新加坡聊天卷内已确认的游标，补读最多 32 个会话、每个最近 50 条，并按源消息 ID 去重。首次绑定前的消息、新会话及超出窗口的中断区段，需在手机 QQ 原会话核对。工作台「消息 → QQ 来源」显示已知缺口。
- 图片、语音、文件只显示占位（「[图片]」），提示到手机上查看。
- 已取走的发送指令最多等待节点回报 12 秒。模拟环境的耗时见上面的验证记录，广州生产耗时待测。
- 当前部署模板把 NapCat 的 QQ 登录目录映射到节点本机磁盘。模板没有配置独立加密卷，广州实机的存储和备份设置待核对。[节点 Compose](../../deploy/edge/compose.yaml)
- 当前节点程序处理 QQ。微信由独立的 `wechat-agent.mjs`（单独节点与令牌、持久发件箱、按 newMsgId 回执）接入，2026-11-23 已用模拟驱动走通全链路，真实驱动待 W2 选定。[微信节点手册](../integrations/messaging/wechat-edge.md)

## 镜像拉不下来

广州直连 Docker Hub 会超时；`node:22-alpine` 可经腾讯云镜像加速拉到，`mlikiowa/napcat-docker` 曾三次失败（2026-11-20）。这时在新加坡拉取，经 Mac 转运到广州，并比对两端镜像 ID：

```sh
sg='ssh -i ~/.ssh/stone-house-sg -o BatchMode=yes ubuntu@43.156.91.27'
$sg 'sudo docker pull mlikiowa/napcat-docker:latest && sudo docker image inspect --format "{{.Id}}" mlikiowa/napcat-docker:latest'
$sg 'sudo docker save mlikiowa/napcat-docker:latest | gzip -1' | ssh stone-house-gz 'gunzip | sudo docker load'
ssh stone-house-gz 'sudo docker image inspect --format "{{.Id}}" mlikiowa/napcat-docker:latest'
```

两个 `sha256:` 镜像 ID 必须一致，不一致就删除广州上的该镜像并停止。之后重新运行安装器：它会跳过本机已有的镜像，只拉缺的。不使用第三方镜像源，因为 NapCat 会持有主号 QQ 的登录态。

## 配合新加坡版本选择广州 QQ 接收器

下面的命令在 Mac 项目根目录运行，经既有 SSH 别名 `stone-house-gz` 访问广州。可用 `STONE_HOUSE_GZ_TARGET` 和 `STONE_HOUSE_GZ_IDENTITY` 指定部署时使用的 SSH 目标和密钥。命令检查 SSH 主机密钥，目标需要可用的非交互 sudo。选用接收协议 2 的新加坡版本前先完成准备。

```sh
deploy/edge/select-receiver.sh --prepare
```

若使用某次归档发布的节点程序，运行 `deploy/edge/select-receiver.sh --prepare DIR`，DIR 中提供该版本的 `agent.mjs`。准备阶段私下核对当前授权小号、唯一 OneBot 配置与运行容器，用与部署基线相符的实际宿主机字节保存原接收器及 Compose 配置，并按 SHA-256 暂存选定的 v2 文件。进程持续运行。广州的版本目录为 `/opt/stonehouse-edge/.receiver-releases`，权限 0700，包含代码、非密钥 Compose 文件、摘要索引和切换中断记录。账号和消息不进入该目录。

若同一发布包内含 `compose.qq-main.yaml`，广州准备程序同时将其暂存在上述目录，文件名为 `<接收器SHA256>.<模板SHA256>.qq-main.yaml`，对应代码为 `<接收器SHA256>.mjs`。同一接收器的多个模板版本可以共存。旧包仅暂存对应的接收器代码。大号实际启用另需所有者确认、私下配置 `.env.qq-main` 并单独启动大号项目。[统一发布包与校验清单](server-ops.md)

新加坡发布程序按目标镜像的接收协议，为现有小号调用以下选择命令之一。手工切换也应先核对新加坡版本并确认其健康。

```sh
deploy/edge/select-receiver.sh 2 "$receiver_sha256"
deploy/edge/select-receiver.sh 1
```

发布程序从已核验的包中取得接收器的 64 位小写 SHA-256，即上例的 `receiver_sha256`。参数 2 加摘要从广州归档选择确切文件，手工省略摘要时选择最近一次准备的 v2。参数 1 选择已核对的原版 v1。原版只适用于原授权小号仍处于登录状态的时段。初次选择、重复选择和自动还原均须通过当前小号与既有绑定核对。首次准备前，参数 1 只认已验收的 v1 文件、运行副本和已有小号绑定，参数 2 会提示先准备。

切换写入 0644 的节点文件，仅对 edge 容器执行 `docker compose up -d --no-deps --force-recreate --pull never edge`。验收读取新进程启动版本、在线回执与运行文件摘要。v2 还必须收到新加坡按已绑定账号签收恢复请求的回执。即使同一版本已在运行，也会用当前 OneBot 登录和新加坡只读绑定接口重新核对。成功退出码为 0。

接收器已经停止时，先核对宿主机文件、原 Compose 容器、准备时记录的镜像 ID 和只读挂载路径。若要恢复 v1，广州以已验收镜像启动一次临时只读探测，仅经标准输入传入 OneBot 凭证，退出后移除。当前账号不符、缺少已保存的镜像记录、容器已删除或挂载发生变化时，保留现场。

切换过程中失败时，程序恢复切换前的文件并重新创建该版本的 edge，向操作者报告恢复结果和非零退出码。若进程本身被中断，重新执行与当前新加坡协议相符的选择命令，让切换按持久记录完成。程序发现未知版本或配置漂移时，私下核对文件摘要和原部署，保留正在运行的接收器。新加坡已绑定账号的新版接口会拒绝缺少账号声明的旧接收器，应将新加坡、广州作为一组回退。

现场复核从「消息」进入该 QQ 来源，查看连接仅读与历史范围，再核对 NapCat 容器启动时间和隧道运行状态。聊天正文、QQ 号、节点令牌、完整容器环境和 .env 不进入发布日志。
