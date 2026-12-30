"""Score interleaved video frames on offline viewer screenshots. Run from the splat folder."""

import argparse
import json
import sys
from pathlib import Path

import cv2 as cv
import numpy as np
import pycolmap

sys.path.insert(0, str(Path.cwd() / "tools"))
import assess


def read(path):
    return json.loads(path.read_text())


def score(job, views_path, checks):
    views = read(views_path)
    del views["initial"]  # viewer starts on a training view
    indices = [v["source_index"] for v in views.values()]
    assert len(indices) == len(set(indices)) == 12
    for dataset in ["wide-preview", "wide-high"]:
        used = {
            s["source_index"] for s in read(job.parent / dataset / "frame-audit.json")["selected"]
        }
        if used.intersection(indices):
            raise ValueError("In-sample test image")
    assess.W, assess.H = w, h = 864, 1536
    source = assess.load_sources(read(job / "run.json")["video"], indices)
    recon = pycolmap.Reconstruction(job / "colmap/sparse/0")
    cam = next(iter(recon.cameras.values()))
    assert cam.model.name == "SIMPLE_RADIAL"
    f, cx, cy, k = cam.params
    K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1.0]])
    # Project the same crop used in assess.py, here at 1536 px long edge.
    y, x = np.mgrid[int(h * 0.1) : h - int(h * 0.1), int(w * 0.1) : w - int(w * 0.1)]
    xy = np.stack([(x + 0.5) * cam.width / w, (y + 0.5) * cam.height / h], -1)
    rays = cv.undistortPoints(xy.reshape(-1, 1, 2), K, np.array([k, 0.0, 0.0, 0.0])).reshape(
        *x.shape, 2
    )
    rays = np.concatenate([rays, np.ones((*x.shape, 1))], axis=2)
    for shots in checks:
        report = read(shots / "report.json")
        assert (
            report["offline"] and not report["errors"] and report["start"]["renderer"] == "webgpu"
        )
        assert report["viewport"] == {"width": 1080, "height": 1716}
        metrics = {}
        for name, view in views.items():
            pose = report["poses"][name]
            frame = source[view["source_index"]][y, x]
            raw = cv.imread(str(shots / (name + ".png")))
            H, W = raw.shape[:2]
            assert (H, W) == (1716, 1080)
            assert np.linalg.norm(np.array(pose["position"]) - view["state"]["position"]) < 0.001
            turn = np.array(pose["axes"]) @ np.array(view["basis"])
            assert turn[2, 2] > 0.99999
            proj = rays @ turn.T
            focal = H * 0.5 / np.tan(np.deg2rad(pose["fov"] * 0.5))
            uv = (proj[:, :, :2] / proj[:, :, 2:] * focal + [W / 2 - 0.5, H / 2 - 0.5]).astype(
                np.float32
            )
            if (uv < 0).any() or (uv > [W - 1, H - 1]).any():
                raise RuntimeError(f"{name} crop outside the render")
            rendered = cv.remap(raw, uv, None, cv.INTER_LINEAR)
            metrics[name] = dict(
                index=view["source_index"],
                psnr_db=cv.PSNR(frame, rendered),
                luma_ssim=assess.ssim(frame, rendered),
                render=assess.inspect(rendered),
            )
            for suffix, image in [("reference", frame), ("aligned", rendered)]:
                output = shots / f"{name}-{suffix}.png"
                if not cv.imwrite(str(output), image):
                    raise OSError(output)
        result = dict(
            views=metrics,
            crop=[x.shape[1], x.shape[0]],
            video_size=[w, h],
            psnr_db=np.mean([r["psnr_db"] for r in metrics.values()]),
            luma_ssim=np.mean([r["luma_ssim"] for r in metrics.values()]),
        )
        (shots / "scores.json").write_text(json.dumps(result, indent=2) + "\n")
        print(shots, result["psnr_db"], result["luma_ssim"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", type=Path)
    parser.add_argument("views", type=Path)
    parser.add_argument("checks", type=Path, nargs="+")
    args = parser.parse_args()
    score(args.job, args.views, args.checks)
