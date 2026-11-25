#!/bin/sh
# Run once on the host after the existing private workbench volume is unlocked.
# Optional argument is the earliest permitted first read, as an ISO timestamp with offset.
set -eu
[ "$#" -le 1 ]
umask 077
vol=/srv/stone-house-private
mountpoint -q "$vol"
[ "$(findmnt -n -o SOURCE -T "$vol")" = /dev/mapper/stone-house-mail ]
install -d -m 0700 "$vol/szu"
install -d -m 0700 -o 1200 -g 1201 "$vol/szu/browser"
install -d -m 2770 -o 1200 -g 1000 "$vol/szu/control"
python3 - "$vol/keys" "${1:-}" <<'PY'
from datetime import datetime
import os
from pathlib import Path
import secrets
import sys
import tempfile

directory = Path(sys.argv[1])
first = sys.argv[2]
if first:
    when = datetime.fromisoformat(first.replace("Z", "+00:00"))
    if when.tzinfo is None:
        raise ValueError("First read requires a timezone")
    existing = directory / "changke-not-before"
    if existing.exists():
        previous = datetime.fromisoformat(existing.read_text().strip().replace("Z", "+00:00"))
        if previous < when:
            raise ValueError("Existing first-read limit is earlier than requested")
# VNC authentication uses eight characters. Only the SSH loopback forward reaches the viewer.
settings = [
    ("szu-vnc-password", secrets.token_urlsafe(6), (1200, 1201)),
]
if first:
    settings.append(("changke-not-before", when.isoformat(), (0, 0)))
settings.append(
    ("changke-interval-minutes", "180", (0, 0)),
)
for name, value, owner in settings:
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temp:
        temp.write((value + "\n").encode())
        temp.flush()
        os.fchown(temp.fileno(), *owner)
        os.fchmod(temp.fileno(), 0o400)
    try:
        try:
            os.link(temp.name, directory/name)
        except FileExistsError:
            pass
    finally:
        os.unlink(temp.name)
PY
echo '畅课私有存储已就绪。'
