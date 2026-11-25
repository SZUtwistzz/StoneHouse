#!/bin/sh
# 授权广州节点的隧道公钥登录新加坡工作台。只读标准输入里的一行公钥：
#   ssh stone-house-gz 'sudo cat /opt/stonehouse-edge/ssh/id_ed25519.pub' | deploy/edge-authorize.sh
# 在新加坡创建无 shell 的系统账号 stonehouse-edge；它只能把连接转发到 127.0.0.1:5175，
# 不能执行命令、不能分配终端、不能转发其他端口。可重复运行，会替换为最新的公钥。
set -eu
if [ "$#" -ne 0 ] || [ -t 0 ]; then
  echo "用法：ssh stone-house-gz 'sudo cat /opt/stonehouse-edge/ssh/id_ed25519.pub' | deploy/edge-authorize.sh" >&2
  exit 2
fi
key=$(head -n 1)
case "$key" in
  ssh-ed25519\ AAAA*) ;;
  *) echo '没有读到 ssh-ed25519 公钥。' >&2; exit 2 ;;
esac
if printf '%s' "$key" | grep -q '[^A-Za-z0-9+/= ._@-]'; then
  echo '公钥里有意外字符，已停止。' >&2
  exit 2
fi
line="restrict,port-forwarding,permitopen=\"127.0.0.1:5175\",command=\"/usr/sbin/nologin\" $key"
printf '%s\n' "$line" | ssh -T -i "$HOME/.ssh/stone-house-sg" -o BatchMode=yes -o StrictHostKeyChecking=yes ubuntu@43.156.91.27 '
  set -eu
  home=/var/lib/stonehouse-edge
  id stonehouse-edge >/dev/null 2>&1 || sudo useradd --system --home-dir "$home" --create-home --shell /usr/sbin/nologin stonehouse-edge
  sudo install -d -m 0700 -o stonehouse-edge -g stonehouse-edge "$home/.ssh"
  sudo tee "$home/.ssh/authorized_keys" >/dev/null
  sudo chown stonehouse-edge:stonehouse-edge "$home/.ssh/authorized_keys"
  sudo chmod 0600 "$home/.ssh/authorized_keys"
  echo "已授权广州节点隧道公钥。新加坡 sshd 相关设置："
  sudo sshd -T 2>/dev/null | grep -iE "^(allowtcpforwarding|allowusers|allowgroups|permitopen|pubkeyauthentication) " || true
'
echo '若上面 allowusers 有值且不含 stonehouse-edge，或 allowtcpforwarding 为 no，隧道将被拒绝，请告诉我。'
