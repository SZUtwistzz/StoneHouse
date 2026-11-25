# 个人微信 · 原生会话读取与服务商核对

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

已决定的产品目标是在广州通过 iPad 协议读取本人的原生微信会话，新加坡已有桥接接口。当前节点处理 QQ，个人微信无服务商、账号绑定或原文回执。

## 工作入口

读 `docs/edge-bridge.md`、`docs/superpowers/plans/2026-11-20-qq-wechat-native-chat.md`、`backend/src/modules/bridge/routes.ts` 和 `deploy/edge/agent.mjs`。从「连接管理 → 消息」核对状态。

## 执行与验收

1. 先核对腾讯适用条款和可核验的授权材料，明确是否覆盖个人号、读取原生私聊与群聊、广州节点及新加坡处理。对候选方列出能接触的登录态、消息、保留与删除、地域、费用、限制及退出方法。新服务商交所有者选择。
2. 依据已获支持的接口，在隔离环境用脱敏入站数据对接现有 `POST /v1/bridge/inbound`。验证同账号同消息去重、不同会话与账号隔离、断线后缓存可读，QQ 保持可用。
3. 真实接入条件齐备后，由本人按服务方获准流程授权只读测试号，并在原微信、桌面及 iPhone 核对私聊和群 @ 的来源、条数与时间。独立聊天卷承担私聊内容。

## 交付

若找不到覆盖该用途的授权，交付依据、未决点及脱敏桥接结果，工作台显示「未接入」。真实签收以原微信消息为准。

定向复验用 `npm --prefix backend test -- test/bridge.test.ts test/chat-privacy.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[腾讯微信软件协议第 8.2.1.6 条](https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&s=default&t=weixin_agreement) · [现有接入计划](../../superpowers/plans/2026-11-20-qq-wechat-native-chat.md)
