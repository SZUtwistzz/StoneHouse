# QQ 聊天 · 本人发送的条件、双侧会话范围隔离与验收手册

**适用范围。** 对应 `Stone House｜QQ聊天｜本人发送范围与门禁`（[任务提示词](../../archive/prompts/qq-chat-send.md)），承接 [边缘节点手册](../../ops/edge-bridge.md) 与 [QQ 小号只读收信手册](qq-chat-read.md)。

> **11 月 22 日历史盘点**：广州只读小号保持 `can_read=1`、`can_send_as_self=0`，7 天观察期截止 **`2026-11-27 18:27`（北京时间）**；主号保持未登录；本轮未触碰新加坡或广州线上容器。

## 11 月 24 日小号授权

所有者选择广州 NapCat 小号，并明确同意提前允许本人回复。普通权限接口保留既定观察期。私有工作台的管理员可通过容器 CLI 执行一次 `approve-qq-private-replies --confirm`，以标准输入提供已绑定的小号。操作要求独立聊天卷就绪、账号哈希与原绑定一致、节点在线且无风控记录，只授权已有私聊；配置记录批准时间，保留原观察截止时间，并写入连接更新事件。撤销或风控关闭后，重复命令无法恢复这次授权。广州接收器同时须配置 `STONEHOUSE_QQ_SEND_SCOPES=direct`。每 3 秒最多一条、每小时最多 60 条，超时待核对、服务端与节点的会话类型校验继续生效。真实投递需单独指定接收会话和发送内容。

**生产回执。** 11 月 24 日 18:12:47（北京时间），新加坡在原小号连接记录提前授权。读取、已有私聊回复均通过生产权限计算，群聊和机器人会话均被拒绝。广州实际运行的接收器发送范围为 `direct`，大号实例已退出且不会自动重启。本轮未发出真实测试消息。[正式发布回执](../../ops/production-status.md)

---

## 1. 平台许可、账号身份与未满足项（核对至 2026-11-22 北京时间）

### 1.1 身份与许可边界对照

| 身份类别 | 接入方式 | 现行平台条款与许可边界 | 11 月 22 日状态 |
| --- | --- | --- | --- |
| **QQ 个人小号（本人发送）** | 广州 NapCat / OneBot 11 → SSH 隧道 → 新加坡工作台 | 依据腾讯 [《QQ 软件许可及服务协议》第 8.2.2 条](https://ti.qq.com/agreement/index.html)，未经腾讯书面许可，不得通过非腾讯开发、授权的第三方软件、插件、外挂或系统登录/使用 QQ 服务或挂接获取交互数据；违规可能触发验证、限流、功能限制或封号。**腾讯未向个人号提供官方第三方本人发信授权。** | **未满足平台许可，且仍在观察期**（线上 `can_send_as_self=0`） |
| **QQ 主号** | 未接入 | 同上；风险波及核心个人账号。 | **严禁登录与发信**，保持未接入状态 |
| **QQ 官方机器人身份（独立标注）** | [QQ 开放平台 `bot.q.qq.com`](https://bot.q.qq.com/wiki/) 官方 Bot API（AppID / Secret / Webhook 或 WS） | 属于腾讯官方授权的**机器人身份**（以机器人账号在频道、获批群聊或机器人单聊中收发），**不代表个人 QQ 账号本人发信**，也不能直接替本人回复原有个人好友私聊或任意既有群聊。个人主体与企业主体在群聊/单聊高级权限上存在平台审核与白名单差异。 | **未接入（独立身份，与本人发送明确区分）** |

### 1.2 11 月 22 日的未决事项

观察期到期（`2026-11-27 18:27` 北京时间）**仅满足时间条件**，不构成平台授权。以下是 11 月 22 日的问题记录。本次所有者决定见上方「11 月 24 日小号授权」。

1. **时间条件（未满）**：广州小号 7 天只读观察期至 `2026-11-27 18:27`（北京时间），在此之前服务端强制返回 `409 EDGE_OBSERVATION_PERIOD`。
2. **平台许可条件（未满足）**：NapCat / OneBot 属非官方接口，无腾讯书面授权；开启本人发信会直接提高触发验证、风控或封号的概率。
3. **存储与合规边界（待复核）**：广州当前 `compose.yaml` 将 NapCat 登录态目录映射至节点本机磁盘（未独立加密卷）；若开放写入，须先复核节点存储与最小权限范围。
4. **所有者待裁定项（需本人明确书面确认）**：
   - 是否在观察期满后，**明确接受**在测试小号上通过非官方接口执行有限本人发信的风控/封号风险？
   - 若接受，获准的测试会话范围是：**仅合意测试私聊（`['direct']`）**，还是先私聊通过后再扩展至 **合意测试群聊（`['direct', 'group']`）**？（严禁主号与非合意会话。）
   - 若不接受非官方个人号发信风险，是否保持小号永久只读，并将「可回复」需求拆分为独立标注的 **QQ 官方机器人（`bot.q.qq.com`）** 方案另行立项？

---

## 2. 双侧会话范围隔离实现（服务端 + 边缘节点）

此前 `can_send_as_self` 作用于整个渠道，无法把「仅私聊（`direct`）」与「群聊（`group`）」分开开放。本轮在不破坏既有 `contracts/openapi.json` 契约与默认只读行为的前提下，补齐了**服务端 + 边缘节点双侧防线**：

### 2.1 服务端防线（新加坡工作台）

- **权限接口（`backend/src/modules/connections/routes.ts`）**：
  - `PUT /v1/connections/:id/permissions` 新增向后兼容的可选字段 `allowedSendKinds?: ('direct' | 'group')[]`。
  - 开启 `canSendAsSelf: true` 时仍先校验 `assertEdgeSendAllowed`（观察期、节点在线、未停用）；若传空数组 `[]` 返回 `400 VALIDATION_ERROR`；若调用方未传 `allowedSendKinds`，按最小权限原则**默认仅开放 `['direct']`**（不隐式放开群聊），并同步更新 `replyScope` 文案（如「仅私聊（仅已有会话）」/「私聊与群聊（仅已有会话）」）。
  - 关闭 `canSendAsSelf: false` 时立即清空 `allowedSendKinds: []`，保持 `canRead=true` 与 `status='ok'`。
- **桥接与指令派发（`backend/src/modules/bridge/service.ts`）**：
  - 导出 `EDGE_SEND_SCOPES`、`normalizeEdgeSendKinds`、`edgeAllowedSendKinds`、`edgeReplyScopeLabel`，并在 `EdgeView` 连接项中返回 `allowedSendKinds`。
  - `revokeEdge` 与 `applyChannelState(..., 'risk')` 在关闭 `can_send_as_self` 时同步清空 `allowedSendKinds: []`。
  - `pickCommands` 在把待发 `send` 指令交出给边缘节点前做**二次校验**：若连接状态已非 `ok` 或目标 `chatType` 不在当前 `allowedSendKinds` 中，立即在服务端本地截断并回报 `SEND_SCOPE_NOT_ALLOWED`，**指令永不离开服务端**。
- **消息权限与状态机（`backend/src/modules/messaging/service.ts`）**：
  - `sendPermission` 对 `adapter === 'edge'` 按 `conv.chat_type` 校验 `allowedSendKinds`：仅获准私聊时，群聊会话返回 `canSendAsSelf: false` 及原因「QQ当前未获准在群聊以本人身份回复」。
  - `assertCanSend` 在入口拒绝越权会话类型，返回 `403 SEND_SCOPE_NOT_ALLOWED`，保留原草稿、不创建消息与指令。
  - `dispatchMessage` 在异步发送前复查范围，若期间被缩窄或撤权则转为 `failed`（`SEND_SCOPE_NOT_ALLOWED` / `SEND_NOT_PERMITTED`），零发出。

### 2.2 边缘节点防线（`deploy/edge/agent.mjs`）

- 导出 `parseAllowedSendKinds(raw)`，支持数组或逗号分隔字符串（`STONEHOUSE_QQ_SEND_SCOPES`）。
- **默认严格只读（Fail-Closed）**：`createAgent` 默认 `allowedSendKinds = []`，CLI 入口默认读取 `process.env.STONEHOUSE_QQ_SEND_SCOPES ?? ''`；未显式配置时，即使服务端误下发 `send` 指令，边缘节点也直接拒绝 `direct` 与 `group` 发送，返回 `{ outcome: 'rejected', code: 'SEND_SCOPE_NOT_ALLOWED', retryable: false }`，**零调用** `send_private_msg` / `send_group_msg`。
- 当边缘仅配置 `STONEHOUSE_QQ_SEND_SCOPES=direct` 时，允许 `direct` 发送，**明确拒绝 `group` 发送**；只读收信与 `lookup` 历史核对不受限制。
- 保留 `const VERSION = 'edge-0.2.0';` 及 `/v1/bridge/qq/recovery` 协议标记，与 `deploy/edge/receiver-release.py` 生产发布器完全兼容。

---

## 3. 合成节点本地回归回执（2026-11-22）

执行命令与结果：

- `npm --prefix backend test -- test/bridge.test.ts test/edge-agent.test.ts test/messaging.test.ts test/chat-privacy.test.ts`：**4 个测试文件、67/67 全部通过**（`bridge.test.ts` 29/29、`edge-agent.test.ts` 12/12、`messaging.test.ts` 24/24、`chat-privacy.test.ts` 2/2）。
- `npm --prefix backend run typecheck`：**通过（0 错误）**。
- `python3 -m unittest deploy/edge/test_receiver_release.py`：**10/10 通过**。

| 验证场景 | 覆盖位置 | 实测结论 |
| --- | --- | --- |
| 默认只读（边缘未配置范围） | `edge-agent.test.ts` | 私聊与群聊 `send` 均返回 `SEND_SCOPE_NOT_ALLOWED`（`retryable: false`），OneBot 零发信调用；`lookup` 核对正常 |
| 仅私聊允许、群聊拒绝（双侧） | `bridge.test.ts` · `edge-agent.test.ts` | 服务端 `direct` 通过、`group` 返回 `403 SEND_SCOPE_NOT_ALLOWED` 且保留草稿；即使服务端放开群聊，仅私聊配置的边缘节点仍拒绝群聊且零调用 `send_group_msg` |
| 边缘离线 | `bridge.test.ts` | 返回 `BRIDGE_OFFLINE`（可重试），零指令入库、零平台投递 |
| 权限撤回 / 范围缩窄（派发前与取走前） | `bridge.test.ts` | 入队后缩窄范围被 `dispatchMessage` 拦截为 `SEND_SCOPE_NOT_ALLOWED`；`pending` 指令在取走前关闭发送被 `pickCommands` 截断，零投递 |
| 结果未知（`pending_confirmation` 禁重试） | `bridge.test.ts` | 发送超回执窗口后转 `pending_confirmation`（`canRetry=false`、`canReconcile=true`），调用 `/retry` 返回 `409`；`lookup` 核对未送达后才转可重试失败 |
| 迟到回执（保新草稿） | `bridge.test.ts` | 草稿 v1 发出进入 `pending_confirmation` 后用户改写草稿 v2，迟到 `accepted` 确认原消息为 `sent` 且完整保留草稿 v2 |
| 重复点击（同 `clientMessageId` 幂等） | `bridge.test.ts` | 连续提交同 `clientMessageId` 返回同一条消息（201 / 200），平台仅投递 1 次 |
| 断线恢复后只投递一次 | `bridge.test.ts` | 离线失败（0 投递）→ 节点恢复轮询 → 显式重试 + 重复提交 → 平台精确投递 1 次 |
| 一键停用保留只读收信与原草稿 | `bridge.test.ts` | `PUT /v1/connections/:id/permissions { canSendAsSelf: false }` 后 `canSendAsSelf=false`、`allowedSendKinds=[]`，发信报 `403 CHANNEL_READ_ONLY`、原草稿保留、新入站 QQ 消息继续正常接收 |

---

## 4. 真实投递与一键停用验收

> 本次小号的私聊权限按上方专门授权办理。下方普通开关适用于默认观察期结束后的授权。真实投递由本人在已存在的会话里操作，回执须由原 QQ 会话核对。

### 4.1 阶段一：仅开放私聊（`direct`）

1. **边缘侧配置**：在广州 `/opt/stonehouse-edge/.env` 设置 `STONEHOUSE_QQ_SEND_SCOPES=direct` 并经 `deploy/edge/select-receiver.sh` 核对升级重启 `edge` 容器，确认启动日志打印 `"allowedSendKinds":["direct"]`。
2. **服务端放权**：登录工作台，经 `PUT /v1/connections/<qqConnId>/permissions` 提交 `{"canSendAsSelf": true, "allowedSendKinds": ["direct"]}`，确认连接详情显示 `仅私聊（仅已有会话）`。
3. **先验拒绝（群聊）**：打开合意测试群会话，确认发送入口禁用且提示未获准在群聊回复，输入草稿确认保留且原群零发出。
4. **再验私聊发送**：在合意测试私聊点发 1 条脱敏消息，在手机原 QQ 与工作台核对发送者（小号）、目标会话、条数（精确 1 条）、回声合并无重复与草稿清空。

### 4.2 阶段二：仅在所有者另行批准后扩展群聊（`direct,group`）

1. 将广州 `STONEHOUSE_QQ_SEND_SCOPES` 更新为 `direct,group` 并重启 `edge`；服务端更新 `allowedSendKinds: ["direct", "group"]`。
2. 在合意测试群点发 1 条脱敏消息，在原 QQ 群确认发送者、目标群、条数（精确 1 条）与回声合并。

### 4.3 一键停用与回退验收

- **一键关闭本人发送（保留只读收信与草稿）**：
  1. 在测试私聊输入框保留一段未发草稿。
  2. 提交 `PUT /v1/connections/<qqConnId>/permissions` 为 `{"canSendAsSelf": false}`，并将广州 `STONEHOUSE_QQ_SEND_SCOPES` 清空后重启 `edge`。
  3. 核对：工作台立即恢复只读，原草稿保留，尝试发送被拒；从原 QQ 向小号再发 1 条测试消息，确认只读收信继续正常入库，主号保持未登录。
- **紧急整节点停用**：调用 `POST /v1/bridge/edges/<edgeId>/revoke`，令牌立即失效、未取走指令作废、连接断开。

### 4.4 跨端真实验收记录表（待条件齐备后由本人填写，三端不混写）

| 端别 | 视口 / 设备环境 | 私聊发送与回声合并 | 仅私聊时群聊拒绝与保草稿 | 群聊发送（如获批） | 一键停用后保只读与草稿 |
| --- | --- | --- | --- | --- | --- |
| Mac 桌面浏览器 | `1440 × 900` | 待观察期满及批准 | 待观察期满及批准 | 待另行批准 | 待观察期满及批准 |
| 浏览器手机模拟 | `400 × 844` | 待观察期满及批准 | 待观察期满及批准 | 待另行批准 | 待观察期满及批准 |
| 本人 iPhone 真机 | Safari / Web App | 待观察期满及批准 | 待观察期满及批准 | 待另行批准 | 待观察期满及批准 |
