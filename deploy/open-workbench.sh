#!/bin/sh
set -eu
target=ubuntu@43.156.91.27
identity="$HOME/.ssh/stone-house-sg"
# The Keychain secret never enters argv or shell history. Do not use shell tracing.
security find-generic-password -s 'Stone House Singapore LUKS' -a 'lhins-qf8zimx9' -w |
  ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -i "$identity" "$target" 'sudo bash ~/stone-house/deploy/unlock-volume.sh && sudo ~/stone-house/deploy/start-workbench.sh'
echo '云端连接管理 http://localhost:5175/connections · Calends 订阅账本 http://localhost:8787 · 保持此 SSH 连接打开'
exec ssh -NT -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -i "$identity" -L localhost:5175:127.0.0.1:5175 -L 127.0.0.1:5177:127.0.0.1:5177 -L 127.0.0.1:8787:127.0.0.1:8787 "$target"
