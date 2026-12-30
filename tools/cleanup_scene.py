"""Export an independent scene trimmed by size, a fixed far plane and painted strokes."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import sys
import time

import numpy as np

from import_scene import Import, TOOLS, verify_viewer, write
from training_profiles import viewer_command


def level_matrix(camera):
    # Match the X then Z rotations in .viewer/camera.mjs, including an
    # exactly horizontal up vector. The last factor converts from PLY space.
    up = np.asarray(camera.get('up', [0, 1, 0]), dtype=np.float64)
    if up.shape != (3,) or not np.isfinite(up).all() or not np.any(up):
        raise ValueError('Invalid camera up vector.')
    x, y, z = up / math.hypot(*up)
    yz = math.hypot(y, z)
    c, s = (y / yz, -z / yz) if yz else (1., 0.)
    return (np.array([[yz, -x, 0], [x, yz, 0], [0, 0, 1]]) @
            np.array([[1, 0, 0], [0, c, -s], [0, s, c]]) @ np.diag([-1., -1., 1.]))


def stroke_views(strokes, camera):
    """Group strokes by their recorded projection so each view projects once."""
    if not isinstance(strokes, (list, tuple)):
        raise ValueError('Expected an array of eraser strokes.')
    views = {}
    for stroke in strokes:
        if not isinstance(stroke, dict):
            raise ValueError('Invalid eraser stroke.')
        matrix, size, bounds, points = (np.asarray(stroke.get(key)) for key in
                                        ('matrix', 'size', 'range', 'points'))
        radius = stroke.get('radius')
        if (matrix.shape != (12,) or size.shape != (2,) or bounds.shape != (2,)
                or points.ndim != 2 or not len(points) or points.shape[1] != 2
                or any(a.dtype.kind not in 'iuf' or not np.isfinite(a).all()
                       for a in (matrix, size, bounds, points))
                or min(size) <= 0 or not 0 < bounds[0] <= bounds[1]
                or type(radius) not in (float, int) or not math.isfinite(radius) or radius <= 0):
            raise ValueError('Invalid eraser stroke.')
        points = points.astype(np.float64)
        lo = np.maximum(0, points.min(axis=0) - radius)
        hi = np.minimum(size, points.max(axis=0) + radius)
        views.setdefault(tuple(matrix), []).append((points, radius, bounds, lo, hi))
    level = level_matrix(camera)
    result = []
    for key, brushes in views.items():
        projection = np.asarray(key, dtype=np.float64).reshape(3, 4)
        result.append((projection[:, :3] @ level, projection[:, 3], brushes))
    return result


def erase(x, y, z, keep, points, radius, bounds, lo, hi, check):
    # Reject off-screen, out-of-depth and out-of-bounds centers before
    # testing any capsules. The depth interval is strictly in front of the eye.
    indices = np.flatnonzero(keep & (z >= bounds[0]) & (z <= bounds[1]) &
                             (x >= lo[0]) & (x <= hi[0]) & (y >= lo[1]) & (y <= hi[1]))
    if not indices.size:
        return
    # For long strokes, index candidates along the longer screen dimension.
    # Each segment then examines only its span plus the two round end caps.
    axis = int(np.argmax(hi - lo))
    if len(points) > 2:
        coord = (x, y)[axis]
        indices = indices[np.argsort(coord[indices])]
        coords = coord[indices]
    for a, b in zip(points, points[1:] if len(points) > 1 else points):
        check()
        idx = indices
        if len(points) > 2:
            left = coords.searchsorted(min(a[axis], b[axis]) - radius)
            right = coords.searchsorted(max(a[axis], b[axis]) + radius, side='right')
            idx = indices[left:right]
            idx = idx[keep[idx]]
        if not idx.size:
            continue
        dx, dy = b - a
        u, v = x[idx] - a[0], y[idx] - a[1]
        length2 = dx*dx + dy*dy
        if length2:
            t = np.clip((u*dx + v*dy) / length2, 0, 1)
            u -= t*dx
            v -= t*dy
        keep[idx[u*u + v*v <= radius*radius]] = False


def trim(source, output, camera, limit, check, strokes=(), size_limit=None):
    views = stroke_views(strokes, camera)
    if size_limit is not None and (not math.isfinite(size_limit) or size_limit <= 0):
        raise ValueError('Choose a positive, finite splat size limit.')
    if not math.isfinite(limit) or limit < 0 or (not limit and not views and size_limit is None):
        raise ValueError('Choose a size limit, a positive background distance or an eraser stroke.')
    # camera.json is in unlevelled PlayCanvas coordinates. Transform both
    # vectors back to PLY space. The viewer levels camera and splats together.
    points = np.asarray([camera['position'], camera['target']], dtype=np.float64)
    if points.shape != (2, 3) or not np.isfinite(points).all():
        raise ValueError('Invalid opening camera.')
    eye, target = points * [-1, -1, 1]
    direction = target - eye
    distance2 = direction @ direction
    if not math.isfinite(distance2) or distance2 <= 0:
        raise ValueError('Invalid opening camera direction.')
    direction /= math.sqrt(distance2)

    # All local masters contain a single array of little-endian float rows.
    with source.open('rb') as stream:
        header, end, _ = stream.read(4096).partition(b'end_header\n')
    counts = re.findall(rb'^element vertex (\d+)$', header, re.M)
    fields = re.findall(rb'^property float (\w+)$', header, re.M)
    if (not end or not header.startswith(b'ply\nformat binary_little_endian 1.0\n')
            or len(counts) != 1 or len(fields) != 59 or fields[:3] != [b'x', b'y', b'z']):
        raise ValueError('Unsupported Gaussian master format.')
    count = int(counts[0])
    offset = len(header) + len(end)
    if not count or offset + count * len(fields) * 4 != source.stat().st_size:
        raise ValueError('Incomplete Gaussian master.')
    if size_limit is not None:
        axes = [b'scale_0', b'scale_1', b'scale_2']
        if any(fields.count(name) != 1 for name in axes):
            raise ValueError('Missing or ambiguous splat scale fields.')
        columns = [fields.index(name) for name in axes]
    rows = np.memmap(source, mode='r', dtype='<f4', offset=offset, shape=(count, len(fields)))
    keep = np.ones(count, dtype=bool)
    for i in range(0, count, 65536):
        check()
        batch = slice(i, i + 65536)
        xyz = rows[batch, :3].astype(np.float64)
        if limit:
            keep[batch] = (xyz - eye) @ direction <= limit
        if size_limit is not None:
            # The opening target and all three scales belong to the original
            # scene. A camera move or painted stroke cannot change this score.
            logs = rows[batch, columns].astype(np.float64)
            if not np.isfinite(logs).all() or not np.isfinite(xyz).all():
                raise ValueError('Invalid Gaussian center or scale.')
            delta = xyz - target
            weight = np.clip(np.sum(delta * delta, axis=1) / distance2, 1, 8)
            with np.errstate(over='ignore'):
                score = np.exp(logs.max(axis=1)) * weight
            if not np.isfinite(score).all():
                raise ValueError('Invalid Gaussian size.')
            keep[batch] &= score <= size_limit
        for projection, offset, brushes in views:
            check()
            x, y, z = (xyz @ projection.T + offset).T
            np.divide(x, z, out=x, where=z > 0)
            np.divide(y, z, out=y, where=z > 0)
            for brush in brushes:
                check()
                erase(x, y, z, keep[batch], *brush, check)
    kept = int(keep.sum())
    if not kept:
        raise ValueError('This cleanup removes every splat. Reduce the cut or undo a stroke.')

    # Preserve row order, float bits and all properties of each retained splat.
    with output.open('xb') as stream:
        stream.write(header.replace(b'element vertex ' + counts[0] + b'\n',
                                    f'element vertex {kept}\n'.encode('ascii')) + end)
        for i in range(0, count, 65536):
            check()
            batch = slice(i, i + 65536)
            rows[batch][keep[batch]].tofile(stream)
    return count, kept


def clean(job, source, limit, size_limit=None):
    work = job.work
    job.status('cleanup', 0, 'Removing selected splats from a copy of the master')
    start = time.monotonic()
    camera = work / 'camera.json'
    shutil.copyfile(source / 'camera.json', camera)
    ply = work / 'exports/scene.ply'
    ply.parent.mkdir()
    path = work / 'strokes.json'
    strokes = json.loads(path.read_text()) if path.exists() else []
    total, kept = trim(source / 'exports/scene.ply', ply, json.loads(camera.read_text()),
                       limit, job.check, strokes, size_limit)
    job.check()
    origin = json.loads((work / 'import.json').read_text()) if (work / 'import.json').is_file() else {}
    info = dict(source=source.name, preset=origin.get('preset'), depth_limit=limit, size_limit=size_limit,
                strokes=len(strokes), source_gaussians=total,
                removed=total-kept, gaussians=kept, ply_bytes=ply.stat().st_size,
                elapsed_s=dict(cleanup=time.monotonic()-start))
    write(work / 'run.json', info)

    job.status('export', 0, f'Creating the viewer with {kept:,} remaining splats')
    start = time.monotonic()
    viewer = ply.with_suffix('.html')
    job.run('export.log', viewer_command(ply, viewer, camera, info['preset']),
            'Cannot export the cleaned viewer.')
    info['elapsed_s']['html_export'] = time.monotonic() - start
    info.update(html_bytes=viewer.stat().st_size, viewer_ready=time.time())
    write(work / 'run.json', info)

    job.status('verify', 0, 'Checking the cleaned viewer and Gaussian master')
    verify_viewer(viewer)
    job.run('export.log', [sys.executable, TOOLS / 'check_master.py', work],
            'The cleaned PLY did not pass verification.')
    job.status('done', 1, f'Clean copy ready. Removed {total-kept:,} of {total:,} splats.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('work', type=Path)
    parser.add_argument('limit', type=float)
    parser.add_argument('--size-limit', type=float, help='Maximum weighted major-axis sigma')
    args = parser.parse_args()
    work = args.work.resolve(strict=True)
    if work == args.source.resolve() or any(
            p.name not in {'import.json', 'processing.log', 'strokes.json'} or not p.is_file()
            or p.is_symlink() for p in work.iterdir()):
        parser.error('Choose an unused directory for the cleaned copy.')
    job = Import(work)
    signal.signal(signal.SIGTERM, job.cancel)
    signal.signal(signal.SIGINT, job.cancel)
    os.environ['SPLAT_OFFLINE'] = '1'
    os.environ['PATH'] = '/opt/homebrew/bin:/usr/local/bin:' + os.environ.get('PATH', '')
    try:
        clean(job, args.source.resolve(strict=True), args.limit, args.size_limit)
    except Exception as error:
        if job.cancelled:
            job.status('cancelled', 0, 'Cleanup cancelled. The original scene is unchanged.')
            return 130
        job.status('error', 0, str(error) or type(error).__name__)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
