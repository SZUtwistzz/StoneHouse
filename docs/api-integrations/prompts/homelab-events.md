# Homelab · 通用事件上报

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请让本人已有、使用通用事件格式的监控源接通 Stone House。新加坡暂无该来源事件。

## 工作入口

`POST /v1/ingest/homelab/events` 接事件数组，工作台 `/events` 与 `/messages/alerts` 指向事件详情。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 映射稳定 `fingerprint`、`firing`/`resolved`、来源时间、服务与可选 `series`。选本人指定的测试事件，先发生、重复到达、再恢复，核对时间线和待处理计数。
2. 用两个不同事件及同一事件恢复后再次触发验收。迟到恢复不能关闭别的事件或新的故障周期。无样本的事件保留空曲线，以各自实际来源时间验收。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付上游事件与工作台 ID 的脱敏映射、发生与恢复时间、两端清单与详情的计数。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[已恢复事件样例](../../../contracts/samples/42-event-recovered.json)
