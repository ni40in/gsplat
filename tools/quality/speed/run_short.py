"""Measure a shortened Brush schedule on the saved Preview cameras in a new directory."""

import json
import subprocess
import sys
import time
from pathlib import Path

job = Path("splat-local-main/jobs/wide-preview").resolve()
out = Path(sys.argv[1]).resolve()
exports = out / "exports"
checks = out / "checkpoints"
out.mkdir()
checks.mkdir()
exports.mkdir()
cmd = [
    str(Path("splat-local-main/vendor/brush").resolve()),
    str(job / "dataset"),
    "--total-steps",
    "4000",
    "--max-splats",
    "1500000",
    "--sh-degree",
    "3",
    "--max-resolution",
    "1536",
    "--refine-every",
    "75",
    "--growth-stop-iter",
    "3000",
    "--export-every",
    "500",
    "--export-path",
    str(checks),
    "--export-name",
    "export_{iter}.ply",
]
print(cmd, flush=True)
with (out / "training.log").open("wb") as log:
    start = time.monotonic()
    subprocess.run(cmd, cwd=out, stdout=log, stderr=subprocess.STDOUT, check=True)
    elapsed = time.monotonic() - start
print("Wall seconds", elapsed, flush=True)
final = next(p for p in checks.glob("export_*.ply") if int(p.stem[7:]) == 4000)
ply = exports / "scene.ply"
subprocess.run(
    [".viewer/node_modules/.bin/splat-transform", "--no-tty", final, "--filter-nan", ply],
    check=True,
)
with ply.open("rb") as stream:
    num = int(stream.read(4096).split(b"element vertex ")[1].splitlines()[0])
info = dict(gaussians=num, train_args=cmd[2:-4], job=job.name, wall_s=elapsed)
(out / "run.json").write_text(json.dumps(info, indent=2) + "\n")
subprocess.run(
    ["tools/export-viewer.sh", ply, exports / "scene.html", job / "camera.json"], check=True
)
subprocess.run([sys.executable, "-B", "tools/check_master.py", out], check=True)
