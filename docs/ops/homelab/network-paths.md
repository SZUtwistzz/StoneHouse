# Homelab 路由与代理通路状态上报接入说明

本手册说明如何将本人已有的家庭路由、出口网关或代理分流通路状态通过最小零依赖采集器上报至 Stone House 的 `POST /v1/ingest/homelab/network`（仅写 `paths`，保留已有 `tailnet` 条目），并在 `/routes`（`GET /v1/homelab/network`）只读页核对出口状态、通路延迟趋势、异常恢复与陈旧数据表现。

## 1. 安全边界与私有入口

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/network` 始终返回 `404`（即使携带有效令牌）。采集器内置拒绝向公网域名或携带公网 `Host` 头发送令牌的保护。
- **仅 `homelab` 范围独立令牌**：通过私有工作台会话调用 `POST /v1/ingest-tokens` 签发仅授予 `scopes: ["homelab"]` 的独立令牌（写入 `0600` 权限文件，不写入日志或标准输出）：
  - 缺少令牌返回 `401`；
  - `health` / `footprints` 等非 `homelab` 范围令牌返回 `403 TOKEN_SCOPE`；
  - `homelab` 令牌不能读取 `/v1/homelab/network` 等个人数据（返回 `401`），也不能写入 `health` 或 `footprints`（返回 `403`）；
  - 通过 `DELETE /v1/ingest-tokens/{id}` 撤销后，下一次上报立即返回 `401`。
- **只上报显示所需字段**：工作台与 `/routes` 页面只接收并展示 `key`、`name`、`role`、`isExit`、`status`、实测 `latencyMs` 与带时区时间 `at`；路由器地址、内网 IP、代理配置、请求头和代理凭据全部留在采集端本地，绝不发往工作台。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：`http://127.0.0.1:5175/v1/ingest/homelab/network`
  2. **广州边缘主机**：经现有常驻 `stonehouse-tunnel` 访问 `http://127.0.0.1:5175/v1/ingest/homelab/network`
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 的 SSH 隧道访问 `http://127.0.0.1:5175/v1/ingest/homelab/network`
  4. **家庭软路由 / 内网监测机**：需先由本人确认并建立单独的私有隧道或获准内网通路至新加坡 `127.0.0.1:5175`，不可直连公网域名。

## 2. 字段口径、重放保护、未知延迟与陈旧数据表现

`POST /v1/ingest/homelab/network` 同时支持 `paths` 与 `tailnet` 两个数组字段。本任务仅写 `paths`（请求体不含 `tailnet` 或为空数组），后端与采集器均保证不会清空或改动已有的 `tailnet` 节点记录。

| 项目 | 当前后端与前端口径 |
| --- | --- |
| 稳定通路键（`paths[].key`） | 匹配 `^[A-Za-z0-9_.:-]{1,64}$`（如 `main`、`proxy`、`campus`），长期固定不变，用于定位同一通路及延迟序列 `path:<key>:latency_ms`。 |
| 展示字段（`name` / `role` / `isExit`） | `name` 为 1–40 字符非空白名称；`role` 为 0–60 字符用途说明（如「家庭出口网关」「分流策略通道（只读）」，省略时更新保留已有角色）；`isExit` 标识当前出口通路（`/routes` 顶部「出口状态」卡）。 |
| 通路状态（`status`） | `ok`（正常）、`degraded`（波动 / 慢）、`down`（中断 / 不可用）。支持从正常 → 慢 → 不可用 → 恢复的完整流转。 |
| 实测延迟（`latencyMs`） | 非负数字（单位 `ms`）。当通路不可用或探针无法测得延迟时**省略该字段**（或在采集端输入中传 `null` 由归一化器省略），后端存为 `NULL`，`GET /v1/homelab/network` 返回 `latencyMs: null`、`latencyLabel: null`，前端显示「暂无采样」，**绝不伪造 `0` 或 `0 ms`**，也不会向 `hl_samples` 写入 `0` 点。 |
| 带时区时间（`at`） | 带显式时区偏移的 RFC 3339 / ISO 8601 时间（如 `+08:00`、`Z`、`-05:00`）；无时区偏移返回 `400`。后端按 Unix 毫秒入库，趋势点统一折算为北京时间（`+08:00`）。 |
| 旧样本重放 / 迟到到达 | 当实报通路（`is_demo = 0`）已有更新的 `updated_at` 时，更早时间戳 `at < prev.updated_at` 的重放样本**不会回卷** `hl_network_paths` 的最新状态、延迟、名称、角色或出口归属；但若该历史样本携带 `latencyMs`，仍会幂等写入 `hl_samples`（`path:<key>:latency_ms`），在近 1 小时趋势图中按时间升序呈现，同刻重复样本按 `(owner_id, series, ts)` 自动去重。 |
| `tailnet` 保留 | 仅上报 `paths` 时，后端完全不修改 `hl_tailnet_nodes` 表，同接口中已有的 Tailscale 节点与计数完整保留。 |
| 停报后的陈旧数据（stale） | 停止上报后，`/routes` 保留最后一次实测快照与近 1 小时历史趋势，同时 `updatedLabel` 随服务端时钟真实推进（`0 秒前` → `30 秒前` → `10 分钟前` → 具体北京时间如 `15:15` / `昨天 15:15`），明确提示数据已陈旧；超过 14 天（`SAMPLE_RETENTION_MS`）的历史样本由 `sweepHomelab` 自动清理。 |

## 3. 最小上报方式

### 方式 A：零依赖独立通路探测 CLI（推荐）

复制样例配置 [`deploy/homelab-agent/network-paths.config.example.json`](../../../deploy/homelab-agent/network-paths.config.example.json)，支持三类本地探测且全部地址/凭据仅留采集端：

- `ping`：调用本机 `ping -c 1` 探测家庭主路由或内网网关（解析实测 RTT；若仅通但无 RTT 则省略 `latencyMs`，失败标为 `down`）。
- `http`：探测本机或内网代理健康/版本接口（支持 `headers`、`expectedStatus`、`timeoutMs`、`degradedMs`，请求头与 URL 绝不上传）。
- `tcp`：探测本机或内网代理/回程端口连通性与建连耗时（`host`、`port`、`timeoutMs`、`degradedMs`）。

```sh
# 1. 探测已配置目标并检查脱敏负载（不向工作台上报，不读取上报令牌）
node deploy/homelab-agent/network-paths.mjs --config /etc/stonehouse-homelab/network-paths.json --dry-run

# 2. 发送单次通路状态并核对脱敏回执
node deploy/homelab-agent/network-paths.mjs --config /etc/stonehouse-homelab/network-paths.json --once

# 3. 重放指定历史 JSON 样本（用于验证旧样本不回卷最新状态、趋势按时间插入）
node deploy/homelab-agent/network-paths.mjs --config /etc/stonehouse-homelab/network-paths.json --input ./replay-paths.json

# 4. 常驻轮询运行（按 intervalSeconds 定时探测上报）
node deploy/homelab-agent/network-paths.mjs --config /etc/stonehouse-homelab/network-paths.json
```

### 方式 B：复用现有心跳代理 `agent.mjs`

在 [`deploy/homelab-agent/config.example.json`](../../../deploy/homelab-agent/config.example.json) 同级配置中追加可选字段 `networkPaths`（及可选 `networkEndpoint`，默认自动推导同私有主机的 `/v1/ingest/homelab/network`），即可与设备心跳共用进程与 `homelab` 令牌。

### 方式 C：最小 `curl` 上报（只写 `paths`）

```sh
curl -sS -X POST http://127.0.0.1:5175/v1/ingest/homelab/network \
  -H 'Host: localhost:5175' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $(cat /etc/stonehouse-homelab/token)" \
  -d '{
    "at": "2026-11-21T15:00:00+08:00",
    "paths": [
      { "key": "main", "name": "主路由", "role": "家庭出口网关", "isExit": false, "status": "ok", "latencyMs": 11 },
      { "key": "proxy", "name": "代理服务", "role": "分流策略通道（只读）", "isExit": true, "status": "ok", "latencyMs": 36 },
      { "key": "campus", "name": "校园网回程", "role": "学术资源通道", "isExit": false, "status": "ok" }
    ]
  }'
```

## 4. 隔离回归对照样本（监测端 ↔ 工作台 `/v1/homelab/network`）

以下为本地隔离内存库自动化回归验证的关键阶段对照（真实探测目标接入后按同一表格记录实测回执）：

| 时刻（折算 `+08:00`） | 监测端上报（脱敏） | 工作台出口状态（`exit`） | 通路列表与趋势结果 | `tailnet` 保留状态 |
| --- | --- | --- | --- | --- |
| `15:00:00+08:00` | `main: ok 11ms`、`proxy(出口): ok 36ms`、`campus: ok (无延迟)` | `代理服务 · 正常 · 36 ms` | `demo: false`；`campus` 延迟为 `null`（显示「暂无采样」，非 `0`） | 已有 `ts-home-gw` 等节点完好保留 |
| `15:05:00+08:00`（原 `07:05:00Z`） | `proxy(出口): degraded 185ms` | `代理服务 · 波动 · 185 ms` | `proxy` 状态转为「波动」，趋势记录 `15:05 -> 185` | 完好保留 |
| `15:10:00+08:00` | `proxy(出口): down (省略延迟)` | `代理服务 · 中断 · 暂无采样` | `latencyMs: null`，趋势不写入 `0 ms` 伪点 | 完好保留 |
| `15:15:00+08:00`（原 `02:15:00-05:00`） | `proxy(出口): ok 39ms` | `代理服务 · 正常 · 39 ms` | 恢复「正常」，趋势记录 `15:15 -> 39` | 完好保留 |
| 重放 `15:02` / `15:08` 旧样本 + `07:15:00Z` 重复 | `15:02` 报 `proxy: down` 与 `main(出口): ok 95ms`；`15:08` 报 `proxy: degraded 240ms` | 仍为 `代理服务 · 正常 · 39 ms`（未回卷、未被劫持） | `proxy` 趋势按序含 `15:00(36) → 15:05(185) → 15:08(240) → 15:15(39)`，无重复点 | 完好保留 |
| 停报后时钟推进至 `15:15:30` / `15:25` / `17:00` | 无新上报 | 保留最后快照 | `updatedLabel` 依次显示 `30 秒前` → `10 分钟前` → `15:15` | 完好保留 |

## 5. 真实接入前需本人确认与三端核对清单

1. **确认真实探测目标与采集位置**：确认本人希望在 `/routes` 展示哪几条真实通路（如家庭主路由、代理服务、校园网回程）、各自的稳定 `key` / `name` / `role` / `isExit`、探测方式（`ping` / `http` / `tcp`）及慢阈值 `degradedMs`；核对所有设备地址、配置和代理凭据仅留在采集端本地。
2. **确认私有入口与独立 `homelab` 令牌**：确认采集端通过哪条获准私有入口到达新加坡 `127.0.0.1:5175`（新加坡本机 / 广州 `stonehouse-tunnel` / Mac 隧道 / 另建内网私有隧道）；在私有会话签发仅 `["homelab"]` 范围令牌并写入 `0600` 文件；核对公网 `https://stonehousedesk.cn/v1/ingest/homelab/network` 返回 `404`、错误范围返回 `403`、撤销后返回 `401`。
3. **运行基线与异常恢复演练**：先用 `--dry-run` 核对无任何 IP/凭据泄露，再运行 `--once` 上报真实通路并记录最后更新时间；对指定测试目标演练「正常 → 慢（`degraded`）→ 不可用（`down`，延迟留空）→ 恢复（`ok`）」及 `--input` 旧样本重放，核对监测端与 `/routes` 状态/延迟一致且已有 `tailnet` 条目未受影响。
4. **停报陈旧数据核对**：暂停采集器超过数分钟，核对 `/routes` 的「最近更新」如实反映停报时长，恢复上报后及时刷新。
5. **三端分别记录核对结果**：按约定分别记录 **桌面端（1440×900）**、**浏览器模拟（400×844）** 与 **iPhone 真机** 上 `/routes` 的出口状态、通路延迟趋势与只读边界表现。

## 6. 本地隔离回归命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
npm --prefix backend run typecheck
node --test deploy/homelab-agent/*.test.mjs
cd frontend && npm run typecheck && npm test -- src/test/live-life-homelab.test.jsx
```

## 7. 2026-11-24 本机回环探针回执

在 Mac 上让 `network-paths.mjs --once` 探测可控 HTTP 服务。探针与工作台各用一个随机回环端口，工作台使用临时 SQLite 和本次签发的独立令牌。每次上报后用所有者会话读取 `GET /v1/homelab/network`，逐条比对出口与通路列表。

| 北京时间 | 目标行为 | 采集端与工作台一致的结果 | 趋势点数 |
| --- | --- | --- | --- |
| 14:56:11 | 正常响应 | 正常，6 ms | 1 |
| 14:56:12 | 延迟响应，超过 180 ms 阈值 | 波动，336 ms | 2 |
| 14:56:13 | 目标主动断开连接 | 中断，延迟为空 | 2 |
| 14:56:14 | 恢复响应 | 正常，6 ms | 3 |

四次上报均返回 HTTP 200、`accepted: 1`。用 `--input` 重放恢复记录及较早的慢记录后，最新状态仍为正常、6 ms，趋势仍有 3 点。四个既有合成 tailnet 节点状态一致。干跑输出与工作台通路行均未含探测目标地址和合成请求头标记。

同一回环服务上，缺令牌返回 401，错误范围返回 403，机器令牌读取通路页数据返回 401；切换为公网 Host 请求头返回 404，撤销后再上报返回 401。以上为本机端到端集成实测。生产通路的最近上报时间、桌面和手机浏览器画面、iPhone 真机结果仍待实际接入。所有者需指定通路、探测目标、慢阈值、采集位置及其已有私有入口。[11 月 24 日生产盘点](../production-status.md)
