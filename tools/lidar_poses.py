"""Refine SplatKing camera poses from matched photos and calibrated metric depth.

All matching happens on local files. Pose estimates stay in the original metric
world and are applied together only after a check on separate camera pairs.
"""

from pathlib import Path
import tempfile
import time

import cv2 as cv
import numpy as np
import pycolmap as pc

if __package__:
    from .lidar_depth import aligned_sensor
else:
    from lidar_depth import aligned_sensor


def _pairs(centers, rotations):
    # Include non-consecutive views of the same surfaces on a return pass.
    directions = rotations[:, 2, :]
    pairs = set()
    for i, center in enumerate(centers):
        score = np.linalg.norm(centers - center, axis=1) + 2 * (1 - directions @ directions[i])
        score[i] = np.inf
        pairs.update((i, k) for k in range(i + 1, min(i + 6, len(centers))))
        for k in np.argsort(score)[:15]:
            if k != i and score[k] < 1.9:
                pairs.add(tuple(sorted((i, int(k)))))
    return sorted(pairs)


def _depth_at(sensor, points, camera):
    # Trust high-confidence measurements away from depth discontinuities.
    depth, valid, _ = sensor
    h, w = depth.shape
    u, v = np.floor(points * [w / camera.width, h / camera.height]).astype(int).T
    local = np.where(np.isfinite(depth), depth, 0)
    stable = cv.dilate(local, None) - cv.erode(local, None) < 0.08 * local
    good = valid & stable
    inside = (u >= 0) & (u < w) & (v >= 0) & (v < h)
    z = np.full(len(points), np.nan)
    z[inside] = np.where(good, depth, np.nan)[v[inside], u[inside]]
    return z


def _matches(job, work, images, pairs, camera, target):
    database = work / "features.db"
    pair_file = work / "pairs.txt"
    # Filenames here are the importer's own frame_NNNNNN.jpg names.
    pair_file.write_text("".join(f"{images[i].name} {images[k].name}\n" for i, k in pairs))
    job.status("align", 0.1, "Finding common features in the LiDAR photos")
    pc.extract_features(
        database,
        job.work / "dataset/images",
        camera_mode=pc.CameraMode.SINGLE,
        reader_options=pc.ImageReaderOptions(
            camera_model="PINHOLE", camera_params=",".join(map(str, target.params))
        ),
        extraction_options=pc.FeatureExtractionOptions(
            num_threads=5,
            max_image_size=1650,
            sift=pc.SiftExtractionOptions(max_num_features=3200, peak_threshold=0.0045),
        ),
        device=pc.Device.cpu,
    )
    job.check()
    job.status("align", 0.48, "Matching nearby views and return passes")
    pc.match_image_pairs(
        database,
        matching_options=pc.FeatureMatchingOptions(num_threads=5),
        pairing_options=pc.ImportedPairingOptions(match_list_path=pair_file),
        device=pc.Device.cpu,
    )
    job.check()
    # Database IDs depend on feature extractor thread order.
    lookup = {im.name: i for i, im in enumerate(images)}
    scale = np.array([camera.width / target.width, camera.height / target.height])
    with pc.Database.open(database) as db:
        ids = {im.image_id: lookup[im.name] for im in db.read_all_images()}
        points = {i: db.read_keypoints(key)[:, :2] * scale for key, i in ids.items()}
        matches = []
        for pair, n in zip(*db.read_two_view_geometry_num_inliers()):
            if n < 16:
                continue
            left, right = pc.pair_id_to_image_pair(pair)
            verified = db.read_two_view_geometry(left, right).inlier_matches
            matches.append((ids[left], ids[right], verified))
    return points, matches


def _observations(job, folder, paths, images, camera, points, matches, R, C):
    zmap = {}
    for i, xy in points.items():
        job.check()
        image = images[i]
        sensor = aligned_sensor(
            folder.parent / "sensor_data", paths[image.image_id].stem, image, camera
        )
        if sensor is not None:
            zmap[i] = _depth_at(sensor, xy, camera)
    # Limit the in-memory Jacobians. Both directions of a pair stay together.
    limit = min(600, 150_000 // max(1, 2 * len(matches)))
    F, offset = camera.params[:2], camera.params[2:]
    groups = []
    for i, j, indices in matches:
        job.check()
        left, right = indices.T
        for a, b, ia, ib in ((i, j, left, right), (j, i, right, left)):
            if a not in zmap:
                continue
            z = zmap[a][ia]
            rays = np.column_stack(((points[a][ia] - offset) / F, np.ones(len(ia))))
            xyz = rays * z[:, None]
            target = points[b][ib] - offset
            proj = (xyz @ R[a] + C[a] - C[b]) @ R[b].T
            with np.errstate(divide="ignore", invalid="ignore"):
                error = np.linalg.norm(F * proj[:, :2] / proj[:, 2:] - target, axis=1)
            use = np.flatnonzero((proj[:, 2] > 0.1) & (error < 150))
            if len(use) < 5:
                continue
            if len(use) > limit:
                use = use[np.linspace(0, len(use) - 1, limit, dtype=int)]
            groups.append((a, b, xyz[use], target[use]))
    return sorted(groups, key=lambda g: g[:2])


def _evaluate(groups, F, R, C):
    errors = []
    for a, b, xyz, target in groups:
        q = (xyz @ R[a] + C[a] - C[b]) @ R[b].T
        if not np.isfinite(q).all() or np.any(q[:, 2] <= 0.01):
            raise ValueError("Invalid depth after camera adjustment")
        errors.append(np.linalg.norm(F * q[:, :2] / q[:, 2:] - target, axis=1))
    return float(np.median(np.concatenate(errors))), float(
        np.median([np.median(e) for e in errors])
    )


def _solve(groups, F, R0, C0, check):
    """Robust reprojection least squares with translation and rotation priors."""
    length = np.array([len(row[2]) for row in groups])
    starts = np.r_[0, np.cumsum(length[:-1])]
    a, b = np.array([row[:2] for row in groups]).T
    i, j = np.repeat(a, length), np.repeat(b, length)
    xyz = np.vstack([row[2] for row in groups])
    target = np.vstack([row[3] for row in groups])
    n = len(C0)
    R, C = R0.copy(), C0.copy()
    # A shift of 3 cm or 0.015 rad costs one typical 3 px residual.
    prior_weight = np.array([3 / 0.03] * 3 + [3 / 0.015] * 3) ** 2
    pair_weight = np.repeat(np.minimum(1, 150 / length), length)
    for step in range(24):
        check()
        # Perturb each camera centre and its world-space orientation. The
        # two 6-column blocks are derivatives for the source and target.
        source = np.einsum("nji,nj->ni", R[i], xyz)
        point = source + C[i] - C[j]
        Q = R[j]
        ray = np.einsum("nij,nj->ni", Q, point)
        if np.any(ray[:, 2] < 0.01):
            raise ValueError("Point moved behind camera")
        predicted = F * ray[:, :2] / ray[:, 2:]
        error = predicted - target
        A = (F[None, :, None] * Q[:, :2] - predicted[:, :, None] * Q[:, 2:3, :]) / ray[:, 2:, None]
        jac = np.concatenate(
            (A, np.cross(source[:, None, :], A), -A, -np.cross(point[:, None, :], A)), axis=-1
        )
        # Tighten the Cauchy loss as the larger pose errors settle.
        scale = 12 if step < 4 else 6 if step < 8 else 3
        weighted = jac * (pair_weight / (1 + (error**2).sum(1) / scale**2))[:, None, None]
        blocks = np.add.reduceat(jac.transpose(0, 2, 1) @ weighted, starts, axis=0)
        rhs = np.add.reduceat(np.einsum("nij,ni->nj", weighted, error), starts, axis=0)
        H = np.zeros((n, 6, n, 6))
        g = np.zeros((n, 6))
        for u, first in [(a, slice(0, 6)), (b, slice(6, 12))]:
            np.add.at(g, u, rhs[:, first])
            for v, second in [(a, slice(0, 6)), (b, slice(6, 12))]:
                np.add.at(H, (u, slice(None), v), blocks[:, first, second])
        angle = _rotations(R, R0)
        prior = np.concatenate((C - C0, angle), axis=1)
        H = H.reshape(n * 6, n * 6)
        H[np.diag_indices(6 * n)] += np.tile(prior_weight, n)
        delta = -np.linalg.solve(H, (g + prior * prior_weight).ravel()).reshape(n, 6)
        if not np.isfinite(delta).all():
            raise ValueError("Invalid pose update")
        C += delta[:, :3]
        R = R @ np.array([cv.Rodrigues(-d)[0] for d in delta[:, 3:]])
        if np.max(abs(delta)) < 1e-6:
            break
    return R, C


def _rotations(R, R0):
    return np.array([cv.Rodrigues(r.T @ initial)[0].ravel() for r, initial in zip(R, R0)])


def _validated_fit(job, groups, F, R0, C0, stats):
    pairs = sorted({tuple(sorted(g[:2])) for g in groups})
    stats.update(pairs=len(pairs), observations=sum(len(g[2]) for g in groups))
    if len(pairs) < 6 or stats["observations"] < 100:
        raise ValueError("Too few depth-backed matches")
    # Hold out at least three pairs, keeping both directions together. Other
    # pairings of the same photos can still contribute to the first fit.
    test = set(pairs[:: min(8, len(pairs) // 3)])
    train, validation = [], []
    for group in groups:
        (validation if tuple(sorted(group[:2])) in test else train).append(group)
    stats["depth_sources"] = len({g[0] for g in train})
    if stats["depth_sources"] < 3:
        raise ValueError("Too few views with reliable depth at matching features")
    if sum(len(g[2]) for g in validation) < 20:
        raise ValueError("Too few separate matches for validation")
    job.status("align", 0.75, "Checking camera corrections on separate image pairs")
    before, typical = _evaluate(validation, F, R0, C0)
    R, C = _solve(train, F, R0, C0, job.check)
    after, adjusted = _evaluate(validation, F, R, C)
    stats.update(validation_pairs=len(test), before_px=before, after_px=after)
    if after >= before * 0.95 or adjusted > typical:
        raise ValueError("No reliable gain on separate image pairs")
    job.status("align", 0.9, "Refining camera positions with all reliable matches")
    R, C = _solve(groups, F, R0, C0, job.check)
    translation = np.linalg.norm(C - C0, axis=1)
    angle = np.rad2deg(np.linalg.norm(_rotations(R, R0), axis=1))
    if translation.max() > 0.20 or angle.max() > 8:
        raise ValueError("Camera corrections exceed safe bounds")
    if _evaluate(validation, F, R, C)[0] >= before:
        raise ValueError("Final pose estimates failed the camera check")
    stats.update(
        median_shift_m=float(np.median(translation)),
        max_shift_m=float(translation.max()),
        median_angle_deg=float(np.median(angle)),
        max_angle_deg=float(angle.max()),
        adjusted=int(np.count_nonzero((translation > 1e-5) | (angle > 0.001))),
    )
    return R, C


def refine_poses(job, folder, model, paths, targets):
    """Keep the original reconstruction on failed, weak or unsupported fits."""
    started = time.monotonic()
    stats = dict(requested=True, used=False)
    images = sorted(model.images.values(), key=lambda im: im.name)
    try:
        # Dense normal equations need (6N)^2 float64 entries plus solver copies.
        if (6 * len(images)) ** 2 * 8 > 128 * 1024**2:
            raise ValueError("Camera system exceeds the local alignment memory budget")
        if (
            model.num_cameras() != 1
            or model.compute_num_observations()
            or any(im.frame.num_data_ids() != 1 for im in images)
        ):
            raise ValueError("Expected one untracked SplatKing camera stream")
        camera = next(iter(model.cameras.values()))
        if camera.model.name != "PINHOLE":
            raise ValueError("Camera requires rectification")
        directory = folder.parent / "sensor_data"
        if len({p.stem.casefold() for p in paths.values()}) != len(paths):
            raise ValueError("Ambiguous sensor file names")
        views = 0
        for im in images:
            job.check()
            if aligned_sensor(directory, paths[im.image_id].stem, im, camera) is not None:
                views += 1
        stats["views"] = views
        if views < 3:
            raise ValueError("Insufficient matching depth maps")
        R0 = np.stack([im.cam_from_world().rotation.matrix() for im in images])
        C0 = np.stack([im.projection_center() for im in images])
        with tempfile.TemporaryDirectory(prefix=".align-", dir=job.work) as work:
            features, matches = _matches(
                job, Path(work), images, _pairs(C0, R0), camera, targets[camera.camera_id]
            )
        job.status("align", 0.65, "Projecting LiDAR measurements into matched photos")
        groups = _observations(job, folder, paths, images, camera, features, matches, R0, C0)
        R, C = _validated_fit(job, groups, camera.params[:2], R0, C0, stats)
        # Apply on a copy so an exception cannot leave a mix of old and new poses.
        adjusted = pc.Reconstruction(model)
        for im, r, c in zip(images, R, C):
            job.check()
            adjusted.image(im.image_id).frame.set_cam_from_world(
                im.camera_id, pc.Rigid3d(np.column_stack((r, -r @ c)))
            )
        if not adjusted.is_valid():
            raise ValueError("Invalid adjusted camera model")
        model = adjusted
        stats["used"] = True
    except (
        ValueError,
        RuntimeError,
        OSError,
        np.linalg.LinAlgError,
        cv.error,
        AttributeError,
        TypeError,
    ) as error:
        # Older pycolmap builds lack some of the optional matching APIs.
        job.check()
        print("Keeping phone poses:", error, flush=True)
        stats["reason"] = str(error)[:180]
    stats["elapsed_s"] = time.monotonic() - started
    return model, stats
