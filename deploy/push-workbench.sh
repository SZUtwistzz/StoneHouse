#!/usr/bin/env bash
# Build locally, then activate matching Singapore and Guangzhou releases.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
target=${STONE_HOUSE_SG_TARGET:-ubuntu@43.156.91.27}
identity=${STONE_HOUSE_SG_IDENTITY:-"$HOME/.ssh/stone-house-sg"}
connect=(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -i "$identity" "$target")
receiver="$here/edge/select-receiver.sh"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
manager() {
  local action=$1 args
  shift
  printf -v args '%q ' "$@"
  [[ $# -gt 0 ]] || args=''
  "${connect[@]}" "sudo -n python3 \"\$HOME/stone-house/deploy/releases/manager.py\" $action \"\$HOME/stone-house/deploy\" $args"
}
current_name() {
  "${connect[@]}" 'set -eu
    base=$HOME/stone-house/deploy
    if sudo -n test -e "$base/releases/manager.py"; then
      sudo -n python3 "$base/releases/manager.py" current "$base"
    else
      id=$(sudo -n docker inspect -f "{{.Image}}" stone-house-workbench-1)
      printf "original-%.16s\n" "${id#sha256:}"
    fi'
}
prepare_saved_receiver() {
  manager receiver "$1" > "$scratch/agent.mjs"
  if [[ -s $scratch/agent.mjs ]]; then
    selection=(2 "$(shasum -a 256 "$scratch/agent.mjs" | cut -d' ' -f1)")
    if [[ ${2:-prepare} == prepare ]]; then "$receiver" --prepare "$scratch"; fi
  else
    selection=(1)
  fi
}
reconcile_receiver() {
  local attempt committed
  for attempt in 1 2 3; do
    committed=$(current_name)
    prepare_saved_receiver current saved
    if ! "$receiver" "${selection[@]}"; then
      prepare_saved_receiver current
      "$receiver" "${selection[@]}" || return 1
    fi
    [[ $(current_name) != "$committed" ]] || return 0
  done
  echo 'Active release changed during reconciliation.' >&2
  return 1
}
case "${1:-}" in
  --rollback) [[ $# == 1 ]]; action=rollback ;;
  --reconcile) [[ $# == 1 ]]; reconcile_receiver; exit ;;
  --bundle) [[ $# == 2 ]]; action=apply; bundle=$(cd "$2" && pwd) ;;
  '')
    action=apply
    bundle=$scratch/package
    platform=$("${connect[@]}" 'id=$(sudo -n docker inspect -f "{{.Image}}" stone-house-workbench-1) && sudo -n docker image inspect -f "{{.Os}}/{{.Architecture}}" "$id"')
    if "${connect[@]}" 'sudo -n test -f /srv/stone-house-private/keys/changke-interval-minutes'; then
      "$here/build-release.sh" "$bundle" "$platform" --changke
    else
      "$here/build-release.sh" "$bundle" "$platform"
    fi
    ;;
  *) echo 'usage: push-workbench.sh [--bundle DIR | --rollback | --reconcile]' >&2; exit 2 ;;
esac
before=$(current_name)
[[ $before =~ ^(original-[0-9a-f]{16}|[0-9a-f]{64})$ ]]
if [[ $action == rollback ]]; then
  prepare_saved_receiver previous
  manager rollback --expected "$before"
else
  selected=$(python3 -B - "$bundle" "$here/workbench-release.py" "$scratch/upload-files" <<'PY'
import importlib.util, pathlib, sys
folder = pathlib.Path(sys.argv[1])
spec = importlib.util.spec_from_file_location("release", sys.argv[2])
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
print(release.verify_bundle(folder))
pathlib.Path(sys.argv[3]).write_text("\n".join(("SHA256SUMS", *release.bundle_files(folder))) + "\n")
PY
)
  echo "Verified release $selected"
  "$receiver" --prepare "$bundle"
  selection=(2 "$(shasum -a 256 "$bundle/agent.mjs" | cut -d' ' -f1)")
  COPYFILE_DISABLE=1 tar --no-xattrs -C "$bundle" -cf - -T "$scratch/upload-files" |
    "${connect[@]}" "set -eu
      upload=\$(mktemp -d)
      trap 'rm -rf -- \"\$upload\"' EXIT
      tar -xf - -C \"\$upload\"
      cd \"\$upload\"
      sha256sum --status -c SHA256SUMS
      sudo -n python3 \"\$upload/workbench-release.py\" apply \"\$HOME/stone-house/deploy\" \"\$upload\" --expected '$before'"
fi
after=$(current_name)
[[ $after =~ ^(original-[0-9a-f]{16}|[0-9a-f]{64})$ ]]
if [[ $action == apply && $after != "$selected" ]]; then
  reconcile_receiver
  echo 'Singapore changed during release. Guangzhou follows the latest committed version.' >&2
  exit 1
fi
if ! "$receiver" "${selection[@]}"; then
  if [[ $after != "$before" ]]; then
    manager rollback --expected "$after"
    [[ $(current_name) == "$before" ]]
    reconcile_receiver
  fi
  echo 'Guangzhou activation failed. Check both hosts before retrying.' >&2
  exit 1
fi
if [[ $(current_name) != "$after" ]]; then
  reconcile_receiver
  echo 'Another release became active before final verification.' >&2
  exit 1
fi
echo "Active Singapore release $after, Guangzhou receiver protocol ${selection[0]}."
