# Homelab 设备心跳与本机应用接入说明

本手册说明如何将一台**本人指定的主机**及**获准的本机应用**通过最小采集器接入 Stone House 的「设备」（`/devices`、`/devices/:id`）与「应用」（`/apps`），并覆盖私有入口、令牌隔离、本机原生工具对数、故障与离线恢复验收、安装与停用步骤。

## 1. 安全边界与私有入口

- **公网域名屏蔽机器上报**：`https://stonehousedesk.cn/v1/ingest/homelab/heartbeat` 始终返回 `404`（即使携带有效令牌）。采集器内置拒绝向公网域名发送令牌的保护。
- **仅 `homelab` 范围令牌**：上报令牌通过 `POST /v1/ingest-tokens` 仅授予 `scopes: ["homelab"]`。该令牌只能写入 Homelab 上报接口，无法读取 `/v1/homelab/devices` 等个人数据，也不能写入 `health` 或 `footprints`（返回 `403 TOKEN_SCOPE`）。撤销令牌后下一次上报立即返回 `401`。
- **已有且获准的私有入口**（均要求 `Host: localhost:5175`）：
  1. **新加坡云主机本机**：直接访问 `http://127.0.0.1:5175/v1/ingest/homelab/heartbeat`（`Host: localhost:5175`），无需额外隧道。
  2. **广州边缘主机**：经现有常驻 `stonehouse-tunnel` 访问 `http://127.0.0.1:5175/v1/ingest/homelab/heartbeat`（`Host: localhost:5175`）。
  3. **个人 Mac**：经 `./deploy/open-workbench.sh` 的 SSH 隧道访问 `http://127.0.0.1:5175/v1/ingest/homelab/heartbeat`（`Host: localhost:5175`）；合盖或关闭隧道后停止上报，超过 5 分钟自动进入离线状态。
  4. **其他内网/Homelab 主机**：需先经本人确认并建立单独的私有隧道或内网通路至新加坡 `127.0.0.1:5175`，不可直连公网域名。
- **不采集敏感地址**：`apps[].portLabel` 仅写描述性标签（如 `本机回环 HTTP`、`内网反代`），不上报真实 IP、凭证或内网敏感 URL。
- **按设备能力留空**：未开启或本机无法取得的 CPU / 内存 / 磁盘字段直接省略，工作台显示 `—` / `暂无数据`，不伪造 `0`。

## 2. 签发仅 `homelab` 范围令牌

先通过私有工作台会话（例如在 Mac 开启 `./deploy/open-workbench.sh` 后，使用 `http://localhost:5175` 的已登录会话 Cookie，或在新加坡本机临时私有会话）签发独立令牌：

```sh
# 1. 登录私有工作台（密码由交互或安全方式读取，勿写入 shell 历史）
# 2. 签发仅 homelab 范围的上报令牌（token 只在首次 201 响应返回一次）
curl -sS -X POST http://127.0.0.1:5175/v1/ingest-tokens \
  -H 'Host: localhost:5175' \
  -H 'Content-Type: application/json' \
  -H "Cookie: sh_mail_session=<你的私有会话Cookie>" \
  -H "Idempotency-Key: homelab-agent-$(date +%Y%m%d%H%M%S)" \
  -d '{"name":"<主机名称> Homelab Agent","scopes":["homelab"]}'
```

将返回的 `token`（`shi_...`）单独写入权限为 `0600` 的文件，例如：
- Linux：`/etc/stonehouse-homelab/token`
- macOS：`~/.config/stonehouse-homelab/token`

```sh
install -d -m 0700 /etc/stonehouse-homelab
umask 077 && printf '%s\n' '<shi_token>' > /etc/stonehouse-homelab/token
chmod 0600 /etc/stonehouse-homelab/token
```

撤销该令牌：

```sh
curl -sS -X DELETE "http://127.0.0.1:5175/v1/ingest-tokens/<token_id>" \
  -H 'Host: localhost:5175' \
  -H "Cookie: sh_mail_session=<你的私有会话Cookie>"
```

## 3. 配置与干跑（Dry-Run）

复制样例配置 [`deploy/homelab-agent/config.example.json`](../../../deploy/homelab-agent/config.example.json)：

- `device.key`：稳定设备键（`^[A-Za-z0-9_.:-]{1,64}$`，后续不要随意更改，否则会新建另一台设备）。
- `device.kind`：`desktop` | `laptop` | `phone` | `server` | `other`。
- `intervalSeconds`：建议 `60`（后端离线阈值为 `5 分钟`，即 `300 秒`）。
- `metrics`：`cpu`、`memory` 默认开启；单盘设备用 `diskPath`（例如 `"/"`），多卷主机（如新加坡系统盘 + 双 LUKS 加密卷）改用 `diskPaths`（`[{ id, name, path }]`，自动按文件系统 `dev` 去重，跳过尚未解锁挂载的目录），不需要磁盘容量时设为 `null` 留空。Windows 采集器自动采集全部本地固定磁盘（`DriveType=3`），并过滤 GameViewer/Parsec 等虚拟显示适配器优先上报真实独显。
- `apps[]`：仅填写本人获准的本机应用，支持四种本机探针：
  - `http`：检查本机 HTTP 健康接口（可选 `headers`、`expectedStatus`、`timeoutMs`、`degradedMs`）。
  - `tcp`：检查本机 TCP 端口连通性（`host`、`port`、`timeoutMs`、`degradedMs`）。
  - `systemd`：检查 Linux `systemctl is-active --quiet <unit>`。
  - `docker`：检查容器 `docker inspect` 运行与健康状态。

干跑会读取主机指标并访问配置的应用探针。以下命令在本机输出采集结果。

```sh
node deploy/homelab-agent/agent.mjs --config /path/to/config.json --dry-run
```

发送单次心跳并核对回执（输出 `status: 200`、`accepted` 与 `lastSuccessAt`）：

```sh
node deploy/homelab-agent/agent.mjs --config /path/to/config.json --once
```

## 4. 本机原生工具同点对数

在同一时点（建议 10 秒内）对比 `--dry-run` / 工作台页面展示与本机原生工具输出：

| 指标 | Linux 原生命令 | macOS 原生命令 | 口径说明 |
| --- | --- | --- | --- |
| CPU 利用率（`cpuPercent`） | `vmstat 1 2`（看第二行 `100 - id`）或 `top -bn1` | `top -l 2 -n 0 \| grep "CPU usage"` | 采集器采样 500ms 窗口的 `os.cpus()` 差值，允许瞬时波动 ±3–5% |
| 内存（`memUsedGb / memTotalGb`） | `free -m`（`(total - available) / 1024`） | `vm_stat`（`active + wired + compressor` 换算 GiB）与活动监视器 | 单位均为 GiB（`1024^3`），保留 1 位小数 |
| 磁盘（`diskUsedGb / diskTotalGb`） | `df -BG <diskPath>` | `df -g <diskPath>`（macOS APFS 上 `/` 为共享容器，`diskTotalGb - diskUsedGb` 对应 `Available` 可用空间） | 与 `statfs` 的 `blocks` / `bfree` 一致；未配置 `diskPath` 时工作台留空 |
| 本机应用状态（`apps[]`） | `curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' <url>` 或 `systemctl is-active <unit>` | `curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' <url>` | HTTP 2xx 为 `up`，超 `degradedMs` 为 `degraded`，失败或非预期状态码为 `down` |

## 5. 安装、查看状态与停用

### Linux（systemd）

```sh
# 安装程序与配置
sudo install -d -m 0755 /opt/stonehouse-homelab-agent
sudo install -m 0755 deploy/homelab-agent/agent.mjs /opt/stonehouse-homelab-agent/agent.mjs
sudo install -m 0644 deploy/homelab-agent/collector.mjs /opt/stonehouse-homelab-agent/collector.mjs
sudo install -d -m 0700 /etc/stonehouse-homelab
sudo install -m 0600 /path/to/config.json /etc/stonehouse-homelab/config.json
sudo install -m 0600 /path/to/token /etc/stonehouse-homelab/token
# 按需创建专用低权限用户并调整 /etc/stonehouse-homelab 属主
sudo useradd --system --no-create-home --shell /usr/sbin/nologin stonehouse-agent || true
sudo chown -R stonehouse-agent:stonehouse-agent /etc/stonehouse-homelab

# 安装并启动服务
sudo install -m 0644 deploy/homelab-agent/stonehouse-homelab-agent.service.example \
  /etc/systemd/system/stonehouse-homelab-agent.service
sudo systemctl daemon-reload
sudo systemctl enable --now stonehouse-homelab-agent.service

# 查看状态与日志（日志不含令牌）
sudo systemctl status stonehouse-homelab-agent.service
sudo journalctl -u stonehouse-homelab-agent.service -n 20 --no-pager
```

停用与卸载：

```sh
sudo systemctl disable --now stonehouse-homelab-agent.service
# 如需彻底卸载并撤销令牌：先调用 DELETE /v1/ingest-tokens/:id，再移除 unit、/opt/stonehouse-homelab-agent 与 /etc/stonehouse-homelab
```

### macOS（launchd LaunchAgent）

```sh
install -d -m 0700 ~/.config/stonehouse-homelab
install -m 0600 /path/to/config.json ~/.config/stonehouse-homelab/config.json
install -m 0600 /path/to/token ~/.config/stonehouse-homelab/token
# 复制 plist 并替换 REPLACE_WITH_USER 与 node 路径（可用 `which node` 确认）
cp deploy/homelab-agent/cn.stonehousedesk.homelab-agent.plist.example \
  ~/Library/LaunchAgents/cn.stonehousedesk.homelab-agent.plist

# 启动与查看状态
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/cn.stonehousedesk.homelab-agent.plist
launchctl print "gui/$(id -u)/cn.stonehousedesk.homelab-agent" | head -n 25
tail -n 20 ~/.config/stonehouse-homelab/agent.log
```

停用与卸载：

```sh
launchctl bootout "gui/$(id -u)/cn.stonehousedesk.homelab-agent"
rm -f ~/Library/LaunchAgents/cn.stonehousedesk.homelab-agent.plist
# 同时调用 DELETE /v1/ingest-tokens/:id 撤销令牌，并删除 ~/.config/stonehouse-homelab/token
```

## 6. 故障、恢复与停报验收清单

真实接入一台主机与测试应用后，按以下顺序验收并记录结果：

1. **基线显示**：打开 `/devices`、`/devices/:id` 与 `/apps`，确认设备在线、指标与本机原生工具同点对数一致、应用状态为「运行中」且记录最后成功时间（`lastSuccessAt`）。
2. **测试应用 `down → up` 关联同一事件**：临时停止测试应用 → 等待下一个 60 秒周期（或运行一次 `--once`），确认 `/apps` 显示「已停止」、`/events` 开启 1 条待处理事件 → 启动测试应用并等待恢复，确认**同一事件 ID** 转为「已恢复」且时间线含「首次触发」「已恢复」。
3. **停报离线与恢复**：停止采集器超过 5 分钟（后端 `OFFLINE_AFTER_MS = 300s`，分钟级 sweeper 每 60s 检查一次）→ 确认 `/devices` 显示「离线」、`/events` 开启 1 条「`<设备名> 离线`」待处理事件 → 重新启动采集器，确认设备恢复「在线」且同一离线事件转为「已恢复」。
4. **跨端与权限复核**：分别记录桌面端（1440×900）、浏览器模拟（400×844）与 iPhone 真机查看结果；确认公网域名 `POST /v1/ingest/homelab/heartbeat` 返回 `404`，私有入口无令牌返回 `401`，错误范围令牌返回 `403`，撤销后返回 `401`。

## 7. 本地隔离回归命令

```sh
npm --prefix backend test -- test/homelab.test.ts test/domain-access.test.ts
node --test deploy/homelab-agent/collector.test.mjs
```

## 8. 2026-11-24 Mac 回环验收

本次从 `agent.mjs --config <临时配置> --once` 发出心跳。采集器、可切换 HTTP 200 / 503 的应用和工作台均运行在同一台 Mac，两个服务各绑定一个随机回环端口。临时 SQLite 从空库开始，签发的 `homelab`、`health` 令牌均属于临时账号。以下时间为北京时间。

| 操作 | 回执与设备、应用、事件详情 |
| --- | --- |
| 14:58:03 采集一台主机及一个测试应用 | 14:58:04 返回 HTTP 200、`accepted=2`。设备在线，CPU 为 11.4%，近一小时曲线末点同值。内存总量 16 GiB 与 `sysctl -n hw.memsize` 一致。未配置磁盘，详情为 `null`。应用为 `up`。 |
| 探针返回 503，重放同一时间的故障心跳，再恢复 200 | 待处理数从 0 变为 1，恢复后回到 0。沿原事件 ID 查询只见 `triggered → resolved` 两个节点。恢复后再次补传旧故障，应用保持 `up`。 |
| 从最后心跳 14:58:06 推进隔离业务时钟 301 秒并运行巡检 | 设备离线，`lastSeenAt` 仍为 14:58:06，产生 1 条设备离线事件。再推进 1 秒并上报新心跳，设备在线，原离线事件恢复。 |
| 在回环监听器上切换 Host 和凭据 | 公网 Host 携有效令牌返回 404。私有 Host 无令牌返回 401，只有 `health` 范围返回 403，撤销后返回 401。上报令牌读取设备返回 401。 |

另用 `--dry-run` 与原生工具做同机对数。1 秒采样时 CPU 为 23.2%，并行运行的 `top` 为 32.48%，相差 9.28 个百分点。将两侧窗口都设为 5 秒后，连续两次采集均为 12.8%，`top -l 2 -s 5 -n 0` 第二帧分别为 12.45%、12.49%。两次采集的已用内存均为 10.4 GiB，与 `vm_stat` 按本手册公式换算一致。打开临时目录所在卷的磁盘采样后，总量为 460.4 GiB，与 `df -k` 一致。详情口径的剩余量为 136.0 GiB，`df` 的可用量为 135.9 GiB。

**证据等级**为本机 CLI → HTTP → SQLite → 详情 API 的端到端集成。设备离线段使用业务时钟推进。真实接入仍需所有者选定主机、应用、间隔与已有私有通路，并在桌面与 iPhone 上核对页面。11 月 24 日 14:09 的生产盘点中设备、应用均为 0。[生产盘点](../production-status.md)

## 设备清单、硬件型号与手机网络状态

通过私有入口向 `POST /v1/ingest/homelab/inventory` 提交 `{"devices":[{"key":"my-phone","name":"我的手机","kind":"phone"}]}`。使用仅含 `homelab` 范围的凭据。同一设备在清单、心跳和 Tailscale 映射中共用稳定的设备键。重复登记会保留上次真实心跳。仅登记的设备显示「未接入」。

将采集器配置的 `metrics.hardware` 设为 `true` 可上报处理器和显卡型号。Linux 从 PCI 控制器列表读取，macOS 从系统显示报告读取，Windows 从 CIM 读取。云主机可能只公开虚拟显示控制器。概览展示 CPU 使用率、内存与系统卷用量，详情另列 CPU 和显卡型号。Windows 使用[只读 PowerShell 探针](../../../deploy/homelab-agent/windows-metrics.ps1)，从 CIM 读取当前硬件。

手机可在 iOS 或 Android 安装 Tailscale，登录与采集主机相同的网络并允许 VPN 配置。优先通过稳定节点 ID 将已核实的手机映射至 `nodes[].deviceKey`，并开启 `allowOnlyMappedNodes`。先提交设备清单，再启动[私网观测采集器](tailscale-derp.md)。近五分钟有设备心跳时显示「在线」。仅有新鲜的网络观测时显示「网络在线」或「网络离线」。采集主机合盖、断网或退出 Tailscale 后，网络观测过期显示「网络状态待更新」。手机的单次心跳过期显示「最近未上报」。设备页仅在收到设备本机采样后展示性能值。[iOS 安装](https://tailscale.com/docs/install/ios) · [Android 安装](https://tailscale.com/docs/install/android)

个人 Mac 的私有 SSH 转发监听 `127.0.0.1:5186`，采集配置位于 `~/.config/stonehouse-homelab/`。Windows 的[发送程序](../../../deploy/homelab-agent/report-windows.ps1)通过 Tailscale 将当前读数发给 Mac 的[专用接收器](../../../deploy/homelab-agent/windows-receiver.mjs)。接收器仅监听 Mac 的 Tailscale 地址，校验来源地址和稳定节点 ID，使用本机的上报凭据转发。只有正式版确认接纳一条心跳后才回复 HTTP 204。

在 Windows 解压专用安装包，运行 `Start-Monitor.cmd`。[安装程序](../../../deploy/homelab-agent/install-windows-reporter.ps1)先发送真实样本，收到回执后将启动项加入当前用户的启动文件夹。Windows 登录后约每分钟发送一次。Mac 休眠、双方私网断开或工作台不可达期间会跳过采样，恢复后发送新读数。停用时从 `shell:startup` 移除 `Stone House Device Monitor` 快捷方式并注销，之后可删除 `%LOCALAPPDATA%\StoneHouse\DeviceMonitor`。早期 SSH 配对包添加的公钥可从 Windows 所用授权文件中按行尾注释 `stonehouse-hardware-readonly` 识别和移除。

### iPhone 硬件采样与 24 小时云端接收器（推荐架构）

为避免个人 Mac 合盖休眠导致 Tailscale 观测冻结及 Windows/iPhone 上报中断，推荐将[多设备私网接收器](../../../deploy/homelab-agent/windows-receiver.mjs)与[私网观测采集器](tailscale-derp.md)部署在 **24 小时在线的新加坡主服务器**（直接回环转发 `127.0.0.1:5175`，零 SSH 隧道依赖；公网域名 `stonehousedesk.cn` 依然保持 `/v1/ingest/*` 全部 `404`）：

1. **新加坡主服务器加入 Tailnet 并托管单进程多端接收器**：
   - 使用 [receiver-hub.config.example.json](../../../deploy/homelab-agent/receiver-hub.config.example.json) 配置 `peers[]`（同时绑定 Windows 与 iPhone 各自的 `peerIp` + `StableID`），仅监听新加坡本机 Tailscale `100.x` 地址，配合 [stonehouse-homelab-receiver.service.example](../../../deploy/homelab-agent/stonehouse-homelab-receiver.service.example) 与 [stonehouse-tailscale-derp.service.example](../../../deploy/homelab-agent/stonehouse-tailscale-derp.service.example) 常驻运行。
   - 在 `tailscale-derp.json` 中开启 `probeLatency: true`（可选 `probeOfflineNodes: true`）后，采集器在本地对已映射节点执行轻量 `tailscale ping -c 1`，采集真实 RTT 并在不泄露任何 IP 的前提下减少控制面掉线误报。
2. **iPhone Shadowrocket 稳定分流规则**（iOS 必须保持 Shadowrocket 开启时）：
   - 在 Shadowrocket 规则中将 `100.64.0.0/10` 交给 Tailscale 模块直连，**并将 `controlplane.tailscale.com`、`login.tailscale.com`、`*.tailscale.com` 固定分流到低延迟的新加坡/香港稳定节点（或固定策略组）**，避免日常切换代理节点或全局切换把 Tailscale 控制流打断并飘到欧美 DERP（如 `sfo`/`nue`）。
   - 在 Tailscale Admin Console 清理重复的旧 `localhost` iOS 节点，只保留当前真机节点并记下其 `StableID` 与 `100.x` 地址。
3. **双层上报（锁屏静默保活 + 按需硬件全采）**：
   - **锁屏静默保活（推荐）**：接收器额外提供 `POST /iphone/ping`（校验来源 IP 与 `StableID` 后刷新 `last_seen_at` 并保留上次 CPU/内存/存储读数）。可在 iOS「快捷指令 → 自动化」中设置定时或连接 Wi-Fi/充电时「立即运行」原生「获取 URL 内容（POST `http://<新加坡 Tailscale IP>:<端口>/iphone/ping`）」，**锁屏后台即可静默完成，无需拉起 `a-Shell mini`**。
   - **完整硬件采样**：在 iPhone 的 `a-Shell mini` 中下载 `http://<新加坡 Tailscale IP>:<端口>/iphone.py` 保存为 `stonephone.py`（内置 3 次冷启动握手重试），手动或通过充电/打开 App 自动化运行 `python3 stonephone.py` 刷新 CPU、内存、存储与芯片型号。

CPU 利用率取一秒内系统 CPU 时间增量，内存用量按物理总量减去空闲页计算，存储取手机数据卷的文件系统容量与用量，容量单位为 GiB。GPU 名称来自 Metal，CPU 品牌字符串缺失时展示实测核心数。系统未提供的指标留空。网络在线状态由 24 小时在线节点的 Tailscale 采集器独立更新。手机硬件样本经私网接收器校验后保存在新加坡主加密卷。

### Windows 本机服务探针与服务过期口径

Windows [只读采集脚本](../../../deploy/homelab-agent/windows-metrics.ps1)支持在同一目录可选放置 `apps.json`（格式同 Linux `apps[]`，支持 `http` 与 `tcp` 本机探针）；若未放置该文件则保持纯硬件采集。脚本仅向上游发送脱敏后的 `key`、`name`、`status`、`latencyMs`、`portLabel`、`description`，[私网接收器](../../../deploy/homelab-agent/windows-receiver.mjs)白名单校验并拒绝任何 `url` / `host` / 凭据字段，且按 `1 + apps.length` 核对正式版 `accepted` 回执。

在 `/apps` 视图中，若某项真实服务超过 5 分钟（`OFFLINE_AFTER_MS`）未收到新的探针检查：宿主机本身离线时显示「宿主离线」，宿主机仍在线但该服务不再出现在心跳中时显示「未再上报」并隐藏持续运行时长，不将陈旧检查伪装为当前「运行中」。
