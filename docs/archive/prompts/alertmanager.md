# Prometheus Alertmanager · 告警与恢复

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请接通本人已有 Alertmanager 的 Webhook。Stone House 可以解析 Alertmanager 告警数组，生产暂无该来源事件。

## 工作入口

`POST /v1/ingest/homelab/alertmanager`，结果从 `/events`、`/messages/alerts` 和事件详情核对。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 按实际版本配置测试 receiver，使用 webhook、独立凭据和 `send_resolved`。限定一条测试规则及支持的私有访问路径。核对 `alerts[]` 各自状态、fingerprint、标签、开始和结束时间，发送前清理无关敏感标签。
2. 在源端触发、重复通知、恢复，确认同一事件生成一份、待处理计数回落。用同组内两条告警只恢复其中一条，检查组级状态没有覆盖另一条。恢复后的新故障要有自己的时间线。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付去除密钥的最小 receiver 示例、真实 Alertmanager 通知时刻、工作台事件 ID 与原端恢复对照。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Alertmanager Webhook 配置](https://prometheus.io/docs/alerting/latest/configuration/#webhook_config)
