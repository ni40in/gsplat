"""Use aligned SplatKing ARKit depth to reject untracked seeds in observed free space."""

import json
from pathlib import Path

import numpy as np


def _plane(directory, item, name, pixel_format, dtype):
    """Read the recorded row stride, including any padding in the pixel buffer."""
    w, h, stride = (item[key] for key in ("width", "height", "bytesPerRow"))
    size = np.dtype(dtype).itemsize
    path = directory / name  # Only consult the expected local sibling, never a JSON path.
    if (
        item["filename"] != name
        or item["pixelFormat"] != int.from_bytes(pixel_format, "big")
        or not all(type(v) is int for v in (w, h, stride))
        or not (3 <= w <= 2048 and 3 <= h <= 2048 and w * size <= stride <= 16384)
        or stride % size
        or path.is_symlink()
        or not path.is_file()
        or path.stat().st_size != h * stride
    ):
        raise ValueError("Unsupported sensor plane")
    return np.fromfile(path, dtype, count=h * stride // size).reshape(h, stride // size)[:, :w]


def _read_sensor(directory, stem, image, camera):
    sidecar = directory / (stem + ".json")
    if sidecar.is_symlink() or not sidecar.is_file() or sidecar.stat().st_size > 65536:
        return
    record = json.loads(sidecar.read_text())
    meta = record["metadata"]
    extra = record["extraMetadata"]
    sensor = meta["camera"]
    if (
        meta["source"] != "arkit"
        or extra["captureSource"] != "arkit_lidar"
        or extra["depthAvailable"] is not True
        or sensor["trackingState"] != "normal"
        or camera.model.name != "PINHOLE"
        or sensor["imageResolution"] != dict(width=camera.width, height=camera.height)
    ):
        return

    # SplatKing stores column-major ARKit camera-to-world poses and native sensor
    # pixels. The display orientation tag must not rotate either depth or RGB.
    pose = np.asarray(sensor["transform"], dtype=float).reshape((4, 4), order="F")
    pose[:, 1:3] *= -1
    expected = image.cam_from_world().inverse().matrix()
    k = np.asarray(sensor["intrinsics"], dtype=float).reshape((3, 3), order="F")
    if (
        not np.allclose(pose[:3], expected, atol=1e-4, rtol=0)
        or not np.allclose(pose[3], [0, 0, 0, 1], atol=1e-5)
        or not np.allclose(k, camera.calibration_matrix(), rtol=0.02, atol=1e-5)
    ):
        return

    planes = {item["type"]: item for item in record["auxiliaryOutputs"]}
    if planes["depth"].get("units", "meters") not in ("meters", "metres", "m"):
        return
    depth = _plane(directory, planes["depth"], stem + "_depth.bin", b"fdep", "<f4")
    confidence = _plane(
        directory, planes["depthConfidence"], stem + "_confidence.bin", b"L008", "u1"
    )
    h, w = depth.shape
    if depth.shape != confidence.shape or w * camera.height != h * camera.width:
        return
    valid = (confidence == 2) & np.isfinite(depth) & (depth >= 0.2) & (depth <= 5.0)
    if not valid.any():
        return
    # Per-frame focal length varies slightly around the shared COLMAP calibration.
    return depth, valid, k[:2] * (w / camera.width)


def aligned_sensor(directory, stem, image, camera):
    """Return original metric depth, reliable pixels and the map calibration."""
    if directory.is_symlink() or not directory.is_dir():
        return None
    try:
        return _read_sensor(directory, stem, image, camera)
    except (
        KeyError,
        TypeError,
        ValueError,
        OSError,
        AttributeError,
        OverflowError,
        RecursionError,
    ):
        return None


def _vote(xyz, image, depth, k, supported, conflicts):
    # ARKit depth is camera-space Z in metres. Only count a contradiction if
    # the entire 3×3 neighbourhood is confident and farther away than the seed.
    near = np.minimum.reduce((depth[:, :-2], depth[:, 1:-1], depth[:, 2:]))
    # Border pixels may support a point but lack the neighbours to reject it.
    near = np.pad(np.minimum.reduce((near[:-2], near[1:-1], near[2:])), 1)
    h, w = depth.shape
    pose = image.cam_from_world().matrix()
    for start in range(0, len(xyz), 65536):
        x, y, z = (xyz[start : start + 65536] @ pose[:, :3].T + pose[:, 3]).T
        ids = np.flatnonzero((z >= 0.2) & (z <= 5.0))
        u = k[0, 0] * x[ids] / z[ids] + k[0, 2]
        v = k[1, 1] * y[ids] / z[ids] + k[1, 2]
        inside = (u >= 0) & (u < w) & (v >= 0) & (v < h)
        ids = ids[inside]
        u, v = u[inside].astype(int), v[inside].astype(int)
        d = depth[v, u]
        closest = near[v, u]
        supported[start + ids] |= (d > 0) & (np.abs(z[ids] - d) <= np.maximum(0.10, 0.07 * d))
        conflicts[start + ids] += z[ids] < closest - np.maximum(0.10, 0.07 * closest)


def apply_depth(folder: Path, model, paths, check):
    """Filter the in-memory raw model before image conversion, if sensor data is available."""
    total = model.num_points3D()
    stats = dict(used=False, views=0, before=total, after=total, removed=0, supported=0)
    directory = folder.parent / "sensor_data"
    if directory.is_symlink() or not directory.is_dir():
        return dict(stats, reason="No local sensor data")

    check()
    xyz = np.empty((total, 3))
    ids = np.empty(total, dtype=np.uint64)
    tracked = np.empty(total, dtype=bool)
    for i, (point_id, point) in enumerate(model.points3D.items()):
        if i % 10000 == 0:
            check()
        xyz[i], ids[i], tracked[i] = point.xyz, point_id, point.track.length() > 0
    supported = np.zeros(total, dtype=bool)
    conflicts = np.zeros(total, dtype=np.uint32)
    seen = set()
    for image_id, path in paths.items():
        check()
        if path.stem.casefold() in seen:
            continue
        image = model.image(image_id)
        sensor = aligned_sensor(directory, path.stem, image, model.camera(image.camera_id))
        if sensor is None:
            continue
        seen.add(path.stem.casefold())
        depth, valid, k = sensor
        _vote(xyz, image, np.where(valid, depth, 0), k, supported, conflicts)

    stats.update(views=len(seen), supported=int(supported.sum()))
    if len(seen) < 3 or not supported.any():
        return dict(stats, reason="Insufficient aligned high-confidence depth")
    remove = ids[(conflicts >= 3) & ~supported & ~tracked]
    if len(remove) * 10 > total:
        return dict(stats, reason="Too many depth conflicts to filter safely")
    check()
    for point_id in remove:
        model.delete_point3D(int(point_id))
    return dict(stats, used=True, removed=len(remove), after=model.num_points3D())
