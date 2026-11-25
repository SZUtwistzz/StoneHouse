# 路由与代理 · 通路状态上报

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请让本人已有的家庭路由或代理通路出现在 `/routes`。生产没有真实通路行，当前页面是只读的。

## 工作入口

`POST /v1/ingest/homelab/network` 的 `paths`，页面读 `GET /v1/homelab/network`。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 用本人指定的已有探测目标采集稳定通路键、名称、角色、是否出口、状态和实测延迟。时间带时区，未知延迟留空。工作台只接收显示所需字段，设备地址、配置和代理凭据留在采集端。
2. 核对正常、慢、不可用与恢复。在测试目标重放旧样本，核实最新状态和趋势。此任务只写 `paths`，同接口中已有的 `tailnet` 条目应保留。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付实际通路的最后更新时间、监测端和工作台的状态/延迟对照及恢复结果。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[网络通路样例](../../../contracts/samples/39-network.json)
