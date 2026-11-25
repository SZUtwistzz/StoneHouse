# iPhone 足迹 · 单次到访记录

在 Stone House 项目根目录执行本任务。先读 `AGENTS.md` 和 `docs/project-context.md` 的最新来源记录，用 `contracts/openapi.json` 核对涉及的路由。下述基线核对至 2026-11-21（北京时间）。

请从本人 iPhone 快捷指令把主动确认的到访记录送进 `/footprints`。后端已有到访接收和按日查询，生产尚无快捷指令足迹。

## 工作入口

读 `backend/src/modules/ingest/routes.ts`、`backend/src/modules/life/routes.ts` 和 `frontend/src/live/Life.tsx`。接收为 `POST /v1/ingest/footprints`，读取为 `GET /v1/life/footprints`。

## 执行与验收

1. 在手机提供本人能确认的地点名称与日期，备注可选。每次新的到访生成稳定的 `externalRef`，重试沿用原标识。只上传名称、日期和本人选填的简短备注，地理坐标与轨迹不进入请求。
2. 用本人签发的 `footprints` 单一范围令牌走手机可达的获准私有入口。生产公网屏蔽 `/v1/ingest/*`，缺少路径时交付隔离实测与需所有者决定的接入方式。说明这些记录存放在新加坡加密卷。
3. 模拟首次响应丢失再重发，应只创建一次并返回相应 `accepted`。同一地点两次独立到访各有独立条目。验证手动记录、令牌越权/撤销和北京时间跨日分组。

## 交付

交付可配置的快捷指令、两次到访及重放的实机条数，并用同账号桌面核对来源。

定向复验用 `npm --prefix backend test -- test/life-ledger.test.ts`。如修改前端，在 `frontend/` 运行 `npm run typecheck`、`npm test`、`npm run build`。

把实际环境、操作与脱敏回执记入本来源交接记录。跨端结果分别写明桌面、浏览器模拟和 iPhone 真机。首次真实授权前核对当期平台条款、账号权限、存储地区及适用条件，新增权限或服务商由所有者确认。

[足迹契约样例](../../../contracts/samples/28-footprints.json)
