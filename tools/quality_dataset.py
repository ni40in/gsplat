"""Rebuild registered training views from original video frames at higher resolution."""

import argparse
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import cv2 as cv
import numpy as np
import pycolmap


def read(path):
    return json.loads(path.read_text())


def training_indices(audit, views):
    rows = audit["selected"]
    indices = [r["source_index"] for r in rows]
    if (
        audit["summary"]["ambiguous_or_poor_matches"]
        or not indices
        or indices != sorted(set(indices))
    ):
        raise ValueError("Need unique, ordered, unambiguous frame matches")
    test = {v["source_index"] for key, v in views.items() if key != "initial"}
    if test.intersection(indices):
        raise ValueError("Evaluation frames overlap training")
    return indices


def warp_map(raw, target, w, h):
    """Map output pixel centers into the originally recorded, rotated frame."""
    if raw.model.name != "SIMPLE_RADIAL" or target.model.name != "PINHOLE":
        raise ValueError("Expected SIMPLE_RADIAL and PINHOLE")
    # PIL and FFmpeg round the shorter side when preparing the High images.
    if abs(raw.width * h - raw.height * w) > max(w, h):
        raise ValueError("Unexpected video orientation or crop")
    f, cx, cy, k = raw.params
    fx, fy, tx, ty = target.params
    y, x = np.indices((target.height, target.width), dtype=np.float32)
    x = (x + 0.5 - tx) / fx
    y = (y + 0.5 - ty) / fy
    r = 1 + k * (x * x + y * y)
    u = ((x * r * f + cx) * (w / raw.width) - 0.5).astype("f")
    v = ((y * r * f + cy) * (h / raw.height) - 0.5).astype("f")
    return cv.convertMaps(u, v, cv.CV_16SC2)


def coarsen(image):
    return cv.resize(image, (90, 160), interpolation=cv.INTER_AREA)


def prepare(job, out, views, edge):
    video = job / "input.mov"
    audit = read(job / "frame-audit.json")
    indices = training_indices(audit, read(views))
    training_indices(audit, read(views.with_name("confirmation.json")))
    if len(indices) != 200 or not video.is_file():
        raise ValueError("Expected the saved wide-high job")
    names = {i: row["file"] for i, row in zip(indices, audit["selected"])}
    summary = rebuild(job, out, video, job / "checkpoints/export_18000.ply", names, edge)
    (out.parent / (out.name + "-manifest.json")).write_text(json.dumps(summary, indent=2) + "\n")


def rebuild(job, out, video, initial, names, edge, fps=None):
    """Decode selected indices, optionally on the same FPS grid as the selector."""
    indices = sorted(names)
    if not indices or indices[0] < 0:
        raise ValueError("Expected zero-based frame indices")
    probe = json.loads(
        subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_streams",
                "-of",
                "json",
                video,
            ]
        )
    )["streams"][0]
    w, h = probe["width"], probe["height"]
    if any(abs(s.get("rotation", 0)) == 90 for s in probe.get("side_data_list", [])):
        w, h = h, w
    raw = pycolmap.Reconstruction(job / "colmap/sparse/0")
    model = pycolmap.Reconstruction(job / "dataset/sparse")
    if len(model.cameras) != 1 or len(raw.cameras) != 1 or model.num_reg_images() != len(indices):
        raise ValueError("Expected a single shared lens with all images registered")
    camera = next(iter(model.cameras.values()))
    old = np.array([camera.width, camera.height])
    camera.rescale(min(edge, max(w, h)) / max(old))
    ratio = np.array([camera.width, camera.height]) / old
    maps = warp_map(next(iter(raw.cameras.values())), camera, w, h)
    if set(names.values()) != {im.name for im in model.images.values()}:
        raise ValueError("Selected frames and COLMAP names do not match")
    out.mkdir()
    (out / "sparse").mkdir()
    (out / "images").mkdir()
    for im in model.images.values():
        im.name = Path(im.name).with_suffix(".png").name
        for p in im.points2D:
            p.xy *= ratio
    model.update_point_3d_errors()
    model.write_binary(out / "sparse")
    shutil.copyfile(initial, out / "init.ply")
    print("Camera", camera, flush=True)
    # Keep the expression shallow enough for FFmpeg's recursive parser.
    terms = ["eq(n\\,%d)" % i for i in indices]
    while len(terms) > 1:
        terms = ["(" + "+".join(terms[i : i + 2]) + ")" for i in range(0, len(terms), 2)]
    selection = "select=" + terms[0]
    if fps is not None:
        selection = f"fps={fps}," + selection
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-threads",
        "4",
        "-filter_threads",
        "2",
        "-i",
        video,
        "-map",
        "0:v:0",
        "-vf",
        selection,
        "-fps_mode",
        "passthrough",
        "-pix_fmt",
        "bgr24",
        "-f",
        "rawvideo",
        "-",
    ]
    cv.setNumThreads(4)
    similarities = []
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        try:
            for j, index in enumerate(indices, 1):
                name = names[index]
                b = proc.stdout.read(w * h * 3)
                if len(b) != w * h * 3:
                    raise ValueError(f"Video decode ended before source frame {index}")
                frame = np.frombuffer(b, np.uint8).reshape(h, w, 3)
                rgb = cv.remap(frame, *maps, cv.INTER_CUBIC, borderMode=cv.BORDER_REPLICATE)
                reference = cv.imread(str(job / "dataset/images" / name), cv.IMREAD_GRAYSCALE)
                psnr = cv.PSNR(coarsen(reference), coarsen(cv.cvtColor(rgb, cv.COLOR_BGR2GRAY)))
                if psnr < 28:
                    raise ValueError(f"{name} differs from previous view ({psnr:.1f} dB)")
                similarities.append(psnr)
                path = out / "images" / Path(name).with_suffix(".png")
                if not cv.imwrite(str(path), rgb, [cv.IMWRITE_PNG_COMPRESSION, 1]):
                    raise OSError(path)
                if j % 20 == 0:
                    print(j, "images", flush=True)
            if proc.stdout.read(1) or proc.wait():
                raise ValueError("Unexpected FFmpeg output")
        except BaseException:
            proc.kill()
            raise
    with (out / "init.ply").open("rb") as seed:
        seed_hash = hashlib.file_digest(seed, "sha256").hexdigest()
    summary = dict(
        input=video.name,
        job=job.name,
        training_ids=indices,
        width=camera.width,
        height=camera.height,
        camera_params=camera.params.tolist(),
        min_thumbnail_psnr_db=min(similarities),
        mean_thumbnail_psnr_db=np.mean(similarities),
        init_sha256=seed_hash,
    )
    if fps is not None:
        summary["selection_fps"] = fps
    print("Minimum thumbnail agreement", min(similarities))
    return summary


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("job", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--views", type=Path, default=Path("docs/training/high-holdout.json"))
    p.add_argument("--edge", type=int, default=3072)
    args = p.parse_args()
    prepare(args.job, args.output, args.views, args.edge)
