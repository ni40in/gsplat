"""Train a fresh quality experiment from the High geometry and fixed cameras."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

if __package__:
    from .check_master import verify
    from .import_scene import verify_viewer
else:
    from check_master import verify
    from import_scene import verify_viewer

ROOT = Path(__file__).resolve().parents[1]
BRUSH = ROOT / "splat-local-main/vendor/brush"
HIGH = ROOT / "splat-local-main/jobs/wide-high"
TRANSFORM = ROOT / ".viewer/node_modules/.bin/splat-transform"

# The PLY has no optimizer state. Use late-stage rates from the first update.
DETAIL = dict(
    total_steps=2000,
    growth_stop_iter=1200,
    refine_every=200,
    max_resolution=3072,
    growth_grad_threshold=0.000025,
    growth_select_fraction=0.15,
    mean_noise_weight=0,
    lr_mean=2.5e-6,
    lr_mean_end=4e-7,
    lr_scale=0.0045,
    lr_scale_end=0.0025,
    lr_coeffs_dc=0.0012,
    lr_opac=0.007,
    lr_rotation=0.0007,
    ssim_weight=0.25,
    lpips_loss_weight=0,
    aux_loss_time=0,
    export_every=1000,
)
PERCEPTUAL = dict(
    total_steps=200,
    growth_stop_iter=0,
    refine_every=500,
    max_resolution=2048,
    mean_noise_weight=0,
    lr_mean=8e-7,
    lr_mean_end=2e-7,
    lr_scale=0.002,
    lr_scale_end=0.0008,
    lr_coeffs_dc=0.0007,
    lr_opac=0.004,
    lr_rotation=0.0004,
    ssim_weight=0.2,
    lpips_loss_weight=0.25,
    aux_loss_time=0,
    export_every=50,
)
CONFIGS = {
    "detail": DETAIL,
    "perceptual": PERCEPTUAL,
    "perceptual-small": dict(PERCEPTUAL, total_steps=50, max_resolution=896),
}


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def write(out, info):
    (out / "run.json").write_text(json.dumps(info, indent=2, allow_nan=False) + "\n")


def train(dataset, out, mode, initial=None):
    manifest = json.loads((dataset.parent / (dataset.name + "-manifest.json")).read_text())
    if (
        len(list((dataset / "images").glob("*.png"))) != 200
        or digest(dataset / "init.ply") != manifest["init_sha256"]
    ):
        raise ValueError("Need the complete 200-view dataset with the matching seed PLY")
    if initial:
        # Make a separate input tree. Never change the seed used by earlier stages.
        with tempfile.TemporaryDirectory(dir=dataset.parent) as tmp:
            staged = Path(tmp)
            for subdir in ["sparse", "images"]:
                shutil.copytree(dataset / subdir, staged / subdir, copy_function=os.link)
            shutil.copyfile(initial, staged / "init.ply")
            manifest.update(parent=initial.name, init_sha256=digest(staged / "init.ply"))
            run(staged, out, mode, manifest)
    else:
        run(dataset, out, mode, manifest)


def settings_for(mode):
    return dict(sh_degree=3, max_splats=4000000, seed=42, **CONFIGS[mode])


def train_checkpoint(dataset, out, settings, image_count, progress=None):
    """Run a fresh Brush optimizer with the staged PLY and verify initialization."""
    checkpoints = out / "checkpoints"
    checkpoints.mkdir()
    args = [str(BRUSH), str(dataset)]
    for option, value in settings.items():
        args.extend(["--" + option.replace("_", "-"), str(value)])
    args += ["--export-path", str(checkpoints), "--export-name", "export_{iter}.ply"]
    print(args, flush=True)
    with (out / "brush.log").open("wb") as log:
        start = time.monotonic()
        with subprocess.Popen(
            args,
            cwd=out,
            stdout=log,
            stderr=subprocess.STDOUT,
            env={**os.environ, "RUST_LOG": "info,brush_dataset::scene=warn"},
        ) as proc:
            last = 0
            try:
                while True:
                    try:
                        code = proc.wait(timeout=2 if progress else None)
                        break
                    except subprocess.TimeoutExpired:
                        step = max(
                            (int(p.stem[7:]) for p in checkpoints.glob("export_*.ply")), default=0
                        )
                        if step > last:
                            progress(step)
                            last = step
            except BaseException:
                if proc.poll() is None:
                    proc.terminate()
                raise
            if code:
                raise RuntimeError(
                    f"Brush refinement exited with code {code}. Check {out.name}/brush.log"
                )
        elapsed = time.monotonic() - start
    with (out / "brush.log").open(errors="replace") as log:
        initialized = False
        loaded = 0
        for line in log:
            if "Using ply" in line and "init.ply" in line:
                initialized = True
            if "Loaded COLMAP image at path" in line:
                loaded += 1
    if not initialized or loaded != image_count:
        raise RuntimeError(f"Check geometry and loaded cameras in {out.name}/brush.log")
    final = [
        p for p in checkpoints.glob("export_*.ply") if int(p.stem[7:]) == settings["total_steps"]
    ]
    if len(final) != 1 or not final[0].stat().st_size:
        raise RuntimeError(
            f"Brush did not export a complete checkpoint. Check {out.name}/brush.log"
        )
    return final[0], elapsed


def run(dataset, out, mode, manifest):
    out.mkdir()
    settings = settings_for(mode)
    info = dict(
        mode=mode,
        settings=settings,
        source=manifest,
        brush=subprocess.check_output([BRUSH, "--version"], text=True).strip(),
        brush_sha256=digest(BRUSH),
        elapsed_s={},
    )
    write(out, info)
    final, elapsed = train_checkpoint(dataset, out, settings, len(manifest["training_ids"]))
    info["elapsed_s"]["train"] = elapsed
    write(out, info)
    export(final, out, info)


def export(source, out, info):
    exports = out / "exports"
    exports.mkdir()
    ply = exports / "scene.ply"
    html = exports / "scene.html"
    start = time.monotonic()
    subprocess.run([TRANSFORM, "--no-tty", source, "--filter-nan", ply], check=True)
    with ply.open("rb") as f:
        n = int(f.read(4096).split(b"element vertex ")[1].splitlines()[0])
    if n < 1000000:
        raise RuntimeError("Unexpectedly small model. Verify initialization.")
    info.update(gaussians=n, ply_bytes=ply.stat().st_size)
    shutil.copyfile(HIGH / "camera.json", out / "camera.json")
    subprocess.run([ROOT / "tools/export-viewer.sh", ply, html, out / "camera.json"], check=True)
    info["elapsed_s"]["export"] = time.monotonic() - start
    info["html_bytes"] = html.stat().st_size
    write(out, info)
    verify_viewer(html)
    verify(out)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode", choices=CONFIGS)
    p.add_argument("dataset", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--initial", type=Path, help="Alternate PLY from the same camera reconstruction")
    args = p.parse_args()
    train(args.dataset.resolve(strict=True), args.out.resolve(), args.mode, args.initial)
