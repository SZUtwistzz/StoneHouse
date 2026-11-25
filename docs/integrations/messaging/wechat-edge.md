# 广州微信节点程序（wechat-agent）

**2026-11-23 · W1 代码完成，未部署、未登录任何微信账号。** 对应方案：Project 文档 `plans/2026-11-23-wechat-realtime-native-chat.md`。本人决定：微信**小号**先行；驱动在「自托管（WeChatPadPro 一类，本人可进赞助群）」与「本地长连接 + 云端签名（PadLocal 一类）」两类里选；出口用**广州固定 IP**；只读 7 天 → 私聊纯文本 → 群聊最后开；不使用官方 ClawBot。

## 组成

| 文件 | 作用 |
| --- | --- |
| [deploy/edge/wechat-agent.mjs](../../../deploy/edge/wechat-agent.mjs) | 节点程序：归一化、持久发件箱、发送闸门、熔断、状态回报、指令执行。Node 22，无第三方依赖 |
| [deploy/edge/wechat-drivers/README.md](../../../deploy/edge/wechat-drivers/README.md) | 驱动适配器契约。换服务商只新增一个适配器文件 |
| [deploy/edge/wechat-drivers/driver-error.mjs](../../../deploy/edge/wechat-drivers/driver-error.mjs) | 驱动错误类型，节点程序与适配器共用（避免循环依赖） |
| [deploy/edge/wechat-drivers/mock.mjs](../../../deploy/edge/wechat-drivers/mock.mjs) | 模拟驱动，测试和本机演练用；newMsgId 故意超过 2^53 |
| [deploy/edge/compose.wechat.yaml](../../../deploy/edge/compose.wechat.yaml) | 叠加 compose，`wechat` profile，默认不启动；**没有改动 QQ 的 compose.yaml 和安装器** |
| [backend/test/wechat-edge.test.ts](../../../backend/test/wechat-edge.test.ts) | 20 项：纯逻辑 + 接到真实工作台应用的全链路 |
| `backend/src/modules/bridge/service.ts` | 新增入站字段 `recallOf`（撤回通知），其余后端逻辑不变 |

## 为什么是独立进程、独立节点

工作台按节点令牌把指令交给轮询它的进程。微信用单独的节点记录（连接页新建，渠道只选 `wechat`）和单独的令牌，就不会和 QQ 接收器抢指令。两个进程在同一台广州机器上，但互相不知道对方：微信驱动掉线、停服或被风控，只影响微信；停用微信节点也不会碰 QQ。现有 `agent.mjs`（QQ，已与广州发布基线绑定）一行未改。

## 行为要点

- 收件箱只接收当前入站消息元数据 `msgsource/atuserlist` 明确列出已绑定 wxid 的提醒。普通私聊、群聊和全体提醒留在原会话。旧节点缺少 `directMention` 时照常收信。收件箱摘要统一显示「打开原会话查看。」。
- **入站**：驱动事件 → `normalize()` → 写入 `wechat-state/outbox.jsonl` 并 fsync → 推送 `/v1/bridge/inbound` → 工作台确认后从发件箱删除。断网、重启后续传；超过 24 小时未送达的条目丢弃，并在连接页如实显示缺口。
- **只转发已授权小号**：`STONEHOUSE_WECHAT_WXID` 与驱动当前登录账号不一致时，消息不入发件箱、不转发，连接页显示「请核对已授权的微信小号绑定」。
- **64 位 ID**：`newMsgId` 全程按十进制字符串处理（`parseJsonBig`）；已经失真的 Number 型 ID 直接拒收。
- **回执**：发送成功以驱动同步返回的 `newMsgId` 为准；回声按同一 ID 精确合并（工作台 `source_key`）。超时或连接中断时不回报，工作台转「待确认」并下发核对，节点绝不重发。
- **发送闸门**（任一不通过都是「确定未发」）：渠道在线且已核对账号 → 未熔断 → 会话类型在 `STONEHOUSE_WECHAT_SEND_SCOPES` 内（默认空 = 只读）→ 目标 ID 与会话类型一致 → 节点同步过的已有会话 → 纯文本 ≤ 4000 字 → 每 3 秒 1 条、每小时 60 条。
- **熔断**：驱动报告 `need_verify` / `kicked` / `risk_limited`，或平台以风控为由拒绝发送，就写入 `wechat-state/fuse.json`，渠道回报 `risk`（工作台同时关闭本人发送）。重启后熔断仍然有效；本人确认账号正常后，运行 `node /app/wechat-agent.mjs clear-fuse` 解除，再到连接页重新开启本人发送。
- **不做**：不自动重登、不处理验证码 / 滑块 / 人脸、不发媒体、不显示转账红包金额、不同步订阅号和系统账号、v1 不显示系统提示（加群、拍一拍）。
- **撤回**：`10002 revokemsg` 转成带 `recallOf` 的入站条目；工作台把原消息替换为「某某撤回了一条消息」，移出搜索，不新增气泡；重复通知或原消息不在工作台时不做任何改动。

## 环境变量（`.env.wechat`）

| 变量 | 说明 |
| --- | --- |
| `STONEHOUSE_URL` | `http://localhost:5175`（SSH 隧道入口）或 `https://…` |
| `STONEHOUSE_EDGE_TOKEN` | 微信节点专用 `she_…` 令牌 |
| `STONEHOUSE_WECHAT_DRIVER` | 驱动适配器名；`mock` 只允许连本机工作台 |
| `STONEHOUSE_WECHAT_WXID` | 已授权小号的 wxid，由本人填写，不写入日志 |
| `STONEHOUSE_WECHAT_SEND_SCOPES` | 空 = 只读；W5 起 `direct`；W7 起 `direct,group` |
| `STONEHOUSE_WECHAT_STATE_DIR` | 默认 `/state` |

## 本地复验（2026-11-23 / 2026-11-24）

- **2026-11-24 Mac 原生 Vitest 全量复验通过**：运行 `cd backend && npm run typecheck && npm test`，全部 **34/34 测试文件、469/469 用例通过**，其中 `wechat-edge.test.ts` **20/20**、`bridge.test.ts` **34/34**、`edge-agent.test.ts` **12/12**、`chat-privacy.test.ts`、`messaging.test.ts` 均 100% 通过。
- **2026-11-23 Linux 虚拟机初验**：`tsc --noEmit` 通过；`contracts/openapi.json`、`api-types.ts` 已重新导出，新增 `recallOf` 字段。

## 下一步（W2）

选定驱动后编写对应适配器（把服务商载荷映射为 RawEvent，把错误映射为 `DriverError`），补上驱动服务的 compose 定义，并用小号做 48 小时只读试用：出站审计、三条契约、延迟。真实账号操作的指令交给 Mac 执行会话，扫码和核对账号由本人完成。
