#!/usr/bin/env bash
# Run on the Singapore host as root. stdin contains the Mac-held volume key.
set -euo pipefail
umask 077
image=/var/lib/stone-house/mail.luks
name=stone-house-mail
mountdir=/srv/stone-house-private
install -d -m 0700 /var/lib/stone-house "$mountdir"
exec 9>/var/lib/stone-house/setup.lock
flock 9
[ "$(findmnt -n -o FSTYPE -T /run)" = tmpfs ]
keyfile=$(mktemp /run/stone-house-unlock.XXXXXX)
trap 'unlink "$keyfile"' EXIT
cat > "$keyfile"
[ "$(wc -c < "$keyfile")" -ge 40 ]
new_volume=false
if [ ! -e "$image" ]; then
  [ "${1:-}" = --initialize ] || { echo '原卷缺失，请先恢复系统盘备份。' >&2; exit 1; }
  new_volume=true
  staging=$(mktemp /var/lib/stone-house/volume.XXXXXX)
  fallocate -l 4G "$staging"
  cryptsetup luksFormat --batch-mode --type luks2 --key-file "$keyfile" "$staging"
  ln "$staging" "$image"
  unlink "$staging"
fi
cryptsetup isLuks "$image"
if ! cryptsetup status "$name" >/dev/null; then
  cryptsetup open --key-file "$keyfile" "$image" "$name"
fi
device=/dev/mapper/$name
fstype=$(blkid -s TYPE -o value "$device" || true)
if [ "$new_volume" = true ]; then
  [ -z "$fstype" ]
  mkfs.ext4 -q "$device"
else
  [ "$fstype" = ext4 ] || { echo '数据卷文件系统异常，请检查备份。' >&2; exit 1; }
fi
if ! mountpoint -q "$mountdir"; then mount -o nodev,nosuid,noexec "$device" "$mountdir"; fi
[ "$(findmnt -n -o SOURCE -T "$mountdir")" = "$device" ]
install -d -m 0700 -o 1000 -g 1000 "$mountdir/data"
install -d -m 0700 "$mountdir/keys"
if [ ! -f "$mountdir/keys/credentials" ]; then
  [ ! -f "$mountdir/data/mail.db" ]
  cred=$(mktemp "$mountdir/keys/key.XXXXXX")
  openssl rand -base64 32 > "$cred"
  chown 1000:1000 "$cred"
  chmod 0400 "$cred"
  mv "$cred" "$mountdir/keys/credentials"
fi
findmnt -n -o SOURCE,FSTYPE,TARGET -T "$mountdir"
