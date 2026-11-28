# 路由与代理测速程序接入说明

本手册说明如何在**本人的 Mac** 上测量机场、VPS 与住宅 IP 各条链路的延迟、丢包、抖动、出口归属、服务可用性与机场流量，并上报到 `POST /v1/ingest/homelab/proxy`，供 `/routes`（`GET /v1/homelab/proxy`）展示。家庭路由、校园网回程等通路仍按 [通路状态上报](network-paths.md) 接入，两者互不影响。

> **全部操作由本人执行。** 安装或启动测速内核、签发令牌、修改 Shadowrocket 或任何代理设置，都只由本人动手。本仓库的代码和 AI 助手只提供配置样例与命令，不会替你开关梯子、切换节点或改代理配置。

## 1. 工作方式与安全边界

- **独立的测速内核**：Mac 上另跑一个只用来测速的 [mihomo](https://github.com/MetaCubeX/mihomo) 内核，与 Shadowrocket 完全分开：不设系统代理、不开 TUN，只在本机回环地址上开放控制端口和每条链路各一个监听端口。
- **测速程序只读**：[`proxy-probe.mjs`](../../../deploy/homelab-agent/proxy-probe.mjs) 只调用内核控制端口的两个只读接口：`GET /proxies/{name}/delay` 和 `GET /providers/proxies/{name}`。它**不调用任何切换节点、改模式或改配置的接口**。每条链路都有固定的监听端口，所以不需要切换任何东西。
- **什么会离开 Mac**：服务/节点/链路的名称、地区代码、状态、延迟、丢包、抖动、出口城市、运营商、住宅或机房、风险分、服务可用性、机场已用与总流量。
- **什么不会离开 Mac**：任何 IP 地址、服务器主机名、订阅链接、节点密码、控制端口密钥。程序发送前会检查整份数据，发现像 IP 的内容就拒绝发送；工作台也会拒收含 IP 或多余字段的上报（`400`）。
- **上报入口与令牌**：与其他 Homelab 上报相同。公网域名 `https://stonehousedesk.cn/v1/ingest/homelab/proxy` 始终返回 `404`；只能经私有入口（Mac 上 `./deploy/open-workbench.sh` 的 SSH 隧道）访问 `http://127.0.0.1:5175`，使用只含 `homelab` 范围的令牌。

## 2. 测量口径

| 项目 | 口径 |
| --- | --- |
| 延迟 | 每轮对每条链路做 `samples` 次（默认 5 次）延迟测试，取中位数。全部失败时省略，工作台显示「暂无采样」，不记 `0`。 |
| 丢包 | 失败次数 / 测试次数。 |
| 抖动 | 相邻两次成功测量之差的平均值。 |
| 状态 | 全部失败或丢包 ≥ 50% 为「中断」；延迟超过该链路 `degradedMs` 或丢包 ≥ 10% 为「变慢」；其余为「正常」。 |
| 逐跳延迟 | 入口节点单独测得；落地段 = 全程 − 入口段，是估算值。 |
| 出口归属 | 每 `deepCheckHours` 小时（默认 6 小时）经该链路请求一次 `ip-api.com`，只保留国家、城市（翻译为中文）、运营商、ASN、是否机房/移动网络、是否被标为代理。IP 在本机用完即丢。风险分 = 机房 60 + 被标为代理 40。 |
| 服务可用性 | 与出口同频。Claude 读 `claude.ai/cdn-cgi/trace` 的地区与往返时间，并看首页是否跳转到地区不可用页；Claude API 看 `api.anthropic.com` 能否连上；ChatGPT 读 `chatgpt.com/cdn-cgi/trace` 的地区与往返时间；Netflix（可选）看非自制剧页面状态。网络失败记「未检测」，不下结论。 |
| 机场流量 | 与出口同频，读取订阅响应头 `subscription-userinfo` 的已用与总量，不读取也不保存订阅内容。 |

出口与可用性检查刻意放低频率：对住宅 IP 频繁发起自动请求，反而可能拉低它的纯净度。

### 2.1 质量分的数据源

深度检测时，测速程序经该链路依次询问下面的来源，只把判断需要的结论（是否机房、是否被标为代理、风险分、滥用置信度等）上报，IP 本身不上报。任何一个来源失败或没配置，对应检测项显示「未检测」，**不扣分**。

| 来源 | 用来判断 | 是否需要注册 |
| --- | --- | --- |
| ip-api.com | 机房 / 代理 / 移动网络标记、出口时区 | 否 |
| ipinfo.io | ASN | 否（免费额度） |
| ip.net.coffee `/api/iprisk/{ip}` | 信任分、VPN / 代理 / Tor / 滥用标记 | 否。这是该网站页面自己用的接口，没有公开承诺，随时可能变化；失败时只影响这一项 |
| IPQualityScore | 欺诈分、VPN / 代理 / Tor、近期滥用 | **需要你本人注册免费账号**，把 API key 存进 `sources.ipqsKeyFile` 指向的 `0600` 文件 |
| AbuseIPDB | 滥用置信度、举报次数 | **需要你本人注册免费账号**，把 API key 存进 `sources.abuseipdbKeyFile` 指向的 `0600` 文件 |

查 IPQualityScore、AbuseIPDB 和 ip.net.coffee 时，需要把被查的出口 IP 发给这三家，这是这类查询本身的要求；key 只发给各自的服务，不进入工作台。不想用的来源，在配置里把 `sources.ipinfo` / `sources.netcoffee` 设为 `false`，或不填 key 文件。

分数由工作台按四个维度计算：IP 纯净度 40%、Claude 可用 25%、速度与稳定 20%、环境一致 15%。Claude 连不上或跳转到地区不可用时，总分最多 30 分。

### 2.2 当前在用哪条链路

每一轮，测速程序都会**直接从 Mac 发出**（不经测速内核）一次 `claude.ai/cdn-cgi/trace` 请求，看到的就是 Claude 眼里你此刻的出口，也就是 Shadowrocket 按你的规则选的那条。这个地址只在 Mac 内存里和各链路深度检测时看到的地址比对，上报的只有「当前是哪条链路」。没有匹配上时，程序会对这个出口单独做一次深度检测，页面上显示为「当前出口」并给出分数。程序只读取，不会改动 Shadowrocket 的任何设置。

### 2.3 立即检测

`/routes` 上的「立即检测」只在工作台记下一个请求。常驻的测速程序每 60 秒问一次 `GET /v1/ingest/homelab/proxy/pending`（同样只走私有入口、只用 homelab 令牌），发现请求就做一轮完整检测并在上报里结案。10 分钟没人接手的请求会显示「Mac 没有接手，可能已离线」。这只是测量，不会改动任何代理设置。

## 3. 本人操作步骤

### 3.1 准备测速内核配置

以下是 mihomo 配置的骨架，请把机场订阅、VPS 和住宅 IP 的真实参数填进去。这个文件含订阅链接和节点密码，只存在 Mac 本地并设为 `0600`。

```yaml
# ~/.config/stonehouse/probe-mihomo.yaml —— 只用于测速，不作为任何设备的上网代理
external-controller: 127.0.0.1:19090
secret: "<自己生成的随机串，同时写入 probe-controller-secret 文件>"
mode: rule
log-level: warning
ipv6: false

proxy-providers:
  air-a: { type: http, url: "<机场甲订阅链接>", path: ./providers/air-a.yaml, interval: 21600 }
  air-b: { type: http, url: "<机场乙订阅链接>", path: ./providers/air-b.yaml, interval: 21600 }

proxies:
  - { name: vps-lax, type: <vps 协议>, server: <VPS 地址>, port: <端口>, ... }
  # 同一个住宅 IP 挂在不同前置后面时，各写一份，dialer-proxy 指向各自的前置
  - { name: chain-vps-res2,  type: socks5, server: <住宅 IP-2>, port: <端口>, username: <…>, password: <…>, dialer-proxy: vps-lax }
  - { name: chain-a-jp-res1, type: socks5, server: <住宅 IP-1>, port: <端口>, username: <…>, password: <…>, dialer-proxy: via-a-jp1 }
  - { name: chain-b-hk-res1, type: socks5, server: <住宅 IP-1>, port: <端口>, username: <…>, password: <…>, dialer-proxy: via-b-hk2 }

proxy-groups:
  # 只含一个节点的固定组，供链式前置引用；运行中无需也不会切换
  - { name: via-a-jp1, type: select, use: [air-a], filter: "东京 01" }
  - { name: via-b-hk2, type: select, use: [air-b], filter: "香港 02" }

listeners:
  - { name: l-a-jp-res1, type: mixed, listen: 127.0.0.1, port: 17891, proxy: chain-a-jp-res1 }
  - { name: l-vps-res2,  type: mixed, listen: 127.0.0.1, port: 17892, proxy: chain-vps-res2 }
  - { name: l-vps,       type: mixed, listen: 127.0.0.1, port: 17893, proxy: vps-lax }
  - { name: l-b-hk-res1, type: mixed, listen: 127.0.0.1, port: 17894, proxy: chain-b-hk-res1 }

rules:
  - MATCH,DIRECT
```

注意：如果 Mac 上的 Shadowrocket 开着全局或 TUN 模式，测速内核连向机场和 VPS 的流量也可能先经过 Shadowrocket，测出的延迟会偏高。是否调整 Shadowrocket 由你自己决定，测速程序不会改动它。

### 3.2 准备测速程序配置

复制 [`proxy-probe.config.example.json`](../../../deploy/homelab-agent/proxy-probe.config.example.json) 到 `~/.config/stonehouse/proxy-probe.json`，按实际情况修改：

- `services`：每个机场、VPS、住宅 IP 一项。`regionLabel` 写购买时的城市（如「洛杉矶」「纽约」），住宅 IP 出口不在这里时会提醒。机场填 `provider`（mihomo 里的订阅名）并开启 `autoNodes`，订阅链接单独存进 `subscriptionUrlFile` 指向的 `0600` 文件。
- `nodes`：要画上航线图的常用节点（`pinned: true`），`proxy` 填 mihomo 里的节点名。住宅 IP 落地节点不填 `proxy`，状态取经过它的链路。
- `routes`：每条实际使用的链路，`hops` 从 Mac 往外依次列节点，`proxy` 填整条链路在 mihomo 里的名字，`listenPort` 填上面 `listeners` 对应端口。

#### 可选：从本机 macOS Shadowrocket 只读同步生成配置

如果节点和链式代理都维护在 macOS 版 Shadowrocket 中，可以用零依赖脚本 [`shadowrocket-sync.py`](../../../deploy/homelab-agent/shadowrocket-sync.py) **只读**抽取指定节点，直接生成或刷新 `0600` 权限的 `probe-mihomo.yaml`（自动绑定物理网卡如 `en0` 与国内 DNS，避免测速流量经 Shadowrocket TUN 形成双层隧道）和 `proxy-probe.json`。脚本不会修改 Shadowrocket 任何文件，终端回显也不包含 IP、域名、密码或 UUID：

```sh
# 1. 脱敏列出 Shadowrocket 内可抽取的节点与原生链式关系（不含 IP / 密码 / 订阅链接）
python3 deploy/homelab-agent/shadowrocket-sync.py --list

# 2. 复制并按需编辑本机同步清单（仅存在 ~/.config/stonehouse/，不入库）
cp deploy/homelab-agent/shadowrocket-sync.config.example.json ~/.config/stonehouse/shadowrocket-sync.json

# 3. 干跑核对映射关系，确认无误后落盘 0600 配置（加 --reload 可热重载本机 mihomo）
python3 deploy/homelab-agent/shadowrocket-sync.py --config ~/.config/stonehouse/shadowrocket-sync.json --dry-run
python3 deploy/homelab-agent/shadowrocket-sync.py --config ~/.config/stonehouse/shadowrocket-sync.json --apply --reload
```

### 3.3 启动、核对、常驻

```sh
# 1. 由本人启动测速内核（前台运行，确认无报错后可改为 LaunchAgent）
mihomo -d ~/.config/stonehouse -f ~/.config/stonehouse/probe-mihomo.yaml

# 2. 干跑：完整测一轮并打印将要上报的内容，不读令牌、不发送。核对其中没有任何 IP 或订阅链接
node deploy/homelab-agent/proxy-probe.mjs --config ~/.config/stonehouse/proxy-probe.json --dry-run

# 3. 发送一轮并查看回执（需先在私有会话签发 homelab 范围令牌，存入 tokenFile 并设为 0600）
node deploy/homelab-agent/proxy-probe.mjs --config ~/.config/stonehouse/proxy-probe.json --once

# 4. 常驻：每 intervalSeconds 秒测延迟，每 deepCheckHours 小时查出口、可用性和流量
node deploy/homelab-agent/proxy-probe.mjs --config ~/.config/stonehouse/proxy-probe.json
```

如需开机自动保活，可由本人参考两个 macOS LaunchAgent 模板（替换 `REPLACE_WITH_USER` 后复制到 `~/Library/LaunchAgents/` 并 `launchctl bootstrap gui/$(id -u)`）：

- [`cn.stonehousedesk.proxy-mihomo.plist.example`](../../../deploy/homelab-agent/cn.stonehousedesk.proxy-mihomo.plist.example)（常驻独立测速内核 `mihomo`）
- [`cn.stonehousedesk.proxy-probe.plist.example`](../../../deploy/homelab-agent/cn.stonehousedesk.proxy-probe.plist.example)（常驻定时测速与「立即检测」轮询）

Mac 合盖或关闭隧道后上报停止；超过 15 分钟没有新数据，`/routes` 顶部会提示「Mac 已离线，显示的是 … 的情况」，其余内容保留最后一次结果。

## 4. 工作台的表现与提醒

- **推荐链路**：工作台在能用、且能访问主要目标服务的链路里挑质量分最高的一条（同分时取更快的）。当前在用的不是它时，顶部会写「当前在用 X · 72 分，Y 更稳 · 88 分」。这只是建议，切换仍在你自己的客户端里完成。
- **会进入「事件与告警」的情况**：
  - 住宅 IP 出口被识别为机房或移动网络、风险分达到中或高、或出口城市不在 `regionLabel`；
  - 机场已用流量 ≥ 90%；
  - 服务关联到「订阅」记录后（在 `/routes` 链路详情的「到期日设置」里选择），距续费 ≤ 3 天。
  条件消失后事件自动恢复。链路变慢或中断只在页面上体现，不开事件。
- **关联订阅**是你自己的设置，单独保存，测速上报永远不会覆盖它。

## 5. 回归命令

```sh
npm --prefix backend test -- test/homelab-proxy.test.ts test/homelab-proxy-quality.test.ts test/proxy-score.test.ts test/domain-access.test.ts
node --test deploy/homelab-agent/proxy-probe.test.mjs
python3 -B -m unittest deploy/homelab-agent/test_shadowrocket_sync.py
```
