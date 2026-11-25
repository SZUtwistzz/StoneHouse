# Tailscale 与 DERP · 节点状态

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请把本人 tailnet 已允许读取的节点状态接到 `/tailscale`。现有接收器支持 `tailnet`，生产节点数为零。

## 工作入口

`POST /v1/ingest/homelab/network` 的 `tailnet`，查询用 `GET /v1/homelab/tailnet`。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 在本人指定且已入网的采集端核对当前 Tailscale 客户端版本和 `tailscale status --json` 能实际得到的字段。本地转换为稳定的非敏感节点键、显示名、直连/中继/离线、可证实的中继地区与延迟。区分当前连接和可选中继地区，缺数据时说明。
2. 只推送清洗后的允许字段。IP、域名身份、账号、密钥及原始状态 JSON 留在采集端。用实际可观测节点对照，再用隔离样例覆盖直连、中继、离线和失联后的陈旧状态。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付实际可见节点数、个人终端和工作台对照，以及每种连接状态用了真机证据还是样例。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli) · [工作台样例](../../../contracts/samples/40-tailnet.json)
