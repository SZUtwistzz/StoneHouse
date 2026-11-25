# Homelab · 事件趋势采样

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请让某个真实监测指标在对应事件中显示属于它自己的趋势。生产 `hl_samples` 的 `custom:` 序列为零，工作台已有采样接收接口。

## 工作入口

`POST /v1/ingest/homelab/samples`，事件详情读 `GET /v1/homelab/events/{id}`，样本组名为 `custom:` 前缀。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 选一个本人已有的监测源和指标，定义稳定序列键、单位、来源时间及适用服务，发送带时区的点。对照监测端原值，记录精度及工作台按事件展示的时间窗口。
2. 用同一序列/时间重复上报、延迟到达和另一个服务同一时刻的样本验收。将测试事件显式关联到自己的序列。缺少真实关联时，详情保留空态。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付采集端配置、一组脱敏点与同一事件的曲线对照，说明缺值及重放的结果。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[事件详情样例](../../../contracts/samples/42-event-pending.json)
