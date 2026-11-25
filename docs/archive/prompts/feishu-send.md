# 飞书 · 本人回复原会话

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

工作台已有飞书发送与话题回复实现。上次申请包含本人发送权限的授权时，飞书返回 20027，22:14 新加坡仍无绑定飞书账号。请独立验收本人发送。

## 工作入口

从 `/connections` 核对只读账号和已发布的本人权限，再进 `/messages`。检查 `backend/src/connectors/feishu/client.ts`、`backend/src/modules/messaging/service.ts`、`frontend/src/live/MessagingDraft.ts`。

## 执行与验收

1. 查看组织实际审批和本人授权。需要 `im:message` 与 `im:message.send_as_user`、用户访问令牌，以及本人开启对应账号回复。审批期间先跑合成回归并交付待办的权限名。
2. 用原 `clientMessageId` 发送。核对平台消息 ID、本人发送者、目标会话与话题。超时先核对，明确失败后方可重试。复现 A 超时后再起草 B，A 的迟到回执只能清理 A。
3. 在本人指定的测试单聊、群聊及话题，由本人在桌面或 iPhone 点发送，在两端和接收方原飞书核对身份、条数、目标和到达时间，记录缺少权限的子场景。

## 交付

交付按单聊、群聊、话题的真实结果和错误码，写清由谁在原会话核对。真实聊天留在新加坡独立加密卷。

定向复验用 `npm --prefix backend test -- test/feishu-roundtrip.test.ts test/messaging.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[飞书发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create.md) · [飞书回复消息](https://open.feishu.cn/document/server-docs/im-v1/message/reply.md)
