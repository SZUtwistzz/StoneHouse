#!/bin/sh
set -eu
SE_VNC_PASSWORD=$(cat /run/secrets/szu_vnc_password)
[ "${#SE_VNC_PASSWORD}" -eq 8 ]
export SE_VNC_PASSWORD
exec /opt/bin/entry_point.sh "$@"
