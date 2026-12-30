"""Benchmark msplat on one of the saved COLMAP datasets in an isolated directory."""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path


def prepare(job, out, steps, num_downscales=0, refine_every=100):
    """Share the same camera layout and training configuration with local imports."""
    out.mkdir()
    # msplat reads sparse/0 where this pipeline uses sparse.
    data = out / "dataset"
    (data / "sparse").mkdir(parents=True)
    for src, dst in [("sparse", "sparse/0"), ("images", "images")]:
        (data / dst).symlink_to(
            (job / "dataset" / src).resolve(strict=True), target_is_directory=True
        )
    config = dict(
        iterations=steps,
        sh_degree=3,
        num_downscales=num_downscales,
        refine_every=refine_every,
        keep_crs=True,
    )
    (out / "config.json").write_text(json.dumps(config, indent=2) + "\n")
    return config


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--steps", type=int, default=7000)
    parser.add_argument("--num-downscales", type=int, default=0)
    parser.add_argument("--refine-every", type=int, default=100)
    args = parser.parse_args()
    if args.steps < 1 or args.num_downscales < 0 or args.refine_every < 1:
        parser.error("Invalid trainer settings")
    job = args.job.resolve(strict=True)
    out = args.output.resolve()
    config = prepare(job, out, args.steps, args.num_downscales, args.refine_every)
    start = time.monotonic()
    subprocess.run(
        [sys.executable, "-u", Path(__file__).resolve(), "--worker"], cwd=out, check=True
    )
    wall = time.monotonic() - start
    result = json.loads((out / "stats.json").read_text())
    result.update(job=job.name, config=config, wall_s=wall, bytes=(out / "raw.ply").stat().st_size)
    print(result)
    (out / "result.json").write_text(json.dumps(result, indent=2) + "\n")


def train(progress=None):
    import msplat

    config = msplat.TrainingConfig(**json.loads(Path("config.json").read_text()))
    start = time.monotonic()
    dataset = msplat.Dataset("dataset")
    if not dataset.num_train or dataset.num_train != len(
        list(Path("dataset/images").glob("*.jpg"))
    ):
        raise ValueError("Training image count did not match")
    trainer = msplat.GaussianTrainer(dataset, config)
    print(
        "msplat",
        msplat.__version__,
        "cameras",
        dataset.num_train,
        "seed points",
        trainer.splat_count,
    )

    def report(s):
        print(f"{time.monotonic() - start:.2f}s step {s.iteration} count {s.splat_count}")
        if progress is not None:
            progress(s.iteration, config.iterations)

    ready = time.monotonic()
    trainer.train(report, callback_every=500)
    msplat.sync()
    done = time.monotonic()
    if trainer.iteration != config.iterations:
        raise RuntimeError("msplat stopped before completing the requested iterations")
    trainer.export_ply("raw.ply")
    stats = dict(
        version=msplat.__version__,
        views=dataset.num_train,
        splats=trainer.splat_count,
        load_s=ready - start,
        loop_s=done - ready,
        export_s=time.monotonic() - done,
    )
    Path("stats.json").write_text(json.dumps(stats, indent=2) + "\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["--worker"]:
        train()
    else:
        run()
