#!/bin/sh
set -eu
[ "$#" = 1 ] || { echo '用法: deploy/import-google.sh "/OAuth 客户端.json"' >&2; exit 2; }
exec ssh -T -i "$HOME/.ssh/stone-house-sg" -o BatchMode=yes -o StrictHostKeyChecking=yes ubuntu@43.156.91.27 'cd ~/stone-house/deploy && sudo docker compose exec -T workbench node dist/cli/cloud-mail.js google' < "$1"
