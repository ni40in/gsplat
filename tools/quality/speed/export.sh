#!/bin/bash
set -euo pipefail
job=$1
arm=$2
mkdir "$arm/exports"
.viewer/node_modules/.bin/splat-transform --no-tty "$arm/raw.ply" --filter-nan "$arm/exports/scene.ply"
tools/export-viewer.sh "$arm/exports/scene.ply" "$arm/exports/scene.html" "$job/camera.json"
