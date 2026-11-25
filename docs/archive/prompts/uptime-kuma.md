# Uptime Kuma · 监测项掉线与恢复

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请接通本人已有 Uptime Kuma 的 JSON Webhook。接收器对无 heartbeat 的测试通知返回 `accepted: 0`，生产暂无该来源事件。

## 工作入口

`POST /v1/ingest/homelab/uptime-kuma`，结果查看 `/events` 及事件详情。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 核对本人安装版本实际发送的 `monitor`、`heartbeat`、状态值和时区，为指定测试监测项配置 JSON 通知与专用请求头。检查 0/1 及版本可能出现的 pending、maintenance 等状态的语义，避免无依据的故障。
2. 先发测试通知验证可达性，再让一个隔离测试目标 down → up。用稳定 monitor ID 关联，核对重复通知、同名不同项、时间、延迟与恢复。受监控的工作台及生产依赖继续正常运行。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付一次有效 down/up 的源端与工作台对照、测试通知零事件及对应待处理计数。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[Uptime Kuma Webhook 上游实现](https://github.com/louislam/uptime-kuma/blob/master/server/notification-providers/webhook.js)
