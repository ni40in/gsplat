"""Train a Photography scene using the Metal configurations from the speed study."""

import json
import shlex
import subprocess
import sys
import tempfile
import time
from pathlib import Path

if __package__:
    from .import_scene import TRANSFORM, write
    from .quality.speed import run_metal
    from .quality.speed.verify_master import strip_normals
    from .training_profiles import METAL_STEPS as STEPS
else:
    from import_scene import TRANSFORM, write
    from quality.speed import run_metal
    from quality.speed.verify_master import strip_normals
    from training_profiles import METAL_STEPS as STEPS


def worker():
    """Keep the Metal context in a child that exits before splat-transform starts."""
    path = Path.cwd().parent / "status.json"
    status = json.loads(path.read_text())

    def report(step, total):
        status.update(progress=step / total, message=f"msplat step {step:,} of {total:,}")
        write(path, status)

    run_metal.train(report)


def export_master(raw, target):
    # Match the benchmark's filtering and reject any nonzero normals. Publish
    # the 59-attribute master only after the entire conversion has succeeded.
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        filtered = Path(tmp) / "filtered.ply"
        converted = Path(tmp) / "scene.ply"
        subprocess.run([TRANSFORM, "--no-tty", raw, "--filter-nan", filtered], check=True)
        count = strip_normals(filtered, converted)
        converted.rename(target)
    return count


def train(work: Path, info: dict, status: dict):
    steps = STEPS[info["preset"]]
    out = work / "msplat"
    config = run_metal.prepare(work, out, steps)
    command = [sys.executable, "-u", str(Path(__file__).resolve()), "--worker"]
    info.update(train_command=shlex.join(command), msplat={"config": config})
    write(work / "run.json", info)
    status.update(stage="train", progress=0, message=f"Training with msplat · {steps:,} steps")
    write(work / "status.json", status)
    print(info["train_command"], flush=True)
    try:
        start = time.monotonic()
        with (work / "msplat.log").open("xb") as log:
            subprocess.run(command, cwd=out, stdout=log, stderr=subprocess.STDOUT, check=True)
        info["elapsed_s"]["train"] = time.monotonic() - start
        info["msplat"].update(json.loads((out / "stats.json").read_text()))
        with (work / "msplat.log").open("rb") as log:
            info["msplat"]["tile_overflow"] = any(
                b"WARNING: per-tile overflow" in line for line in log
            )
        write(work / "run.json", info)
        status.update(progress=1, message="Converting the msplat model")
        write(work / "status.json", status)
        start = time.monotonic()
        master = work / "exports/scene.ply"
        master.parent.mkdir()
        info["gaussians"] = export_master(out / "raw.ply", master)
        info["ply_bytes"] = master.stat().st_size
        info["elapsed_s"]["ply_export"] = time.monotonic() - start
        write(work / "run.json", info)
    except Exception:
        status.update(stage="error", message="Check msplat.log and training.log")
        write(work / "status.json", status)
        raise
    status.update(stage="trained", progress=1, message="PLY ready")
    write(work / "status.json", status)
    print(json.dumps(info, indent=2))


if __name__ == "__main__":
    if sys.argv[1:] != ["--worker"]:
        sys.exit("Use tools/train.py with an msplat job.")
    worker()
