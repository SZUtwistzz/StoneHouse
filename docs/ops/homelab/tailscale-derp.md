# Homelab Tailscale 与 DERP 节点状态上报接入说明

本手册说明如何将本人 tailnet 中已允许读取的节点状态，通过零依赖采集器在采集端本地清洗后上报至 Stone House 的 `POST /v1/ingest/homelab/network`（仅写 `tailnet`，完整保留已有 `paths` 条目），并在 `/tailscale`（`GET /v1/homelab/tailnet`）核对节点连接方式、中继地区、最近握手与停报陈旧状态。

## 1. 安全边界、私有入口与敏感字段隔离

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/network` 始终返回 `404`（即使携带有效令牌）。采集器内置拒绝向公网域名或携带公网 `Host` 头发送令牌的保护。
- **仅 `homelab` 范围独立令牌**：在私有工作台会话通过 `POST /v1/ingest-tokens` 签发仅授予 `scopes: ["homelab"]` 的独立令牌（写入 `0600` 权限文件，不写入日志或标准输出）：
  - 缺少令牌返回 `401`；
  - `health` / `footprints` 等非 `homelab` 范围令牌返回 `403 TOKEN_SCOPE`；
  - `homelab` 令牌不能读取 `/v1/homelab/tailnet` 等个人数据（返回 `401`）；
  - 通过 `DELETE /v1/ingest-tokens/{id}` 撤销后，下一次上报立即返回 `401`。
- **绝对不上报的敏感信息（全部留在采集端本地）**：
  - `TailscaleIPs`、`CurAddr`、`Addrs` 等一切 IPv4/IPv6 地址与端口；
  - `DNSName`、`CurrentTailnet.Name`、`MagicDNSSuffix`（如 `*.ts.net`）；
  - `User`、`LoginName`、`DisplayName`、`PublicKey`（`nodekey:...`）及原始 `tailscale status --json` 全文。
  - 采集器检查 `key`、`deviceKey`、`name`、`relayRegion` 和 `pathLabel` 中的 IP、账号、tailnet 域名和节点公钥。自动获取的主机名含完整域名、邮箱或 IP 时使用稳定的替代显示名。后端 Zod schema 剥离非白名单字段。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：`http://127.0.0.1:5175/v1/ingest/homelab/network`
  2. **广州边缘主机**：经现有常驻 `stonehouse-tunnel` 访问 `http://127.0.0.1:5175/v1/ingest/homelab/network`
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 的 SSH 隧道访问 `http://127.0.0.1:5175/v1/ingest/homelab/network`
  4. **其他已入网采集端**：需先由本人确认并建立获准的私有隧道至新加坡 `127.0.0.1:5175`，不可直连公网域名。

## 2. 本机 CLI 版本核对与 `tailscale status --json` 转换口径

本机已执行只读 `tailscale version` 核对（未读取或导出任何真实 tailnet 节点信息）：

- 本机 CLI 路径：`/usr/local/bin/tailscale`
- 客户端版本：`1.104.4`（`long version: 1.104.4-t938213198-gd38c96d6a`，`go1.27.3`）

### 当前连接与可选/归属中继地区的区分

在 `tailscale status --json` 中，`Peer[pubKey].Relay` 表示该节点的**归属/可选 DERP 地区**（Home DERP），即使该节点当前处于直连（`CurAddr` 非空）或离线（`Online: false`），`Relay` 字段也往往有值。采集器严格按以下规则区分，绝不把归属 DERP 误报为当前中继：

| `tailscale status --json` 条件 | 上报 `connection` | 上报 `relayRegion` | 上报 `pathLabel` | 说明 |
| --- | --- | --- | --- | --- |
| `BackendState !== "Running"` 或 `Online === false` | `offline` | **省略**（后端存 `NULL`） | `离线` | 离线时不展示归属 DERP |
| `Online === true` 且 `CurAddr` 非空 | `direct` | **省略**（后端存 `NULL`） | `直连点对点`（或配置 `directPathLabel`） | `CurAddr` 仅在本地用于判断直连，地址本身绝不上报 |
| `Online === true`、`CurAddr` 为空、`Active === true` 且 `Relay` 非空 | `relay` | 映射地区名（如 `香港`、`新加坡`） | `DERP 香港` | 已证实当前走该 DERP 中继 |
| `Online === true`、`CurAddr` 为空、`Active === false` 且 `Relay` 非空 | `relay` | 映射地区名（如 `新加坡`） | `DERP 新加坡（归属中继）` | 在线但当前无活跃隧道，明确标出为归属中继 |
| `Online === true`、`CurAddr` 与 `Relay` 均为空 | `relay` | **省略** | `DERP（地区未知）` | 在线但缺少可证实中继地区 |

### 其他字段与数据完整性约定

| 项目 | 当前后端与采集器口径 |
| --- | --- |
| 稳定非敏感节点键（`tailnet[].key`） | 优先使用配置文件 `nodes` 中本人指定的稳定键（如 `ts-mac`、`ts-iphone`）；未显式映射的节点按 `ts-<sha256(ID)[:12]>` 生成稳定非敏感键，不暴露节点 ID 或公钥。 |
| 关联设备（`deviceKey`） | 可选匹配 `hl_devices.agent_key`；匹配成功时 `/tailscale` 卡片显示「查看设备」入口，未匹配时为 `null`。 |
| 延迟（`latencyMs`） | 标准 `tailscale status --json` **不提供**对端实测 RTT；默认缺数据时**省略 `latencyMs`**，后端存为 `NULL`，`/tailscale` 返回 `latencyLabel: null` 并显示「暂无延迟采样」，**绝不伪造 `0 ms`**。当配置开启 `probeLatency: true` 时，采集器在本地对已映射对端执行 `tailscale ping -c 1`（目标 IP 仅留在采集端内存，绝不上报）并上报真实实测 RTT；开启 `probeOfflineNodes: true` 时可对控制面误报离线的移动节点进行按需可达性核验。 |
| 最近握手（`lastHandshakeAt`） | 自动过滤 Go 零值时间（`0001-01-01T00:00:00Z` 或早于 1971 年）与无时区时间；缺数据时省略，`/tailscale` 显示「未知」。 |
| 仅写 `tailnet` 保留 `paths` | 采集器上报体仅含 `{ at, tailnet }`，不含 `paths`。后端首次收到真实 `tailnet` 时仅清理 `hl_tailnet_nodes` 中 `is_demo = 1` 的演示行，**绝不触碰 `hl_network_paths` 或其延迟样本**。 |
| 旧样本防回卷 | 当实报节点（`is_demo = 0`）已有更新的 `updated_at` 时，更早时间戳 `at < prev.updated_at` 的重放样本不会覆盖最新连接状态、路径文案或名称。 |
| 失联后的陈旧状态（stale） | 采集端停止上报后，`/tailscale` 保留最后一次实测快照，同时 `updatedLabel` 与 `lastHandshakeLabel` 随服务端时钟真实推进（`0 秒前` → `30 秒前` → `10 分钟前` → 具体北京时间如 `15:05`），明确反映数据已陈旧。 |

## 3. 零依赖采集器用法

复制样例配置 [`deploy/homelab-agent/tailscale-derp.config.example.json`](../../../deploy/homelab-agent/tailscale-derp.config.example.json)，按本人节点填写 `nodes` 映射（可选设置 `allowOnlyMappedNodes: true` 仅上报白名单节点）与 `derpRegions` 自定义地区名：

```sh
# 1. 使用脱敏 status JSON 样例干跑验证转换与脱敏结果（不发送请求、不读令牌）
node deploy/homelab-agent/tailscale-derp.mjs \
  --config /etc/stonehouse-homelab/tailscale-derp.json \
  --input ./sanitized-status.json \
  --dry-run

# 2. 在本人指定且已入网的采集端干跑本机 tailscale status --json（确认输出无任何 IP/域名/公钥）
node deploy/homelab-agent/tailscale-derp.mjs \
  --config /etc/stonehouse-homelab/tailscale-derp.json \
  --dry-run

# 3. 执行单次上报并核对脱敏回执
node deploy/homelab-agent/tailscale-derp.mjs \
  --config /etc/stonehouse-homelab/tailscale-derp.json \
  --once

# 4. 常驻轮询运行（按 intervalSeconds 定时采集上报）
node deploy/homelab-agent/tailscale-derp.mjs \
  --config /etc/stonehouse-homelab/tailscale-derp.json
```

## 4. 隔离回归对照样本（转换器 ↔ 工作台 `/v1/homelab/tailnet`）

当前生产 `/tailscale` 真实节点数为 **0**；以下状态均在本地隔离内存库与脱敏 `tailscale status --json` 样例上完成自动化回归验证（尚未采真机节点，真机接入后按同表补录个人终端与工作台实测对照）：

| 场景 / 状态 | 证据类型 | 采集端脱敏输入特征 | 工作台 `/v1/homelab/tailnet` 结果 | `paths` 保留状态 |
| --- | --- | --- | --- | --- |
| 直连节点（`direct`） | 隔离样例 | `Online: true`, `CurAddr` 非空, `Relay: "sin"`（归属）, `LastHandshake` 18 秒前 | `connection: "direct"`, `pathLabel: "直连点对点"`, `lastHandshakeLabel: "18 秒前"`, `latencyLabel: null`（无 `relayRegion`、无 IP） | 已有 `main` / `proxy` 完好保留 |
| 活跃中继（`relay`） | 隔离样例 | `Online: true`, `CurAddr: ""`, `Active: true`, `Relay: "hkg"` | `connection: "relay"`, `pathLabel: "DERP 香港"`, `relayRegion` 内部存 `香港` | 完好保留 |
| 在线归属中继（`relay`） | 隔离样例 | `Online: true`, `CurAddr: ""`, `Active: false`, `Relay: "sin"`, `LastHandshake: "0001-01-01T00:00:00Z"` | `connection: "relay"`, `pathLabel: "DERP 新加坡（归属中继）"`, `lastHandshakeLabel: null` | 完好保留 |
| 离线节点（`offline`） | 隔离样例 | `Online: false`, `Relay: "tok"`, `HostName` 含 IP | `connection: "offline"`, `pathLabel: "离线"`, `lastHandshakeLabel: null`, `latencyLabel: null`（IP 自动替换为安全名） | 完好保留 |
| 旧样本重放 | 隔离样例 | `15:05` 更新后重放 `15:02` 离线样本 | 最新 `15:05` 状态未回卷 | 完好保留 |
| 停报陈旧（stale） | 隔离样例 | `15:05` 后停报，时钟推进至 `15:05:30` / `15:15` / `17:00` | `updatedLabel` 依次显示 `30 秒前` → `10 分钟前` → `15:05` | 完好保留 |

## 5. 真实接入前需本人确认与三端核对清单

1. **指定已入网采集端并核对本机输出**：确认由哪一台已登录本人 tailnet 的主机运行 `tailscale-derp.mjs`（如个人 Mac、广州节点或家庭主机），在该机执行 `tailscale version` 与本地 `--dry-run`，逐项核对：
   - 实际可见节点数与 `tailscale status` 终端输出一致；
   - 节点键、显示名、直连/活跃中继/归属中继/离线状态准确，且输出 JSON 中不含任何 `100.x` IP、局域网/公网 IP、`.ts.net` 域名、账号邮箱或 `nodekey:`。
2. **核对当期平台条款与数据边界**：确认仅读取本人账号在 tailnet 内获准查看的节点状态，只将脱敏后的状态摘要存至新加坡私有工作台，不涉及新增第三方服务商或额外权限。
3. **确认获准私有入口与仅 `homelab` 令牌**：确认采集端通往新加坡 `127.0.0.1:5175` 的私有路径；签发仅 `["homelab"]` 范围的独立令牌写入 `0600` 文件；核对公网 `https://stonehousedesk.cn/v1/ingest/homelab/network` 返回 `404`、错误范围返回 `403`、撤销后返回 `401`。
4. **首轮真实上报与陈旧演练**：运行 `--once` 后在 `/tailscale` 核对真实可见节点数、计数（直连/中继/离线）、延迟缺省显示及 `/routes` 原有通路未受影响；暂停采集器数分钟核对 `最近更新` 陈旧提示。
5. **三端分别记录核对结果**：按约定分别记录 **桌面端（1440×900）**、**浏览器模拟（400×844）** 与 **iPhone 真机** 上 `/tailscale` 的节点列表、连接状态标签、握手/延迟缺省展示及关联设备跳转。

## 6. 本地隔离复验命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
npm --prefix backend run typecheck
node --test deploy/homelab-agent/*.test.mjs
```

## 7. 2026-11-24 本机合成节点回执

在 Mac 上将四个合成节点交给 `tailscale-derp.mjs --input ... --dry-run` 转换，经同一 CLI 向随机回环端口上报转换结果，再用所有者会话查看 `GET /v1/homelab/tailnet`。工作台使用独立临时 SQLite。采集器在此轮只读合成文件，未调用真实 Tailscale 客户端。

| 合成状态 | 工作台路径文案 | 延迟 |
| --- | --- | --- |
| 在线、有直连地址，同时有归属中继 | 直连点对点 | 空 |
| 在线、活跃中继 | DERP 香港 | 空 |
| 在线、无活跃隧道、有归属中继 | DERP 新加坡（归属中继） | 空 |
| 离线、曾有归属中继 | 离线 | 空 |

上报返回 HTTP 200、`accepted: 4`。相同报文重放后仍为 4 个节点（直连 1、中继 2、离线 1）；再为直连节点送入 1 分钟前的离线状态，最新状态仍为直连。该过程保留了通路的 3 个历史采样。转换输出与工作台结果均未出现合成的 IP、公钥、域名、账号和原始设备 ID。

修复后另走一次正常 CLI，输入无手工映射的压缩 IPv6、带端口的 IPv6、邮箱及完整域名四种主机名，并将清洗结果实际写入临时工作台。四个原值在干跑输出、查询结果及节点存储行中均无命中。对上述五个上报字段及两个配置标识符，分别输入 IPv6、节点公钥、tailnet 域名、IPv4 和邮箱，35 次均在上报前拒绝，错误日志无原值。普通点分业务键可继续使用。另用损坏的输入和返回错误的合成 CLI 检查日志，均保留失败回执，原文片段与子进程标准错误未进入日志。

同一回环服务上，缺令牌或撤销后上报均返回 401，错误范围返回 403，机器令牌读取节点列表返回 401，公网 Host 请求头返回 404。以上为合成来源的本机端到端集成证据。本人 tailnet 的可见节点数、真实连接状态、桌面和手机浏览器画面、iPhone 真机结果仍待核对。首次实采需要所有者指定已入网采集端、允许展示的节点和私有通路。[11 月 24 日生产盘点](../production-status.md)
