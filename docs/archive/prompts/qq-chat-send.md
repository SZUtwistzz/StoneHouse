# QQ 聊天 · 本人发送的条件与验收

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

当前只读小号的观察期到 2026-11-27 18:27（北京时间），工作台发送关闭。原计划分开开放私聊和群聊，目前开关作用于整个渠道。请完成条件明确的本人发送任务。

## 工作入口

查看 `docs/edge-bridge.md`、`backend/src/modules/connections/routes.ts`、`backend/src/modules/bridge/service.ts`、`backend/src/modules/messaging/service.ts` 和 `deploy/edge/agent.mjs`。入口是 `/connections` 与 `/messages`。

## 执行与验收

1. 核对腾讯对该账号、接入方式和本人发信的许可，以及所有者批准的测试范围。观察期到期只满足时间条件。平台条件或本人决定未齐时，交付隔离实现和未满足项。
2. 在合成节点使服务端和边缘都执行获准的会话范围。仅获准私聊时，群聊必须拒绝。验证离线、权限撤回、结果未知、迟到回执、重复点击与恢复后只投递一次。
3. 条件齐备后由本人在合意测试会话点发，按批准范围分别在原 QQ 确认发送者、目标、条数和消息回流，记录一键停用结果。保留现有小号读消息和主号原有状态。

## 交付

交付许可与所有者决定的状态、隔离结果和实际验收的会话类型。机器人身份单独标注。

定向复验用 `npm --prefix backend test -- test/bridge.test.ts test/edge-agent.test.ts test/messaging.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[QQ 软件许可协议](https://ti.qq.com/agreement/index.html) · [QQ 官方机器人身份](https://bot.q.qq.com/wiki/)
