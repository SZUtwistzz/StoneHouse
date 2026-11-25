#!/usr/bin/env bash
# Run an isolated synthetic outage+recovery drill against Guangzhou's deployed release
# using a one-off read-only container (:memory: SQLite, /data mounted read-only).
# Production monitor.db, running stonehouse-monitor, and Singapore workbench stay untouched.
# Defaults to --dry-run (no Apple Push sent). Real Apple Push requires:
#   deploy/monitor/drill.sh --live --confirm-live-push=AUTHORIZED [--device-id <uuid>] [--recovery-delay-ms 65000]
set -euo pipefail

if [ "$#" -eq 0 ]; then
  set -- --dry-run
fi

# Strictly validate arguments locally before forwarding over SSH.
args=()
for arg in "$@"; do
  case "$arg" in
    --dry-run|--live|--all-devices|--list-devices|--offline|--ack-expired)
      args+=("$arg")
      ;;
    --confirm-live-push=*|--device-id=*|--recovery-delay-ms=*|--extra-failures=*)
      val="${arg#*=}"
      [[ "$val" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "Invalid option value: $arg" >&2; exit 2; }
      args+=("$arg")
      ;;
    --confirm-live-push|--device-id|--recovery-delay-ms|--extra-failures)
      args+=("$arg")
      ;;
    *)
      [[ "$arg" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "Unsupported argument: $arg" >&2; exit 2; }
      args+=("$arg")
      ;;
  esac
done

quoted_args=""
for arg in "${args[@]}"; do
  quoted_args+=" $(printf '%q' "$arg")"
done

ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes stone-house-gz \
  "sudo -n bash -s --${quoted_args}" <<'GZ'
set -euo pipefail
release=$(readlink -f /opt/stonehouse-monitor/current)
. "$release.env"
docker run --rm --pull=never --log-driver=none --network=host --read-only \
  --cap-drop=ALL --security-opt no-new-privileges --user 65532:65532 \
  --memory=128m --pids-limit=64 --ulimit core=0 \
  -v "$release:/app:ro" -v /var/lib/stonehouse-monitor:/data:ro \
  --entrypoint node "$MONITOR_IMAGE" /app/main.mjs drill "$@"
GZ
