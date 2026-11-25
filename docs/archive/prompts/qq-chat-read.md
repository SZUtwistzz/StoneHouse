# QQ 聊天 · 小号在 iPhone 上的收信验收

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

广州接收器经 SSH 隧道向新加坡上报，生产有 1 个只读小号。私聊、群内 @、手机 QQ 回复回流、重启去重、断线恢复均有记录，原抽样入库耗时 0.230–1.532 秒。请完成仍缺的 Stone House iPhone 收信验收。

## 工作入口

从本人 iPhone 的 Stone House「消息 → QQ」和桌面同账号进入。阅读 `docs/superpowers/plans/2026-11-20-qq-secondary-receive-only.md`、`deploy/edge/agent.mjs` 与 `backend/src/modules/bridge/service.ts`。

## 执行与验收

1. 沿用当前小号和只读范围，挑选本人已授权核对的测试私聊和群 @。由本人协同在原 QQ 触发，记录平台时间、服务器入库与两端首次显示，分别算差值。手机 QQ 手动回复应在工作台显示为「我」。
2. 核对重复入站、从消息与收件箱转待办、返回原文。观察期内按已有状态和日志汇总可见时段与中断，区分已经过的 24 小时和仍需观察的时长。生产重启演练沿用既有记录，额外中断须有对应维护安排。

## 交付

交付手机设备及网络环境、每种消息的条数、端到端耗时、观察期和脱敏回执。现有连接 `canSendAsSelf=false`。

定向复验用 `npm --prefix backend test -- test/bridge.test.ts test/edge-agent.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[广州实测](../../superpowers/plans/2026-11-20-qq-secondary-receive-only.md) · [QQ 协议第 8.2.2 条](https://ti.qq.com/agreement/index.html)
