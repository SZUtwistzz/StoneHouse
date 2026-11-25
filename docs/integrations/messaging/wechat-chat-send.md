# 个人微信 · 本人回复原会话的许可边界、隔离状态机回归与恢复手册

**适用范围。** 对应 `Stone House｜微信聊天｜本人发送隔离状态机`（[任务提示词](../../archive/prompts/wechat-chat-send.md)），承接 [边缘节点手册](../../ops/edge-bridge.md) 与 [个人微信只读核对与服务商评估](wechat-chat-read.md)。

> **当前线上状态（未接入，未触碰生产容器）**：个人工作台「消息」来源栏与「连接管理」维持 **`微信 · 个人会话未接入`**。新加坡与广州生产容器均无微信服务商接入、无真实个人微信号登录态、无真实微信原文或发信回执。

---

## 1. 平台条款、身份边界与未满足前提（核对至 2026-11-22 北京时间）

### 1.1 微信生态各类身份与许可边界单列对照

| 身份类别 | 接入方式 / 官方文档口径 | 能否代表「个人微信本人回复原私聊/群聊」 | 平台条款与合规边界 | 当前状态 |
| --- | --- | --- | --- | --- |
| **个人微信号（测试号 / 主号 · 本人回复）** | 经广州边缘节点 + 第三方 iPad 协议适配器 → 新加坡工作台 | 目标能力，但**无腾讯官方授权** | 《腾讯微信软件许可及服务协议》第 2.3.1、2.3.3、8.2.1.4、8.2.1.6、8.5.1 条明确禁止通过非腾讯开发/授权的第三方软件、插件、外挂或系统登录、读取或自动化操作；违规可能触发强制下线、功能限制、微信支付风控乃至临时/永久封号。**本人发送比只读更容易触发主动风控。** | **未接入**（前置条件全部未满足） |
| **微信公众号 / 服务号（组织或个人主体）** | 微信公众平台官方接口（客服消息 / 模板消息） | **否**（以公众号身份向已关注并触发 48 小时互动窗口的粉丝发消息，不能以个人微信身份回复原有好友私聊或微信群） | 属微信官方开放接口，受主体资质、接口配额与 48 小时客服窗口约束；**与个人微信原生会话完全隔离**。 | **单列，未接入**（不替代个人微信回复） |
| **企业微信（组织主体员工身份）** | 企业微信官方自建应用 / 外部联系人消息接口 / 会话内容存档 | **否**（以企业微信组织员工身份或应用身份通信，不能接管个人微信原生私聊或普通个人微信群） | 需认证企业主体资质及管理员授权，外部客户会话存档须对方明示同意。 | **单列，未接入**（不替代个人微信回复） |
| **微信 iLink Bot（个人号官方 1v1 机器人）** | 腾讯官方个人号 Bot 通道 | **否**（仅限本人与该 Bot 之间的 1v1 对话，无法加入微信群、无法读取或回复你与他人的原生私聊/群聊） | 腾讯官方合规通道，仅适合作为 Stone House 向本人单向推送提醒。 | **单列，未接入**（不替代原会话回复） |

### 1.2 开启任何真实个人微信本人回复前尚未满足的 5 项硬前提

依据任务要求，必须同时满足以下全部前提，缺一不可；当前**全部未满足**，故线上保持「未接入」：

1. **本人账号已能稳定只读（未满足）**：个人微信尚未接入只读通道，新加坡生产库中真实微信连接数为 `0`。
2. **7 天只读观察期完成（未满足）**：必须先使用不含主力资金的独立微信测试号完成至少 7 天只读观察期（服务端门禁 `observationDays = 7`，到期前强制返回 `409 EDGE_OBSERVATION_PERIOD`），且期间无异地风控/掉线异常。
3. **项目所有者书面决定（未满足）**：所有者尚未就「保持未接入 vs. 自行承担非官方 iPad 协议违约与封号风险、选定广州本地私有化服务商」作出书面确认，亦未分别批准单聊（`['direct']`）或群聊（`['direct', 'group']`）测试范围。
4. **服务商对本人文本发送与目标会话范围的书面/实测材料（未满足）**：尚未选定获准服务商，亦未核验其是否支持单聊/群聊纯文本发送、是否返回平台可核对消息标识（如 `NewMsgId` / `svrMsgId`）、是否支持按会话拉取最近历史供 `lookup` 对账、以及是否经第三方 SaaS 云端留存明文。
5. **存储地区与 30 天清理边界（未满足）**：新加坡独立聊天加密卷 `/chat/chat.db` 已就绪，但当前代码中 30 天 TTL 仅覆盖 `feishu_chat_meta`，尚未对 `edge` 渠道（微信/QQ）补齐自动过期清理，且广州侧协议登录态目录尚需独立加密卷方案确认。

---

## 2. 服务端发送状态机核查与修复

本轮核查了 `backend/src/connectors/edge/adapter.ts`、`backend/src/modules/bridge/service.ts`、`backend/src/modules/messaging/service.ts` 对 `provider: 'wechat'` 的全链路实现，并对照 `contracts/openapi.json` 核对涉及路由（`/v1/bridge/edges`、`/v1/bridge/commands`、`/v1/bridge/commands/{id}/result`、`/v1/bridge/inbound`、`/v1/bridge/status`、`/v1/connections/{id}/permissions`、`/v1/conversations/{id}/draft`、`/v1/conversations/{id}/messages`、`/v1/conversations/{id}/messages/{clientMessageId}`、`/v1/messages/{id}/reconcile`、`/v1/messages/{id}/retry`）：

1. **修复 `EdgeChatAdapter` 范围拒绝错误码透传（`backend/src/connectors/edge/adapter.ts`）**：
   - 原 `toSendResult()` 将非 `riskSignal` 的拒绝结果统一映射为 `PLATFORM_REJECTED`（`retryable: true`），导致 `pickCommands` 或边缘节点返回 `SEND_SCOPE_NOT_ALLOWED` 时，消息错误码丢失且被误标为可重试。
   - 修复后显式保留 `SEND_SCOPE_NOT_ALLOWED`，经 `messaging/service.ts` 落库为 `failure_code = 'SEND_SCOPE_NOT_ALLOWED'`、`canRetry = false`，与入口 `assertCanSend` 及 `dispatchMessage` 语义完全一致。
2. **既有状态机核查通过项**：
   - `bridge/service.ts`：`createEdge` 强制检查 `chatStorageReady`（未挂载返回 `503 CHAT_STORAGE_UNAVAILABLE`），默认只读（`can_send_as_self = 0`）+ 7 天观察期；`pickCommands` 在指令离开服务端前二次校验连接状态与 `allowedSendKinds`；`applyChannelState('risk')` 与 `revokeEdge` 立即清空 `allowedSendKinds` 并关闭本人发送。
   - `messaging/service.ts`：`clientMessageId` 幂等去重；`sendPermission` 按 `conv.chat_type` 分别校验 `direct`/`group`；超时/失去回执转 `pending_confirmation`（`canRetry = false`、`canReconcile = true`，调 `/retry` 返 `409`）；`clearDraftIfVersion` 仅清理对应草稿版本，迟到回执保留新草稿 B；明确失败后 `/retry` 沿用同一 `clientMessageId`。
   - 当前广州生产节点程序 `deploy/edge/agent.mjs`（`edge-0.2.0`）对 `channel !== 'qq'`（含 `wechat`）直接返回 `CHANNEL_NOT_ON_EDGE`，不会误发。

---

## 3. 隔离节点合成回归结果（按单聊与群聊分别列示，2026-11-22）

执行命令与回执：

- `npm --prefix backend test -- test/bridge.test.ts test/messaging.test.ts test/chat-privacy.test.ts`：**3 个测试文件、61/61 全部通过**（`bridge.test.ts` 34/34、`messaging.test.ts` 24/24、`chat-privacy.test.ts` 3/3）。
- `npm --prefix backend run typecheck`：**通过（0 错误）**。

### 3.1 单聊（`chatType: 'direct'`，`wxid_*`）合成回归结果

| 场景 | 验证要点与断言结果 | 覆盖用例 |
| --- | --- | --- |
| 仅单聊获准发送 + 接受（`sent`） | `allowedSendKinds: ['direct']` 生效；连续两次提交同一 `clientMessageId` 返回 201 / 200 且仅创建 1 条消息；节点取走 `channel: 'wechat', chatType: 'direct'` 指令并回报平台标识 `wx_srv_dm_1001`；消息转为 `sent`，`GET /v1/conversations/:id/messages/:clientMessageId` 对账一致，`sourceKey` 含 `wx_srv_dm_1001`，草稿清空；同 ID 平台回声去重（`duplicates: 1`） | `bridge.test.ts` |
| 超时 / 失去回执（`pending_confirmation`）+ 迟到回执保新草稿 B | 草稿 v1 发出消息 A 后节点取走并投递但未回报回执 → A 进入 `pending_confirmation`（`canRetry: false`、`canReconcile: true`），调用 `/retry` 返回 `409`；用户起草新草稿 B（v2）；A 的迟到 `accepted` 回执到达后 A 转 `sent`、草稿 B 完整保留、平台仅投递 1 次 | `bridge.test.ts` |
| 失去回执后核对原会话（`lookup`）确认未送达 | 节点取走指令未投递也未回报 → `pending_confirmation` → 触发 `POST /v1/messages/:id/reconcile` 下发 `channel: 'wechat'` 的 `lookup` 指令携带原 `clientMessageId` → 回报 `not_delivered` 后转 `failed`（`NOT_DELIVERED`，`canRetry: true`），平台投递 0 次 | `bridge.test.ts` |
| 明确失败后沿用原 `clientMessageId` 重试 | 节点离线时发送失败（`BRIDGE_OFFLINE`，`canRetry: true`，原草稿保留）→ 节点恢复轮询 → `POST /v1/messages/:id/retry` 复用同一 `clientMessageId` 成功送达（`sent`），数据库与模拟平台均精确 1 条 | `bridge.test.ts` |
| 平台风控拒绝（`riskSignal: true`） | 回报 `WECHAT_RISK` 且 `riskSignal: true` → 消息失败（`RISK_SIGNAL`，`canRetry: false`），微信连接立即转 `error`、`canSendAsSelf: false`、`allowedSendKinds: []`，重试被拒（`403`） | `bridge.test.ts` |
| 一键停用与整节点 `revoke` | `PUT /v1/connections/:id/permissions { canSendAsSelf: false }` 后发信被拒（`403 CHANNEL_READ_ONLY`）、原草稿保留、新入站单聊消息继续正常收信；`POST /v1/bridge/edges/:id/revoke` 后令牌失效（`401`），已缓存消息与原草稿仍可读 | `bridge.test.ts` |
| 独立聊天卷隐私隔离（`chat.db` vs `system.db`） | 入站正文、本人已发正文、发送指令（`edge_commands`）与草稿全落 `chat.db`；WAL checkpoint 后字节扫描 `system.db` 与 `system.db-wal` 为 **0 残留** | `bridge.test.ts` · `chat-privacy.test.ts` |

### 3.2 群聊（`chatType: 'group'`，`*@chatroom`）合成回归结果

| 场景 | 验证要点与断言结果 | 覆盖用例 |
| --- | --- | --- |
| 仅单聊授权时群聊拒绝（`SEND_SCOPE_NOT_ALLOWED`） | `allowedSendKinds: ['direct']` 时，群聊权限返回 `canSendAsSelf: false`（`微信当前未获准在群聊以本人身份回复`）；尝试发送返回 `403 SEND_SCOPE_NOT_ALLOWED`，原群聊草稿完整保留，`edge_commands` 为 0 条 | `bridge.test.ts` |
| 群聊获准后发送接受（`sent`） | 显式放开 `allowedSendKinds: ['direct', 'group']` 后，群聊回复下发 `channel: 'wechat', chatType: 'group'` 指令并携带稳定 `clientMessageId`；回报 `wx_srv_grp_2001` 后转为 `sent` 并记录平台可核对 `sourceKey` | `bridge.test.ts` |
| 指令待取走期间缩窄群聊权限 | 群聊指令入队 `pending` 后在节点取走前将范围缩窄回 `['direct']` → `pickCommands` 本地截断且不向节点吐出指令 → 经修复后的 `EdgeChatAdapter` 返回 `failed`（`SEND_SCOPE_NOT_ALLOWED`，`canRetry: false`），平台 0 投递 | `bridge.test.ts` |

---

## 4. 恢复与一键停用步骤

### 4.1 一键关闭微信本人发送（保留只读缓存、只读收信与原草稿）

1. 调用 `PUT /v1/connections/<wechatConnId>/permissions`，提交 `{"canSendAsSelf": false}`。
2. 服务端立即清空 `allowedSendKinds: []`，后续发信返回 `403 CHANNEL_READ_ONLY`，已编辑草稿与已缓存会话原文均保留，只读入站收信不受影响。
3. 若广州节点部署了独立微信适配器，同步清空其发信范围环境变量并重启适配器容器。

### 4.2 遇风控 / 异常时的紧急整节点停用与平台侧退出

1. **工作台撤权**：调用 `POST /v1/bridge/edges/<edgeId>/revoke`，立即吊销 `she_*` 令牌、作废未取走的 `pending` 指令、关闭本人发送并断开连接（已缓存消息与草稿仍可读）。
2. **手机微信端踢出设备**：在手机原微信「我 → 设置 → 账号与安全 → 登录设备管理」中强制退出对应 iPad 登录设备。
3. **广州节点清理**：停止并移除微信协议容器，清理登录态持久化目录；确认同节点或独立运行的广州 QQ 只读接收器不受影响。

### 4.3 发送结果未知（`pending_confirmation`）的恢复步骤

1. **严禁直接重发**：处于 `pending_confirmation` 的消息禁止重试（接口强制返回 `409`）。
2. **核对原会话**：点击「核对原会话」（`POST /v1/messages/<id>/reconcile`）触发节点 `lookup`；若服务商不支持历史拉取或返回 `unknown`，请在手机原微信或第二台设备中人工核对目标会话是否已出现该条消息。
3. **确认未送达后再重试**：仅当 `lookup` 确认 `not_delivered`（消息转为 `failed`）后，方可点击重试；重试会沿用同一 `clientMessageId`，不会产生重复气泡。

---

## 5. 未来条件全部齐备后的真实验收清单（待前置条件满足后执行）

> **执行门禁**：仅在（1）微信测试号稳定只读满 7 天观察期、（2）所有者书面批准具体服务商与会话范围、（3）补齐 `edge` 渠道 30 天 TTL 与广州登录态加密方案后启用。**严禁首轮直接使用微信主号。**

1. **阶段一（仅合意测试单聊 `['direct']`）**：
   - 先打开合意测试群确认发信被拒（`SEND_SCOPE_NOT_ALLOWED`）且草稿保留、原群 0 发出。
   - 在合意测试单聊由本人在 `/messages` 原会话点击发送 1 条脱敏文本；接收方在原微信核对**发送者身份（本人测试号）、文本全文、目标会话、精确 1 条**；在**第二台登录同一测试号的设备**核对本人消息回流无重复。
2. **阶段二（仅在所有者另行批准后放开群聊 `['direct', 'group']`）**：
   - 在合意测试群点击发送 1 条脱敏文本，接收方原微信与第二台设备分别核对身份、文本、目标群与条数。
3. **限制与停用实测**：
   - 保留一条未发草稿 → 一键关闭本人发送 → 验证草稿保留、只读缓存与新入站正常、再次发送被拒；按 §4.2 验证停用与设备退出。
4. **跨端真实验收记录表（三端分别记录，不混写）**：

| 端别 | 视口 / 设备环境 | 单聊发送与回流核对 | 仅单聊时群聊拒绝与保草稿 | 群聊发送（如获批） | 一键停用保草稿与只读 |
| --- | --- | --- | --- | --- | --- |
| Mac 桌面浏览器 | `1440 × 900` | 未接入（待前置条件齐备） | 未接入（待前置条件齐备） | 未接入（待另行批准） | 未接入（待前置条件齐备） |
| 浏览器手机模拟 | `400 × 844` | 未接入（待前置条件齐备） | 未接入（待前置条件齐备） | 未接入（待另行批准） | 未接入（待前置条件齐备） |
| 本人 iPhone 真机 | Safari / Web App | 未接入（待前置条件齐备） | 未接入（待前置条件齐备） | 未接入（待另行批准） | 未接入（待前置条件齐备） |
