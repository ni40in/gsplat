"""Check both msplat profiles without requiring a Metal GPU or a source video."""

import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

if __package__:
    from . import check_master, msplat_train
else:
    import check_master
    import msplat_train


def fixture_ply(normal=0):
    fields = ["x", "y", "z", "nx", "ny", "nz", "opacity"]
    for name, count in (("scale", 3), ("rot", 4), ("f_dc", 3), ("f_rest", 45)):
        fields.extend(f"{name}_{i}" for i in range(count))
    header = "ply\nformat binary_little_endian 1.0\nelement vertex 2\n"
    header += "".join(f"property float {name}\n" for name in fields) + "end_header\n"
    rows = np.zeros((2, len(fields)), dtype="<f4")
    rows[:, fields.index("rot_0")] = 1
    rows[1, fields.index("nx")] = normal
    rows[1, fields.index("f_rest_44")] = 0.125
    return header.encode() + rows.tobytes()


class MetalTrainingTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.enterContext(patch.object(msplat_train.subprocess, "run", self.run_command))
        self.progress = []
        self.normal = 0
        self.views = 1
        self.overflow = False

    def run_command(self, command, **options):
        self.assertTrue(options["check"])
        if command[0] == msplat_train.TRANSFORM:
            self.assertEqual(command[3], "--filter-nan")
            shutil.copyfile(command[2], command[4])
            return
        self.assertEqual(command[-1], "--worker")
        if self.overflow:
            options["stdout"].write(b"WARNING: per-tile overflow (>2048 gaussians in a tile).\n")

        # Exercise the actual progress callbacks and metadata writes.
        def fit(callback, callback_every):
            trainer.iteration = callback_every
            callback(trainer)
            self.progress.append(json.loads(Path("../status.json").read_text()))
            trainer.iteration = config.iterations
            callback(trainer)

        config = SimpleNamespace(**json.loads((options["cwd"] / "config.json").read_text()))
        trainer = SimpleNamespace(
            splat_count=2,
            train=fit,
            export_ply=lambda p: Path(p).write_bytes(fixture_ply(self.normal)),
        )
        fake = SimpleNamespace(
            __version__="test",
            TrainingConfig=SimpleNamespace,
            Dataset=lambda p: SimpleNamespace(num_train=self.views),
            GaussianTrainer=lambda d, c: trainer,
            sync=lambda: None,
        )
        with contextlib.chdir(options["cwd"]), patch.dict(sys.modules, {"msplat": fake}):
            msplat_train.worker()

    def build(self, preset):
        work = self.root / preset
        (work / "dataset/sparse").mkdir(parents=True)
        (work / "dataset/images").mkdir()
        (work / "dataset/images/view.jpg").touch()
        msplat_train.train(work, {"preset": preset, "elapsed_s": {}}, {"frames": {"count": 1}})
        return work

    def test_both_recipes_keep_the_camera_frame_and_export_a_valid_master(self):
        for key, steps in [("msplat", 10_000), ("msplat-fast", 7_000)]:
            with self.subTest(preset=key):
                self.overflow = key == "msplat"
                work = self.build(key)
                self.assertEqual(
                    (work / "msplat/dataset/sparse/0").resolve(), work / "dataset/sparse"
                )
                info = json.loads((work / "run.json").read_text())
                self.assertEqual(
                    info["msplat"]["config"],
                    dict(
                        iterations=steps,
                        sh_degree=3,
                        num_downscales=0,
                        refine_every=100,
                        keep_crs=True,
                    ),
                )
                self.assertEqual(info["gaussians"], 2)
                self.assertEqual(info["msplat"]["views"], 1)
                self.assertEqual(info["msplat"]["tile_overflow"], self.overflow)
                self.assertEqual(self.progress[-1]["progress"], 500 / steps)
                self.assertEqual(self.progress[-1]["frames"]["count"], 1)
                self.assertEqual(json.loads((work / "status.json").read_text())["stage"], "trained")
                (work / "exports/scene.html").write_text("test")
                check_master.verify(work)
                master = (work / "exports/scene.ply").read_bytes()
                self.assertEqual(info["ply_bytes"], len(master))
                self.assertEqual(np.frombuffer(master[-4:], "<f4")[0], 0.125)

    def test_refuse_nonzero_normals_before_publishing(self):
        self.normal = 1
        with self.assertRaisesRegex(ValueError, "nonzero normals"):
            self.build("msplat")
        self.assertFalse((self.root / "msplat/exports/scene.ply").exists())
        self.assertEqual(
            json.loads((self.root / "msplat/status.json").read_text())["stage"], "error"
        )

    def test_refuse_mismatched_cameras(self):
        self.views = 2
        with self.assertRaisesRegex(ValueError, "image count"):
            self.build("msplat-fast")
        self.assertFalse((self.root / "msplat-fast/msplat/raw.ply").exists())


if __name__ == "__main__":
    unittest.main()
