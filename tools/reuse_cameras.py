"""Reuse a completed video import's camera solve without sharing mutable job files."""

import hashlib
import json
import math
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

import pycolmap as pc
from PIL import Image

if __package__:
    from .camera import middle_camera
    from .training_profiles import CAMERA_PRESETS
else:
    from camera import middle_camera
    from training_profiles import CAMERA_PRESETS


SCENE = re.compile(r"scene-[0-9a-f]{16}")
FRAME = re.compile(r"(?:frame_)?[0-9]+\.jpg")
INVALID = (OSError, ValueError, KeyError, TypeError, RuntimeError)


def regular(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Missing or linked file: {path.name}")
    return path


def read(path):
    data = json.loads(regular(path).read_text())
    if not isinstance(data, dict):
        raise ValueError("Invalid job record")
    return data


def digest(path):
    with regular(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def compatible(old, new):
    if old.get("input_type") or old.get("camera_recovery") or not old.get("video"):
        return False
    return (
        CAMERA_PRESETS[old["preset"]] == CAMERA_PRESETS[new["preset"]]
        and all(old["settings"][k] == new["settings"][k] for k in ("frames", "max_resolution"))
        and all(
            old[k] == new[k]
            for k in ("mapper", "pairing", "overlap", "loop_detection", "splat_local")
        )
        and old["versions"] == new["versions"]
    )


def candidates(work, video, info):
    """Only trust completed local video imports, including the project move index."""
    jobs = work.parent
    current = read(work / "import.json")
    if (
        current["id"] != work.name
        or current.get("source")
        or current.get("kind", "video") != "video"
    ):
        return
    index = jobs / "projects.json"
    moves = read(index)["moves"] if index.exists() else {}
    if not isinstance(moves, dict):
        return
    size = regular(video).stat().st_size
    for folder in jobs.glob("scene-*"):
        if folder == work or not SCENE.fullmatch(folder.name) or folder.is_symlink():
            continue
        try:
            item = read(folder / "import.json")
            if (
                item["id"] != folder.name
                or item.get("source")
                or item.get("recovery_report")
                or item.get("kind", "video") != "video"
                or item["size"] != size
                or moves.get(folder.name, item.get("project", "climbing-wall"))
                != current["project"]
                or read(folder / "status.json")["stage"] != "done"
            ):
                continue
            old = read(folder / "run.json")
            if not compatible(old, info) or old["preset"] != item["preset"]:
                continue
            source = folder / "source"
            clip = source / ("clip" + Path(item["file"]).suffix.lower())
            if source.is_symlink() or regular(clip).stat().st_size != size:
                continue
            metrics = read(folder / "metrics.json")
            if 0.3 <= metrics["registered_ratio"] <= 1 and metrics["points3D"] > 0:
                yield folder, clip, old, metrics
        except INVALID:
            continue


def prepare(folder, stage, old, metrics):
    """Rebuild the trainer inputs from the accepted raw model and its own frames."""
    model = folder / "colmap/sparse/0"
    frames = folder / "frames"
    if any(p.is_symlink() for p in (frames, model, model.parent, model.parent.parent)):
        raise ValueError("Linked reconstruction directory")
    raw = stage / "colmap/sparse/0"
    raw.mkdir(parents=True)
    for name in ("cameras.bin", "images.bin", "points3D.bin", "frames.bin", "rigs.bin"):
        if name in ("frames.bin", "rigs.bin") and not (model / name).exists():
            continue
        shutil.copyfile(regular(model / name), raw / name)
    recon = pc.Reconstruction(raw)
    files = {f.name: f for f in frames.glob("*.jpg") if FRAME.fullmatch(f.name)}
    images = {im.name: im for im in recon.images.values()}
    n = len(images)
    if (
        not recon.is_valid()
        or n < 3
        or n != recon.num_reg_images()
        or n != recon.num_images()
        or n != metrics["registered"]
        or recon.num_points3D() != metrics["points3D"]
        or not images.keys() <= files.keys()
        or n / len(files) < 0.3
        or not math.isclose(n / len(files), metrics["registered_ratio"])
    ):
        raise ValueError("Inconsistent registered views or point cloud")
    if "recovery" in old:
        retry = old["recovery"]
        if retry["frames"] != len(files) or not 0 < retry["fps"] <= 5:
            raise ValueError("Inconsistent frame sampling")

    copied = stage / "frames"
    copied.mkdir()
    for name, path in files.items():
        shutil.copyfile(regular(path), copied / name)
        if name in images:
            cam = recon.camera(images[name].camera_id)
            with Image.open(copied / name) as image:
                if image.size != (cam.width, cam.height) or image.format != "JPEG":
                    raise ValueError("Frame calibration mismatch")
                image.load()
    selected = frames / "selected_metadata.json"
    if selected.exists():
        shutil.copyfile(regular(selected), copied / selected.name)
    dataset = stage / "dataset"
    pc.undistort_images(
        output_path=dataset, input_path=raw, image_path=copied, output_type="COLMAP"
    )
    if {p.name for p in (dataset / "images").glob("*.jpg")} != images.keys():
        raise ValueError("Undistorted photos do not match the model")
    prepared = pc.Reconstruction(dataset / "sparse")
    if not prepared.is_valid() or prepared.num_reg_images() != n or not prepared.num_points3D():
        raise ValueError("Invalid undistorted model")
    # Check that the normal viewer camera selection can actually use this
    # reconstruction before publishing the folders into the new job.
    middle_camera(prepared)
    return len(files)


def reuse_cameras(job, video, info):
    work = job.work
    if not SCENE.fullmatch(work.name) or os.environ.get("SPLAT_REUSE_CAMERAS") == "0":
        return False
    started = time.monotonic()
    try:
        choices = sorted(
            candidates(work, video, info),
            key=lambda item: item[3]["registered_ratio"],
            reverse=True,
        )
    except INVALID:
        return False
    if not choices:
        return False
    job.update(stage="poses", message="Checking previous cameras against the complete video")
    fingerprint = digest(video)
    for folder, clip, old, metrics in choices:
        job.check_cancelled()
        with tempfile.TemporaryDirectory(dir=work) as tmp:
            stage = Path(tmp)
            try:
                # A re-imported scene may itself have reused a solve. Check
                # both the current bytes and its recorded source identity.
                prior = old.get("camera_reuse", {})
                if (
                    not isinstance(prior, dict)
                    or prior.get("video_sha256", fingerprint) != fingerprint
                ):
                    continue
                if digest(clip) != fingerprint:
                    continue
                count = prepare(folder, stage, old, metrics)
            except INVALID as exc:
                print(f"Skipping camera reuse from {folder.name}: {exc}", flush=True)
                continue
            job.check_cancelled()
            for name in ("frames", "colmap", "dataset"):
                (stage / name).rename(work / name)
        if "recovery" in old:
            info["recovery"] = old["recovery"]
        info["camera_reuse"] = dict(job=folder.name, video_sha256=fingerprint, frames=count)
        info["elapsed_s"]["camera_reuse"] = time.monotonic() - started
        job.update(
            stage="poses",
            progress=1,
            frames={"count": count},
            message=f"Reused {metrics['registered']} of {count} views from {folder.name}",
        )
        return True
    return False
