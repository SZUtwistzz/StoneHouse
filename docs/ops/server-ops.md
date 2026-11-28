# Stone House 服务器启动、连接、健康检查与发布运维手册（AI 协作通用）

> **致所有接手本项目的 AI（Antigravity / Claude Code / Codex / Cursor / Gemini CLI）与项目所有者：**
> 当你需要确认「新加坡/广州服务器是否正常」「本机电脑能否连通 `stonehousedesk.cn`」「如何启动服务、拉起隧道或安全发布/回滚」时，**直接按本文档的命令执行**，无需重新翻找脚本或猜测主机地址。

---

## 1. 基础设施与端口总览

| 节点 / 环境 | 地址与 SSH 入口 | 运行的核心服务 | 关键端口与访问方式 |
| --- | --- | --- | --- |
| **公网域名入口** | `https://stonehousedesk.cn`（DNSPod A 记录 `43.156.91.27`） | Caddy TLS 反向代理（Let's Encrypt） | `80 → 308 → 443`；反代至 `127.0.0.1:5175`（透传 `Host: stonehousedesk.cn`） |
| **新加坡主服务器** | `ubuntu@43.156.91.27`<br>密钥：`~/.ssh/stone-house-sg` | 1. `stone-house-workbench-1`（主工作台，`network_mode: host`）<br>2. `calends-calends-1`（Calends 自托管订阅账本）<br>3. Caddy（系统服务）<br>4. LUKS2 加密卷：`/srv/stone-house-private`（主库+密钥）、`/srv/stone-house-chat`（10 GB 独立聊天盘） | 工作台监听 `127.0.0.1:5175`；<br>Calends 监听 `127.0.0.1:8787`（零公网暴露） |
| **广州边缘节点** | SSH 别名：`stone-house-gz` | 1. QQ NapCat + 只读接收器（`edge-0.2.0`，协议 `v2`）<br>2. Web Push 故障监控（`deploy/monitor`） | 仅通过 SSH 隧道回连新加坡，不暴露公网业务端口 |
| **Mac 本机隧道** | 运行 `./deploy/open-workbench.sh` | 自动从 macOS Keychain 解锁新加坡 LUKS 并保持端口转发 | `http://localhost:5175`（私有工作台管理入口）<br>`http://localhost:8787`（Calends UI） |
| **Mac 本地开发** | 无需连云端 | 1. 模拟联调：`npm --prefix frontend run dev`<br>2. 本机邮箱：`npm --prefix backend run mail:start` | 模拟联调：`http://127.0.0.1:5173`<br>本机邮箱：`http://127.0.0.1:5174` |

---

## 2. 测试本机电脑能否正常连接到 `stonehousedesk.cn`

按顺序执行以下 4 条只读命令，可在 10 秒内精准区分「DNS / 本机代理问题」「TLS/Caddy 问题」「工作台进程问题」还是「SSH 线路问题」：

### 2.1 一键端到端连通性检测（在 Mac 终端运行）

```bash
# 1) 检查域名 DNS 解析（直连应返回 43.156.91.27；若返回 198.18.x.x 说明经过了本机代理 Fake-IP）
dig +short stonehousedesk.cn

# 2) 按当前系统/代理环境测公网 HTTPS 健康检查（正常返回 HTTP 200 + {"ok":true,"env":"production",...}）
curl -fsS -m 10 -w "\nhttp_code=%{http_code} remote_ip=%{remote_ip} time_total=%{time_total}s\n" \
  https://stonehousedesk.cn/v1/health

# 3) 绕过本机 HTTP(S)_PROXY 直连对比（若第 2 步失败但第 3 步成功，则是本机代理规则问题）
curl --noproxy '*' -fsS -m 10 -w "\nhttp_code=%{http_code} remote_ip=%{remote_ip} time_total=%{time_total}s\n" \
  https://stonehousedesk.cn/v1/health

# 4) 验证安全边界：匿名访问受保护接口必须返回 401，公网访问私有就绪接口必须返回 404
curl -s -o /dev/null -w "anon_session=%{http_code} (expect 401)\n" https://stonehousedesk.cn/v1/auth/session
curl -s -o /dev/null -w "http_redirect=%{http_code} (expect 308)\n" http://stonehousedesk.cn/v1/health
```

**正常结果判定标准：**
- `https://stonehousedesk.cn/v1/health` 返回 `HTTP 200`，JSON 包含 `"ok":true,"env":"production","clockPinned":false`；
- `anon_session` 为 `401`；`http_redirect` 为 `308`；
- 响应时间通常在 `0.2s–1.5s` 之间。

### 2.2 测试本机 SSH 能否连通新加坡与广州服务器

```bash
# 新加坡 SSH 连通性
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 \
  -i "$HOME/.ssh/stone-house-sg" ubuntu@43.156.91.27 'echo SG_SSH_OK && hostname && uptime'

# 广州 SSH 连通性
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 \
  stone-house-gz 'echo GZ_SSH_OK && hostname && uptime'
```

---

## 3. 检查新加坡与广州服务器内部服务是否正常（只读巡检）

### 3.1 新加坡主服务器一键只读巡检

> **关键注意事项（极易踩坑）：**
> 生产工作台启用了严格 `Host` 校验（见 `backend/src/app.ts`）。在新加坡本机 `curl http://127.0.0.1:5175/v1/health` 时**必须显式传入 `-H "Host: localhost:5175"` 或 `-H "Host: stonehousedesk.cn"`**，否则工作台会故意返回 `403 MAIL_ORIGIN_FORBIDDEN`（这是正常安全机制，不是故障）。

```bash
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 \
  -i "$HOME/.ssh/stone-house-sg" ubuntu@43.156.91.27 'set -eu
  echo "=== 1. Active Release ==="
  sudo -n python3 "$HOME/stone-house/deploy/releases/manager.py" current "$HOME/stone-house/deploy"

  echo "=== 2. LUKS Encrypted Volumes ==="
  mountpoint /srv/stone-house-private || echo "MISSING: /srv/stone-house-private (needs unlock)"
  mountpoint /srv/stone-house-chat || echo "MISSING: /srv/stone-house-chat"

  echo "=== 3. Containers ==="
  sudo -n docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

  echo "=== 4. Caddy Proxy ==="
  systemctl is-active caddy

  echo "=== 5. Loopback Health Checks ==="
  curl -fsS -H "Host: localhost:5175" http://127.0.0.1:5175/v1/health && echo
  curl -s -o /dev/null -w "calends_http=%{http_code} (expect 200)\n" http://127.0.0.1:8787/
'
```

### 3.2 广州边缘节点一键只读巡检

```bash
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 stone-house-gz 'set -eu
  echo "=== Containers ==="
  sudo -n docker ps --format "table {{.Names}}\t{{.Status}}"
  echo "=== Systemd Services (stone-house / edge) ==="
  systemctl list-units --type=service --all "*stone*" "*edge*" "*napcat*" --no-pager 2>/dev/null || true
'
```

---

## 4. 启动服务器与建立连接的方法

### 4.1 从 Mac 建立新加坡私有隧道（并自动解锁 LUKS + 启动工作台）

这是**最常用、最安全的官方入口**。在项目根目录运行：

```bash
./deploy/open-workbench.sh
```

脚本内部会自动完成三件事：
1. 从 macOS Keychain 读取 `Stone House Singapore LUKS` 密码（不经命令行参数、不进历史记录），通过 stdin 送入新加坡执行 `unlock-volume.sh` 解锁加密卷；
2. 在新加坡执行 `sudo ~/stone-house/deploy/start-workbench.sh`，挂载 `/srv/stone-house-chat` 并启动 `stone-house-workbench-1`；
3. 建立并保持 SSH 端口转发：
   - `http://localhost:5175` → 新加坡工作台私有入口（用于管理外部连接、飞书/Google OAuth 回调、敏感运维）
   - `http://localhost:8787` → 新加坡同机 Calends 订阅账本 UI（查看/导入订阅）
   - `127.0.0.1:5177` → 内部保留转发端口

> **检查本机隧道是否已在运行：**
> ```bash
> lsof -nP -iTCP:5175,8787 -sTCP:LISTEN
> curl -fsS http://localhost:5175/v1/health
> ```

### 4.2 新加坡主机重启后的完整恢复步骤

新加坡主机一旦重启，内存中的 LUKS 密钥会被清空，工作台容器无法自行挂载主库，公网 `https://stonehousedesk.cn` 会返回 `502`：

1. 在 Mac 运行 `./deploy/open-workbench.sh`（自动解锁 `/srv/stone-house-private`、挂载 `/srv/stone-house-chat` 并拉起 `stone-house-workbench-1`）；
2. 确认 Caddy 与 Calends 已启动（Calends 配置了 `restart: unless-stopped`，一般随 Docker 自启；若未运行可手动拉起）：
   ```bash
   ssh -T -o BatchMode=yes -i "$HOME/.ssh/stone-house-sg" ubuntu@43.156.91.27 \
     'sudo -n systemctl start caddy && sudo -n docker compose -f "$HOME/stone-house/deploy/compose.calends.yaml" up -d'
   ```
3. 执行第 2 节与第 3.1 节的巡检命令确认全部 `200` / `ok:true`。

### 4.3 本机开发与预览启动（不碰线上数据）

```bash
# 方式 A：本机模拟联调（固定时钟 2026-11-19 13:40，默认 http://127.0.0.1:5173）
npm --prefix frontend run dev

# 方式 B：Mac 个人真实邮箱工作台（独立 SQLite + Keychain，http://127.0.0.1:5174）
npm --prefix backend run mail:start
```

---

## 5. 标准打包、发布与回滚流程（Mac → 新加坡 & 广州）

### 5.1 构建前启动本机 Docker 引擎（Colima）

本机使用 Colima（profile 名为 `stonehouse`）提供 Linux Docker 引擎。

> **关键避坑：** Colima 启动后 socket 路径在 `~/.colima/stonehouse/docker.sock`，而不是默认的 `/var/run/docker.sock`。调用 `docker` 或 `build-release.sh` 时务必带上 `DOCKER_HOST`！

```bash
colima start --profile stonehouse
export DOCKER_HOST="unix://$HOME/.colima/stonehouse/docker.sock"
docker info >/dev/null && echo "COLIMA_DOCKER_OK"
```

### 5.2 标准两步发布（推荐：先产出 bundle，再推送，避免网络波动重打镜像）

```bash
# 1) 构建 linux/amd64 发布包（新加坡已启用畅课，务必加 --changke 一并校验并构建畅课镜像，避免沿用旧版采集脚本）
OUT_DIR="/tmp/stone-house-release-$(date +%Y%m%d-%H%M%S)"
DOCKER_HOST="unix://$HOME/.colima/stonehouse/docker.sock" \
  ./deploy/build-release.sh "$OUT_DIR" linux/amd64 --changke

# 2) 上传并激活新加坡版本，核对广州现有 QQ 小号接收器版本
./deploy/push-workbench.sh --bundle "$OUT_DIR"

# 3) 发布完成后关闭 Colima 释放 Mac 内存
colima stop --profile stonehouse
```

新包把 QQ 大号的 `compose.qq-main.yaml` 列入 `SHA256SUMS`，新加坡将模板与对应的 `agent.mjs` 保存在 `~/stone-house/deploy/releases/<发布摘要>/`。广州准备阶段仅归档这份模板。正式启用大号须由所有者确认账号与群范围，并在广州为大号单独配置和启动。旧包可按原校验清单发布与回滚。[广州节点归档与版本选择](edge-bridge.md#配合新加坡版本选择广州-qq-接收器)

### 5.3 网络限速应急方案（当 `push-workbench.sh` 上传 86 MB 镜像卡死/断连时）

直连新加坡单 TCP 流在晚间高峰期偶尔会在前 2 MB 后被运营商限速至 ~10 KB/s 导致 `Broken pipe`。若遇到此情况，**无需重打镜像**，可用已打好的 `$OUT_DIR` 走「2 MB 分片 + 6 路并发上传 + 新加坡端官方校验激活」：

1. 先执行 `./deploy/edge/select-receiver.sh --prepare "$OUT_DIR"` 准备广州接收器；
2. 将 `$OUT_DIR/images.tar.gz` 按 `split -b 2m` 切分，用 6 并发 `scp`（带 `-o ServerAliveInterval=10` 与自动重试）传至新加坡 `/tmp/sh-release-stage/chunks/`。将该包的 `SHA256SUMS` 和清单中除镜像外的每个文件按原名传入同一次发布的暂存目录。清单含 `compose.qq-main.yaml` 时一并传输，旧包直接使用随包清单。
3. 在新加坡拼接并走**完全相同的官方校验与激活路径**：
   ```bash
   # 在新加坡执行：校验 SHA256SUMS -> 旧→新→旧 SQLite 兼容核验 -> 切换容器
   cd /tmp/sh-release-stage
   cat chunks/part_* > images.tar.gz && rm -rf chunks
   sha256sum --status -c SHA256SUMS
   BEFORE=$(sudo -n python3 "$HOME/stone-house/deploy/releases/manager.py" current "$HOME/stone-house/deploy")
   sudo -n python3 ./workbench-release.py apply "$HOME/stone-house/deploy" /tmp/sh-release-stage --expected "$BEFORE"
   rm -rf /tmp/sh-release-stage
   ```
4. 回到 Mac 执行 `./deploy/push-workbench.sh --reconcile` 完成广州节点对账，再运行第 2、3 节验证。

### 5.4 一键回滚到上一个线上版本

```bash
./deploy/push-workbench.sh --rollback
```

---

## 6. 常见故障速查表

| 现象 | 常见原因 | 核对与解决方法 |
| --- | --- | --- |
| `curl http://127.0.0.1:5175/v1/health` 返回 `403` | 未带合法 `Host` 头触发 `MAIL_ORIGIN_FORBIDDEN` | 改用 `curl -H "Host: localhost:5175" http://127.0.0.1:5175/v1/health` |
| `https://stonehousedesk.cn` 返回 `502 Bad Gateway` | 新加坡重启后 LUKS 卷未解锁，或 `stone-house-workbench-1` 未运行 | 运行 3.1 节巡检；若 `/srv/stone-house-private` 未挂载，在 Mac 执行 `./deploy/open-workbench.sh` |
| 浏览器打不开 `stonehousedesk.cn`，但 `curl --noproxy '*'` 返回 `200` | 本机代理规则/Fake-IP 异常或节点故障 | 检查本机代理对 `stonehousedesk.cn` 的分流规则（可直连或切换稳定节点） |
| `docker` 报 `unix:///var/run/docker.sock: no such file` | 未启动 Colima 或未设置 `DOCKER_HOST` | `colima start --profile stonehouse` 并传 `DOCKER_HOST="unix://$HOME/.colima/stonehouse/docker.sock"` |
| `push-workbench.sh` 长时间无输出后 `Broken pipe` | 国际直连单流上传被限速 | 使用第 5.3 节分片并发上传 + 官方 `SHA256SUMS` 与 `workbench-release.py apply` |
| Calends 在 Stone House 里显示连不上 | `calends-calends-1` 未运行或非 `127.0.0.1:8787` | 新加坡执行 `sudo -n docker compose -f ~/stone-house/deploy/compose.calends.yaml up -d` |

---

## 7. 给所有 AI 助手的安全操作红线

1. **绝不泄露凭据**：任何日志、命令回显或交接文档中，禁止打印 Keychain 密码、LUKS 密钥、TOTP 密钥、`CREDENTIALS_KEY`、DeepSeek/Calends/OAuth Token、Session Cookie 或真实聊天/邮件正文；禁止对 `open-workbench.sh` 使用 `sh -x`。
2. **绝不绕过发布校验**：生产更新必须经过 `SHA256SUMS` 与 `workbench-release.py`（内含旧→新→旧 SQLite 只读/写兼容检查），禁止直接手工覆写线上容器或数据库文件。
3. **绝不放宽访问边界**：不得删改 `deploy/Caddyfile` 的 HSTS/反代配置，不得把 Calends (`8787`) 或工作台 (`5175`) 绑定到 `0.0.0.0` 公网暴露，不得弱化 `MAIL_ORIGIN_FORBIDDEN` 或 `CHAT_PRIVATE` 守卫。
4. **保持本机整洁**：每次使用 Colima 打包完成后，执行 `colima stop --profile stonehouse` 释放本机资源。
