"""Exercise production refinement without Brush, a GPU, or private capture data."""

import io
import json
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

if __package__:
    from . import refine_scene
else:
    import refine_scene


class RefinementTests(unittest.TestCase):
    def setUp(self):
        self.work = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.images = {"frame_00001.jpg", "frame_00003.jpg"}
        (self.work / "dataset/images").mkdir(parents=True)
        for name in self.images:
            (self.work / "dataset/images" / name).write_bytes(b"registered")
        (self.work / "dataset/sparse").mkdir()
        (self.work / "dataset/sparse/cameras.bin").write_bytes(b"cameras")
        (self.work / "frames").mkdir()
        self.metadata = self.work / "frames/selected_metadata.json"
        items = [
            dict(output_filename=f"frame_{n:05d}.jpg", original_index=2 * n) for n in range(1, 4)
        ]
        self.metadata.write_text(json.dumps(dict(selected_items=items)))
        self.initial = self.work / "base.ply"
        self.initial.write_bytes(b"High checkpoint")
        self.info = dict(
            video=str(self.work / "clip.mp4"), settings=dict(frames=200), elapsed_s={"train": 93}
        )
        self.probe = self.enterContext(
            patch.object(refine_scene.frames, "_ffprobe_duration", return_value=40.1)
        )

    def test_registration_subset_and_source_grid(self):
        sample = refine_scene.selected_frames(self.work, self.info, self.images)
        self.assertEqual(sample, ({2: "frame_00001.jpg", 6: "frame_00003.jpg"}, 15))
        self.info["recovery"] = dict(fps=2.5)
        self.assertEqual(
            refine_scene.selected_frames(self.work, self.info, self.images),
            ({0: "frame_00001.jpg", 2: "frame_00003.jpg"}, 2.5),
        )

    def test_registered_audit_takes_precedence(self):
        data = dict(
            summary=dict(ambiguous_or_poor_matches=["frame_00002.jpg"]),
            selected=[dict(file=f"frame_{i:05d}.jpg", source_index=3 * i) for i in range(1, 4)],
        )
        (self.work / "frame-audit.json").write_text(json.dumps(data))
        self.assertEqual(
            refine_scene.selected_frames(self.work, self.info, self.images),
            ({3: "frame_00001.jpg", 9: "frame_00003.jpg"}, None),
        )
        self.probe.assert_not_called()

    def test_uniform_ffmpeg_grid(self):
        self.metadata.unlink()
        self.assertEqual(
            refine_scene.selected_frames(self.work, self.info, {"00001.jpg", "00009.jpg"}),
            ({0: "00001.jpg", 8: "00009.jpg"}, 200 / 40.1),
        )

    def test_rounded_landscape_dimensions(self):
        raw = SimpleNamespace(
            model=SimpleNamespace(name="SIMPLE_RADIAL"),
            params=[12, 10, 5.5, 0],
            width=20,
            height=11,
        )
        target = SimpleNamespace(
            model=SimpleNamespace(name="PINHOLE"), params=[24, 24, 20, 11], width=40, height=22
        )
        result, _ = refine_scene.quality_dataset.warp_map(raw, target, 40, 23)
        self.assertEqual(result.shape, (22, 40, 2))
        with self.assertRaises(ValueError):
            refine_scene.quality_dataset.warp_map(raw, target, 23, 40)

    def fake_brush(self, args, *, cwd, stdout, **kwargs):
        self.assertEqual(args[args.index("--total-steps") + 1], "2000")
        self.assertEqual(args[args.index("--max-resolution") + 1], "3072")
        self.assertEqual(args[args.index("--growth-stop-iter") + 1], "1200")
        self.assertEqual((Path(args[1]) / "init.ply").read_bytes(), self.initial.read_bytes())
        if self.initialized:
            stdout.write(b'Using ply "init.ply" as initial point cloud.\n')
        stdout.write(b"Loaded COLMAP image at path\n" * self.views)
        if self.checkpoint:
            (cwd / "checkpoints/export_2000.ply").write_bytes(b"refined model")
        proc = MagicMock()
        proc.wait.side_effect = [subprocess.TimeoutExpired(args, 2), 0]
        self.assertEqual(json.loads((self.work / "status.json").read_text())["stage"], "refine")
        proc.__enter__.return_value = proc
        return proc

    def run_refinement(self, views=2, checkpoint=True, unverified=False, initialized=True):
        self.initialized = initialized
        self.views = views
        self.checkpoint = checkpoint

        def rebuild(work, dataset, video, initial, names, edge, fps):
            self.assertEqual(video, Path(self.info["video"]))
            self.assertEqual(set(names.values()), self.images)
            self.assertEqual((edge, fps), (3072, 15))
            dataset.mkdir()
            (dataset / "init.ply").write_bytes(initial.read_bytes())
            if unverified:
                raise ValueError("frame mismatch")
            return {"width": 3072, "height": 1728}

        status = {}
        with (
            redirect_stdout(io.StringIO()),
            patch.object(refine_scene.quality_dataset, "rebuild", side_effect=rebuild),
            patch.object(
                refine_scene.quality_train.subprocess, "Popen", side_effect=self.fake_brush
            ),
        ):
            result = refine_scene.refine(self.work, self.info, status, self.initial)
        self.assertEqual(status["progress"], 1)
        self.assertEqual(result.read_bytes(), b"refined model")
        self.assertEqual(self.initial.read_bytes(), b"High checkpoint")
        self.assertEqual(self.info["elapsed_s"]["train"], 93)
        self.assertFalse(list((self.work / "refinement").glob("tmp*")))
        return json.loads((self.work / "run.json").read_text())["refinement"]

    def test_refine_new_scene(self):
        result = self.run_refinement()
        self.assertNotIn("fallback", result)
        self.assertEqual(result["views"], 2)
        self.assertEqual(result["checkpoint"], "refinement/checkpoints/export_2000.ply")

    def test_unverified_mapping_refines_registered_set(self):
        result = self.run_refinement(unverified=True)
        self.assertEqual(result["fallback"], "frame mismatch")
        self.assertEqual((self.work / "dataset/sparse/cameras.bin").read_bytes(), b"cameras")

    def test_missing_camera_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "loaded cameras"):
            self.run_refinement(views=1)

    def test_missing_initial_geometry_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "geometry"):
            self.run_refinement(initialized=False)

    def test_missing_refinement_checkpoint_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "checkpoint"):
            self.run_refinement(checkpoint=False)


if __name__ == "__main__":
    unittest.main()
