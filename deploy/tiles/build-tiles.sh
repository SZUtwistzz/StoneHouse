#!/bin/sh
# Build the offline base map for the 足迹 page: one PMTiles extract of the
# area you live in, cut from a public Protomaps daily build (OpenStreetMap data).
# The file is served same-origin by the workbench, so viewing the map never
# tells a third-party tile server where you are looking.
#
# Needs the `pmtiles` CLI (https://github.com/protomaps/go-pmtiles/releases).
# Only the requested bounding box is downloaded (HTTP range reads).
#
# Usage: deploy/tiles/build-tiles.sh <output-dir> [west,south,east,north] [maxzoom]
#   default box: Shenzhen + Hong Kong, maxzoom 15 (a few hundred MB at most)
set -eu

OUT_DIR=${1:?output directory, e.g. backend/data/integration/tiles}
BBOX=${2:-113.75,22.15,114.65,22.87}
MAXZOOM=${3:-15}
BUILD=${PROTOMAPS_BUILD:-$(date -u -v-1d +%Y%m%d 2>/dev/null || date -u -d yesterday +%Y%m%d)}
SOURCE="https://build.protomaps.com/${BUILD}.pmtiles"

command -v pmtiles >/dev/null 2>&1 || { echo "pmtiles CLI not found (see header)" >&2; exit 1; }
mkdir -p "$OUT_DIR"
TMP="$OUT_DIR/basemap.pmtiles.partial"
echo "extracting $BBOX up to z$MAXZOOM from build $BUILD"
pmtiles extract "$SOURCE" "$TMP" --bbox="$BBOX" --maxzoom="$MAXZOOM"
mv "$TMP" "$OUT_DIR/basemap.pmtiles"
pmtiles show "$OUT_DIR/basemap.pmtiles" | head -n 12
echo "done: $OUT_DIR/basemap.pmtiles"
