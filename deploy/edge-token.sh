#!/bin/sh
# 在新加坡工作台上新建广州节点或换发令牌。令牌只打印这一次。
#   deploy/edge-token.sh create qq          新建节点（QQ），观察期 7 天
#   deploy/edge-token.sh create qq-main     创建独立的 QQ 大号只读连接
#   deploy/edge-token.sh token <节点 ID>     换发令牌，旧令牌立即失效
set -eu
usage() {
  echo '用法：deploy/edge-token.sh create qq [wechat] ｜ create qq-main ｜ token <节点 ID>' >&2
  exit 2
}
action=${1:-}
[ "$#" -gt 0 ] || usage
shift
case "$action" in
  create)
    case "$*" in qq|wechat|'qq wechat'|'wechat qq'|qq-main) ;; *) usage ;; esac
    for channel in "$@"; do
      case "$channel" in qq|wechat|qq-main) ;; *) usage ;; esac
    done
    ;;
  token)
    [ "$#" -eq 1 ] || usage
    case "$1" in edge_*) ;; *) usage ;; esac
    case "${1#edge_}" in ''|*[!0-9a-z]*) usage ;; esac
    ;;
  *) usage ;;
esac
exec ssh -T -i "$HOME/.ssh/stone-house-sg" -o BatchMode=yes -o StrictHostKeyChecking=yes ubuntu@43.156.91.27 \
  "cd ~/stone-house/deploy && sudo docker compose exec -T workbench node dist/cli/cloud-mail.js edge $action $*"
