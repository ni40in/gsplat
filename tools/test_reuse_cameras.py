"""Rebuild tiny synthetic COLMAP imports without footage, mapping or training."""

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pycolmap as pc
from PIL import Image

if __package__:
    from .reconstruct import poses_colmap, profile_settings, write
    from .reuse_cameras import reuse_cameras
else:
    from reconstruct import poses_colmap, profile_settings, write
    from reuse_cameras import reuse_cameras


def video_job(work, preset):
    video = work / "source/clip.mov"
    video.parent.mkdir(parents=True)
    video.write_bytes(b"synthetic footage")
    write(
        work / "import.json",
        dict(
            id=work.name, file="wide.mov", size=video.stat().st_size, preset=preset, project="test"
        ),
    )
    return dict(
        video=str(video),
        preset=preset,
        settings=profile_settings(preset),
        mapper="auto",
        pairing="sequential",
        overlap=20,
        loop_detection=False,
        versions={"pycolmap": pc.__version__},
        splat_local="abc",
        elapsed_s={},
    )


class CameraReuseTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SPLAT_REUSE_CAMERAS="1"))
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.old = root / "scene-0123456789abcdef"
        self.work = root / "scene-fedcba9876543210"
        self.job = SimpleNamespace(work=self.work, update=Mock(), check_cancelled=Mock())
        self.info = video_job(self.work, "preview")
        self.video = Path(self.info["video"])
        self.previous = video_job(self.old, "msplat-fast")
        write(self.old / "run.json", self.previous)
        write(self.old / "status.json", {"stage": "done"})
        self.frames = self.old / "frames"
        self.frames.mkdir()
        sparse = self.old / "colmap/sparse/0"
        sparse.mkdir(parents=True)
        # Four translated cameras share one landmark at (0, 0, 2).
        (root / "cameras.txt").write_text("1 SIMPLE_RADIAL 64 48 50 32 24 0.01\n")
        rows = []
        for i in range(1, 5):
            name = f"frame_{i:05d}.jpg"
            Image.new("RGB", (64, 48), (30 * i, 50, 20)).save(self.frames / name)
            x = -i / 20
            u = 32 + 50 * x * (1 + 0.01 * x * x)
            rows.extend([f"{i} 1 0 0 0 {-i / 10} 0 0 1 {name}", f"{u} 24 1"])
        (root / "images.txt").write_text("\n".join(rows) + "\n")
        (root / "points3D.txt").write_text("1 0 0 2 50 60 70 0 1 0 2 0 3 0 4 0\n")
        self.model = pc.Reconstruction(root)
        self.model.write_binary(sparse)
        write(self.old / "metrics.json", poses_colmap.gate_metrics(self.model, 4))

    def assert_miss(self):
        self.assertFalse(reuse_cameras(self.job, self.video, self.info))
        self.assertNotIn("camera_reuse", self.info)
        for name in ("frames", "colmap", "dataset"):
            self.assertFalse((self.work / name).exists(), name)

    def add_unregistered_frames(self, total):
        for i in range(5, total + 1):
            shutil.copyfile(self.frames / "frame_00001.jpg", self.frames / f"frame_{i:05d}.jpg")
        write(self.old / "metrics.json", poses_colmap.gate_metrics(self.model, total))

    def test_preview_reuses_metal_cameras_independently_of_original_job(self):
        self.add_unregistered_frames(10)
        self.info["engine"] = "brush"
        self.previous.update(
            engine="msplat",
            msplat={"iterations": 7000},
            gaussians=1000,
            recovery=dict(fps=2.5, frames=10),
        )
        write(self.old / "run.json", self.previous)
        self.assertTrue(reuse_cameras(self.job, self.video, self.info))
        self.assertEqual(self.info["camera_reuse"]["job"], self.old.name)
        self.assertEqual(self.info["recovery"], self.previous["recovery"])
        self.assertEqual(self.info["settings"], profile_settings("preview"))
        self.assertEqual(self.info["video"], str(self.video))
        self.assertEqual(self.info["engine"], "brush")
        self.assertNotIn("msplat", self.info)
        self.assertNotIn("gaussians", self.info)

        shutil.rmtree(self.old)
        self.assertEqual(len(list((self.work / "frames").glob("*.jpg"))), 10)
        self.assertEqual(len(list((self.work / "dataset/images").glob("*.jpg"))), 4)
        raw = pc.Reconstruction(self.work / "colmap/sparse/0")
        self.assertEqual(raw.camera(1).model.name, "SIMPLE_RADIAL")
        model = pc.Reconstruction(self.work / "dataset/sparse")
        self.assertTrue(model.is_valid())
        self.assertEqual(model.camera(1).model.name, "PINHOLE")
        self.assertEqual(model.num_reg_images(), 4)
        self.assertEqual(model.point3D(1).track.length(), 4)
        for image in model.images.values():
            for subdir in ("frames", "dataset/images"):
                with Image.open(self.work / subdir / image.name) as jpg:
                    jpg.load()

    def test_detail_keeps_high_frame_selection_for_refinement(self):
        for work, info, preset in [
            (self.old, self.previous, "high"),
            (self.work, self.info, "detail"),
        ]:
            info.update(preset=preset, settings=profile_settings(preset), engine="brush")
            meta = json.loads((work / "import.json").read_text())
            write(work / "import.json", dict(meta, preset=preset))
        write(self.old / "run.json", self.previous)
        metadata = dict(
            selected_items=[
                dict(original_index=i * 2, output_filename=f"frame_{i:05d}.jpg")
                for i in range(1, 5)
            ]
        )
        write(self.frames / "selected_metadata.json", metadata)
        self.assertTrue(reuse_cameras(self.job, self.video, self.info))
        self.assertEqual(self.info["preset"], "detail")
        self.assertNotIn("recovery", self.info)
        self.assertEqual(
            json.loads((self.work / "frames/selected_metadata.json").read_text()), metadata
        )

    def test_same_size_and_filename_but_different_bytes(self):
        self.video.write_bytes(self.video.read_bytes()[::-1])
        self.assert_miss()

    def test_prefer_more_complete_solve_and_recover_if_it_is_invalid(self):
        complete = self.old.parent / "scene-1111111111111111"
        shutil.copytree(self.old, complete)
        video_job_metadata = json.loads((complete / "import.json").read_text())
        write(complete / "import.json", dict(video_job_metadata, id=complete.name))
        write(complete / "run.json", dict(self.previous, video=str(complete / "source/clip.mov")))
        self.add_unregistered_frames(10)
        self.assertTrue(reuse_cameras(self.job, self.video, self.info))
        self.assertEqual(self.info["camera_reuse"]["job"], complete.name)
        # If the most complete match has since lost a frame, use the next
        # compatible job. Neither attempt should modify the original frames.
        (complete / "frames/frame_00004.jpg").unlink()
        another = self.work.parent / "scene-2222222222222222"
        info = video_job(another, "preview")
        self.job.work = another
        self.assertTrue(reuse_cameras(self.job, Path(info["video"]), info))
        self.assertEqual(info["camera_reuse"]["job"], self.old.name)
        self.assertEqual(len(list((another / "frames").glob("*.jpg"))), 10)

    def test_stale_recorded_source_hash(self):
        self.previous["camera_reuse"] = {"video_sha256": "0" * 64}
        write(self.old / "run.json", self.previous)
        self.assert_miss()

    def test_moved_to_another_project(self):
        write(self.old.parent / "projects.json", {"moves": {self.old.name: "other-project"}})
        self.assert_miss()

    def test_forced_fresh_reconstruction(self):
        os.environ["SPLAT_REUSE_CAMERAS"] = "0"
        self.assert_miss()

    def test_incompatible_camera_configuration(self):
        settings = self.previous["settings"]
        for change in (
            dict(preset="high"),
            dict(settings=dict(settings, frames=99)),
            dict(settings=dict(settings, max_resolution=960)),
            dict(mapper="incremental"),
        ):
            with self.subTest(change=change):
                write(self.old / "run.json", {**self.previous, **change})
                self.assert_miss()

    def test_linked_inputs_are_ineligible(self):
        for name in (
            "source/clip.mov",
            "frames/frame_00001.jpg",
            "colmap/sparse/0/cameras.bin",
            "frames",
        ):
            with self.subTest(name=name):
                path = self.old / name
                moved = path.rename(self.old.parent / "moved")
                path.symlink_to(moved)
                self.assert_miss()
                path.unlink()
                moved.rename(path)

    def test_unfinished_import(self):
        write(self.old / "status.json", {"stage": "train"})
        self.assert_miss()

    def test_insufficient_registered_fraction(self):
        self.add_unregistered_frames(16)
        self.assert_miss()

    def test_wrong_frame_dimensions(self):
        Image.new("RGB", (48, 64)).save(self.frames / "frame_00002.jpg")
        self.assert_miss()

    def test_invalid_metadata(self):
        (self.old / "metrics.json").write_text("{")
        self.assert_miss()

    def test_missing_frame_or_model(self):
        for name in ("frames/frame_00001.jpg", "colmap/sparse/0/images.bin"):
            with self.subTest(name=name):
                path = self.old / name
                moved = path.rename(self.old.parent / "moved")
                self.assert_miss()
                moved.rename(path)


if __name__ == "__main__":
    unittest.main()
