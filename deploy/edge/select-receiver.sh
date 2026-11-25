#!/usr/bin/env bash
# Operator command on Mac. Prepare sends receiver code and, when present, the release's QQ main template.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
target=${STONE_HOUSE_GZ_TARGET:-stone-house-gz}
connect=(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes)
if [[ -n ${STONE_HOUSE_GZ_IDENTITY:-} ]]; then connect+=(-i "$STONE_HOUSE_GZ_IDENTITY"); fi
case "${1:-}" in
  --prepare) [[ $# -le 2 ]]; action=prepare; src=${2:-$here} ;;
  1) [[ $# == 1 ]]; action=1 ;;
  2)
    [[ $# -le 2 ]]
    action=2
    if [[ $# == 2 ]]; then
      [[ $2 =~ ^[0-9a-f]{64}$ ]] || { echo 'Expected a lowercase SHA-256 digest.' >&2; exit 2; }
      action="2 $2"
    fi ;;
  *) echo 'usage: select-receiver.sh --prepare [DIR] | 1 | 2 [SHA256]' >&2; exit 2 ;;
esac
pkg=$(mktemp -d)
trap 'rm -rf -- "$pkg"' EXIT
cp "$here/receiver-release.py" "$here/bind-qq-account.py" "$pkg/"
files=(receiver-release.py bind-qq-account.py)
if [[ $action == prepare ]]; then
  cp "$src/agent.mjs" "$pkg/agent.mjs"
  node --check "$pkg/agent.mjs"
  files+=(agent.mjs)
  if [[ -f $src/compose.qq-main.yaml ]]; then
    cp "$src/compose.qq-main.yaml" "$pkg/"
    files+=(compose.qq-main.yaml)
  fi
fi
(cd "$pkg" && shasum -a 256 "${files[@]}" > SHA256SUMS)
COPYFILE_DISABLE=1 tar --no-xattrs -C "$pkg" -cf - SHA256SUMS "${files[@]}" |
  "${connect[@]}" -- "$target" "set -eu
    umask 077
    tmp=\$(mktemp -d)
    trap 'rm -rf -- \"\$tmp\"' EXIT
    cd \"\$tmp\"
    tar -xf -
    sha256sum --status -c SHA256SUMS
    sudo -n python3 -B \"\$tmp/receiver-release.py\" $action"
