# Prometheus Alertmanager 告警与恢复接入说明

本手册说明如何将本人已有的 Prometheus Alertmanager（Webhook v4）接入 Stone House 的 `POST /v1/ingest/homelab/alertmanager`，并在工作台 `/events`、`/messages/alerts` 与 `/events/:id` 中核对单条告警状态、同组局部恢复、重复通知去重及新故障周期时间线。

## 2026-11-24 本机验收回执

Mac 本机模拟联调。向随机回环端口的 `POST /v1/ingest/homelab/alertmanager` 发送合成 v4 Webhook，同一临时 SQLite 记录同组两个独立指纹。下表为北京时间。

| 指纹 | 首次触发 → 恢复 | 工作台事件 ID | 局部恢复的读面 |
| --- | --- | --- | --- |
| `A` | 12:10 → 12:15 | `evt_01m865qxw6b6rnxdazqydncpw6` | 时间线包含首次触发与已恢复，持续 5 分钟 |
| `B` | 12:11 → 12:16 | `evt_01m865qxw6b6rnxdazqydncpw8` | A 恢复时 B 仍是待处理，仅有首次触发节点；12:16 才恢复 |

两条同时触发、整批重发、仅 A 恢复、混合批重发、B 恢复的 `accepted` 依次为 2、0、1、0、1，待处理数依次为 2、2、1、1、0。私有入口无令牌 401、错误范围 403、撤销后 401；上报令牌读取列表 401，带有效令牌的公网 Host 经回环套接字验证为 404。

**旧周期恢复重放。** A 的 12:10 周期在 12:15 已恢复，12:40 同指纹再次触发。12:50 重放旧周期的恢复通知，分别使用空缺的 `endsAt`、零值 `0001-01-01T00:00:00Z`、晚于新触发的 `12:46`。修复前这三种通知都误关当前事件；修复后三次独立 HTTP 实测均返回 200、`accepted: 0`，12:40 事件继续待处理。同周期的零值恢复时间仍可回退到接收时钟。复验命令为 `npm --prefix backend test -- test/alertmanager-cycle.test.ts test/homelab.test.ts test/domain-access.test.ts`，共 42 项通过。[跨周期回归](../../../backend/test/alertmanager-cycle.test.ts)

本机 Chrome 桌面 1440 × 900 与小屏模拟 400 × 844 的 `/events`、`/messages/alerts` 均显示同批 5 条已恢复事件和 0 条待处理，A、B 的详情分别显示「持续 5 分钟」。另一次演练让桌面「事件」与小屏「线上告警」同时停在待处理筛选。收到仅 A 恢复的 Webhook 后，两页自动从 A、B 两条变为只剩 B，待处理数从 2 降至 1。真实 receiver 的版本、规则与通知时间，以及 iPhone 真机回执仍待补验。

## 1. 安全边界与私有入口

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/alertmanager` 始终返回 `404`（无论是否携带有效令牌）。
- **仅 `homelab` 范围独立令牌**：通过私有会话调用 `POST /v1/ingest-tokens` 签发仅授予 `scopes: ["homelab"]` 的独立令牌（建议命名为 `alertmanager`，与心跳/采样/通用事件分开，便于单独撤销）。
  - 缺少令牌返回 `401`；
  - `health` / `footprints` 等非 `homelab` 令牌返回 `403 TOKEN_SCOPE`；
  - `homelab` 令牌不能读取 `/v1/homelab/events` 等个人数据（返回 `401`）；
  - 调用 `DELETE /v1/ingest-tokens/{id}` 撤销后，下一次 Webhook 立即返回 `401`。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：`http://localhost:5175/v1/ingest/homelab/alertmanager`
  2. **广州边缘主机**：经现有 `stonehouse-tunnel` 访问 `http://localhost:5175/v1/ingest/homelab/alertmanager`
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 隧道访问 `http://localhost:5175/v1/ingest/homelab/alertmanager`
  4. **其他内网/Homelab Alertmanager 实例**：须先由本人确认并建立专用私有隧道或获准内网通路至新加坡 `127.0.0.1:5175`，不可直连公网域名。

## 2. 字段映射、哨兵时间与状态机口径

`POST /v1/ingest/homelab/alertmanager` 接收 Alertmanager Webhook v4 JSON，逐条解析 `alerts[]`，结果写入 `hl_events`（`source: "alertmanager"`），在 `/events` 与 `/messages/alerts` 共享同一份数据。

| Alertmanager 字段 | Stone House 映射与边界处理 |
| --- | --- |
| `alerts[i].status` | **严格按单条告警自身的 `status`（`firing` / `resolved`）处理**，完全忽略外层组级 `status`。同一批次内组级为 `firing`、`alerts[0]` 为 `resolved`、`alerts[1]` 为 `firing` 时，仅恢复 `alerts[0]`，绝不误关 `alerts[1]`。 |
| `alerts[i].fingerprint` | 优先使用裁剪后的 `fingerprint`（按 `alertmanager:<fingerprint>` 命名空间隔离）。缺失或纯空白时，对排序后的 `labels` 键值对做 SHA-256 摘要（`labels:<16位摘要>`），既避免同组告警冲突，也不在数据库中落盘内网 IP 等原始标签值。 |
| `alerts[i].startsAt` / `endsAt` | `firing` 仅读取 `startsAt`；`resolved` 仅读取有效 `endsAt`。**对 Alertmanager 常见的 Go 零值哨兵 `0001-01-01T00:00:00Z`（或 `<= 1970-01-01` / 非法时间）显式过滤**：`firing` 绝不将其视为恢复时间；`resolved` 若缺失或为哨兵值，则回退服务端当前时钟，绝不写入 `0001-01-01` 或倒退到 `startsAt`。 |
| `labels.alertname` / `service` / `job` | `alertname` 映射 `metric`（及无 `annotations.summary` 时的标题回退）；`service ?? job` 映射 `service`。 |
| `annotations.summary` / `description` | `summary` 映射 `title`（空/纯空白时回退 `alertname`）；`description ?? summary` 映射 `summary`（恢复时传空不清空原摘要）。 |
| `labels/annotations.stonehouse_series`、`stonehouse_unit`、`labels.stonehouse_device` | 可选显式关联已有 `custom:` 趋势序列、单位与设备 `agent_key`。未配置 `stonehouse_series` 时 `trend` 严格为 `null`（空态，不伪造曲线）。 |
| 其他无关/敏感标签与 URL | `instance`、`generatorURL`、`externalURL`、`groupLabels`、`commonLabels` 及任意自定义敏感标签均不入库、不返回；同时建议在 Prometheus 侧通过 `alert_relabel_configs` 发送前主动剥离。 |

### 关键行为验证口径

1. **触发 → 重复通知 → 恢复**：
   - 首次 `firing` 创建 1 条待处理事件（`pending +1`），时间线记 `首次触发`。
   - `repeat_interval` 触发的重复 `firing`（相同 `startsAt` 且摘要/描述未变）幂等返回 `accepted: 0`，不重复递增待处理计数、不刷时间线；若 `description` 变化则追加 1 条 `状态更新`。
   - `send_resolved: true` 送达 `resolved` 后关闭对应事件（`pending -1`、`recovered +1`），按 `endsAt - startsAt` 计算持续时长，重复 `resolved` 返回 `accepted: 0`。
2. **同组局部恢复**：
   - 同一 `groupKey` 下两条告警同时触发，随后仅恢复其中一条时，Alertmanager 发出组级 `status: "firing"`、单条混合 `alerts[0].status = "resolved"` 与 `alerts[1].status = "firing"` 的批次；工作台只恢复 `alerts[0]`，`alerts[1]` 保持待处理。
3. **恢复后的新故障周期与迟到保护**：
   - 同一 `fingerprint` 恢复后以更晚的 `startsAt` 再次 `firing` 时，工作台开启全新的 `evt_*` 事件及独立时间线，完整保留旧已恢复事件。
   - 旧周期迟到的 `firing` 或 `resolved` 直接忽略（`accepted: 0`）。当恢复通知带有可解析的旧 `startsAt` 时，即使 `endsAt` 为零值、缺失或晚于当前周期的开始，也保留新周期的待处理状态。

## 3. 最小 Receiver 配置与源端标签清理

完整脱敏示例见 [`deploy/homelab-agent/alertmanager.receiver.example.yml`](../../../deploy/homelab-agent/alertmanager.receiver.example.yml)，关键配置项：

- 使用 `webhook_configs[].url: 'http://localhost:5175/v1/ingest/homelab/alertmanager'`（私有入口，自带 `Host: localhost:5175`）；
- 启用 `send_resolved: true`；
- 通过 `http_config.authorization.type: Bearer` 与 `credentials_file` 引用 `0600` 独立令牌文件，避免密钥明文写入配置；
- 通过 `route.routes[].matchers` 限定单条测试规则（如 `alertname="StoneHouseWebhookTest"`）；
- 在 Prometheus 的 `alerting.alert_relabel_configs` 中通过 `action: labeldrop` 发送前清理 `instance`、内网 IP、密钥类无关标签。

## 4. 隔离回归脱敏对照（Webhook 样本 ↔ 工作台事件）

以下为本地隔离内存库回归中验证过的脱敏映射样本（真实 Alertmanager 接入后按同一表格记录真实通知时刻、工作台事件 ID 与原端恢复对照）：

| 场景 | 脱敏 `fingerprint` | 组级 `status` / 单条 `status` | 源端时间（折算 `+08:00`） | 关键核对结果 |
| --- | --- | --- | --- | --- |
| 触发 → 重复 → 恢复 | `alertmanager:am-disk-high-01` | `firing`/`firing` → `resolved`/`resolved` | `14:00` 触发（`endsAt: 0001-01-01`）→ `14:15` 恢复 | 同内容重发 `accepted: 0`；描述更新记 1 条节点；恢复后待处理回落、持续 15 分钟；敏感标签与内网 URL 零落盘 |
| 零值恢复时间兜底 | `alertmanager:am-sentinel-ends` | `resolved`/`resolved` | `14:20` 触发，`endsAt: 0001-01-01T00:00:00Z` | 过滤 `0001-01-01` 哨兵，回退服务端时钟 `14:25`，持续 5 分钟 |
| 同组局部恢复（无 `fingerprint`） | `alertmanager:labels:<16位摘要>` × 2 | 组级 `firing`；`alerts[0]=resolved`、`alerts[1]=firing` | `12:00` 同组双触发；`12:08` 仅 Alpha 恢复 | 仅 Alpha 恢复（持续 8 分钟），Beta 保持待处理；即使组级为 `resolved` 也不覆盖 `firing` 项；数据库不存原始 `instance` IP |
| 新故障周期 + 迟到恢复 | `alertmanager:am-cycle-fp` | 第 1 周期 `12:00..12:10`；第 2 周期 `13:00..13:18` | 第 2 周期开启后重放 `12:10 resolved` | 第 2 周期生成新 `evt_*` 与独立时间线；迟到 `12:10 resolved` 返回 `accepted: 0`，未误关第 2 周期 |

## 5. 真实接入前需本人确认与跨端验收清单

1. **确认 Alertmanager 实例与私有连通方式**：确认本人已有 Alertmanager 的版本、部署主机、单条测试规则名称，以及如何经获准的私有入口到达新加坡 `127.0.0.1:5175`（新加坡本机 / 广州隧道 / 另建内网隧道）。同时核对所在部署地区与当期平台条款。
2. **签发独立 `homelab` 令牌并验证权限边界**：在私有会话创建仅 `["homelab"]` 范围令牌写入 `credentials_file`（`0600`）；验证公网域名返回 `404`、无令牌返回 `401`、错误范围返回 `403`、撤销后返回 `401`。
3. **源端真实演练**：按 `alertmanager.receiver.example.yml` 配置测试 receiver 后，执行「触发 → 重复通知 → 恢复 → 同组两条告警仅恢复一条 → 恢复后再次触发新周期」，在交接记录中记下真实 Alertmanager 通知时刻、工作台 `evt_*` ID 与原端恢复对照。
4. **跨端分别验收**：分别在 **桌面端（1440×900）**、**浏览器模拟（400×844）** 与 **iPhone 真机** 核对 `/events`、`/messages/alerts` 的待处理计数回落、事件详情时间线与返回原筛选状态。

## 6. 本地隔离回归命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
npm --prefix backend run typecheck
```
