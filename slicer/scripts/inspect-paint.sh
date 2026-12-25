#!/bin/sh
# What support paint the slicer sees in a 3MF: per state, facets, area (mm²)
# and bounding box, from OrcaSlicer's --inspect-paint.
#   slicer/scripts/inspect-paint.sh plate.3mf [container]
set -e
file="$1"
container="${2:-pretty-print-slicer-1}"
[ -f "$file" ] || { echo "usage: $0 file.3mf [container]" >&2; exit 2; }
docker cp "$file" "$container:/tmp/inspect-paint.3mf" >/dev/null
docker exec "$container" sh -c 'cd /tmp && LC_ALL=C /opt/orca-slicer/AppRun --inspect-paint /tmp/inspect-paint.3mf 2>/dev/null | sed -n "/^{/,\$p"; rm -f /tmp/inspect-paint.3mf'
