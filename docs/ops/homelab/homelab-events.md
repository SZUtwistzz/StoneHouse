# Homelab 通用事件上报接入说明

本手册说明如何将本人已有、使用通用事件格式的监控源（自定义脚本、定时巡检、Webhook 转发器或轻量告警器）接入 Stone House 的 `POST /v1/ingest/homelab/events`，并在工作台 `/events`、`/messages/alerts` 与 `/events/:id` 中核对事件时间线、待处理计数及可选趋势曲线。

## 2026-11-24 本机验收回执

Mac 本机模拟联调，使用独立临时 SQLite、随机回环端口和临时所有者会话。通过 `node deploy/homelab-agent/events.mjs --config <临时配置> --fingerprint local-fixture --status <状态> --title 巡检测试 --at <来源时间>` 发送。来源时间均为北京时间。

| 上游指纹 | 来源操作 | HTTP 200 的 `accepted` | 工作台事件与计数 |
| --- | --- | --- | --- |
| `local-fixture` | 12:00 触发、原样重发，12:05 恢复、原样重发 | 1、0、1、0 | `evt_01m865qxj269z6043tfcs6t6v0`，待处理 0 → 1 → 0。仅两个时间线节点，持续 5 分钟，趋势为空 |
| 同一指纹 | 12:06 再次触发，重放 12:05 恢复，12:07 正常恢复 | 1、0、1 | 新事件 `evt_01m865qxrrbz8dm9k8p89m7mjd`，旧恢复到达后仍待处理；12:07 后共两个已恢复周期 |

私有入口无令牌 401、错误范围 403，撤销后 401。用上报令牌读取事件列表返回 401。在同一回环套接字发送带有效令牌的公网 Host 请求返回 404。

本机 Chrome 桌面 1440 × 900 与小屏模拟 400 × 844 均打开了 `/events` 和 `/messages/alerts`。合并同批 Alertmanager 与 Kuma 演练后，两页均为待处理 0、已恢复 5，列表保留两条「巡检测试」，首轮详情显示「持续 5 分钟」。真实事件源、指定的私有路径和 iPhone 真机仍待核对。

## 1. 安全边界与私有入口

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/events` 始终返回 `404`（无论是否携带有效令牌）。上报工具内置拦截，拒绝向公网域名或携带公网 `Host` 头发送令牌。
- **仅 `homelab` 范围令牌**：通过私有会话调用 `POST /v1/ingest-tokens` 签发仅授予 `scopes: ["homelab"]` 的独立令牌（建议与设备心跳/自定义采样按需独立管理，便于单独撤销）。
  - 缺少令牌返回 `401`；
  - `health` / `footprints` 等错误范围令牌返回 `403 TOKEN_SCOPE`；
  - `homelab` 令牌不能读取 `/v1/homelab/events` 等个人数据（返回 `401`），也不能写入 `health` 或 `footprints`（返回 `403`）；
  - 调用 `DELETE /v1/ingest-tokens/{id}` 撤销后，下一次事件上报立即返回 `401`。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：`http://127.0.0.1:5175/v1/ingest/homelab/events`
  2. **广州边缘主机**：经现有常驻 `stonehouse-tunnel` 访问 `http://127.0.0.1:5175/v1/ingest/homelab/events`
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 的 SSH 隧道访问 `http://127.0.0.1:5175/v1/ingest/homelab/events`
  4. **其他内网/Homelab 监控源**：需先由本人确认并建立单独的私有隧道或获准内网通路至新加坡 `127.0.0.1:5175`，不可直连公网域名。

## 2. 字段映射、来源时间与故障周期规则

`POST /v1/ingest/homelab/events` 接收 `{ "events": [ ... ] }`（单次 1–100 条），事件详情与列表复用 `/v1/homelab/events` 与 `/v1/homelab/events/{id}`（同时服务 `/events` 与 `/messages/alerts`）。

| 字段 | 要求与后端行为 |
| --- | --- |
| `fingerprint`（必填） | 1–200 字符（不允许纯空白，首尾空白会自动裁剪），上游应保证同一故障对象稳定不变。后端按 `generic:<fingerprint>` 隔离来源命名空间，不会与 `alertmanager`、`uptime_kuma` 冲突。 |
| `status`（必填） | `firing`（触发/持续中）或 `resolved`（恢复）。 |
| `title`（必填） | 1–120 字符（不允许纯空白），展示在 `/events` 与 `/messages/alerts` 列表和详情标题。 |
| `at`（强烈建议填写） | 带显式时区偏移的 RFC 3339 / ISO 8601 来源时间（如 `+08:00`、`Z`、`-05:00`）；缺少时区偏移返回 `400`。后端按实际毫秒入库并统一折算北京时间（`+08:00`）返回。省略时才回退到服务端当前时间。 |
| `service` / `metric` / `unit` | 可选的服务名、指标名与单位，用于列表副标题、详情元信息和趋势图坐标轴。 |
| `series`（可选） | 显式关联真实采样序列（如 `custom:edge-gw.p99_s`、`app:...`、`device:...`、`path:...`）。**无 `series` 或窗口内样本不足 2 点时，`trend` 严格保持 `null`（空态，不伪造曲线）。** |
| `deviceKey` / `appKey`（可选） | 可选关联已有设备或应用的 `agent_key`，关联后自动展示跳转入口并计入该设备的待处理计数。 |
| `summary` / `detail` / `peakLabel` / `currentLabel` | 可选摘要、时间线节点描述与峰值/当前标签；重复触发或恢复时传入空字符串不会覆盖已有摘要或标签。 |

### 状态机与边界保护口径

1. **首次触发 → 重复到达（幂等）**：
   - 无未关闭事件时收到 `firing` → 新建 1 条 `evt_*` 事件（`status: "pending"`，待处理计数 `+1`），时间线记录 `首次触发`。
   - 相同来源时间且无字段变化的重复 `firing` → 幂等忽略（`accepted: 0`），不写库、不重复刷时间线。
   - 更晚时间的重复 `firing` 若摘要/当前值/节点详情均未变化 → 仅推进最后更新时间，不新增重复时间线节点；若 `summary`、`currentLabel` 或 `detail` 实际变化 → 追加 1 条 `状态更新` 节点。
2. **恢复（`resolved`）**：
   - 关闭当前对应 `fingerprint` 的未关闭事件（`status: "recovered"`，状态标签 `已恢复`，待处理计数 `-1`，已恢复计数 `+1`），按 `recoveredAt - startedAt` 计算持续时长，时间线追加 `已恢复`。
   - 对不存在未关闭事件的 `resolved`（含重复恢复）直接忽略（`accepted: 0`）。
3. **同一 `fingerprint` 恢复后再次触发（新故障周期）**：
   - 只要新 `firing` 的来源时间严格晚于上一周期的 `resolved_at`，后端会**开启全新的故障周期（新 `evt_*` ID）**，完整保留旧已恢复事件的历史记录、时间线和趋势窗口，绝不覆盖旧事件。
   - 若旧周期的迟到 `firing`（`at <= last.resolved_at`）在恢复后到达，直接忽略，不会误重开或生成幽灵周期。
4. **迟到恢复绝不误关新周期或他事件**：
   - 若上一周期的迟到 `resolved` 在新周期开启后到达（`s.at < open.updated_at`，且恒有 `open.updated_at >= open.started_at`），后端直接忽略（`accepted: 0`），**新周期保持待处理**，其他 `fingerprint` 的并存事件亦完全隔离不受影响。
   - 手动标记已处理（`POST /v1/homelab/events/:id/resolve`）会钳制恢复时间 `>= updated_at`，保证时间线严格按时间顺序，且记录为独立的 `手动标记已处理` 节点。

## 3. 最小上报方式

### 方式 A：零依赖通用事件 CLI（推荐）

复制配置样例 [`deploy/homelab-agent/events.config.example.json`](../../../deploy/homelab-agent/events.config.example.json)（内置拒绝公网域名与公网 `Host` 头，日志与标准输出绝不打印令牌）：

```sh
# 1. 干跑校验字段与来源时间（不发请求、不读令牌）
node deploy/homelab-agent/events.mjs \
  --config /etc/stonehouse-homelab/events.json \
  --dry-run \
  --fingerprint edge-gw-p99 \
  --status firing \
  --title "边缘网关接口延迟" \
  --service edge-gateway \
  --metric "p99 延迟" \
  --unit s \
  --series custom:edge-gw.p99_s \
  --summary "p99 延迟超过 1 s" \
  --detail "首次检测到延迟 1.45 s" \
  --current-label "1.45 s" \
  --at "2026-11-21T14:08:00+08:00"

# 2. 发送单条 firing / resolved 事件（适合 cron、systemd OnFailure、告警钩子脚本）
node deploy/homelab-agent/events.mjs \
  --config /etc/stonehouse-homelab/events.json \
  --fingerprint edge-gw-p99 \
  --status resolved \
  --title "边缘网关接口延迟" \
  --detail "延迟恢复至 146 ms" \
  --current-label "146 ms" \
  --at "2026-11-21T14:20:00+08:00"

# 3. 批量文件或标准输入管道（适合上游监控转发器）
node deploy/homelab-agent/events.mjs --config /etc/stonehouse-homelab/events.json --input ./events.json
cat ./events.json | node deploy/homelab-agent/events.mjs --config /etc/stonehouse-homelab/events.json --input -
```

### 方式 B：最小 `curl` 上报

```sh
curl -sS -X POST http://127.0.0.1:5175/v1/ingest/homelab/events \
  -H 'Host: localhost:5175' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $(cat /etc/stonehouse-homelab/token)" \
  -d '{
    "events": [{
      "fingerprint": "edge-gw-p99",
      "status": "firing",
      "title": "边缘网关接口延迟",
      "service": "edge-gateway",
      "metric": "p99 延迟",
      "unit": "s",
      "series": "custom:edge-gw.p99_s",
      "summary": "p99 延迟超过 1 s",
      "detail": "首次检测到延迟 1.45 s",
      "currentLabel": "1.45 s",
      "at": "2026-11-21T06:08:00Z"
    }]
  }'
```

## 4. 隔离回归脱敏对照（上游事件 ↔ 工作台 ID）

以下为本地隔离内存库回归中验证过的脱敏事件映射样本（真实监控源接入后按同一表格记录实际脱敏 ID 与时间）：

| 上游脱敏 `fingerprint` | 故障周期 | 工作台 ID（脱敏示意） | 来源发生时间（折算 `+08:00`） | 来源恢复时间（折算 `+08:00`） | 关键验证结果 | 趋势曲线 |
| --- | --- | --- | --- | --- | --- | --- |
| `generic:edge-gw-latency` | 第 1 周期 | `evt_<cycle1>` | `2026-11-19T14:08:00+08:00`（原 `06:08:00Z`） | `2026-11-19T14:20:00+08:00`（原 `01:20:00-05:00`） | 同刻重放 `accepted: 0`、14:10 重复触发不刷时间线、14:16 detail 变更记 1 条更新、空 summary 不覆盖原摘要、持续 12 分钟 | 未传 `series` → `null`（空态） |
| `generic:svc-a-latency` | 第 1 周期 | `evt_<a1>` | `2026-11-19T12:00:00+08:00` | `2026-11-19T12:05:00+08:00` | 恢复后迟到 `12:03 firing` 忽略，旧周期完好保留 | 关联 `custom:evt-cycle.p99_s` → 仅含 `12:00 / 12:05` |
| `generic:svc-a-latency` | 第 2 周期 | `evt_<a2>`（新 ID） | `2026-11-19T13:00:00+08:00` | `2026-11-19T13:12:00+08:00` | 迟到 `12:05 / 12:59:59 resolved` 与 `12:04 firing` 均 `accepted: 0`，未误关第 2 周期 | 关联 `custom:evt-cycle.p99_s` → 仅含 `13:00 / 13:12` |
| `generic:svc-b-disk` | 并存事件 | `evt_<b1>` | `2026-11-19T12:02:00+08:00` | `2026-11-19T13:20:00+08:00` | 与 `svc-a` 并存互不干扰；`svc-a` 恢复与重触发均不影响 `svc-b` 待处理状态 | 无 `series` → `null`（空态） |

## 5. 真实接入前需本人确认与跨端验收清单

1. **确认真实监控源与映射字段**：明确接入哪一个本人已有的通用事件监控源、稳定的 `fingerprint` 规则、来源时间时区格式、服务名以及是否需要关联已有 `custom:` 采样序列（以及核对当期平台条款与部署地区）。
2. **确认私有通路与独立令牌**：确认该监控源通过哪条获准的私有入口到达新加坡 `127.0.0.1:5175`（新加坡本机 / 广州 `stonehouse-tunnel` / Mac 隧道 / 另建内网隧道）；在私有会话签发仅 `["homelab"]` 范围令牌并写入 `0600` 文件。
3. **安全边界实测**：验证公网 `https://stonehousedesk.cn/v1/ingest/homelab/events` 返回 `404`；私有入口无令牌返回 `401`、非 `homelab` 令牌返回 `403`、撤销后返回 `401`。
4. **全周期真实演练**：用本人指定的测试事件执行「首次触发 → 重复到达 → 恢复 → 恢复后再次触发 + 迟到恢复重放 → 并存第二事件（无样本）」，核对 `/events` 与 `/messages/alerts` 的列表计数、详情时间线、持续时长和空曲线表现。
5. **跨端分别记录**：按规范分别记录 **桌面端（1440×900）**、**浏览器模拟（400×844）** 与 **iPhone 真机** 上的清单计数、详情时间线及返回原筛选状态的结果。

## 6. 本地隔离回归命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
npm --prefix backend run typecheck
node --test deploy/homelab-agent/collector.test.mjs
cd frontend && npm run typecheck && npm test -- src/test/live-life-homelab.test.jsx
```
