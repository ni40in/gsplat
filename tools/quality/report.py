"""Build the offline gallery and a portable numeric record of the climbing wall runs."""

import argparse
import hashlib
import json
import math
import os
import shutil
from pathlib import Path
from statistics import fmean

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs/training"
JOBS = ROOT / "splat-local-main/jobs"


def read(path):
    return json.loads(path.read_text())


def write(path, data):
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def model_specs(root):
    high = JOBS / "wide-high"
    preview = JOBS / "wide-preview"
    detail = root / "detail"
    return {
        "preview": (
            "Preview",
            10000,
            preview / "exports/scene.html",
            preview / "exports/scene.ply",
        ),
        "high15": ("High 15k", 15000, root / "high15.html", high / "checkpoints/export_15000.ply"),
        "high": ("High", 18000, high / "exports/scene.html", high / "exports/scene.ply"),
        "high-fine": ("High · Fine", 18000, root / "high-fine.html", high / "exports/scene.ply"),
        "step1000": (
            "Detail 1k",
            19000,
            detail / "step1000.html",
            detail / "checkpoints/export_1000.ply",
        ),
        "detail": ("Detail 2k", 20000, detail / "exports/scene.html", detail / "exports/scene.ply"),
        "detail-fine": (
            "Detail 2k · Fine",
            20000,
            detail / "exports/fine.html",
            detail / "exports/scene.ply",
        ),
    }


def import_baselines(dest, names):
    """Reuse Preview and High only if all 12 source crops are byte-identical."""
    frames = dest / "frames"
    old = ROOT / "results/Training/frames"
    for name in names:
        file = "source-" + name + ".png"
        if digest(old / file) != digest(frames / file):
            raise ValueError("Reference mismatch for " + name)
    for key in ("high", "preview"):
        if (dest / key).exists():
            continue
        (dest / key).mkdir()
        for file in ["scores.json", "lpips.json"]:
            shutil.copyfile(DOC / (key + "-" + file), dest / key / file)
        for name in names:
            file = key + "-" + name + ".png"
            shutil.copyfile(old / file, frames / file)


def check_metrics(key, views, scores, lpips):
    if (
        lpips["key"] != key
        or scores["crop"] != lpips["crop"]
        or scores["crop"] != [692, 1230]
        or set(views) != set(scores["views"])
        or set(views) != set(lpips["views"])
    ):
        raise ValueError("Mismatched inputs for " + key)
    samples = []
    for name, view in views.items():
        score = scores["views"][name]
        if score["index"] != view["source_index"]:
            raise ValueError("Mismatched frame index for " + key)
        samples.append([score["luma_ssim"], score["psnr_db"], lpips["views"][name]])
    for values, mean in zip(zip(*samples), [scores["luma_ssim"], scores["psnr_db"], lpips["mean"]]):
        if not math.isfinite(mean) or not math.isclose(fmean(values), mean, abs_tol=1e-9):
            raise ValueError("Inconsistent mean for " + key)
    return samples


def build(root, stage, pick, reuse):
    dest = root / stage
    confirmation = stage == "confirmation"
    views = read(DOC / ("confirmation.json" if confirmation else "high-holdout.json"))
    views.pop("initial")
    if not confirmation and reuse:
        import_baselines(dest, views)
    frames = [dict(name=k, index=v["source_index"], seconds=v["seconds"]) for k, v in views.items()]
    result = dict(frames=frames, arms={}, pick=pick, start=0 if confirmation else 5)
    speed = ROOT / "results/Training/index.html"
    if speed.exists():
        result["speed"] = os.path.relpath(speed, dest)
    for key, (title, steps, viewer, master) in model_specs(root).items():
        if not (dest / key / "scores.json").exists():
            continue
        if confirmation and key not in ("high", pick):
            raise ValueError("Use only High and the selected candidate for confirmation")
        scores = read(dest / key / "scores.json")
        lpips = read(dest / key / "lpips.json")
        samples = check_metrics(key, views, scores, lpips)
        for name in views:
            for prefix in ("source", key):
                if not (dest / "frames" / f"{prefix}-{name}.png").is_file():
                    raise FileNotFoundError(f"Missing {prefix}-{name}.png")
        with master.open("rb") as f:
            n = int(f.read(4096).split(b"element vertex ")[1].splitlines()[0])
        result["arms"][key] = dict(
            title=title,
            steps=steps,
            splats=n,
            viewer=os.path.relpath(viewer, dest),
            html_bytes=viewer.stat().st_size,
            html_sha256=digest(viewer),
            lpips=lpips["mean"],
            ssim=scores["luma_ssim"],
            psnr=scores["psnr_db"],
            samples=samples,
        )
    if not {"high", pick} <= result["arms"].keys():
        raise ValueError("Need both High and the selected model")
    if confirmation:
        result.update(
            title="Confirmation · 12 new views",
            other="Compare methods",
            link="../validation/index.html",
            explanation="The model was chosen on a separate set of 12 views. These new frames check that choice against High.",
        )
    else:
        result.update(
            title="Model selection · 12 views",
            other="Check on new frames",
            link="../confirmation/index.html",
            explanation="Detail adds high-resolution training to High. Fine uses a tighter colour error target during export.",
        )
    (dest / "scores.js").write_text(
        "const results = " + json.dumps(result, allow_nan=False) + ";\n"
    )
    shutil.copyfile(Path(__file__).with_name("gallery.html"), dest / "index.html")
    result.pop("speed", None)
    for arm in result["arms"].values():
        arm.pop("viewer")
    result.update(
        sample_columns=["luma_ssim", "psnr_db", "lpips"],
        metric="LPIPS-Squeeze v0.1",
        crop=[692, 1230],
    )
    write(dest / "results.json", result)
    return {frame["index"] for frame in frames}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--pick", required=True)
    parser.add_argument(
        "--reuse-baselines",
        action="store_true",
        help="Import saved validation images for High and Preview",
    )
    args = parser.parse_args()
    root = args.root.resolve()
    first = build(root, "validation", args.pick, args.reuse_baselines)
    second = build(root, "confirmation", args.pick, False)
    if len(first | second) != 24:
        raise ValueError("Expected 24 unique evaluation frames")
