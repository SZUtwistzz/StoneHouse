# 飞书 · 完成只读 OAuth 和首轮同步

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

组织已确认本人获准会话可在新加坡保留最多 30 天。上次六项只读同意后交换令牌报 20049。22:15 的运行镜像含 v2 令牌端点与 `code_verifier`，独立聊天库就绪，真实绑定数为 0。请完成第一条只读会话。

## 工作入口

从同一 Mac 浏览器的 `http://localhost:5175/connections` 进入「添加飞书 → 仅授权读取」。核对 `docs/feishu-chat.md`、`backend/src/connectors/feishu/client.ts`、`backend/src/modules/feishu/accounts.ts`、`backend/src/modules/feishu/sync.ts`。

## 执行与验收

1. 先查 `GET /v1/chat/setup`，在已登记的私有回调上让本人发起一次 OAuth。核对 S256、一次性 state、verifier 与发起会话的绑定，以及 v2 JSON 交换和实际返回的 scopes。只记录阶段与平台错误码。
2. 绑定后验单聊、群聊的分项能力，抽查已存在和新增会话、近 30 天窗口、翻页、重复同步。用同一测试消息分别记录飞书原文、桌面、本人 iPhone 的到达时间。发送保持只读状态。
3. 在隔离环境复验授权拒绝、令牌刷新、重放回调及部分群无权读取。聊天正文、索引与草稿沿用独立加密卷及 30 天规则。

## 交付

交付绑定数从 0 到 1 的证据、实际可读范围与双端时间。若仍失败，给出最后成功阶段及下一次只需本人或组织完成的动作。

定向复验用 `npm --prefix backend test -- test/feishu-accounts.test.ts test/feishu-provider.test.ts test/feishu-sync.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[飞书授权与 PKCE](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code.md) · [飞书令牌交换](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token.md)
