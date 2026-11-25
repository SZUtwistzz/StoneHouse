#!/bin/bash
# Stone House 广州节点安装脚本（腾讯云轻量 · Ubuntu）。
# 由 deploy/edge/make-installer.sh 生成，请勿手改 install-edge.sh。
# 用法：sudo bash install-edge.sh        可重复运行；已有的密钥、令牌和 QQ 登录数据不会被覆盖。
# 会做的事：检查系统 → 2 GB swap → 用腾讯云镜像安装 Docker → 写入节点程序
#           → 建立到新加坡工作台的 SSH 隧道 → 询问节点令牌 → 启动 NapCat 与节点程序。
# 不会做的事：开放任何端口、登录 QQ（扫码由你在 NapCat 页面完成）。
set -euo pipefail
[ "$(id -u)" = 0 ] || exec sudo bash "$0" "$@"

DIR=/opt/stonehouse-edge
SG_HOST=43.156.91.27          # 新加坡工作台
TUNNEL_USER=stonehouse-edge   # 新加坡上只能转发 127.0.0.1:5175 的专用账号（由 Mac 上的 deploy/edge-authorize.sh 创建）
say() { printf '\n\033[1;33m▶ %s\033[0m\n' "$*"; }

. /etc/os-release
[ "${ID:-}" = ubuntu ] || { echo "仅支持 Ubuntu，当前是 ${PRETTY_NAME:-未知系统}"; exit 1; }
say "系统：$PRETTY_NAME，内存 $(free -m | awk '/Mem:/{print $2}') MB"

if ! swapon --show | grep -q .; then
  say "创建 2 GB swap（NapCat 内存占用较高）"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "安装 Docker（腾讯云镜像源）"
  apt-get update -q
  apt-get install -y -q ca-certificates curl gnupg openssl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://mirrors.cloud.tencent.com/docker-ce/linux/ubuntu/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://mirrors.cloud.tencent.com/docker-ce/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

if [ ! -f /etc/docker/daemon.json ]; then
  say "配置 Docker Hub 镜像加速（腾讯云内网）"
  mkdir -p /etc/docker
  echo '{ "registry-mirrors": ["https://mirror.ccs.tencentyun.com"] }' > /etc/docker/daemon.json
  systemctl restart docker
fi

say "写入节点程序到 $DIR"
install -d -m 0750 "$DIR"
install -d -o 1000 -g 1000 -m 0700 "$DIR/napcat" "$DIR/napcat/config" "$DIR/napcat/qq"
# ---- embedded files ----
chmod 0644 "$DIR/agent.mjs" "$DIR/compose.yaml" "$DIR/napcat-start.py" "$DIR/bind-qq-account.py"
if [ -f "$DIR/.env" ] && ! grep -q '^STONEHOUSE_QQ_ACCOUNT_ID=' "$DIR/.env"; then
  # Before any service restart, privately match the existing receiver to its sole configured QQ.
  python3 "$DIR/bind-qq-account.py"
fi

say "SSH 隧道：广州 → 新加坡工作台 127.0.0.1:5175"
install -d -m 0700 "$DIR/ssh"
[ -f "$DIR/ssh/id_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -C stonehouse-edge-gz -f "$DIR/ssh/id_ed25519"
if [ ! -s "$DIR/ssh/known_hosts" ]; then
  ssh-keyscan -t ed25519 "$SG_HOST" 2>/dev/null > "$DIR/ssh/known_hosts" || true
  if [ ! -s "$DIR/ssh/known_hosts" ]; then
    rm -f "$DIR/ssh/known_hosts"
    echo "连不上新加坡 $SG_HOST:22。请在新加坡实例的防火墙放行来自广州服务器公网 IP 的 22 端口，再重新运行本脚本。"
    exit 1
  fi
fi
printf '%s\n' \
  '[Unit]' \
  'Description=Stone House edge tunnel to the Singapore workbench' \
  'After=network-online.target' \
  'Wants=network-online.target' \
  '' \
  '[Service]' \
  "ExecStart=/usr/bin/ssh -NT -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$DIR/ssh/known_hosts -i $DIR/ssh/id_ed25519 -L 127.0.0.1:5175:127.0.0.1:5175 $TUNNEL_USER@$SG_HOST" \
  'Restart=always' \
  'RestartSec=10' \
  'NoNewPrivileges=yes' \
  'ProtectSystem=strict' \
  'ProtectHome=yes' \
  'PrivateTmp=yes' \
  '' \
  '[Install]' \
  'WantedBy=multi-user.target' > /etc/systemd/system/stonehouse-tunnel.service
systemctl daemon-reload
systemctl enable stonehouse-tunnel >/dev/null 2>&1
systemctl restart stonehouse-tunnel

if [ ! -f "$DIR/.env" ]; then
  # 令牌优先从 $DIR/edge-token 读取：在 Mac 上用管道直接写入，不经过屏幕和剪贴板：
  #   deploy/edge-token.sh token <节点 ID> | ssh stone-house-gz "sudo sh -c 'umask 077; mkdir -p $DIR; cat > $DIR/edge-token'"
  # 文件里可以是 edge-token.sh 的完整输出，这里只取出 she_ 开头的令牌。没有文件时才在终端询问。
  if [ -s "$DIR/edge-token" ]; then
    say "读取节点令牌（$DIR/edge-token）"
    EDGE_TOKEN=$(grep -o 'she_[A-Za-z0-9_-]\{20,\}' "$DIR/edge-token" | tail -n 1 || true)
  else
    say "填写节点令牌"
    echo "在 Mac 项目根目录运行 deploy/edge-token.sh create qq，把输出的 she_ 开头的令牌粘贴到这里（输入不会显示）："
    read -rs RAW_TOKEN; echo
    EDGE_TOKEN=$(printf '%s' "$RAW_TOKEN" | grep -o 'she_[A-Za-z0-9_-]\{20,\}' | tail -n 1 || true)
    unset RAW_TOKEN
  fi
  if [ -z "$EDGE_TOKEN" ]; then
    echo "没有找到 she_ 开头的节点令牌。请用上面注释里的管道命令写入 $DIR/edge-token 后重新运行本脚本。"
    exit 1
  fi
  say "填写已获准接收消息的小号 QQ 号（输入不会显示）"
  read -rs QQ_ACCOUNT; echo
  [[ "$QQ_ACCOUNT" =~ ^[1-9][0-9]{4,11}$ ]] || { echo "QQ 小号格式无效"; exit 1; }
  WS_TOKEN=$(openssl rand -hex 24)
  umask 077
  printf 'STONEHOUSE_URL=http://localhost:5175\nSTONEHOUSE_EDGE_TOKEN=%s\nNAPCAT_WS_TOKEN=%s\nSTONEHOUSE_QQ_ACCOUNT_ID=%s\n' "$EDGE_TOKEN" "$WS_TOKEN" "$QQ_ACCOUNT" > "$DIR/.env"
  chmod 0600 "$DIR/.env"
  unset EDGE_TOKEN
  rm -f "$DIR/edge-token"
fi

say "准备镜像并启动"
cd "$DIR"
# 本机已有的镜像直接使用（例如从新加坡经 Mac 转运过来的）；缺的才用 docker pull（走腾讯云镜像加速）。
for img in $(docker compose config --images); do
  docker image inspect "$img" >/dev/null 2>&1 && continue
  if ! docker pull "$img"; then
    echo "镜像 $img 拉取失败。可在新加坡拉取后经 Mac 转运（见 docs/edge-bridge.md「镜像拉不下来」），再重新运行本脚本。"
    exit 1
  fi
done
python3 "$DIR/napcat-start.py" --prepare "$DIR"
docker compose up -d --pull never

say "请核对新加坡主机指纹（应与 Mac 上 ssh-keygen -lF $SG_HOST 显示的 ED25519 指纹一致）"
ssh-keygen -lf "$DIR/ssh/known_hosts"
say "接下来"
cat <<NEXT_STEPS
0) 授权隧道（只需一次，在 Mac 的项目根目录）：
     ssh stone-house-gz 'sudo cat $DIR/ssh/id_ed25519.pub' | deploy/edge-authorize.sh
   然后在广州查看：sudo systemctl status stonehouse-tunnel   （应为 active (running)）
1) 打开 NapCat 页面：在 Mac 上 ssh -L 6099:127.0.0.1:6099 stone-house-gz
   浏览器访问 http://127.0.0.1:6099/webui
   WebUI 密码由本人在广州终端查看：sudo python3 -c 'import json; print(json.load(open("$DIR/napcat/config/webui.json"))["token"])'
2) 用手机 QQ 扫码登录。
3) 在 NapCat「网络配置」新建「WebSocket 服务器」：
     主机 0.0.0.0　端口 3001　消息格式 array　开启「上报自身消息」
     OneBot Token 由本人在广州终端查看：sudo sed -n 's/^NAPCAT_WS_TOKEN=//p' $DIR/.env
4) 查看节点日志：sudo docker compose -f $DIR/compose.yaml logs -f edge
   出现 "napcat connected" 和 "state":"online" 即接通。
NEXT_STEPS
