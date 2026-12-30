#!/bin/bash
# Repeat a 1× SplatKing capture in a new job directory.
set -euo pipefail
cd "$(dirname "$0")"
preset=${1:-preview}
if [[ $# -gt 1 || ! "$preset" =~ ^(msplat|msplat-fast|instant|quick|enhanced|draft|preview|high|detail)$ ]]; then
    echo "Usage: ./repeat.sh [msplat|msplat-fast|instant|quick|enhanced|draft|preview|high|detail]" >&2
    exit 2
fi
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
app="$PWD/splat-local-main"
python="$app/.venv/bin/python"
video="${SPLAT_VIDEO:-$PWD/raw/wide.mov}"
if [[ -z "${SPLAT_VIDEO:-}" && ! -f "$video" && -L "$app/jobs/wide-preview/input.mov" ]]; then
    video="$app/jobs/wide-preview/input.mov"
fi
[[ -f "$video" ]] || { echo "Place your capture at raw/wide.mov or set SPLAT_VIDEO to a video file." >&2; exit 1; }
for path in "$python" .viewer/node_modules/.bin/splat-transform; do
    [[ -e "$path" ]] || { echo "Missing $path. See README.md" >&2; exit 1; }
done
grep -q SPLAT_OFFLINE "$app/server/stages/poses_colmap.py" || { echo "Restore the bundled poses_colmap.py with offline mode." >&2; exit 1; }
export SPLAT_OFFLINE=1
mkdir -p "$app/jobs"
job=$(mktemp -d "$app/jobs/wide-${preset}-$(date +%Y%m%d-%H%M%S)-XXXXXX")
echo "Job directory   $job"
caffeinate -i -w $$ &
trap 'echo "Stopped. See the latest log in $job" >&2' ERR
"$python" -u tools/reconstruct.py "$video" "$job" "$preset" 2>&1 | tee "$job/reconstruction.log"
"$python" tools/pose_report.py "$job" --svg "$job/trajectory.svg" | tee "$job/poses.json"
"$python" tools/frame_audit.py "$job" | tee "$job/audit.log"
"$python" -u tools/train.py "$job" 2>&1 | tee "$job/training.log"
"$python" -u tools/finish.py "$job" 2>&1 | tee "$job/export.log"
"$python" tools/check_master.py "$job"
echo "Master PLY      $job/exports/scene.ply"
echo "Offline viewer  $job/exports/scene.html"
