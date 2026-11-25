# Homelab · 设备心跳与本机应用

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请让一台本人指定的设备及一个本机应用出现在「设备」「应用」。后端已有接收器，生产库中的真实设备、应用均为零。

## 工作入口

`POST /v1/ingest/homelab/heartbeat`，对应 `/devices`、设备详情与 `/apps`。 查 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/homelab/service.ts`、`frontend/src/live/Homelab.tsx`。

## 执行与验收

1. 在已有、经本人指定的主机上用现有探针或最小采集器上报稳定设备键、时间、可取得的 CPU/内存/磁盘，以及获准应用的 `apps` 状态。提供安装、停用和本机核对方法，按设备实际能力留空。
2. 按同一时点与主机原生工具对数。合成测试验证重复和迟到心跳、同机多应用、应用 down → up 关联同一事件，停报后的状态按时间变化。用测试应用验收，记录最后成功时间。
3. 机器上报使用仅 `homelab` 范围的独立令牌，核对撤销或错误范围被拒的结果。通过已有且获准的私有入口送达。公网域名屏蔽机器上报。若采集端尚无私有路径，先交付可用配置、隔离回执与需要确认的连通方式。

## 交付

交付一个真实设备和应用的来源、页面对照及间隔，单列离线与恢复的证据。

定向复验用 `npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[设备样例](../../../contracts/samples/36-devices.json)
