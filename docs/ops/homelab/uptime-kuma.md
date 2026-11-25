# Uptime Kuma 监测项掉线与恢复接入说明

本手册说明如何将本人已有的 Uptime Kuma（JSON Webhook）接入 Stone House 的 `POST /v1/ingest/homelab/uptime-kuma`，并在工作台 `/events`、`/messages/alerts` 与 `/events/:id` 中核对测试通知零事件、状态枚举语义、稳定 `monitor.id` 关联、时区与延迟处理以及单次 `down → up` 恢复。

## 2026-11-24 本机验收回执

Mac 本机模拟联调，随机回环端口接收合成 JSON Webhook，读写独立临时 SQLite。测试通知带 `heartbeat: null`、`monitor: null`，HTTP 200、`accepted: 0`；事件总数和待处理数均维持原值。

| 合成监测项 | 来源通知（北京时间） | `accepted` | 工作台读数 |
| --- | --- | --- | --- |
| `monitor.id = 17` | 12:30 DOWN、原样重发 | 1、0 | 待处理加 1；事件 `evt_01m865qxw90fz3qtmn3067k8sf` |
| 同一项 | 12:31 PENDING、MAINTENANCE | 0、0 | 保持待处理 |
| 同一项 | 12:36 UP（21 ms）、原样重发 | 1、0 | 同一事件恢复，待处理减 1。时间线为首次触发和已恢复，持续 6 分钟，仅一个延迟样本、趋势为空 |

私有入口无令牌 401、错误范围 403、撤销后 401；上报令牌读取列表 401，带有效令牌的公网 Host 经回环套接字验证为 404。

本机 Chrome 桌面 1440 × 900 与小屏模拟 400 × 844 的 `/events`、`/messages/alerts` 均显示同批 5 条已恢复事件和 0 条待处理，监测项详情显示「持续 6 分钟」。真实 Kuma 的通知按钮、实际监测目标的 down/up、私有路径及 iPhone 真机仍待补验。

## 1. 安全边界与私有入口

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/uptime-kuma` 始终返回 `404`（无论是否携带有效令牌）。
- **仅 `homelab` 范围独立令牌**：通过私有会话调用 `POST /v1/ingest-tokens` 签发仅授予 `scopes: ["homelab"]` 的独立令牌（建议命名为 `uptime-kuma`，与心跳/采样/Alertmanager 分开，便于单独撤销）。
  - 缺少令牌返回 `401`；
  - `health` / `footprints` 等非 `homelab` 令牌返回 `403 TOKEN_SCOPE`；
  - `homelab` 令牌不能读取 `/v1/homelab/events` 等个人数据（返回 `401`）；
  - 调用 `DELETE /v1/ingest-tokens/{id}` 撤销后，下一次 Webhook 立即返回 `401`。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：`http://localhost:5175/v1/ingest/homelab/uptime-kuma`
  2. **广州边缘主机**：经现有 `stonehouse-tunnel` 访问 `http://localhost:5175/v1/ingest/homelab/uptime-kuma`
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 隧道访问 `http://localhost:5175/v1/ingest/homelab/uptime-kuma`
  4. **其他内网/Homelab Uptime Kuma 实例**：须先由本人确认并建立专用私有隧道或获准内网通路至新加坡 `127.0.0.1:5175`，不可直连公网域名。

## 2. 上游 JSON 字段映射、状态枚举与时区口径

`POST /v1/ingest/homelab/uptime-kuma` 接收 Uptime Kuma 上游 `webhook.js` 发出的 `application/json` 负载（包含 `heartbeat`、`monitor`、`msg`），结果写入 `hl_events`（`source: "uptime_kuma"`），在 `/events` 与 `/messages/alerts` 共享同一份数据。

| Uptime Kuma 字段 | Stone House 映射与边界处理 |
| --- | --- |
| 测试通知（无 `heartbeat` 或无 `monitor`，或任一为 `null`） | 立即返回 `200 {"ok": true, "accepted": 0}`，**零事件创建**，不影响待处理计数。 |
| `heartbeat.status` | 严格按 Uptime Kuma 枚举处理：`0 = DOWN` 触发 `firing`；`1 = UP` 恢复 `resolved`；**`2 = PENDING`、`3 = MAINTENANCE` 及任意未知状态值均安全忽略并返回 `accepted: 0`**，绝不误报故障，也不会误关已有待处理事件。无未关闭事件时的孤立 `UP (1)` 亦返回 `accepted: 0`。 |
| `monitor.id` / `heartbeat.monitorID` / `monitor.name` | 优先使用稳定数字 ID（`monitor.id`，缺省时回退 `heartbeat.monitorID`），以 `uptime_kuma:monitor:<id>` 命名空间生成指纹。**两个同名但不同 `monitor.id` 的监测项完全隔离，互不混淆**；监测项在故障期间改名后，恢复通知仍按 `monitor.id` 精准关闭原事件。仅当两者皆缺省时才回退 `uptime_kuma:name:<name>`，与数字 ID 命名空间互不冲突。 |
| `heartbeat.time` / `localDateTime` / `timezoneOffset` | 1) 若 `heartbeat.time` 自带显式时区偏移（`Z` / `+HH:MM` / `-HH:MM`），直接解析；2) 否则优先组合 Uptime Kuma 的 `localDateTime` + `timezoneOffset`（避免把 Uptime Kuma 存为 UTC 的无后缀 `time` 误当北京时间导致 8 小时偏差）；3) 若仅存在 `time` 且带 `timezone`/`timezoneOffset` 元信息则按 UTC 解析，无任何时区元信息的最小负载回退 `+08:00`。工作台统一按北京时间（`+08:00`）入库并展示。 |
| `heartbeat.ping` | 仅接受有限且 `>= 0` 的数值，四舍五入展示为 `currentLabel`（如 `24 ms`），并记入 `custom:uptime_kuma.monitor_<id>.ping_ms` 采样序列；**`ping` 为 `null` 或缺省时保持 `null`，绝不伪造 `0 ms`**。少于 2 个真实采样点时 `trend` 严格为 `null`（不伪造曲线）；达到 2 个及以上真实采样点时自动展示真实 `ms` 延迟曲线。 |
| `heartbeat.msg` / `msg` | 优先取 `heartbeat.msg`，缺省回退顶层 `msg` 作为事件摘要与时间线详情（裁剪至 300 字符）。 |
| 上游敏感字段（`monitor.url`、`hostname`、`headers`、`basic_auth_pass` 等） | 仅提取 `monitor.id` 与 `monitor.name`，所有内网 URL、主机名、认证头与密码均不落盘、不返回。 |

## 3. Uptime Kuma 通知配置步骤与专用请求头示例

脱敏配置示例见 [`deploy/homelab-agent/uptime-kuma.webhook.example.json`](../../../deploy/homelab-agent/uptime-kuma.webhook.example.json)。

1. **签发独立 `homelab` 令牌**：在私有入口登录 Stone House，调用 `POST /v1/ingest-tokens`，设置 `name: "uptime-kuma"`、`scopes: ["homelab"]`，妥善保存一次性返回的 `shi_...` 令牌。
2. **新建 Webhook 通知**：在 Uptime Kuma 进入 **Settings → Notifications → Setup Notification**：
   - **Notification Type**：`Webhook`
   - **Friendly Name**：`Stone House Homelab（私有入口）`
   - **Post URL**：`http://localhost:5175/v1/ingest/homelab/uptime-kuma`（或指向新加坡 `127.0.0.1:5175` 的获准私有隧道本地端口）
   - **Request Body**：`application/json`（保持 Uptime Kuma 默认 JSON 负载，不要勾选自定义覆盖破坏 `heartbeat`/`monitor` 字段）
   - **Additional Headers**（启用后填入）：
     ```json
     {
       "Authorization": "Bearer <替换为仅 homelab 范围的令牌>",
       "Host": "localhost:5175"
     }
     ```
   - **Default enabled / Apply on all existing monitors**：均保持 **关闭**，先只绑定到单个隔离测试监测项。
3. **测试通知零事件核对**：点击 Uptime Kuma 的 **Test** 按钮：
   - 源端应收到 `HTTP 200`，响应体为 `{"ok": true, "accepted": 0}`；
   - 打开工作台 `/events` 与 `/messages/alerts`，确认 **零新增事件**、待处理计数无变化。

## 4. 隔离回归脱敏对照（Webhook 样本 ↔ 工作台事件）

以下为本地隔离内存库回归中验证过的脱敏映射样本（真实 Uptime Kuma 接入后按同一表格记录真实通知时刻、监测项 ID、工作台事件 ID 与待处理计数对照）：

| 场景 | 脱敏 `monitor.id` / 指纹 | `heartbeat.status` | 源端时间（折算 `+08:00`） | 延迟 `ping` | 关键核对结果 |
| --- | --- | --- | --- | --- | --- |
| 测试通知（无 `heartbeat`） | 无 | 无 | — | — | 返回 `accepted: 0`，零事件创建 |
| `PENDING` / `MAINTENANCE` | `monitor:42` | `2` / `3` | `14:00` | `35` | 安全忽略返回 `accepted: 0`，零事件创建且不误关已有事件 |
| 隔离目标 `down → dup → update → up` | `uptime_kuma:monitor:77` | `0 → 0 → 0 → 1 → 1` | `14:00`（`localDateTime +08:00`）→ `14:05`（`-05:00`）→ `14:12`（`localDateTime -05:00`） | `null → 840 → 42` | 重复 `down`/`up` 返回 `accepted: 0`；`null` 不伪造 `0 ms`；恢复后待处理计数回落、持续 12 分钟；`url`/`headers`/`basic_auth_pass` 零落盘 |
| 同名不同 `monitor.id` 隔离 | `uptime_kuma:monitor:101` 与 `monitor:202`（同名「内网探针」） | 双 `0` → 仅 `101` 恢复 `1`（且改名为「内网探针-A」） | `12:00` / `12:02` → `12:08` | `null` → `19` | 两条事件完全独立；仅 `101` 恢复（持续 8 分钟，单点 `ping` 不伪造趋势），`202` 保持待处理 |
| 恢复后新周期 + 迟到重放 | `uptime_kuma:monitor:303` | 第 1 周期 `12:00..12:10`；第 2 周期 `13:00..13:18` | 第 2 周期开启后重放 `12:10 UP` | `null → 31` / `null → 29` | 第 2 周期开启新 `evt_*` 与独立时间线；迟到 `12:10 UP` 返回 `accepted: 0`，未误关第 2 周期 |

## 5. 隔离目标 `down → up` 演练与三端核对清单

真实接通本人 Uptime Kuma 前，请按以下顺序确认与验收：

1. **确认实例版本、时区与私有连通方式**：确认本人已有 Uptime Kuma 的版本、服务器时区设置、隔离测试监测项名称与 `monitor.id`，以及到达新加坡 `127.0.0.1:5175` 的获准私有入口（新加坡本机 / 广州隧道 / 另建内网隧道）；首次真实接入前核对部署地区及当期平台条款。
2. **权限边界核对**：验证公网 `https://stonehousedesk.cn/v1/ingest/homelab/uptime-kuma` 返回 `404`；私有入口无令牌返回 `401`、错误范围返回 `403`、撤销令牌后返回 `401`。
3. **测试通知 + 隔离目标 `down → up` 演练**：
   - 点击 **Test** 确认 `accepted: 0` 且工作台零事件；
   - 让隔离测试监测项触发 1 次 `down`（受监控的工作台及生产依赖保持正常运行），核对 `/events` 与 `/messages/alerts` 待处理计数 `+1`、时间与延迟字段；
   - 恢复隔离测试监测项为 `up`，核对同一事件转为 `已恢复`、待处理计数回落、持续时长与源端一致；
   - 将真实环境、监测项脱敏 ID、源端与工作台时间对照记入交接记录。
4. **三端分别核对**：分别在 **桌面端（1440×900）**、**浏览器模拟（400×844）** 与 **iPhone 真机** 核对 `/events`、`/messages/alerts` 待处理计数回落、事件详情时间线与返回原筛选状态。

## 6. 本地隔离回归命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
npm --prefix backend run typecheck
```
