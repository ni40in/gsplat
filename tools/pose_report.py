#!/usr/bin/env python3
"""Read a native Splat Local job after mapping. Write JSON to stdout and optionally an SVG.

    python3 tools/pose_report.py "$JOB" --svg "$JOB/trajectory.svg" > "$JOB/poses.json"

Only Python's standard library is needed. Statistics use the original COLMAP model,
before undistortion. Frame ranges are inclusive and refer to selected image names.
"""
import argparse
import itertools
import json
import math
from pathlib import Path
import statistics
import struct


def unpack(stream, fmt):
    fmt = "<" + fmt
    return struct.unpack(fmt, stream.read(struct.calcsize(fmt)))


def count(path):
    with path.open("rb") as stream:
        return unpack(stream, "Q")[0]


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def read_poses(model):
    poses = {}
    with (model / "images.bin").open("rb") as stream:
        for _ in range(unpack(stream, "Q")[0]):
            _, w, x, y, z, tx, ty, tz, _ = unpack(stream, "i7di")
            name = bytearray()
            while True:
                byte = stream.read(1)
                if not byte:
                    raise ValueError("Incomplete COLMAP image name")
                if byte == b"\0":
                    break
                name.extend(byte)
            stream.seek(24 * unpack(stream, "Q")[0], 1)  # x, y, point ID
            # COLMAP stores world-to-camera transforms. The center is -R^T t.
            rot = ((1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)),
                   (2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)),
                   (2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)))
            center = tuple(-dot(col, (tx, ty, tz)) for col in zip(*rot))
            poses[name.decode()] = (center, rot)
    return poses


def read_points(model):
    sample, errors, observations = [], [], 0
    with (model / "points3D.bin").open("rb") as stream:
        n, = unpack(stream, "Q")
        stride = max(1, math.ceil(n / 16000))
        for i in range(n):
            _, x, y, z, r, g, b, error, track = unpack(stream, "Q3d3BdQ")
            stream.seek(8 * track, 1)  # pairs of image ID, keypoint index
            observations += track
            if error >= 0:
                errors.append(error)
            if i % stride == 0:
                sample.append(((x, y, z), f"#{r:02x}{g:02x}{b:02x}"))
    return sample, {
        "points3D": n,
        "mean_reproj_px": statistics.fmean(errors) if errors else None,
        "mean_track_length": observations / n if n else None,
    }


def registration(frames, poses):
    if not frames or not poses or not set(poses).issubset(frames):
        raise ValueError("Expected registered image names to match the job's frames directory")
    missing = []
    for absent, group in itertools.groupby(frames, lambda f: f not in poses):
        if absent:
            names = list(group)
            missing.append({"first": names[0], "last": names[-1], "count": len(names)})
    names = [name for name in frames if name in poses]
    steps = [math.dist(poses[a][0], poses[b][0]) for a, b in zip(names, names[1:])]
    median = statistics.median(steps) if steps else 0
    # Match the mapper gate's jump heuristic across successive registered views.
    jumps = [{"from": a, "to": b} for a, b, s in zip(names, names[1:], steps)
             if s > 10 * median]
    return {
        "selected": len(frames),
        "registered": len(names),
        "registered_percent": round(100 * len(names) / len(frames), 2),
        "first_registered": names[0],
        "last_registered": names[-1],
        "missing_ranges": missing,
        "trajectory": {
            "distance_units": "arbitrary COLMAP units",
            "length": sum(steps),
            "endpoint_distance": math.dist(poses[names[0]][0], poses[names[-1]][0]),
            "median_step": median,
            "max_step": max(steps, default=0),
            "steps_over_10x_median": jumps,
        },
    }


def plot(path, frames, poses, sample):
    names = [f for f in frames if f in poses]
    basis = poses[names[len(names) // 2]][1]
    out = ['<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="660" '
           'viewBox="0 0 1200 660" font-family="system-ui,sans-serif" fill="#e2e8f0">',
           '<rect width="1200" height="660" fill="#11161d"/>',
           f'<text x="28" y="34" font-size="21">Camera path · {len(names)} of {len(frames)} frames registered</text>',
           '<text x="28" y="634" font-size="15">Green start · orange end · dashed gaps · sparse sample · axes relative to the middle camera</text>']
    for panel, title in enumerate(("Front", "Overhead")):
        offset = 600 * panel
        right, vertical = basis[0], basis[panel + 1]

        def project(p):
            return dot(p, right), dot(p, vertical) * (-1 if panel else 1)

        centers = [project(poses[f][0]) for f in names]
        dots = [(project(p), color) for p, color in sample]

        # Clip distant sparse outliers to keep the camera path legible.
        def bounds(axis):
            coords = sorted(p[axis] for p, _ in dots)
            margin = len(coords) // 50
            values = coords[margin:len(coords)-margin] + [p[axis] for p in centers]
            return min(values), max(values)

        left, right_edge = bounds(0)
        top, bottom = bounds(1)
        scale = 492 / max(right_edge - left, bottom - top, 1e-9)

        def screen(p):
            return (offset + 300 + scale * (p[0] - (left + right_edge) / 2),
                    339 + scale * (p[1] - (top + bottom) / 2))

        out.append(f'<text x="{offset+28}" y="66" font-size="16">{title}</text>')
        for p, color in dots:
            x, y = screen(p)
            if offset + 24 < x < offset + 576 and 80 < y < 600:
                out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="1.5" fill="{color}"/>')
        line = [screen(p) for p in centers]
        indices = [frames.index(f) for f in names]
        for i, ((x, y), (a, b)) in enumerate(zip(line, line[1:])):
            dash = ' stroke-dasharray="4 4"' if indices[i+1] - indices[i] > 1 else ''
            out.append(f'<path d="M{x:.1f} {y:.1f}L{a:.1f} {b:.1f}" stroke="#38daff" stroke-width="2.5"{dash}/>')
        for (x, y), color in [(line[0], "#78ffa0"), (line[-1], "#ffa952")]:
            out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="6" fill="{color}" stroke="#11161d"/>')
    path.write_text("\n".join(out + ["</svg>"]), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", type=Path)
    parser.add_argument("--svg", type=Path)
    args = parser.parse_args()
    job = args.job.resolve()
    frames = sorted(p.name for p in (job / "frames").glob("*.jpg"))
    # Splat Local always writes the chosen component here, including when a
    # rejected GLOMAP attempt may have registered more images than the winner.
    model = job / "colmap/sparse/0"
    poses = read_poses(model)
    sample, stats = read_points(model)
    report = {"job": str(job), "model": str(model), **registration(frames, poses), **stats}
    report["mapper_outputs"] = [
        {"directory": str(p.parent.relative_to(job)), "registered": count(p),
         "points3D": count(p.with_name("points3D.bin"))}
        for p in sorted((job / "colmap").glob("sparse*/*/images.bin"))
    ]
    if args.svg:
        plot(args.svg, frames, poses, sample)
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
