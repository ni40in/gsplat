"""Recover interleaved test poses in the existing wide-preview (or wide-high) world.

Run from the splat folder with splat-local-main/.venv/bin/python tools/quality/poses.py.
Both frame audits are used only for selecting disjoint evaluation timestamps.
"""

import argparse
import json
import math
import string
import subprocess
from pathlib import Path

import cv2 as cv
import numpy as np
import pycolmap

cv.setNumThreads(2)
cv.ocl.setUseOpenCL(False)
cv.setRNGSeed(42)


def read(path):
    return json.loads(path.read_text())


def samples(jobs, confirmation=False):
    used = set()
    for job in ("wide-preview", "wide-high"):
        report = read(jobs / job / "frame-audit.json")
        assert not report["summary"]["ambiguous_or_poor_matches"]
        used.update(r["source_index"] for r in report["selected"])
    # Prefer the largest temporal separation from either training set in each window.
    first = [
        min(
            range(center - 16, center + 17),
            key=lambda i: (-min(abs(i - j) for j in used), abs(i - center)),
        )
        for center in range(25, 600, 50)
    ]
    if not confirmation:
        return first
    # Pick one more view per 50-frame block, before looking at any new score.
    # Require a separate moment, with known cameras on both sides.
    return [
        min(
            (
                i
                for i in range(start, start + 50)
                if 3 <= i < 598 and i not in used and min(abs(i - j) for j in first) >= 8
            ),
            key=lambda i: (-min(abs(i - j) for j in used), abs(i - start - 12), i),
        )
        for start in range(0, 600, 50)
    ]


def decode(video, ids, w, h):
    select = "+".join(f"eq(n\\,{n})" for n in ids)
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-threads",
            "2",
            "-filter_threads",
            "1",
            "-i",
            str(video),
            "-map",
            "0:v:0",
            "-vf",
            f"select={select},scale={w}:{h}:flags=area",
            "-fps_mode",
            "passthrough",
            "-pix_fmt",
            "gray",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    frames = np.frombuffer(raw, np.uint8).reshape((len(ids), h, w))
    probe = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_packets",
            "-show_entries",
            "packet=pts_time",
            "-of",
            "json",
            str(video),
        ]
    )
    pts = sorted(float(p["pts_time"]) for p in json.loads(probe)["packets"])
    return {i: (round(pts[i] - pts[0], 6), f) for i, f in zip(ids, frames)}


def tracked(job, model, name, target):
    ref = cv.imread(str(job / "frames" / name), cv.IMREAD_GRAYSCALE)
    assert ref.shape == target.shape
    im = model.find_image_with_name(name)
    pts = [p for p in im.points2D if p.has_point3D()]
    # OpenCV pixel centres are integers, COLMAP pixel centres are at n + 0.5.
    xy = np.array([p.xy for p in pts], dtype=np.float32) - 0.5
    cfg = dict(winSize=(21, 21), maxLevel=4)
    to, ok, _ = cv.calcOpticalFlowPyrLK(ref, target, xy, None, **cfg)
    back, rev, _ = cv.calcOpticalFlowPyrLK(target, ref, to, None, **cfg)
    good = (ok.ravel() == 1) & (rev.ravel() == 1) & (np.linalg.norm(back - xy, axis=1) < 0.8)
    good &= ((to >= 4) & (to < np.array(target.shape[::-1]) - 4)).all(axis=1)
    return {pts[i].point3D_id: to[i].astype(float) for i in np.flatnonzero(good)}


def solve(job, model, K, dist, refs, target):
    both = [tracked(job, model, name, target) for name in refs]
    matches = {}
    for p in sorted(set(both[0]) | set(both[1])):
        val = [tracks[p] for tracks in both if p in tracks]
        if len(val) == 2 and np.linalg.norm(val[0] - val[1]) > 2.5:
            continue
        matches[p] = val[0] if len(val) == 1 else (val[0] + val[1]) / 2
    xyz = np.array([model.point3D(p).xyz for p in matches])
    uv = np.array(list(matches.values()))
    ok, r, t, inliers = cv.solvePnPRansac(
        xyz, uv, K, dist, iterationsCount=1000, reprojectionError=2.5, confidence=0.999
    )
    if not ok or inliers is None:
        raise RuntimeError(f"Pose not found for {refs}")
    kept = inliers.ravel()
    for threshold in (2.5, 2.0, 2.0):
        r, t = cv.solvePnPRefineLM(xyz[kept], uv[kept], K, dist, r, t)
        err = np.linalg.norm(cv.projectPoints(xyz, r, t, K, dist)[0][:, 0, :] - uv, axis=1)
        kept = np.flatnonzero(err <= threshold)
    R = cv.Rodrigues(r)[0]
    center = -R.T @ t.ravel()
    coverage = cv.contourArea(cv.convexHull(uv[kept].astype("f"))) / target.size
    stats = dict(
        tracks=len(matches),
        inliers=len(kept),
        hull_fraction=round(coverage, 3),
        median_px=round(float(np.median(err[kept])), 3),
        p95_px=round(float(np.percentile(err[kept], 95)), 3),
    )
    if (
        len(kept) < 100
        or len(kept) < len(matches) * 0.4
        or stats["median_px"] > 1.3
        or coverage < 0.2
    ):
        raise RuntimeError(f"Poor pose {refs} {stats}")
    return R, center, stats


def level_camera(camera):
    x, y, z = camera["up"]
    c, s = np.cos(np.arctan2(-z, y)), np.sin(np.arctan2(-z, y))
    return (
        np.array([[np.hypot(y, z), -x, 0], [x, np.hypot(y, z), 0], [0, 0, 1]])
        @ np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
        @ np.diag([-1.0, -1.0, 1.0])
    )


def main(job, out, confirmation=False):
    ids = samples(job.parent, confirmation)
    audit = read(job / "frame-audit.json")
    selected = {a["source_index"]: a["file"] for a in audit["selected"]}
    assert not set(ids).intersection(selected)
    model = pycolmap.Reconstruction(job / "colmap/sparse/0")
    cam = next(iter(model.cameras.values()))
    assert cam.model.name == "SIMPLE_RADIAL"
    f, cx, cy, k = cam.params
    K = np.array([[f, 0, cx - 0.5], [0, f, cy - 0.5], [0, 0, 1.0]])
    dist = np.array([k, 0.0, 0.0, 0.0])
    camera = read(job / "camera.json")
    level = level_camera(camera)
    views = {"initial": read(job / "views.json")["initial"]}
    first = model.find_image_with_name(camera["file"])
    assert np.allclose(level @ first.projection_center(), views["initial"]["state"]["position"])
    assert np.allclose(
        level @ first.cam_from_world().rotation.matrix().T, views["initial"]["basis"]
    )
    source = decode(read(job / "run.json")["video"], ids, cam.width, cam.height)
    for label, i in zip(string.ascii_lowercase, ids):
        seconds, frame = source[i]
        before = max(j for j in selected if j < i)
        after = min(j for j in selected if j > i)
        R, center, stats = solve(job, model, K, dist, [selected[before], selected[after]], frame)
        basis = level @ R.T
        dx, dy, dz = basis[:, 2]
        state = dict(
            position=(level @ center).tolist(),
            distance=camera["depth"],
            fov=camera["fov"],
            mode="fly",
            angles=[math.degrees(math.asin(dy)), math.degrees(math.atan2(-dx, -dz)), 0],
        )
        stats.update(neighbors=[before, after], size=[cam.width, cam.height])
        views["sample" + label] = dict(
            state=state,
            basis=basis.tolist(),
            source_index=i,
            seconds=seconds,
            file="wide.mov",
            pose_stats=stats,
        )
        print(label, i, stats, flush=True)
    out.write_text(json.dumps(views, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job", type=Path, default=Path("splat-local-main/jobs/wide-preview"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--confirmation", action="store_true")
    args = parser.parse_args()
    main(args.job, args.out, args.confirmation)
