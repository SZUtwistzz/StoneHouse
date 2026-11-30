#!/usr/bin/env bash
# Mac project checkout -> existing SSH hosts. The only value crossing between hosts is
# the public registration config. The monitor token and VAPID private key stay on GZ.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
gz=(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes stone-house-gz)
sg=(ssh -T -i "$HOME/.ssh/stone-house-sg" -o BatchMode=yes -o StrictHostKeyChecking=yes ubuntu@43.156.91.27)
stage=$(mktemp -d "${TMPDIR:-/tmp}/stonehouse-monitor.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
files=(package.json package-lock.json main.mjs monitor.mjs assistant-relay.mjs transport.mjs drill.mjs compose.yaml)
cp "${files[@]}" "$stage/"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund) >&2
release=$(shasum -a 256 "${files[@]}" | shasum -a 256 | cut -d' ' -f1)
root=/opt/stonehouse-monitor
release_path=$root/releases/$release
# An incomplete upload stays outside the published release. Install and start operations each run against immutable release paths.
gz_stage=$("${gz[@]}" "sudo -n install -d -m 0755 $root/releases && sudo -n mktemp -d $root/releases/upload.XXXXXXXX")
[[ $gz_stage =~ ^/opt/stonehouse-monitor/releases/upload\.[a-zA-Z0-9]+$ ]]
COPYFILE_DISABLE=1 tar --no-xattrs -C "$stage" -czf - . | "${gz[@]}" "sudo -n tar -xzf - -C '$gz_stage' --no-same-owner"
"${gz[@]}" "sudo -n bash -s -- '$gz_stage' '$release_path'" <<'GZ'
set -euo pipefail
source_dir=$1
dest=$2
exec 9>/opt/stonehouse-monitor/install.lock
flock 9
if test -d "$dest"; then rm -rf -- "$source_dir"; else
  chmod -R a+rX "$source_dir"
  mv -- "$source_dir" "$dest"
fi
install -d -m 0700 /var/lib/stonehouse-monitor
chown 65532:65532 /var/lib/stonehouse-monitor
edge=$(docker ps -q --filter label=com.docker.compose.project=stonehouse-edge --filter label=com.docker.compose.service=edge)
if [ -n "$edge" ]; then image=$(docker inspect --format '{{.Image}}' "$edge")
else image=$(docker image inspect --format '{{.Id}}' node:22-alpine); fi
# Use a local immutable tag so Compose never resolves a registry reference.
tag=stonehouse-monitor-node:${image#sha256:}
docker tag "$image" "$tag"
export MONITOR_IMAGE=$tag MONITOR_CODE=$dest
docker run --rm --pull=never --network=none --read-only --cap-drop=ALL --security-opt no-new-privileges \
  --user 65532:65532 -v "$dest:/app:ro" -v /var/lib/stonehouse-monitor:/data --entrypoint node "$tag" /app/main.mjs init
printf 'MONITOR_IMAGE=%s\nMONITOR_CODE=%s\n' "$tag" "$dest" > "$dest.env"
chmod 0600 "$dest.env"
GZ
# Use a private temp script on SG; both SSH streams are noninteractive. Neither stream prints subscription credentials.
sg_script=$("${sg[@]}" 'umask 077 && mktemp /tmp/stonehouse-monitor-config.XXXXXXXX')
[[ $sg_script =~ ^/tmp/stonehouse-monitor-config\.[a-zA-Z0-9]+$ ]]
"${sg[@]}" "cat > '$sg_script'" < accept-config.py
"${gz[@]}" "sudo -n bash -c 'set -eu; . $release_path.env; docker run --rm --pull=never --log-driver=none --network=none --read-only --cap-drop=ALL --security-opt no-new-privileges --user 65532:65532 -v $release_path:/app:ro -v /var/lib/stonehouse-monitor:/data:ro --entrypoint node \"\$MONITOR_IMAGE\" /app/main.mjs export-public'" \
  | "${sg[@]}" "sudo -n python3 -I '$sg_script'; result=\$?; rm -f -- '$sg_script'; exit \$result"
"${gz[@]}" "sudo -n bash -s -- '$release_path'" <<'GZ'
set -euo pipefail
dest=$1
exec 9>/opt/stonehouse-monitor/install.lock
flock 9
started=$(date +%s)000
compose=(docker compose --env-file "$dest.env" -f "$dest/compose.yaml")
"${compose[@]}" up -d --pull never monitor
ln -sfn "$dest" /opt/stonehouse-monitor/current
for attempt in $(seq 1 40); do
  if "${compose[@]}" exec -T monitor node /app/main.mjs verify "$started" 2>/dev/null; then exit 0; fi
  sleep 2
done
echo 'Public probe or fresh authenticated SG sync did not verify. Inspect sanitized monitor status.' >&2
exit 1
GZ
echo 'Guangzhou monitor installed. Check sanitized status with deploy/monitor/status.sh.'
