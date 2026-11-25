# 个人微信 · 本人回复原会话

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

目前微信尚无获确认的服务商或真实绑定。已有工作台发送状态机，本任务的目标是在实际许可覆盖时验证原会话中以本人身份回复。

## 工作入口

读 `docs/edge-bridge.md`、`backend/src/connectors/edge/adapter.ts`、`backend/src/modules/bridge/service.ts` 与 `backend/src/modules/messaging/service.ts`。从 `/messages` 的原会话进入回复。

## 执行与验收

1. 先核对本人账号已能只读、观察期与所有者决定，以及选定服务对本人文本发送、目标私聊或群聊的授权材料。各类型只在取得相应许可时启用，组织或公众号身份单列。
2. 在隔离节点模拟接受、超时、失去回执、停用和明确失败。保持稳定 `clientMessageId`，按平台可核对的消息标识对账。结果未知时留在待确认，旧回执保留新草稿。
3. 可实测后由本人在批准的会话点发送，接收方原微信核对身份、文本、会话与条数，第二台设备核对回流。遇到限制保留草稿、读缓存与停用操作。

## 交付

交付平台与本人权限证据、按单聊与群聊分别列示的测试结果和恢复步骤。依赖未满足时保留只读或未接入的真实状态。

定向复验用 `npm --prefix backend test -- test/bridge.test.ts test/messaging.test.ts test/chat-privacy.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[微信软件许可及服务协议](https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&s=default&t=weixin_agreement) · [原生会话接入计划](../../superpowers/plans/2026-11-20-qq-wechat-native-chat.md)
