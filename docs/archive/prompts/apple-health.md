# Apple 健康 · iPhone 每日汇总上报

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请把本人 iPhone 上的步数和可授权的活动分钟送入 `/health`。后端有按日接收与查询，生产尚无 `apple_health` 汇总行。

## 工作入口

查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/life/routes.ts`、`frontend/src/live/Life.tsx` 与 `backend/src/app.ts` 的域名入口限制。使用 `POST /v1/ingest/health` 和 `GET /v1/life/health`。

## 执行与验收

1. 在本人已授权的 iPhone 快捷指令中选定来源与统计口径，只发送 `days` 内的 `date`、`steps`、`activeMinutes`。按北京时间核对日期，区别 0、无权限和缺失字段。解释汇总数据会存入新加坡工作台。
2. 用 owner 会话在 `POST /v1/ingest-tokens` 签发仅 `health` 范围的令牌，在获准、手机可达的私有入口使用。生产公网域名屏蔽机器上报。如手机没有私有路径，给出可在隔离环境使用的指令与最小接入提案，列出需要确认的范围。
3. 取一天的汇总与 Apple 健康对数。同日同来源重报按日覆盖，缺字段保留既有值，手填来源仍可追溯。核对错误范围返回 403 和撤销后拒绝。次日再报一次，检查没有跨日重复。

## 交付

交付可安装或逐步创建的快捷指令、所用健康权限、真实 iPhone 到达时间及两端合计。凭据由本人在设备上配置。

定向复验用 `npm --prefix backend test -- test/life-ledger.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[健康契约样例](../../../contracts/samples/29-health.json)
