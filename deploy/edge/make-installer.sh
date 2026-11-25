#!/bin/sh
# 生成独立安装器。修改节点程序、NapCat 启动程序或 Compose 后重新运行本脚本。
set -eu
cd "$(dirname "$0")"
out=install-edge.sh
{
  sed -n '1,/^# ---- embedded files ----$/p' installer.template.sh
  echo "cat > \"\$DIR/agent.mjs\" <<'STONEHOUSE_AGENT_EOF'"
  cat agent.mjs
  echo 'STONEHOUSE_AGENT_EOF'
  echo "cat > \"\$DIR/compose.yaml\" <<'STONEHOUSE_COMPOSE_EOF'"
  cat compose.yaml
  echo 'STONEHOUSE_COMPOSE_EOF'
  echo "cat > \"\$DIR/napcat-start.py\" <<'STONEHOUSE_NAPCAT_EOF'"
  cat napcat-start.py
  echo 'STONEHOUSE_NAPCAT_EOF'
  echo "cat > \"\$DIR/bind-qq-account.py\" <<'STONEHOUSE_BIND_EOF'"
  cat bind-qq-account.py
  echo 'STONEHOUSE_BIND_EOF'
  sed -n '/^# ---- embedded files ----$/,$p' installer.template.sh | sed '1d'
} > "$out"
chmod +x "$out"
echo "已生成 $out"
