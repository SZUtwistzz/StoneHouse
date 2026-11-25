#!/bin/sh
set -eu
exec ssh -t -o BatchMode=yes -o StrictHostKeyChecking=yes -i "$HOME/.ssh/stone-house-sg" ubuntu@43.156.91.27 'mountpoint -q /srv/stone-house-private && sudo docker run --rm -it --network none --log-driver none --read-only --cap-drop ALL --security-opt no-new-privileges --mount type=bind,source=/srv/stone-house-private/data,target=/data stone-house-public:candidate node dist/cli/enroll-authenticator.js'
