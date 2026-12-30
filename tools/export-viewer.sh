#!/bin/bash
# Single-file, offline SuperSplat viewer. The optional JSON is one camera
# {"position":[x,y,z],"target":[x,y,z],"fov":70,"up":[0,1,0]} in PlayCanvas coordinates.
set -euo pipefail
if (( $# < 1 || $# > 3 )); then
    echo "Usage: $0 MODEL.ply [OUTPUT.html] [CAMERA.json]" >&2
    exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd)
tool="$root/.viewer/node_modules/.bin/splat-transform"
if [[ ! -x "$tool" ]]; then
    echo "Install the local tools first: (cd '$root/.viewer' && npm ci --ignore-scripts --no-audit --no-fund)" >&2
    exit 1
fi
input=$1
output=${2:-"${input%.*}.html"}
if [[ ! -f "$input" || "$input" != *.ply || "$output" != *.html ]]; then
    echo "Expected a local .ply file and .html output path" >&2
    exit 2
fi
if [[ -e "$output" || -L "$output" ]]; then
    echo "Choose a fresh output path. $output already exists" >&2
    exit 1
fi
# Absolute paths keep local file names from being treated as CLI options or URLs.
[[ "$input" = /* ]] || input="$PWD/$input"
[[ "$output" = /* ]] || output="$PWD/$output"
mkdir -p "$(dirname "$output")"
work=$(mktemp -d "$(dirname "$output")/.viewer.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
args=(--no-tty)
# Optional tighter SOG colour budget for the quality comparison. Leaving this
# unset preserves the pinned exporter's automatic palette selection.
if [[ -n "${SPLAT_SH_COLOR_ERROR:-}" ]]; then
    args+=(--sh-color-error "$SPLAT_SH_COLOR_ERROR")
fi
if (( $# == 3 )); then
    rotation=$(node "$root/.viewer/camera.mjs" "$3" "$work/settings.json")
    args+=(--viewer-settings "$work/settings.json" "$input" "--rotate=$rotation")
else
    args+=("$input")
fi
"$tool" "${args[@]}" --filter-nan "$work/scene.html"

# Keep the embedded SOG, codecs and controls. Block remote assets, including
# optional WebXR controller profiles, and start with the camera paused.
python3 - "$work/scene.html" "$output" <<'PY'
from pathlib import Path
import os
import sys
source, target = map(Path, sys.argv[1:])
html = source.read_bytes()
header = b'<meta charset="UTF-8" />'
bootstrap = b'id="sse-bootstrap">{'
if (html.count(header) != 1 or html.count(bootstrap) != 1
        or b'"contentUrl":"data:application/octet-stream;base64,' not in html):
    raise SystemExit('Unexpected viewer template or missing embedded model')
policy = b"""
        <meta name="referrer" content="no-referrer">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; worker-src blob: data:; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob: data:; font-src data:; media-src blob: data:; form-action 'none'">"""
html = html.replace(header, header+policy, 1)
html = html.replace(bootstrap, bootstrap+b'"flags":{"noanim":true},', 1)
# The About panel links are optional. Keep the credits as plain text.
for name in (b'supersplat-viewer', b'engine'):
    html = html.replace(b'href=\\"https://github.com/playcanvas/'+name+b'\\"', b'')
source.write_bytes(html)
os.link(source, target)  # Atomic, refuses to replace an existing file.
print(f'Offline viewer: {target} ({len(html):,} bytes)')
PY
