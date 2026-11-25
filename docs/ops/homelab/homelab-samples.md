# Homelab 事件趋势自定义采样接入说明

本手册说明如何将本人已有监测源（Prometheus、本地 exporter `/metrics`、内部 JSON 指标接口或 HTTP 探针）的真实指标写入 Stone House 的 `POST /v1/ingest/homelab/samples`，并在对应事件详情（`GET /v1/homelab/events/{id}`、`/events/:id`、`/messages/alerts`）中展示属于该事件自己的趋势曲线。

## 1. 安全边界与私有入口

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/samples` 与 `/v1/ingest/homelab/events` 始终返回 `404`（即使携带有效令牌）。采集器内置拒绝向公网域名或公网 `Host` 头发送令牌的保护。
- **仅 `homelab` 范围令牌**：使用 `POST /v1/ingest-tokens` 签发且仅授予 `scopes: ["homelab"]` 的独立令牌（可与设备心跳分开签发，便于单独轮换与撤销）。
  - 无令牌返回 `401`；
  - `health` / `footprints` 等非 `homelab` 令牌返回 `403 TOKEN_SCOPE`；
  - `homelab` 令牌不能读取 `/v1/homelab/events` 等个人数据（返回 `401`），也不能写入 `/v1/ingest/health` 或 `/v1/ingest/footprints`（返回 `403`）；
  - 通过 `DELETE /v1/ingest-tokens/{id}` 撤销后，下一次上报立即返回 `401`。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：`http://127.0.0.1:5175/v1/ingest/homelab/samples`
  2. **广州边缘主机**：经现有 `stonehouse-tunnel` 访问 `http://127.0.0.1:5175/v1/ingest/homelab/samples`
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 隧道访问 `http://127.0.0.1:5175/v1/ingest/homelab/samples`
  4. **其他内网/Homelab 主机**：需由本人确认并建立专用私有隧道或内网通路至新加坡 `127.0.0.1:5175`，不可直连公网域名。

## 2. 序列键、时区、精度与事件时间窗口

| 项目 | 当前后端与前端口径 |
| --- | --- |
| 序列键（`series[].key`） | 必须以 `custom:` 开头，匹配 `^custom:[A-Za-z0-9_.:-]{1,80}$`（建议 `custom:<service>.<metric>_<unit>`，如 `custom:edge-gw.p99_s`）。非 `custom:` 前缀返回 `400`。单次请求最多 50 条序列，每条最多 1000 个点。 |
| 来源时间与时区（`points[].at`） | 必须为带显式时区偏移的 RFC 3339 / ISO 8601 时间（如 `+08:00`、`Z`、`-05:00`）；缺少时区偏移返回 `400`。后端解析为 Unix 毫秒入库，接口返回统一折算为北京时间（`+08:00`）。 |
| 数值精度（`points[].value`） | 数据库 `hl_samples.value` 按 `REAL` 保存监测端原值，`GET /v1/homelab/events/{id}` 的 `trend.points[].value` 原样返回。峰值注记 `峰值 <val> <unit>` 对 `>= 0.01` 保留至多两位小数，对 `< 0.01` 的小数值保留 3 位有效数字。纵轴 `yMax` 按 `niceMax(peak.value)` 取整，前端 `Trend` 支持 `< 1` 小数区间按实际 `yMax` 缩放。 |
| 事件展示时间窗口 | 闭区间 `[startedAt - 15 分钟, (recoveredAt ?? max(now, updatedAt)) + 10 分钟]`。窗口外样本不会混入当前事件；样本保留期为 `14 天`（由 `sweepHomelab` 清理过期样本）。 |
| 显式关联与空态 | 事件必须显式携带 `series: "custom:..."`（通用事件 `/v1/ingest/homelab/events` 的 `series` 字段，或 Alertmanager 的 `labels.stonehouse_series` / `annotations.stonehouse_series`），且窗口内真实点数 `>= 2` 才会生成 `trend`。未关联序列或点数 `< 2` 时 `trend` 为 `null`，前端展示「此事件暂无趋势采样」，绝不伪造或插值曲线。 |

## 3. 缺值、重复上报、迟到与多服务隔离表现

- **缺值**：监测源不可达、HTTP 非 2xx、JSON 指标为 `null`、Prometheus 返回 `NaN` 或空结果时，采集器省略该点。实际数值 `0` 会入库。事件窗口内少于 2 个点时，详情的 `trend` 为 `null`。
- **同一序列/时间重复上报（幂等重放）**：`hl_samples` 主键为 `(owner_id, series, ts)`，冲突时执行 `DO UPDATE SET value = excluded.value`。同一时刻无论重复发 `+08:00` 还是等价的 `Z` / `-05:00`，都只保留 1 条记录，曲线不出现重叠点。
- **迟到到达**：即使在后续点或事件恢复之后才补传中间时刻的样本，只要落在事件窗口内，查询 `GET /v1/homelab/events/{id}` 时仍按 `ts` 升序插入正确位置，并实时重算峰值注记与 `yMax`；同时对引用该序列的事件发出 `homelab.event` 实时更新通知。
- **另一服务同一时刻样本隔离**：事件详情严格按 `WHERE owner_id = ? AND series = ?` 查询；另一服务（如 `custom:billing.p99_s`）在完全相同时刻上报的数值不会串入本事件曲线。

## 4. 采集端配置与最小上报方式

### 方式 A：零依赖独立采样 CLI（推荐）

复制配置样例 [`deploy/homelab-agent/samples.config.example.json`](../../../deploy/homelab-agent/samples.config.example.json)，支持四类本地/内网监测源：

- `http_latency`：探测本地 HTTP 接口并记录响应耗时（`ms`），失败时省略点。
- `prometheus_query`：请求本地 Prometheus / VictoriaMetrics `/api/v1/query`，保留数据源原始采样时间戳与数值。
- `prometheus_text`：解析本地 exporter `/metrics` 文本并按指标名与标签子集精确匹配。
- `http_json`：读取本地 JSON 指标接口的点分路径（`valuePath` 与可选 `timePath`）。

```sh
# 1. 从配置的监测源取值，在本机打印即将上报的数据
node deploy/homelab-agent/samples.mjs --config /etc/stonehouse-homelab/samples.json --dry-run

# 2. 发送单次采样并查看脱敏回执
node deploy/homelab-agent/samples.mjs --config /etc/stonehouse-homelab/samples.json --once

# 3. 推送或重放一组 JSON 采样点（适用于补传与幂等验收）
node deploy/homelab-agent/samples.mjs --config /etc/stonehouse-homelab/samples.json --input ./points.json

# 4. 常驻轮询运行（按 intervalSeconds 定时上报）
node deploy/homelab-agent/samples.mjs --config /etc/stonehouse-homelab/samples.json
```

### 方式 B：复用现有心跳代理

在 [`deploy/homelab-agent/config.example.json`](../../../deploy/homelab-agent/config.example.json) 的同级配置中直接追加可选字段 `customMetrics`（及可选 `samplesEndpoint`，默认自动推导同主机的 `/v1/ingest/homelab/samples`），即可与 `agent.mjs` 心跳共享进程与 `homelab` 令牌。未配置 `customMetrics` 时，心跳代理行为保持不变。

### 方式 C：最小 `curl` 上报与事件显式关联

```sh
# 上报带时区的 custom: 采样点
curl -sS -X POST http://127.0.0.1:5175/v1/ingest/homelab/samples \
  -H 'Host: localhost:5175' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $(cat /etc/stonehouse-homelab/token)" \
  -d '{
    "series": [{
      "key": "custom:edge-gw.p99_s",
      "points": [
        { "at": "2026-11-21T14:08:00+08:00", "value": 1.452 },
        { "at": "2026-11-21T06:11:00Z", "value": 1.825 },
        { "at": "2026-11-21T14:20:00+08:00", "value": 0.155 }
      ]
    }]
  }'

# 上报测试事件并显式关联 custom: 序列（缺少 series 时详情保留空态）
curl -sS -X POST http://127.0.0.1:5175/v1/ingest/homelab/events \
  -H 'Host: localhost:5175' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $(cat /etc/stonehouse-homelab/token)" \
  -d '{
    "events": [{
      "fingerprint": "edge-gw-p99-check",
      "status": "firing",
      "title": "边缘网关 p99 延迟升高",
      "service": "edge-gateway",
      "metric": "p99 延迟",
      "unit": "s",
      "series": "custom:edge-gw.p99_s",
      "summary": "p99 延迟超过 1 s",
      "at": "2026-11-21T14:08:00+08:00"
    }]
  }'
```

若使用 Prometheus Alertmanager Webhook（`POST /v1/ingest/homelab/alertmanager`），可在告警规则的 `labels` 或 `annotations` 中增加 `stonehouse_series: "custom:<key>"` 与可选 `stonehouse_unit: "<unit>"` 实现显式关联；未设置时保持 `trend: null`。

## 5. 脱敏采样点与同一事件曲线对照（隔离回归样本）

以隔离测试事件「边缘网关 p99 延迟升高」（触发 `14:08:00+08:00`、恢复 `14:20:00+08:00`，关联 `custom:gw-real.p99_s`，有效窗口 `[13:53:00, 14:30:00]`）为例：

| 上报来源时间（含时区） | 监测端原值 | 场景 | `GET /v1/homelab/events/{id}` 曲线点 |
| --- | --- | --- | --- |
| `2026-11-19T13:52:59+08:00` | `9.99` | 早于触发前 15 分钟（窗口外） | 已排除 |
| `2026-11-19T13:53:00+08:00` | `0.145` | 窗口左边界（`-15m`） | `13:53` · `0.145` |
| `2026-11-19T14:08:00+08:00` → 重放 `14:08:00+08:00` 与 `06:08:00Z` | `1.40` → `1.45` → `1.452` | 同序列同时刻跨时区重放 | 单点 `14:08` · `1.452`（注记 `14:08 触发`） |
| `2026-11-19T06:11:00Z`（恢复后迟到上报） | `1.825` | 恢复后迟到到达 | 按时间插入 `14:11` · `1.825`（注记 `峰值 1.83 s`，`yMax: 2.5`） |
| `2026-11-19T01:20:00-05:00` | `0.155` | 美东时区折算北京时间 | `14:20` · `0.155`（注记 `14:20 已恢复`） |
| `2026-11-19T06:30:00Z` | `0.14` | 窗口右边界（`+10m`） | `14:30` · `0.14` |
| `2026-11-19T14:30:01+08:00` | `8.88` | 晚于恢复后 10 分钟（窗口外） | 已排除 |
| 另一服务 `custom:billing.p99_s` 在 `14:08` / `14:20` | `99.5` / `88.25` | 另一服务同一时刻样本 | 仅出现在 `billing` 事件中，未串入本事件 |
| 未传 `series` 的并发事件 | — | 缺少真实关联 | `trend: null`（空态） |

## 6. 本地隔离回归命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
npm --prefix backend run typecheck
node --test deploy/homelab-agent/collector.test.mjs
cd frontend && npm run typecheck && npm test && npm run build
```

## 7. 2026-11-24 Mac 回环验收

本次将 `samples.mjs --once` 指向随机回环端口上的合成 JSON 指标源，经私有 Host 向另一随机回环端口的工作台上报。工作台使用独立临时 SQLite，`samples.mjs --input <临时样本文件>` 执行恢复后的补传。下表时间均为样本的北京时间。

| 来源值与操作 | 采集回执与事件详情 |
| --- | --- |
| `custom:loopback.duration_s` 在 11:30 返回 `null`，随后返回真实数值 `0` 并原样重放 | 缺值时 CLI 回执 `skipped=true, accepted=0`。两次零值回执各 `accepted=1`，库内该时刻只有 1 点，单点时事件的 `trend=null`。 |
| 11:35 返回 1.25 秒，11:36 事件恢复后，同批补传 11:32 的 0.125 秒和另一服务的两个点 | 补传 `accepted=3`。原事件曲线按来源时间为 `11:30 / 0`、`11:32 / 0.125`、`11:35 / 1.25`，该序列库内共 3 点。另一事件只含 `88, 77`，未绑定序列的第三个事件保持空态。 |
| 合成 Prometheus 在 11:33:00.125 与 11:33:00.875 各返回一点，数值分别为 0.25、0.75 秒 | 修复前两次回执均为 `accepted=1`，SQLite 只有 1 点，趋势为空。15:05 修复后复验，库内保存 2 点。同一事件的 `trend.points[].at` 分别以 `11:33:00.125+08:00`、`11:33:00.875+08:00` 结尾，两点数值与来源一致。 |
| 将 JSON 的 `timePath` 所指时间和 Prometheus 向量点的时间分别设为 `null`，另用手工文件省略 `points[].at` | 前两种采集均跳过，`accepted=0`。手工补传命令报错退出。 |
| 同一采样入口切换 Host 和临时令牌 | 公网 Host 返回 404。私有 Host 无令牌返回 401、错误范围返回 403、撤销后返回 401。请求均发往本机。 |

**证据等级**为本机 CLI、HTTP、SQLite 与事件详情 API 的端到端集成。真实监测服务、指标名、单位和既有私有路径仍待所有者选定，桌面及 iPhone 的页面核对待真实接入后进行。11 月 24 日 14:09 生产盘点中自定义采样为 0。[生产盘点](../production-status.md)
