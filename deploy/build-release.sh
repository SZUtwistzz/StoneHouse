#!/usr/bin/env bash
# Build on the trusted Mac's Linux Docker engine. Output must be a new directory.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
out=${1:?usage: build-release.sh NEW_DIRECTORY linux/amd64|linux/arm64 [--changke]}
platform=${2:?target platform required}
case "$platform" in linux/amd64|linux/arm64) ;; *) echo 'Unsupported platform' >&2; exit 2;; esac
case "${3:-}" in ''|--changke) ;; *) exit 2;; esac
mkdir -m 0700 "$out"
out=$(cd "$out" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$root"

npm --prefix backend run typecheck
npm --prefix backend test
npm --prefix backend run build
npm --prefix frontend run typecheck
npm --prefix frontend test
npm --prefix frontend run test:integration
python3 -B deploy/test_workbench_release.py
python3 -B deploy/edge/test_receiver_release.py
if [[ "${3:-}" == --changke ]]; then python3 -B -m unittest discover -s deploy -p 'test_szu_changke_*.py'; fi
node --test deploy/monitor/monitor.test.mjs

if docker buildx version >/dev/null 2>&1; then builder=(docker buildx); else builder=(docker-buildx); fi
images=()
build_image() {
  local name=$1 file=$2 context=$3 tag id
  tag="stone-house-$name:build-$$"
  "${builder[@]}" build --platform "$platform" --provenance=false --load -t "$tag" -f "$file" "$context"
  id=$(docker image inspect -f '{{.Id}}' "$tag")
  [[ "$id" =~ ^sha256:[0-9a-f]{64}$ ]]
  local release="stone-house-$name:release-${id#sha256:}"
  docker tag "$id" "$release"
  docker image rm "$tag" >/dev/null
  images+=("$release")
  echo "$id" > "$scratch/$name"
}
build_image workbench deploy/Dockerfile .
if [[ "${3:-}" == --changke ]]; then build_image changke deploy/Dockerfile.changke deploy; fi
docker image save "${images[@]}" | gzip -1 > "$out/images.tar.gz"
cp "$here/edge/agent.mjs" "$here/edge/compose.qq-main.yaml" "$out/"
for file in compose.yaml compose.chat.yaml compose.changke.yaml start-workbench.sh check-chat-volume.sh \
            workbench-release.py schema-check.mjs; do cp "$here/$file" "$out/$file"; done
python3 - "$out" "$scratch" "$platform" <<'PY'
import hashlib, json, sys
from pathlib import Path
out, scratch = map(Path, sys.argv[1:3])
images = {p.name: p.read_text().strip() for p in scratch.iterdir() if p.name in ("workbench", "changke")}
(out / "release.json").write_text(json.dumps({"platform": sys.argv[3], "images": images}, indent=2) + "\n")
files = sorted(out.iterdir())
with (out / "SHA256SUMS").open("w") as manifest:
    for path in files:
        digest = hashlib.sha256()
        with path.open("rb") as fd:
            for chunk in iter(lambda: fd.read(1024 * 1024), b""):
                digest.update(chunk)
        manifest.write(f"{digest.hexdigest()}  {path.name}\n")
PY
echo "Release package ready: $out"
