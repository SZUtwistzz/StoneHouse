#!/bin/sh
# Run on the host after unlocking the existing workbench volume.
set -eu
cd "$(dirname "$0")"
mountpoint -q /srv/stone-house-private
keys=/srv/stone-house-private/keys
if [ -f "$keys/feishu-disk-uuid" ] && ! mountpoint -q /srv/stone-house-chat; then
  uuid=$(cat "$keys/feishu-disk-uuid")
  if [ -b "/dev/disk/by-uuid/$uuid" ] && [ "$(cryptsetup luksUUID "/dev/disk/by-uuid/$uuid")" = "$uuid" ]; then
    if cryptsetup status stone-house-chat >/dev/null || cryptsetup open --key-file "$keys/feishu-disk.key" "/dev/disk/by-uuid/$uuid" stone-house-chat; then
      if [ "$(blkid -s TYPE -o value /dev/mapper/stone-house-chat)" = ext4 ]; then
        mount -o nodev,nosuid,noexec /dev/mapper/stone-house-chat /srv/stone-house-chat || echo '聊天卷挂载失败。' >&2
      fi
    fi
  fi
fi
set -- -f compose.yaml
if mountpoint -q /srv/stone-house-chat && proof=$(./check-chat-volume.sh); then
  export STONE_HOUSE_CHAT_ATTESTATION="$proof"
  set -- "$@" -f compose.chat.yaml
elif [ -f "$keys/feishu-disk-uuid" ]; then
  echo '聊天盘尚未就绪，工作台将显示飞书存储未连接。' >&2
fi
if [ "${STONE_HOUSE_PUBLIC:-0}" != 1 ] && [ -f "$keys/changke-interval-minutes" ]; then
  STONE_SZU_INTERVAL_MINUTES=$(cat "$keys/changke-interval-minutes")
  export STONE_SZU_INTERVAL_MINUTES
  if [ -f "$keys/changke-not-before" ]; then
    STONE_SZU_NOT_BEFORE=$(cat "$keys/changke-not-before")
    export STONE_SZU_NOT_BEFORE
  fi
  set -- "$@" -f compose.changke.yaml
fi
exec docker compose "$@" up -d --no-build --pull never --remove-orphans
