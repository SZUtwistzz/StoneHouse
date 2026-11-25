#!/bin/bash
# Initialise a newly purchased, blank 10 GiB Lighthouse data disk, matched by cloud disk ID.
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^lhdisk-[a-z0-9]+$ && $(id -u) == 0 ]]
serial="disk-${1#lhdisk-}"
device=$(readlink -e "/dev/disk/by-id/virtio-$serial")
[[ -b "$device" && "$(lsblk -dnro TYPE "$device")" == disk ]]
[[ "$(lsblk -dnro SERIAL "$device")" == "$serial" && "$(blockdev --getsize64 "$device")" == 10737418240 ]]
mountpoint -q /srv/stone-house-private
[[ "$(findmnt -nro SOURCE --mountpoint /srv/stone-house-private)" == /dev/mapper/stone-house-mail ]]
keys=/srv/stone-house-private/keys
exec 9>"/run/stone-house-new-chat.lock"
flock -x 9
[[ ! -e "$keys/feishu-disk-uuid" && ! -e /dev/mapper/stone-house-chat ]]
[[ "$(lsblk -nrpo NAME "$device" | wc -l)" -eq 1 && -z "$(lsblk -dnro MOUNTPOINT "$device")" ]]
[[ -z "$(ls -A "/sys/class/block/$(basename "$device")/holders")" ]]
[[ -z "$(wipefs --noheadings --output TYPE "$device")" ]]
# Independent positive blank checks at both ends, before creating any signatures.
cmp -n 1048576 "$device" /dev/zero
dd if="$device" bs=1M skip=10239 count=1 status=none | cmp -n 1048576 - /dev/zero
mountdir=/srv/stone-house-chat
[[ ! -e "$mountdir" || -z "$(ls -A "$mountdir")" ]]
install -d -m 0700 "$mountdir"
if [[ ! -e "$keys/feishu-disk.key" ]]; then
  openssl rand -out "$keys/feishu-disk.key" 64
  chmod 0400 "$keys/feishu-disk.key"
fi
[[ -f "$keys/feishu-disk.key" && ! -L "$keys/feishu-disk.key" && "$(wc -c < "$keys/feishu-disk.key")" == 64 ]]
cryptsetup luksFormat --batch-mode --type luks2 --key-file "$keys/feishu-disk.key" "$device"
cryptsetup luksUUID "$device" >"$keys/feishu-disk-uuid"
cryptsetup open --key-file "$keys/feishu-disk.key" "$device" stone-house-chat
mkfs.ext4 -q -m 0 -L stone-chat /dev/mapper/stone-house-chat
mount -o nodev,nosuid,noexec /dev/mapper/stone-house-chat "$mountdir"
install -d -o 1000 -g 1000 -m 0700 "$mountdir/data"
findmnt -n -o SOURCE,FSTYPE,TARGET --mountpoint "$mountdir"
