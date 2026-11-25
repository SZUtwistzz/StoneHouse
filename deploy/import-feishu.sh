#!/bin/sh
# Read the JSON from a redirected file or pipe; never put the app secret in argv or shell history.
set -eu
if [ "$#" -ne 0 ] || [ -t 0 ]; then
  echo '请将飞书应用配置文件通过标准输入传入 deploy/import-feishu.sh。' >&2
  exit 2
fi
exec ssh -T -i "$HOME/.ssh/stone-house-sg" -o BatchMode=yes -o StrictHostKeyChecking=yes ubuntu@43.156.91.27 \
  'cd ~/stone-house/deploy && sudo docker compose exec -T workbench node dist/cli/cloud-mail.js feishu'
