"""Capture one offline model on a frozen camera set and save the per-frame metrics."""

import argparse
import re
import shutil
import subprocess
from pathlib import Path

from score import read, score

ROOT = Path(__file__).resolve().parents[2]
HIGH = ROOT / "splat-local-main/jobs/wide-high"
DOC = ROOT / "docs/training"


def evaluate(viewer, key, output, lpips_python, confirmation=False):
    if key in {"source", "frames"} or not re.fullmatch("[a-z0-9][a-z0-9-]*", key):
        raise ValueError("Use a lowercase model name other than source or frames")
    views = DOC / ("confirmation.json" if confirmation else "high-holdout.json")
    output = output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    frames = output / "frames"
    frames.mkdir(exist_ok=True)
    dest = output / key
    dest.mkdir()
    checks = dest / "checks"
    with (dest / "browser.log").open("wb") as log:
        subprocess.run(
            [
                "node",
                ROOT / ".viewer/check.mjs",
                viewer.resolve(strict=True),
                checks,
                "1080",
                "1716",
                views,
            ],
            check=True,
            stdout=log,
            stderr=subprocess.STDOUT,
            cwd=ROOT,
        )
    score(HIGH, views, [checks])
    data = read(checks / "scores.json")
    for label in data["views"]:
        ref = frames / ("source-" + label + ".png")
        source = checks / (label + "-reference.png")
        if ref.exists():
            if source.read_bytes() != ref.read_bytes():
                raise ValueError("Source mismatch for " + label)
        else:
            shutil.copyfile(source, ref)
        shutil.copyfile(checks / (label + "-aligned.png"), frames / (key + "-" + label + ".png"))
    shutil.copyfile(checks / "scores.json", dest / "scores.json")
    subprocess.run(
        [
            lpips_python,
            "-B",
            ROOT / "tools/quality_lpips.py",
            frames,
            frames,
            key,
            dest / "lpips.json",
        ],
        check=True,
        cwd=ROOT,
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("viewer", type=Path)
    p.add_argument("key")
    p.add_argument("output", type=Path)
    p.add_argument("--confirmation", action="store_true")
    p.add_argument("--lpips-python", required=True, type=Path)
    args = p.parse_args()
    evaluate(args.viewer, args.key, args.output, args.lpips_python, args.confirmation)
