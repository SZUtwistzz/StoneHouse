#!/bin/sh
set -eu
SE_VNC_PASSWORD=$(cat /run/secrets/szu_vnc_password)
[ "${#SE_VNC_PASSWORD}" -eq 8 ]
export SE_VNC_PASSWORD
# Remove stale Chromium profile locks left behind by a recreated container.
rm -f /state/profile/SingletonLock /state/profile/SingletonSocket /state/profile/SingletonCookie 2>/dev/null || true
exec /opt/bin/entry_point.sh "$@"
