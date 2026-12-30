"""Prepare or train a SplatKing iPhone LiDAR export using its on-device COLMAP model."""

import argparse
import os
import shutil
import signal
import sys
import time
from pathlib import Path, PurePosixPath

import numpy as np
import pycolmap as pc
from PIL import Image, ImageOps

if __package__:
    from .camera import opening_camera, view_at_depth
    from .import_scene import APP, Import, check_training_tools, write
    from .lidar_depth import apply_depth
    from .quality_train import settings_for
    from .reconstruct import profile_settings
    from .training_profiles import CAMERA_PRESETS, DEFAULT, METAL_STEPS, trainer_info
else:
    from camera import opening_camera, view_at_depth
    from import_scene import APP, Import, check_training_tools, write
    from lidar_depth import apply_depth
    from quality_train import settings_for
    from reconstruct import profile_settings
    from training_profiles import CAMERA_PRESETS, DEFAULT, METAL_STEPS, trainer_info

MODEL = "COLMAP_Text_Model"
INPUT_TYPE = "splatking_lidar"


def model_root(folder):
    folder = folder.resolve()
    if (folder / MODEL).is_dir():
        folder = folder / MODEL
    sparse = folder / "sparse/0"
    required = [sparse / name for name in ("cameras.txt", "images.txt", "points3D.txt")]
    if (
        not (folder / "images").is_dir()
        or not all(f.is_file() for f in required)
        or (sparse / "frames.txt").is_file() != (sparse / "rigs.txt").is_file()
    ):
        raise ValueError(
            "Choose a SplatKing LiDAR capture with a complete COLMAP_Text_Model. "
            "Video sessions do not include LiDAR poses."
        )
    for p in (
        folder,
        folder / "images",
        folder / "sparse",
        sparse,
        *required,
        sparse / "rigs.txt",
        sparse / "frames.txt",
    ):
        if p.is_symlink():
            raise ValueError("The LiDAR model must contain local files without links.")
    return folder


def photo_path(folder, name):
    parts = PurePosixPath(name)
    if (
        not name
        or parts.is_absolute()
        or ".." in parts.parts
        or "\\" in name
        or ":" in name
        or parts.suffix.lower() not in {".jpg", ".jpeg", ".png"}
    ):
        raise ValueError(f"Invalid COLMAP photo name {name!r}")
    # Some tools write the path relative to the project rather than images/.
    if parts.parts[0] == "images" and not (folder / parts).exists():
        parts = parts.relative_to("images")
    path = folder
    for part in parts.parts:
        path = path / part
        if path.is_symlink():
            raise ValueError("Photo links are not allowed in a LiDAR capture.")
    if not path.is_file():
        raise ValueError(f"Missing registered photo {name!r}. Copy the complete LiDAR folder.")
    return path


def load_model(folder):
    model = pc.Reconstruction()
    # Read text explicitly. Disregard any older binary model in the same folder.
    try:
        model.read_text(folder / "sparse/0")
    except (RuntimeError, ValueError) as exc:
        raise ValueError(
            f"Cannot read the SplatKing COLMAP text model. Check the export. {exc}"
        ) from exc
    if model.num_reg_images() < 3 or model.num_reg_images() != model.num_images():
        raise ValueError("The LiDAR model needs at least three registered photos.")
    if not model.num_points3D():
        raise ValueError("The LiDAR model is missing its 3D seed points.")
    if not model.is_valid():
        raise ValueError("Inconsistent COLMAP cameras, poses or point tracks.")
    for camera in model.cameras.values():
        if (
            not camera.verify_params()
            or not camera.is_perspective()
            or not np.isfinite(camera.params).all()
            or camera.width < 1
            or camera.height < 1
            or min(camera.focal_length_x, camera.focal_length_y) <= 0
        ):
            raise ValueError(f"Invalid camera calibration for camera {camera.camera_id}.")
    paths = {}
    seen = set()
    for im in model.images.values():
        if not im.has_pose or not np.isfinite(im.cam_from_world().matrix()).all():
            raise ValueError(f"Missing or invalid pose for {im.name!r}")
        photo = photo_path(folder / "images", im.name)
        if photo in seen:
            raise ValueError(f"Duplicate registered photo {im.name!r}")
        seen.add(photo)
        paths[im.image_id] = photo
    return model, paths


def vertical(image):
    # A pitch within about 3 degrees of vertical leaves yaw poorly defined.
    return abs(image.cam_from_world().rotation.matrix()[2, 1]) > 0.999


def initial_view(job, model, *, gravity=False):
    # The phone may write a depth-derived cloud with no feature observations.
    # Sample its geometry only for choosing focus. Keep every seed in the model.
    stride = max(1, (model.num_points3D() + 49999) // 50000)
    samples = []
    for i, point in enumerate(model.points3D.values()):
        if i % 10000 == 0:
            job.check()
        xyz = point.xyz
        if not np.isfinite(xyz).all():
            raise ValueError("Non-finite LiDAR point coordinates.")
        if i % stride == 0:
            samples.append(xyz.copy())
    points = np.asarray(samples)
    images = sorted(model.images.values(), key=lambda im: im.name)
    mid = (len(images) - 1) / 2
    order = sorted(
        range(len(images)), key=lambda k: (gravity and vertical(images[k]), abs(k - mid))
    )
    for i in order:
        job.check()
        im = images[i]
        if im.num_points3D:
            try:
                return opening_camera(model, im)
            except ValueError:
                pass
        local = im.cam_from_world() * points
        front = local[local[:, 2] > 0]
        if len(front):
            camera = model.camera(im.camera_id)
            uv = camera.img_from_cam(front)
            inside = ((uv >= 0) & (uv < [camera.width, camera.height])).all(axis=1)
            if inside.any():
                return view_at_depth(model, im, float(np.median(front[inside, 2])))
    raise ValueError("No LiDAR points project into the registered camera views.")


def convert_photo(source, output, camera, target, options):
    with Image.open(source) as image:
        if image.format not in {"JPEG", "PNG"}:
            raise ValueError(f"Unsupported image format in {source.name}")
        size = (camera.width, camera.height)
        # COLMAP intrinsics use the stored pixel grid. Honour an EXIF quarter
        # turn only when necessary to recover that grid.
        if image.size != size:
            image = ImageOps.exif_transpose(image)
        if image.size != size:
            raise ValueError(f"{source.name} does not match its calibrated dimensions {size}.")
        # Do not recompress a matching JPEG. Decode once to catch truncated data
        # and strip orientation metadata by re-encoding if a reader could rotate it.
        if (
            image.format == "JPEG"
            and image.mode == "RGB"
            and camera.is_undistorted()
            and size == (target.width, target.height)
            and image.getexif().get(274, 1) == 1
        ):
            image.load()
            shutil.copyfile(source, output)
            return
        image = image.convert("RGB")
        if camera.is_undistorted():
            image = image.resize((target.width, target.height), Image.Resampling.LANCZOS)
        else:
            bitmap, result = pc.undistort_image(
                options, pc.Bitmap.from_array(np.asarray(image)), camera
            )
            if (
                result.width != target.width
                or result.height != target.height
                or not np.allclose(result.params, target.params)
            ):
                raise ValueError("Inconsistent undistorted camera.")
            image = Image.fromarray(bitmap.to_array())
        image.save(output, "JPEG", quality=96, subsampling=0)


def gravity_aligned(folder):
    """Only level exports that explicitly declare SplatKing's +Y world."""
    for name in ("cameras.txt", "images.txt"):
        with (folder / "sparse/0" / name).open("rb") as stream:
            header = stream.read(4096).splitlines()
        if any(line.startswith(b"# Generator: SplatKing ") for line in header) and any(
            line.strip() == b"# World frame: right-handed, gravity-aligned, +Y up"
            for line in header
        ):
            return True
    return False


def convert_model(job, folder, model, paths, edge, *, refine=False):
    dataset = job.work / "dataset"
    dataset.mkdir()
    (dataset / "images").mkdir()
    (dataset / "sparse").mkdir()
    options = pc.UndistortCameraOptions(max_image_size=edge)
    targets = {k: pc.undistort_camera(options, cam) for k, cam in model.cameras.items()}
    mapping = {}
    for i, im in enumerate(sorted(model.images.values(), key=lambda v: v.name), 1):
        job.check()
        camera = model.camera(im.camera_id)
        target = targets[im.camera_id]
        name = f"frame_{i:06d}.jpg"
        source = paths[im.image_id]
        convert_photo(source, dataset / "images" / name, camera, target, options)
        # Transform existing observations in the same way as the image grid.
        # Indices, tracks, metric positions, RGB and world-to-camera poses survive.
        if im.num_points2D:
            xy = np.array([p.xy for p in im.points2D])
            rays = camera.cam_from_img(xy)
            projected = target.img_from_cam(np.column_stack((rays, np.ones(len(rays)))))
            if not np.isfinite(projected).all():
                raise ValueError(f"Invalid COLMAP observations in {source.name}.")
            for point, uv in zip(im.points2D, projected):
                point.xy = uv
        mapping[name] = source.relative_to(folder / "images").as_posix()
        im.name = name
        if i == len(paths) or i % 10 == 0:
            job.status("lidar", i / len(paths), f"Prepared {i} of {len(paths)} registered photos")
    poses = dict(requested=False, used=False)
    if refine:
        try:
            if __package__:
                from .lidar_poses import refine_poses
            else:
                from lidar_poses import refine_poses
        except ImportError as error:
            poses = dict(requested=True, used=False, reason=f"Missing pose dependency. {error}")
        else:
            model, poses = refine_poses(job, folder, model, paths, targets)
        job.status(
            "align",
            1,
            f"Adjusted {poses['adjusted']} camera poses"
            if poses["used"]
            else "Keeping phone poses. " + poses["reason"],
        )
    for key, target in targets.items():
        camera = model.camera(key)
        camera.model = target.model
        camera.width, camera.height = target.width, target.height
        camera.params = target.params.copy()
    if not model.is_valid():
        raise ValueError("The converted LiDAR model has invalid tracks.")
    gravity = gravity_aligned(folder)
    view = initial_view(job, model, gravity=gravity)
    opening = model.find_image_with_name(view["file"])
    gravity = gravity and not vertical(opening)
    if gravity:
        # Camera vectors use (-X, -Y, +Z) before the viewer's leveling transform.
        # Calibrated photos remain on their original sensor grid.
        view["up"] = [0, -1, 0]
    model.write_binary(dataset / "sparse")
    write(job.work / "camera.json", view)
    write(job.work / "lidar-images.json", mapping)
    thumb_dir = job.work / "frames"
    thumb_dir.mkdir()
    with Image.open(dataset / "images" / view["file"]) as thumb:
        thumb.thumbnail((512, 512))
        if gravity:
            right, down, _ = opening.cam_from_world().rotation.matrix()
            if abs(right[1]) > abs(down[1]):
                thumb = thumb.transpose(
                    Image.Transpose.ROTATE_270 if right[1] < 0 else Image.Transpose.ROTATE_90
                )
            elif down[1] > 0:
                thumb = thumb.transpose(Image.Transpose.ROTATE_180)
        thumb.save(thumb_dir / "frame_00001.jpg", quality=88)
    return model, poses, gravity


def prepare(job, source, preset, *, use_depth=True, refine_poses=None):
    start_time = time.time()
    started = time.monotonic()
    job.status("lidar", 0, "Reading SplatKing cameras and LiDAR points")
    job.check()
    folder = model_root(source)
    model, paths = load_model(folder)
    depth = dict(requested=False, used=False)
    if use_depth and (folder.parent / "sensor_data").is_dir():
        job.status("lidar", 0, "Checking 3D points against LiDAR depth and confidence")
        depth = apply_depth(folder, model, paths, job.check)
        depth["requested"] = True
        message = (
            f"Checked {depth['views']} depth maps, removed {depth['removed']:,} inconsistent points"
            if depth["used"]
            else f"Keeping original cloud. {depth['reason']}"
        )
        job.status("lidar", 0, message)
    settings = profile_settings(preset)
    # Brush limits its first pass to 2048 px. Stage the originals for the
    # subsequent refinement without a second resize or camera solve.
    edge = (
        settings_for("detail")["max_resolution"]
        if preset == "detail"
        else settings["max_resolution"]
    )
    if refine_poses is None:
        refine_poses = (
            use_depth
            and preset not in ("instant", "draft", "quick")
            and (folder.parent / "sensor_data").is_dir()
        )
    model, poses, gravity = convert_model(job, folder, model, paths, edge, refine=refine_poses)
    metrics = dict(
        registered=model.num_reg_images(),
        points3D=model.num_points3D(),
        cameras=model.num_cameras(),
        observations=model.compute_num_observations(),
    )
    info = dict(
        input_type=INPUT_TYPE,
        preset=preset,
        settings=settings,
        mapper="splatking_colmap",
        start=start_time,
        pycolmap=pc.__version__,
        engine="msplat" if preset in METAL_STEPS else "brush",
        lidar=dict(
            **metrics,
            max_photo_edge=edge,
            assumed_units="metres",
            depth=depth,
            poses=poses,
            gravity_aligned=gravity,
        ),
        elapsed_s=dict(lidar=time.monotonic() - started),
    )
    write(job.work / "metrics.json", metrics)
    write(job.work / "run.json", info)
    job.status(
        "reconstructed",
        1,
        f"Ready with {len(paths)} photos and {model.num_points3D():,} LiDAR points",
    )
    return info


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="LidarSeries folder or its COLMAP_Text_Model")
    parser.add_argument("work", type=Path, help="Fresh local output directory")
    parser.add_argument("preset", nargs="?", choices=CAMERA_PRESETS, default=DEFAULT)
    parser.add_argument(
        "--no-depth",
        action="store_true",
        help="Skip depth-based seed filtering and automatic pose refinement",
    )
    parser.add_argument(
        "--refine-poses",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="Use LiDAR depth and photo matches to refine camera poses independently of seed filtering",
    )
    parser.add_argument(
        "--prepare-only",
        action="store_true",
        help="Validate and convert on CPU without loading a trainer",
    )
    args = parser.parse_args()
    work = args.work.resolve()
    source = args.source.resolve()
    if work == source or work.is_relative_to(source):
        parser.error("Choose an output directory outside the LiDAR capture.")
    work.mkdir(parents=True, exist_ok=True)
    allowed = {"import.json", "processing.log", "source"} if not args.prepare_only else set()
    if any(p.name not in allowed or p.is_symlink() for p in work.iterdir()):
        parser.error("Choose an unused output directory.")
    job = Import(work)
    signal.signal(signal.SIGTERM, job.cancel)
    signal.signal(signal.SIGINT, job.cancel)
    os.environ["SPLAT_OFFLINE"] = "1"
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")
    try:
        if not args.prepare_only:
            check_training_tools(args.preset)
        info = prepare(
            job, source, args.preset, use_depth=not args.no_depth, refine_poses=args.refine_poses
        )
        job.check()
        if not args.prepare_only:
            info.update(trainer_info(args.preset, APP))
            write(work / "run.json", info)
            job.train_and_export(args.preset)
    except Exception as exc:
        if job.cancelled:
            job.status("cancelled", 0, "LiDAR import cancelled")
            return 130
        job.status("error", 0, str(exc) or type(exc).__name__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
