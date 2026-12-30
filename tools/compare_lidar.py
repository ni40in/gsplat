"""Reproduce the 11 in-sample Hallway comparisons, entirely offline.

python tools/compare_lidar.py JOB SHOTS --views-only
WEBGL=1 node .viewer/check.mjs JOB/exports/scene.html SHOTS/render 1280 1152 SHOTS/views.json
python tools/compare_lidar.py JOB SHOTS

Use a fresh SHOTS directory per export. Only views.json and score.json are
written by this script. The JPEGs are read in their stored sensor orientation.
"""

import argparse
import json
import math
from pathlib import Path

import cv2 as cv
import numpy as np
import pycolmap

if __package__:
    from .assess import ssim
else:
    from assess import ssim


FRAMES = (59, 1, 13, 25, 36, 48, 71, 83, 94, 106, 118)
SCREEN = (1280, 1152)
GRID = (1280, 960)
CROP = (864, 648)
LEFT, TOP = ((s - c) // 2 for s, c in zip(GRID, CROP))
# Fixed on the phone photos before scoring the retrained High scene. Bounds
# are left, top, right, bottom on the upright 648 x 864 comparison canvas.
REGIONS = {
    1: {"lower steps": (0, 0, 540, 750)},
    13: {"bicycle": (0, 90, 338, 650), "stairs": (350, 0, 648, 842)},
    48: {"spokes and hub": (175, 440, 440, 680)},
    59: {"shoes": (0, 755, 200, 864), "lock and handle": (334, 185, 460, 340)},
    106: {"light switch and handle": (40, 590, 295, 790)},
    118: {"upper stairs and strap": (170, 0, 648, 402), "bicycle": (64, 410, 420, 864)},
}


def metrics(ref, aligned):
    return dict(ssim=round(ssim(ref, aligned), 5), psnr=round(cv.PSNR(ref, aligned), 4))


def region_scores(frame, ref, aligned):
    regions = {}
    for label, (x, y, x1, y1) in REGIONS.get(frame, {}).items():
        crops = [np.rot90(img, -1)[y:y1, x:x1] for img in (ref, aligned)]
        regions[label] = metrics(*crops)
    return regions


def viewer_rotation(up):
    """Apply the COLMAP sign change and the leveling in .viewer/camera.mjs."""
    up = np.asarray(up, dtype=float)
    if not np.isfinite(up).all() or not np.linalg.norm(up):
        raise ValueError("Invalid camera up vector")
    x, y, z = up / np.linalg.norm(up)
    yz = math.hypot(y, z)
    angle = math.atan2(-z, y) if yz else 0
    c, s = math.cos(angle), math.sin(angle)
    pitch = np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
    roll = np.array([[yz, -x, 0], [x, yz, 0], [0, 0, 1]])
    return roll @ pitch @ np.diag([-1, -1, 1])


def matched_views(job):
    camera = json.loads((job / "camera.json").read_text())
    model = pycolmap.Reconstruction(job / "dataset/sparse")
    level = viewer_rotation(camera["up"])
    views = {}
    for i, frame in enumerate(FRAMES):
        label = "initial" if i == 0 else "view" + chr(ord("a") + i - 1)
        name = f"frame_{frame:06d}.jpg"
        # check.mjs takes its first screenshot before setting any pose.
        if i == 0 and camera["file"] != name:
            raise ValueError(f"Expected the viewer to open at {name}")
        image = model.find_image_with_name(name)
        if image is None or not image.has_pose:
            raise ValueError(f"Missing registered pose for {name}")
        cam = model.camera(image.camera_id)
        if cam.model.name != "PINHOLE" or cam.width * 3 != cam.height * 4:
            raise ValueError(f"Expected a 4:3 PINHOLE camera for {name}")
        basis = level @ image.cam_from_world().rotation.matrix().T
        x, y, z = basis[:, 2]
        state = dict(
            position=(level @ image.projection_center()).tolist(),
            angles=[
                math.degrees(math.asin(np.clip(y, -1, 1))),
                math.degrees(math.atan2(-x, -z)),
                0,
            ],
            distance=camera["depth"],
            fov=camera["fov"],
            mode="fly",
        )
        # Keep the calibrated principal point when resizing and cropping.
        scale = np.array(
            [[GRID[0] / cam.width, 0, -LEFT], [0, GRID[1] / cam.height, -TOP], [0, 0, 1]]
        )
        views[label] = dict(
            id=frame,
            file=name,
            state=state,
            basis=basis.tolist(),
            size=[cam.width, cam.height],
            intrinsics=(scale @ cam.calibration_matrix()).tolist(),
        )
    return views


def projection(view, pose):
    """Map calibrated crop coordinates to the actual screenshot, including roll."""
    delta = np.asarray(pose["position"]) - view["state"]["position"]
    turn = np.asarray(pose["axes"]) @ view["basis"]
    if not (np.linalg.norm(delta) <= 0.001 and turn[2, 2] > 0.99999):
        raise ValueError(f"Camera did not settle at {view['file']}")
    w, h = SCREEN
    focal = (w / 2) / math.tan(math.radians(pose["fov"] / 2))
    screen_k = np.array([[focal, 0, w / 2], [0, focal, h / 2], [0, 0, 1]])
    matrix = screen_k @ turn @ np.linalg.inv(view["intrinsics"])
    # Canvas coordinates start at the outer corner. OpenCV indexes pixel centers.
    cw, ch = CROP
    corners = (
        np.array([[0.5, 0.5, 1], [cw - 0.5, 0.5, 1], [0.5, ch - 0.5, 1], [cw - 0.5, ch - 0.5, 1]])
        @ matrix.T
    )
    xy = corners[:, :2] / corners[:, 2:]
    if not ((corners[:, 2] > 0).all() and (xy >= 0.5).all() and (xy <= [w - 0.5, h - 0.5]).all()):
        raise ValueError(f"Crop falls outside the screenshot for {view['file']}")
    return matrix


def read_image(path, size):
    image = cv.imread(str(path), cv.IMREAD_COLOR | cv.IMREAD_IGNORE_ORIENTATION)
    if image is None or image.shape[1::-1] != tuple(size):
        raise ValueError(f"Expected a readable {size[0]} x {size[1]} image at {path}")
    return image


def score(job, render, views):
    report = json.loads((render / "report.json").read_text())
    if report["errors"] or not report["offline"]:
        raise ValueError("Offline browser check failed, see report.json")
    if (
        report["viewport"] != dict(width=SCREEN[0], height=SCREEN[1])
        or not report["start"]["horizontalFov"]
    ):
        raise ValueError("Expected 1280 x 1152 screenshots with horizontal field of view")
    center = np.array([[1, 0, 0.5], [0, 1, 0.5], [0, 0, 1]])
    rows = []
    for label, view in views.items():
        matrix = projection(view, report["poses"][label])
        photo = read_image(job / "dataset/images" / view["file"], view["size"])
        ref = cv.resize(photo, GRID, interpolation=cv.INTER_AREA)[
            TOP : TOP + CROP[1], LEFT : LEFT + CROP[0]
        ]
        shot = read_image(render / f"{label}.png", SCREEN)
        aligned = cv.warpPerspective(
            shot,
            np.linalg.inv(center) @ matrix @ center,
            CROP,
            flags=cv.INTER_LINEAR | cv.WARP_INVERSE_MAP,
        )
        # The review page draws in the opposite direction, from screenshot to crop.
        rows.append(
            dict(
                id=view["id"],
                src=view["file"],
                shot=label,
                **metrics(ref, aligned),
                regions=region_scores(view["id"], ref, aligned),
                affine=np.linalg.inv(matrix).tolist(),
            )
        )
    return sorted(rows, key=lambda row: row["id"])


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("job", type=Path)
    parser.add_argument("shots", type=Path)
    parser.add_argument(
        "--views-only", action="store_true", help="Prepare views.json for the offline viewer check"
    )
    args = parser.parse_args()
    cv.ocl.setUseOpenCL(False)
    views = matched_views(args.job)
    if args.views_only:
        args.shots.mkdir(parents=True, exist_ok=True)
        path, data = args.shots / "views.json", views
    else:
        path, data = args.shots / "score.json", score(args.job, args.shots / "render", views)
        print(
            f"{len(data)} views, mean luma SSIM {np.mean([r['ssim'] for r in data]):.5f}, "
            f"RGB PSNR {np.mean([r['psnr'] for r in data]):.4f} dB"
        )
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
