"""Refine the current import's High checkpoint using its own registered cameras."""

import math
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

if __package__:
    from . import quality_dataset, quality_train
    from .reconstruct import frames, write
else:
    import quality_dataset
    import quality_train
    from reconstruct import frames, write


def selected_frames(work, info, registered):
    """Return decoded frame indices for registered views and the sampling grid, if any."""
    audit = work / "frame-audit.json"
    if audit.is_file():
        data = quality_dataset.read(audit)
        rejected = set(data["summary"]["ambiguous_or_poor_matches"])
        if not rejected.intersection(registered):
            rows = {
                r["source_index"]: r["file"] for r in data["selected"] if r["file"] in registered
            }
            if set(rows.values()) == registered:
                return rows, None

    # The indices recorded by Sharp Frames refer to the FPS-filtered stream.
    # Replay the selector's grid before selecting, including variable-rate input.
    metadata = work / "frames/selected_metadata.json"
    if "recovery" in info:
        fps = info["recovery"]["fps"]
        rows = {int(Path(name).stem.removeprefix("frame_")) - 1: name for name in registered}
    else:
        duration = frames._ffprobe_duration(Path(info["video"]))
        count = info["settings"]["frames"]
        if metadata.is_file():
            fps = min(30, max(10, math.ceil(3 * count / max(int(duration), 1))))
            items = quality_dataset.read(metadata)["selected_items"]
            rows = {
                r["original_index"]: r["output_filename"]
                for r in items
                if r["output_filename"] in registered
            }
        else:
            # Splat Local's uniform FFmpeg fallback numbers outputs from one.
            fps = max(count / max(duration, 0.1), 0.1)
            rows = {int(Path(name).stem) - 1: name for name in registered}
    if set(rows.values()) != registered:
        raise ValueError("Frame indices do not cover the registered images")
    return rows, fps


def prepare_input(work, info, initial, dataset, registered, edge):
    if dataset.exists():
        raise FileExistsError(dataset)
    if info.get("input_type") == "splatking_lidar":
        # The importer already staged all registered photos at the refinement
        # resolution. Brush applies the lower High limit during the first pass.
        copy_registered(work, dataset, initial)
        return dict(source="lidar_photos", init_sha256=quality_train.digest(initial))
    try:
        names, fps = selected_frames(work, info, registered)
        return quality_dataset.rebuild(
            work, dataset, Path(info["video"]), initial, names, edge, fps
        )
    except (ValueError, KeyError, subprocess.CalledProcessError) as error:
        # A mismatched frame would corrupt the association between image and
        # camera. Keep the known-good registered set together in that case.
        reason = str(error)
        print(f"Using registered images for refinement. {reason}", flush=True)
    if dataset.exists():
        shutil.rmtree(dataset)
    copy_registered(work, dataset, initial)
    return dict(fallback=reason, init_sha256=quality_train.digest(initial))


def copy_registered(work, dataset, initial):
    dataset.mkdir()
    for subdir in ["sparse", "images"]:
        shutil.copytree(work / "dataset" / subdir, dataset / subdir, copy_function=os.link)
    shutil.copyfile(initial, dataset / "init.ply")


def refine(work: Path, info: dict, status: dict, initial: Path) -> Path:
    """Stage registered views, train for 2,000 more steps and return the new PLY."""
    out = work / "refinement"
    out.mkdir()
    settings = quality_train.settings_for("detail")
    registered = {p.name for p in (work / "dataset/images").glob("*.jpg")}
    if not registered:
        raise ValueError("No registered images for refinement")
    total = settings["total_steps"]

    def update(progress, message):
        status.update(stage="refine", progress=progress, message=message)
        write(work / "status.json", status)
        print(message, flush=True)

    update(0, "Preparing registered views for refinement")
    start = time.monotonic()
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        dataset = Path(tmp) / "dataset"
        source = prepare_input(work, info, initial, dataset, registered, settings["max_resolution"])
        info["elapsed_s"]["refine_prepare"] = time.monotonic() - start
        info["refinement"] = dict(source, settings=settings, views=len(registered))
        write(work / "run.json", info)
        if source.get("source") == "lidar_photos":
            update(0, f"Refining {len(registered)} registered LiDAR photos")
        elif "fallback" in source:
            update(0, "Refining at High resolution because source frames could not be verified")
        else:
            update(
                0,
                f"Refining {len(registered)} registered views at {source['width']} × {source['height']}",
            )

        def progress(step):
            update(step / total, f"Refinement step {step:,} of {total:,}")

        final, elapsed = quality_train.train_checkpoint(
            dataset, out, settings, len(registered), progress
        )
        info["elapsed_s"]["refine"] = elapsed
        info["refinement"]["checkpoint"] = str(final.relative_to(work))
        write(work / "run.json", info)
    update(1, "Refinement complete")
    return final
