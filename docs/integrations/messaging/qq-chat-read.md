# QQ 聊天 · 广州 NapCat 小号接入

**2026-11-24 生产选择。** 所有者选择在广州用本人 QQ 小号登录自托管 NapCat，以便继续在电脑使用大号。小号使用自己的登录目录、OneBot 端点与凭据，通过广州至新加坡的 SSH 隧道上报到已绑定的小号连接。工作台聊天正文、草稿、索引和恢复游标位于新加坡独立加密聊天卷。广州保留 QQ 客户端自身的登录态与本地数据。NapCat 属于第三方客户端，腾讯可能要求额外验证、限制登录或限制账号使用。[平台协议](https://ti.qq.com/agreement/index.html) · [广州桥接](../../ops/edge-bridge.md)

大号曾在广州独立实例完成登录身份及两个指定群的核对。随后所有者取消大号接入，实例已停止，自动重启关闭。大号接收器未启动，也未向工作台导入大号会话。下方大号过滤和部署说明供历史核对。两个指定群沿用已核对的群号。小号在广州通过 OneBot 核对自己的群成员资格，18:12 核对时加入一个群，同日晚间复核已加入两个指定群。

小号接收器核对既有账号绑定，恢复时沿用原连接与游标。广州小号专用配置项 `STONEHOUSE_QQ_FULL_GROUP_IDS` 记录两个群号。实时与断线补读都只上报小号的私聊、指定群消息，以及其他群直接 @ 小号的消息。名单存在且为空时只收私聊与直接 @。小号须先入群才能收到该群的新消息。仅大号加入的群无法通过小号补读。所有者已同意小号本人发送。授权限既有私聊中的纯文本，群聊发送另行授权；18:12 两端已核对生效。[发送验收](qq-chat-send.md)

接收器发布时，使用 `deploy/edge/select-receiver.sh --prepare` 核对小号登录及已归档的运行镜像，再随工作台选择校验过的接收器摘要。已有群范围配置时，选择器拒绝回退至不识别该配置的接收器。如果版本切换失败且旧版无法执行群过滤，接收器保持停止，直至选回支持该范围的版本。

## 在工作台读图片与头像

打开「消息」并进入小号会话，可以按原顺序阅读图文，点缩略图看大图。群里的头像按成员身份区分，同名成员各用自己的头像。广州先核对小号登录、会话与收信范围，再从腾讯取得图片并经私有隧道发给新加坡。文字独立入库。图片、缩略图和头像存放在独立聊天加密卷；浏览器从工作台同源地址加载，退出登录后原地址需要重新登录。

单张接收上限 8 MiB，最多解码 3200 万像素，工作台保存去元数据的静态 WebP 和最长边 640 像素的缩略图。动图取首帧。广州并发下载两项，图片与头像合计每分钟最多 64 MiB。聊天媒体预算为 1 GiB。近七天已入库的图片占位和部分活跃会话头像按批补读；过期原图可能无法恢复。点「重试图片」只重新请求该图片，已就绪的其他图片可继续阅读。

广州真实只读核对已验证两个指定群的成员资格、一张消息原图及一个成员头像。本机用合成消息从广州接收器协议跑到工作台页面，核对图文顺序、同名成员头像和退出后的访问限制。正式版验收时间和数量见[生产回执](../../ops/production-status.md)。

### 工作台里的会话与未读位置

从列表进入小号的私聊或群聊时，消息页先取最近 30 条并停在底部。进入前的第一条未读在上方时，点聊天区右侧的「回到未读」即可从那里向下读；从搜索进入，会定位到选中的原消息。向上翻阅、补读未读时，新消息和图片加载会保留正在阅读的位置。标签页在后台时保留未读。旧版已经累计、只有总数的未读仍显示计数，精确定位从有逐条记录的未读开始。

新图片和当前屏幕内的待加载图片优先处理，历史补图也保留处理机会。纯图片直接贴合内容，小图保持自然尺寸，点缩略图可看大图。聊天消息的已读位置和图片尺寸跟随独立加密聊天盘存放。[桌面、手机尺寸与队列实测](../../archive/plans/2026-11-24-qq-chat-opening-and-image-speed.md)

## 历史隔离实现与生产核查记录

**11 月 24 日约 14:09 生产核对。** 小号已有真实收信，本轮搁置；巡检时连接报 `EDGE_OFFLINE`，广州接收器已退出。所有者提出大号只读需求，广州已存在停止的大号容器，尚缺大号身份与收信回执。[服务器盘点](../../ops/production-status.md)

## 大号只读接收器（本机隔离验证）

大号方案 B 在广州内存中按原始 OneBot 消息筛选。私聊（含手机本人回复）和指定群全部进入工作台；其他群只接收顶层 `at` 消息段中 `data.qq` 精确匹配已绑定大号的消息。仅 `@全体成员`、提及他人、转发记录中的提及以及正文里的“@我”均不触发收录。筛选发生在实时入队、查询群名及历史补读上报之前。指定群中直接 @ 大号的消息只进入一次。补读与实时重叠的消息按会话类型、会话和消息标识合并。

**本机证据（2026-11-24）**　`npm --prefix backend test -- test/edge-agent.test.ts` 通过 17 项，包括实时队列、补读与重叠去重、错误身份、角色回执、空名单及只读保护。用合成回环 WebSocket 和 HTTP 接口分别运行 CLI 与 Compose 定义中的 Node 启动命令，两次均接收 3 条、过滤 2 条。另用 CLI 对接本机工作台 Fastify 与临时双 SQLite 库，合成消息实时入库 3 条。断开并重连 OneBot 后，按 3 个会话游标补入直接 @ 的 1 条，库内范围外消息为 0 条。同一回环同时保留已绑定小号；交叉使用令牌或绑定身份均返回 409，小号游标和新增消息均为 0。Docker 容器启动和真实大号收信留到统一发布验收。

### 大号历史私有配置

大号在新加坡单独建立 `qqAccountRole=main_read_only` 的 QQ 节点、连接与凭据，默认观察 7 天。广州使用独立 Compose 项目 `stonehouse-qq-main`。在该项目目录放置 [compose.qq-main.yaml](../../../deploy/edge/compose.qq-main.yaml) 和本次经 `SHA256SUMS` 核验的发布包 `agent.mjs`。任一缺失大号入口的旧接收器或缺失角色回执的旧工作台都会阻止上报。

该项目的 `.env.qq-main` 仅限部署账户读取（`0600`）。生产具体值由所有者私下填写。

| 配置 | 大号专用值 |
| --- | --- |
| `STONEHOUSE_URL` | 广州到新加坡的既有 SSH 隧道回环入口 |
| `STONEHOUSE_EDGE_TOKEN` | 大号独立只读节点凭据 |
| `NAPCAT_WS_URL`、`NAPCAT_WS_TOKEN` | 已核验的大号实例专属回环 OneBot 端点及凭据。消息格式设为 `array`，启用上报自身消息 |
| `STONEHOUSE_QQ_MAIN_ACCOUNT_ID` | 所有者授权的大号 QQ 号，必须与运行中登录身份一致 |
| `STONEHOUSE_QQ_MAIN_FULL_GROUP_IDS` | 逗号分隔的指定群号。留空时仅收全部私聊及各群直接 @ 大号；名单调整后需重建该接收器 |

统一发布时仅启动该项目的 `qq-main-receiver` 服务。单进程入口为 `node agent.mjs --qq-main-read-only`；Compose 使用同一实现，且显式导入大号入口。大号角色忽略发送范围配置，拒绝发送及发送回执查找。生产接入前核对停止的大号实例、登录身份、已有授权、NapCat 平台风控风险及上报端点；收录正文落新加坡独立加密聊天卷。大号资料、会话、恢复游标和凭据须独立于小号。

### 发布后验收

由本人在大号原 QQ 和工作台消息页核对一条指定消息的账号、会话与时间。同批确认私聊、指定群普通消息、未指定群直接 @、未指定群普通消息及 @全体成员的收录范围。用合成回归复验断线过滤；生产补读沿用已有会话游标，最多 32 个会话、各最近 50 条。首次登记前的历史和超出窗口的消息可能缺失。生产真实收信、两端显示及大号观察期均待回执。

---

## 小号 iPhone 真机与观察期记录

**适用范围。** 对应 `Stone House｜QQ聊天｜iPhone收信与观察期验收`（[任务提示词](../../archive/prompts/qq-chat-read.md)），承接 [广州小号部署与五项实测记录](../../archive/plans/2026-11-20-qq-secondary-receive-only.md) 与 [边缘节点手册](../../ops/edge-bridge.md)。当前所有操作严格保持只读（`canRead=true`、`canSendAsSelf=false`），沿用已有小号与既有生产重启演练记录，不中断广州或新加坡生产容器。

---

## 1. 历史线上基线（截至 2026-11-21 22:15 北京时间）

| 项目 | 线上状态 |
| --- | --- |
| 新加坡工作台 | 镜像 `adf108aef391`，独立聊天卷 `/srv/stone-house-chat` 已挂载，`/v1/ops/ready/chat` 返回 `200` |
| 广州接收器 | `edge-0.2.0`（2026-11-21 18:28 切换，账号绑定、恢复握手与 `online` 回执通过），NapCat 与 `stonehouse-tunnel` 均在线 |
| QQ 小号权限 | 生产 1 个只读小号：`status=ok`、`channelState=online`、`can_read=1`、`can_send_as_self=0` |
| 7 天观察期 | 始于 `2026-11-20 18:27`（北京时间），截止 `2026-11-27 18:27`（北京时间），总计 `168` 小时；截至 `2026-11-21 22:15` 已过 **27 小时 48 分钟**（已过首 24 小时），剩余 **140 小时 12 分钟** |
| 既有真实验收 | Mac 桌面 + 手机 QQ 已完成五项真实收信（私聊、群 `@`、手机 QQ 本人回复回流、edge 重启去重、隧道恢复，入库耗时 `0.230–1.532 秒`）与 Mac 关机期间收信（入库早于 Mac 开机 `8 分 40.446 秒`） |
| 剩余缺口 | **本人 iPhone 真机**打开 Stone House 核对私聊、群 `@`、手机回复回流四段时间戳与差值；`/messages` 与 `/inbox` 双入口转待办回源；观察期只读状态/日志汇总 |

---

## 2. 本轮代码核查与隔离回归补强

对 `deploy/edge/agent.mjs`、`backend/src/modules/bridge/service.ts`、`backend/src/modules/bridge/routes.ts` 及前端 `/messages`（`Messaging.tsx`）、`/inbox`（`WorkbenchInbox.tsx`）核查结果如下：

1. **广州接收器（`deploy/edge/agent.mjs`，基线未改动）**
   - 私聊与群聊（含 `@我` / `@全体成员` 识别及媒体占位 `[图片]`/`[语音]` 等）转换完整；`message_sent` / `user_id === self_id` 统一映射为 `direction: 'out'`、`authorName: '我'` 并忽略自聊；`edge-0.2.0` 断线重连后按新加坡游标补读最多 32 个会话、各最近 50 条。
2. **修复双入口转待办缺口（`backend/src/modules/bridge/service.ts`）**
   - 此前 `ingestEdgeBatch` 仅调用 `ingestInbound` 写入 `chat_data.messages`，未写入 `inbox_items`，导致真实 QQ 入站消息不会出现在 `/inbox` 待分拣列表中。
   - 现已在 `ingestEdgeBatch` 中对新入站消息（`direction === 'in'` 且 `created === true`，并尊重晚到历史补读规则）调用 `upsertInboxItem`，写入**脱敏中性占位文案**（如 `QQ私聊新消息` / `QQ群聊 · @我 新消息`，正文提示打开原会话查看），确保 `system.db`（`main.inbox_items`）**零字节落盘聊天正文、联系人昵称或群名**。
   - 手机 QQ 本人手动回复（`direction === 'out'`）经 `ingestOwnMessage` 写入 `direction: 'out'`、`author_name: '我'`（接口返回 `mine: true`），清除会话 `unread_count`、`mentions_me` 与 `needs_attention`，且**不创建** `inbox_items` 待处理条目。
   - `/messages`（`{ type: 'message', id }`）与 `/inbox`（`{ type: 'inbox', id }`）通过同一 `source_key`（`msg:qq:<connId>:<convExtId>:<msgExtId>`）汇合到同一条待办；同会话两条不同 QQ 消息生成两条独立待办，各自 `source.href` 精确指向 `/messages/<convId>?highlightMessage=<msgId>`。
3. **新增只读观察期汇总函数（`summarizeQqObservation`）**
   - 在 `backend/src/modules/bridge/service.ts` 导出只读汇总函数 `summarizeQqObservation(ctx, ownerId, now)`，基于 `connections`、`chat_edges` 与 `chat_data.qq_recovery_*` 计算已过时长、是否已过首 24 小时、剩余观察时长、可见在线时间、已知中断时间与历史缺口，供隔离回归与本地核对复用（未修改任何 OpenAPI 路由契约）。
4. **前端只读与返回恢复核对（只读检查，未修改前端）**
   - `Messaging.tsx` 在 `canSendAsSelf=false` 时展示「QQ当前为只读，不能以本人身份回复」，禁用发送按钮并保留草稿；通过 `sessionStorage` 持久保存来源筛选、选中会话、列表与消息流滚动位置，支持 `?highlightMessage=<id>` 自动滚动并高亮「已定位来源消息」。
   - `WorkbenchInbox.tsx` + `WorkbenchShared.tsx` 通过 URL 参数与 `returnTo` 状态保留收件箱分组、选中项及返回路径。

---

## 3. 本人 iPhone 真机 + 桌面同账号 QQ 收信实测清单

> **跨端标注要求**：填写验收结果时，分别写明 **Mac 桌面浏览器**、**400×844 浏览器模拟**（如有）与 **本人 iPhone 真机**，不混写。

### 3.1 测试设备与网络环境

| 项目 | 记录值（由本人填写） |
| --- | --- |
| iPhone 机型与 iOS 版本 | 如 `iPhone 15 Pro / iOS 18.x` |
| iPhone 访问方式与网络 | `Safari` / `主屏幕 Web App`；`Wi-Fi` / `5G`（访问 `https://stonehousedesk.cn/`） |
| Mac 桌面环境与网络 | 浏览器版本；`Wi-Fi`（同账号登录 `https://stonehousedesk.cn/`） |
| 触发 QQ 端 | 主号手机 QQ / 小号手机 QQ（沿用原授权测试私聊与测试群） |
| 权限核对 | 实测前后均确认连接页与消息页显示 `canRead=true`、`canSendAsSelf=false`（仅读） |

### 3.2 四段时间戳与端到端延迟记录表（北京时间）

在 iPhone 真机与 Mac 桌面同时打开同账号 Stone House「消息 → QQ」，按以下顺序由本人在原 QQ 触发并记录四段时间戳（精确到秒）：

| 场景 | 触发动作（原 QQ） | 条数核对（原 QQ / 桌面 / iPhone） | `T0` QQ 平台时间 | `T1` 新加坡入库时间（`T1-T0`） | `T2` Mac 桌面首次显示（`T2-T0` / `T2-T1`） | `T3` iPhone 真机首次显示（`T3-T0` / `T3-T1`） | 发送人 / 会话归属 / 标记核对 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 私聊 1 | 主号向小号发测试私聊 1 | `1 / 1 / 1` | | | | | 归入原私聊、发送人匹配、出现未读与待回复 |
| 私聊 2 | 主号在**同一私聊**再发测试私聊 2 | `1 / 1 / 1` | | | | | 与私聊 1 同会话、无重复，用于双消息转两条待办 |
| 群聊 `@我` | 主号在已授权测试群实际 `@` 小号 | `1 / 1 / 1` | | | | | 归入原群聊、正文保留 `@我`、列表与筛选「@我」命中 |
| 手机本人回复 | 小号在手机 QQ 手动回复原私聊 | `1 / 1 / 1` | | | | | 气泡在右侧显示「我」、摘要为 `我：…`、清除未读与待回复、**不新增**收件箱待分拣 |

### 3.3 双入口转待办、定位原文与返回恢复核对表

| 核对项 | 操作步骤（在 iPhone 真机与 Mac 桌面分别确认） | 通过标准 | 结果 |
| --- | --- | --- | --- |
| 重复入站去重 | 核对上述 4 条消息在工作台与新加坡库中的条数 | 每条精确 1 份，无重复气泡、无重复收件箱条目 | [ ] |
| 双入口转同一待办 | 对「私聊 1」先在 `/messages` 点「转待办」，再去 `/inbox` 找到同条点「转待办」（或反向） | 得到**同一条待办 ID**，收件箱条目自动转为已处理并关联该待办 | [ ] |
| 同会话两条独立待办 | 对同私聊的「私聊 2」在 `/messages` 或 `/inbox` 点「转待办」 | 生成**第二条独立待办**，两条待办各自「QQ原消息」链接定位到不同高亮气泡 | [ ] |
| 定位原文与返回恢复 | 从 `/inbox` 与 `/tasks` 点击「查看原文 / QQ原消息」跳入 `/messages/<id>?highlightMessage=<msgId>`，再点返回 | 目标气泡滚动居中并显示「已定位来源消息」；返回后恢复原 Tab/筛选、选中项与阅读位置 | [ ] |
| 只读与草稿保护 | 在 QQ 会话输入框输入草稿文字，检查「发送」按钮状态 | 「发送」按钮禁用，顶部提示「QQ当前为只读，不能以本人身份回复」，草稿保留，不产生任何 QQ 发出消息 | [ ] |

---

## 4. 观察期只读状态与日志汇总命令（不中断生产）

以下两条命令均为**严格只读**，不会重启任何容器、不修改配置、不输出聊天正文或 QQ 号。生产重启演练沿用 [2026-11-21 既有记录](../../archive/plans/2026-11-20-qq-secondary-receive-only.md#4-五项真实收信验收)，观察期内不额外触发计划外中断。

### 4.1 新加坡工作台：只读 SQLite 观察期进度与入库时间戳核对

在 Mac 终端通过 SSH 对新加坡工作台只读查询（自动计算已过小时、是否已过首 24 小时、剩余小时至 `2026-11-27 18:27` 北京时间，并列出最近 10 条 QQ 消息的平台时间 `sent_at` 与新加坡入库时间 `created_at` 毫秒差值，**不读正文**）：

```sh
ssh -i ~/.ssh/stone-house-sg -o BatchMode=yes ubuntu@43.156.91.27 \
  'sudo docker compose -f /opt/stone-house/compose.yaml -f /opt/stone-house/compose.chat.yaml exec -T workbench node --input-type=module -e "
import { DatabaseSync } from '\''node:sqlite'\'';
const db = new DatabaseSync('\''file:/data/mail.db?mode=ro'\'', { open: true });
db.exec(\"ATTACH DATABASE '\''file:/chat/chat.db?mode=ro'\'' AS chat_data\");
const now = Date.now();
const bj = (ms) => ms == null ? null : new Date(ms + 8 * 3600_000).toISOString().replace('\''Z'\'', '\''+08:00'\'');
const row = db.prepare(\`
  SELECT c.id, c.status, c.can_read, c.can_send_as_self, c.created_at, c.last_verified_at, c.last_success_at, c.config,
         e.id AS edge_id, e.agent_version, e.last_poll_at, e.last_inbound_at, e.revoked_at
  FROM connections c
  JOIN chat_edges e ON e.id = json_extract(c.config, '\''$.edgeId'\'')
  WHERE c.is_demo = 0 AND c.adapter = '\''edge'\'' AND c.provider = '\''qq'\'' AND c.status <> '\''disconnected'\''
  ORDER BY c.created_at DESC LIMIT 1
\`).get();
const cfg = row ? JSON.parse(row.config) : {};
const bound = row ? db.prepare('\''SELECT bound_at FROM chat_data.qq_recovery_accounts WHERE connection_id = ?'\'').get(row.id) : null;
const cursors = row ? db.prepare('\''SELECT COUNT(*) AS n FROM chat_data.qq_recovery_cursors WHERE connection_id = ?'\'').get(row.id)?.n ?? 0 : 0;
const startMs = row?.created_at ?? 0;
const endMs = cfg.observationEndsAt ?? 0;
const elapsedMs = Math.max(0, Math.min(now - startMs, Math.max(0, endMs - startMs)));
const remainingMs = Math.max(0, endMs - now);
const recent = row ? db.prepare(\`
  SELECT direction, sent_at, created_at, (created_at - sent_at) AS ingest_lag_ms
  FROM chat_data.messages WHERE connection_id = ? ORDER BY created_at DESC LIMIT 10
\`).all(row.id).map((m) => ({
  direction: m.direction,
  qqPlatformAtBj: bj(m.sent_at),
  sgIngestedAtBj: bj(m.created_at),
  ingestLagSec: Number((m.ingest_lag_ms / 1000).toFixed(3)),
})) : [];
console.log(JSON.stringify({
  asOfBj: bj(now),
  status: row?.status,
  channelState: cfg.channelState ?? null,
  canRead: row?.can_read === 1,
  canSendAsSelf: row?.can_send_as_self === 1,
  edgeOnline: !!row && !row.revoked_at && row.last_poll_at != null && now - row.last_poll_at < 90_000,
  agentVersion: row?.agent_version ?? null,
  observationStartsAtBj: bj(startMs),
  observationEndsAtBj: bj(endMs),
  boundAtBj: bj(bound?.bound_at ?? null),
  elapsedHours: Number((elapsedMs / 3_600_000).toFixed(2)),
  passedInitial24h: now - startMs >= 24 * 3_600_000,
  remainingHours: Number((remainingMs / 3_600_000).toFixed(2)),
  lastPollAtBj: bj(row?.last_poll_at ?? null),
  lastInboundAtBj: bj(row?.last_inbound_at ?? null),
  lastSuccessAtBj: bj(row?.last_success_at ?? null),
  lastInterruptionAtBj: bj(cfg.qqLastInterruptionAt ?? null),
  historyGaps: Object.fromEntries(Object.entries(cfg.qqHistoryGaps ?? {}).map(([k, v]) => [k, bj(v)])),
  cursorCount: cursors,
  recentLatencySamples: recent,
}, null, 2));
"'
```

### 4.2 广州边缘节点：只读日志与运行连续性汇总

汇总广州 `edge`、`napcat` 容器启动时间/重启次数、`stonehouse-tunnel` 状态以及 `edge` 结构化日志中的在线/断线/401/风控计数（只统计事件类型，不打印正文、QQ 号或令牌）：

```sh
ssh -o BatchMode=yes stone-house-gz 'set -eu
echo "=== systemd stonehouse-tunnel ==="
systemctl show stonehouse-tunnel -p ActiveState -p SubState -p ActiveEnterTimestamp -p NRestarts --no-pager
echo "=== docker containers ==="
sudo docker inspect --format "{{.Name}} status={{.State.Status}} started={{.State.StartedAt}} restarts={{.RestartCount}}" \
  $(sudo docker compose -f /opt/stonehouse-edge/compose.yaml ps -q edge napcat)
echo "=== edge structured event counts ==="
sudo docker compose -f /opt/stonehouse-edge/compose.yaml logs --no-color edge | python3 -c "
import json, sys
from collections import Counter
counts = Counter()
first_t = last_t = None
interrupts = []
for line in sys.stdin:
    i = line.find(\"{\")
    if i < 0: continue
    try: row = json.loads(line[i:])
    except ValueError: continue
    t = row.get(\"t\")
    if t:
        first_t = first_t or t
        last_t = t
    msg = row.get(\"msg\", \"unknown\")
    key = f\"{msg}:{row.get('\''state'\'')}\" if msg == \"state reported\" else msg
    counts[key] += 1
    if row.get(\"level\") in (\"warn\", \"error\") or msg in (\"napcat disconnected, retrying\", \"qq offline notice\"):
        interrupts.append({\"t\": t, \"level\": row.get(\"level\"), \"msg\": msg, \"error\": row.get(\"error\")})
print(json.dumps({
    \"logWindowUtc\": [first_t, last_t],
    \"eventCounts\": dict(counts),
    \"interruptionCount\": len(interrupts),
    \"recentInterruptions\": interrupts[-10:],
}, ensure_ascii=False, indent=2))
"
'
```

---

## 5. 合规与权限边界

- 本任务沿用已授权只读小号与既有广州接收器，不登录主号，不开启 `canSendAsSelf`（观察期至 `2026-11-27 18:27` 北京时间）。
- 依据 [QQ 软件许可及服务协议第 8.2.2 条](https://ti.qq.com/agreement/index.html)，NapCat 属非官方接口，存在验证、限流或账号限制风险；任何观察期结束后的本人发送开启或权限扩展均须由项目所有者另行确认。
