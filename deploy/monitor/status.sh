#!/bin/sh
set -eu
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes stone-house-gz 'sudo -n bash -s' <<'GZ'
set -eu
release=$(readlink -f /opt/stonehouse-monitor/current)
docker compose --env-file "$release.env" -f "$release/compose.yaml" exec -T monitor node /app/main.mjs status
GZ
