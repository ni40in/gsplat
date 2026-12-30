"""Small CPU-only SplatKing fixtures. No phone footage or trainer required."""

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pycolmap as pc
from PIL import Image

if __package__:
    from . import import_lidar as lidar, lidar_poses, refine_scene
    from .import_scene import Cancelled
    from .quality.speed import run_metal
else:
    import import_lidar as lidar
    import lidar_poses
    import refine_scene
    from import_scene import Cancelled
    from quality.speed import run_metal


class LidarImportTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.work = root / "job"
        self.work.mkdir()
        self.capture = root / "LidarSeries_test"
        self.model = self.capture / lidar.MODEL
        self.images = self.model / "images"
        self.sparse = self.model / "sparse/0"
        (self.images / "set").mkdir(parents=True)
        self.sparse.mkdir(parents=True)
        self.job = lidar.Import(self.work)
        self.enterContext(patch.dict(os.environ))
        self.enterContext(patch.object(lidar.signal, "signal"))

    def capture_data(self, tracks=False, count=3, w=64, radial=False):
        h = w * 3 // 4
        f = w * 25 / 32
        params = (
            f"SIMPLE_RADIAL {w} {h} {f} {w / 2} {h / 2} 0.01"
            if radial
            else f"PINHOLE {w} {h} {f} {f} {w / 2} {h / 2}"
        )
        (self.sparse / "cameras.txt").write_text(f"1 {params}\n")
        rows = []
        track = ""
        for i in range(count, 0, -1):
            name = f"set/frame_{i}.jpg"
            Image.new("RGB", (w, h), (10, 60, 30 * i)).save(self.images / name)
            rows.append(f"{i} 1 0 0 0 {-i / 10} 0 0 1 {name}")
            rows.append(f"{w / 2 - f * i / 20} {h / 2} 1" if tracks else "")
            if tracks:
                track += f" {i} 0"
        (self.sparse / "images.txt").write_text("\n".join(rows) + "\n")
        (self.sparse / "points3D.txt").write_text(f"1 0 0 2 10 30 50 0{track}\n2 0 0 4 5 7 11 0\n")

    def test_cli_default_and_depth_opt_out(self):
        self.capture_data()
        (self.capture / "sensor_data").mkdir()
        with (
            patch.object(lidar, "apply_depth") as depth,
            patch.object(
                sys,
                "argv",
                ["import_lidar", str(self.model), str(self.work), "--no-depth", "--prepare-only"],
            ),
        ):
            self.assertEqual(lidar.main(), 0)
        depth.assert_not_called()
        info = json.loads((self.work / "run.json").read_text())
        self.assertEqual((info["engine"], info["preset"]), ("brush", "preview"))
        self.assertFalse(info["lidar"]["depth"]["requested"])
        self.assertFalse(info["lidar"]["poses"]["requested"])

    def test_explicit_refinement_without_point_filtering(self):
        self.capture_data()
        (self.capture / "sensor_data").mkdir()
        args = [
            "import_lidar",
            str(self.model),
            str(self.work),
            "quick",
            "--no-depth",
            "--refine-poses",
            "--prepare-only",
        ]
        with patch.object(sys, "argv", args):
            self.assertEqual(lidar.main(), 0)
        info = json.loads((self.work / "run.json").read_text())["lidar"]
        self.assertFalse(info["depth"]["requested"])
        self.assertTrue(info["poses"]["requested"])
        self.assertFalse(info["poses"]["used"])
        self.assertIn("depth maps", info["poses"]["reason"])
        model = pc.Reconstruction(self.work / "dataset/sparse")
        for im in model.images.values():
            np.testing.assert_allclose(im.projection_center(), [im.image_id / 10, 0, 0])

    def test_high_checks_poses_and_respects_existing_tracks(self):
        self.capture_data(tracks=True)
        (self.capture / "sensor_data").mkdir()
        info = lidar.prepare(self.job, self.model, "high")["lidar"]
        self.assertTrue(info["poses"]["requested"])
        self.assertFalse(info["poses"]["used"])
        self.assertIn("untracked", info["poses"]["reason"])
        self.assertEqual(info["observations"], 3)

    def test_refined_cameras_written_with_resized_intrinsics_and_original_cloud(self):
        self.capture_data(count=6, w=1280)
        depth = np.full((12, 16), 2, np.float32)
        sensor = (depth, np.ones_like(depth, bool), None)
        # A plane at two metres, with alternating horizontal tracking errors.
        xy = np.random.default_rng(42).uniform([410, 80], [1170, 880], (48, 2))
        true_x = np.arange(1, 7) / 10 + np.tile([0.015, -0.015], 3)
        points = {i: xy - [500 * x, 0] for i, x in enumerate(true_x)}
        indices = np.tile(np.arange(len(xy))[:, None], (1, 2))
        matches = [(i, j, indices) for i in range(6) for j in range(i + 1, 6)]
        with (
            patch.object(lidar_poses, "aligned_sensor", return_value=sensor),
            patch.object(lidar_poses, "_matches", return_value=(points, matches)),
        ):
            stats = lidar.prepare(
                self.job, self.model, "draft", use_depth=False, refine_poses=True
            )["lidar"]
        self.assertTrue(stats["poses"]["used"], stats["poses"])
        self.assertLess(stats["poses"]["after_px"], 1)
        self.assertEqual(stats["points3D"], 2)
        prepared = pc.Reconstruction(self.work / "dataset/sparse")
        original, _ = lidar.load_model(self.model)
        np.testing.assert_array_equal(prepared.camera(1).params, [750, 750, 480, 360])
        for i, x in enumerate(true_x, 1):
            self.assertAlmostEqual(original.image(i).projection_center()[0], i / 10)
            self.assertAlmostEqual(prepared.image(i).projection_center()[0], x, delta=0.005)
        for i in (1, 2):
            np.testing.assert_array_equal(original.point3D(i).xyz, prepared.point3D(i).xyz)
        self.assertFalse(list(self.work.glob(".align-*")))

    def test_missing_sensor_planes_fall_back_to_the_original_cloud(self):
        self.capture_data()
        (self.capture / "sensor_data").mkdir()
        info = lidar.prepare(self.job, self.model, "instant")
        self.assertEqual(info["lidar"]["registered"], 3)
        self.assertFalse(info["lidar"]["poses"]["requested"])
        depth = info["lidar"]["depth"]
        self.assertTrue(depth["requested"])
        self.assertFalse(depth["used"])
        self.assertEqual(depth["before"], depth["after"])
        self.assertEqual(info["lidar"]["points3D"], depth["before"])

    def test_trackless_metal_input_and_opening_view(self):
        self.capture_data()
        with (
            patch.object(lidar.Import, "train_and_export") as train,
            patch.object(lidar, "trainer_info") as engine,
            patch.object(
                sys,
                "argv",
                ["import_lidar", str(self.capture), str(self.work), "msplat", "--prepare-only"],
            ),
        ):
            self.assertEqual(lidar.main(), 0)
        train.assert_not_called()
        engine.assert_not_called()
        info = json.loads((self.work / "run.json").read_text())
        self.assertEqual(info["input_type"], "splatking_lidar")
        self.assertEqual(info["lidar"]["observations"], 0)
        self.assertEqual(info["engine"], "msplat")
        self.assertEqual(info["settings"]["total_steps"], 10000)
        view = json.loads((self.work / "camera.json").read_text())
        self.assertEqual(view["depth"], 3)
        self.assertEqual(view["file"], "frame_000002.jpg")
        self.assertTrue((self.work / "frames/frame_00001.jpg").is_file())
        mapping = json.loads((self.work / "lidar-images.json").read_text())
        self.assertEqual(mapping[view["file"]], "set/frame_2.jpg")
        self.assertEqual(
            (self.work / "dataset/images" / view["file"]).read_bytes(),
            (self.images / mapping[view["file"]]).read_bytes(),
        )
        staged = self.work / "metal"
        config = run_metal.prepare(self.work, staged, info["settings"]["total_steps"])
        self.assertTrue(config["keep_crs"])
        model = pc.Reconstruction(staged / "dataset/sparse/0")
        self.assertTrue(model.is_valid())
        self.assertEqual(model.num_reg_images(), 3)
        self.assertEqual(model.num_points3D(), 2)
        np.testing.assert_array_equal(model.point3D(1).color, [10, 30, 50])
        np.testing.assert_allclose(model.point3D(2).xyz, [0, 0, 4])
        for im in model.images.values():
            self.assertTrue((staged / "dataset/images" / im.name).is_file())
            np.testing.assert_allclose(im.projection_center(), [im.image_id / 10, 0, 0])

    def test_individual_camera_calibrations_and_rotation(self):
        self.capture_data()
        cameras = self.sparse / "cameras.txt"
        cameras.write_text(cameras.read_text() + "8 PINHOLE 64 48 52 51 31 23\n")
        photos = self.sparse / "images.txt"
        rows = photos.read_text().splitlines()
        # Middle view rolls 90 degrees about the optical axis.
        rows[2] = "2 0.7071067811865476 0 0 0.7071067811865476 -0.2 0 0 8 set/frame_2.jpg"
        photos.write_text("\n".join(rows) + "\n")
        info = lidar.prepare(self.job, self.model, "high")
        self.assertEqual(info["lidar"]["cameras"], 2)
        self.assertFalse(info["lidar"]["gravity_aligned"])
        model = pc.Reconstruction(self.work / "dataset/sparse")
        self.assertEqual(model.image(2).camera_id, 8)
        np.testing.assert_allclose(model.camera(8).params, [52, 51, 31, 23])
        np.testing.assert_allclose(
            model.image(2).cam_from_world().rotation.matrix(),
            [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
            atol=1e-12,
        )
        view = json.loads((self.work / "camera.json").read_text())
        np.testing.assert_allclose(view["up"], [1, 0, 0], atol=1e-12)

    def test_splatking_gravity_levels_view_and_thumbnail_only(self):
        self.capture_data()
        photos = self.sparse / "images.txt"
        rows = photos.read_text().splitlines()
        rows[2] = "2 0.7071067811865476 0 0 0.7071067811865476 -0.2 0 0 1 set/frame_2.jpg"
        header = "# World frame: right-handed, gravity-aligned, +Y up\n"
        photos.write_text(header + "\n".join(rows) + "\n")
        self.assertFalse(lidar.gravity_aligned(self.model))
        photos.write_text("# Generator: SplatKing 1.7.1\n" + photos.read_text())
        original = self.images / "set/frame_2.jpg"
        with Image.new("RGB", (64, 48), "black") as img:
            img.paste("white", (0, 0, 32, 48))
            img.save(original)
        info = lidar.prepare(self.job, self.model, "high")["lidar"]
        self.assertTrue(info["gravity_aligned"])
        view = json.loads((self.work / "camera.json").read_text())
        self.assertEqual(view["up"], [0, -1, 0])
        self.assertEqual(
            (self.work / "dataset/images" / view["file"]).read_bytes(), original.read_bytes()
        )
        with Image.open(self.work / "frames/frame_00001.jpg") as thumb:
            self.assertEqual(thumb.size, (48, 64))
            self.assertGreater(thumb.getpixel((20, 10))[0], 240)
            self.assertLess(thumb.getpixel((20, 50))[0], 15)

    def test_gravity_prefers_a_nonvertical_view_and_handles_all_vertical(self):
        self.capture_data()
        photos = self.sparse / "images.txt"
        header = (
            "# Generator: SplatKing 1.7.1\n# World frame: right-handed, gravity-aligned, +Y up\n"
        )
        rows = photos.read_text().splitlines()

        def looking_up(i):
            return f"{i} 0.7071067811865476 0.7071067811865476 0 0 0 0 0 1 set/frame_{i}.jpg"

        rows[2] = looking_up(2)
        photos.write_text(header + "\n".join(rows) + "\n")
        seed = self.sparse / "points3D.txt"
        seed.write_text(seed.read_text() + "3 0 2 0 10 30 50 0\n")
        model, _ = lidar.load_model(self.model)
        self.assertEqual(lidar.initial_view(self.job, model)["file"], "set/frame_2.jpg")
        upright = lidar.initial_view(self.job, model, gravity=True)
        self.assertEqual(upright["file"], "set/frame_1.jpg")
        rows[0], rows[4] = looking_up(3), looking_up(1)
        photos.write_text(header + "\n".join(rows) + "\n")
        info = lidar.prepare(self.job, self.model, "instant")["lidar"]
        self.assertFalse(info["gravity_aligned"])
        view = json.loads((self.work / "camera.json").read_text())
        np.testing.assert_allclose(view["up"], [0, 0, 1], atol=1e-12)

    def test_brush_resizes_camera_and_observations_together(self):
        self.capture_data(tracks=True, w=1280)
        info = lidar.prepare(self.job, self.model, "draft")
        self.assertEqual(info["engine"], "brush")
        self.assertEqual(info["settings"]["max_resolution"], 960)
        model = pc.Reconstruction(self.work / "dataset/sparse")
        self.assertTrue(model.is_valid())
        self.assertEqual(model.point3D(1).track.length(), 3)
        np.testing.assert_allclose(model.camera(1).params, [750, 750, 480, 360])
        for im in model.images.values():
            np.testing.assert_allclose(im.points2D[0].xy, [480 - 37.5 * im.image_id, 360])
            with Image.open(self.work / "dataset/images" / im.name) as image:
                self.assertEqual(image.size, (960, 720))
        self.assertEqual(json.loads((self.work / "camera.json").read_text())["depth"], 2)

    def test_maximum_reuses_rectified_photos_without_video(self):
        self.capture_data(radial=True)
        info = lidar.prepare(self.job, self.model, "detail")
        self.assertEqual(info["lidar"]["max_photo_edge"], 3072)
        self.assertEqual(info["settings"]["max_resolution"], 2048)
        initial = self.work / "base.ply"
        initial.write_bytes(b"checkpoint")
        target = self.work / "refine"
        with patch.object(refine_scene, "selected_frames", side_effect=AssertionError):
            result = refine_scene.prepare_input(self.work, info, initial, target, set(), 3072)
        self.assertEqual(result["source"], "lidar_photos")
        self.assertEqual((target / "init.ply").read_bytes(), initial.read_bytes())
        model = pc.Reconstruction(target / "sparse")
        self.assertTrue(model.camera(1).is_undistorted())
        self.assertEqual(len(list((target / "images").glob("*.jpg"))), 3)

    def test_job_with_uploaded_source_uses_shared_train_and_export(self):
        self.capture_data()
        src = self.work / "source"
        src.mkdir()
        self.model.rename(src / lidar.MODEL)
        (self.work / "import.json").write_text("{}")
        (self.work / "processing.log").touch()
        with (
            patch.object(lidar.Import, "train_and_export") as train,
            patch.object(lidar, "trainer_info", return_value={}),
            patch.object(lidar, "check_training_tools") as check,
            patch.object(
                sys, "argv", ["import_lidar", str(src / lidar.MODEL), str(self.work), "msplat-fast"]
            ),
        ):
            self.assertEqual(lidar.main(), 0)
            train.assert_called_once_with("msplat-fast")
            check.assert_called_once_with("msplat-fast")
            self.assertEqual(
                json.loads((self.work / "run.json").read_text())["settings"]["total_steps"], 7000
            )
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                lidar.main()
            train.assert_called_once()

    def test_missing_model_and_too_few_views(self):
        with self.assertRaisesRegex(ValueError, "complete"):
            lidar.model_root(self.capture)
        self.capture_data(count=2)
        with self.assertRaisesRegex(ValueError, "three registered"):
            lidar.load_model(self.model)

    def test_empty_seed(self):
        self.capture_data()
        (self.sparse / "points3D.txt").write_text("# no points\n")
        with self.assertRaisesRegex(ValueError, "seed points"):
            lidar.load_model(self.model)

    def test_cloud_outside_cameras_and_cancelled_import(self):
        self.capture_data()
        (self.sparse / "points3D.txt").write_text("1 0 0 -2 1 2 3 0\n")
        model, _ = lidar.load_model(self.model)
        with self.assertRaisesRegex(ValueError, "No LiDAR points project"):
            lidar.initial_view(self.job, model)
        self.job.cancel(None, None)
        with self.assertRaises(Cancelled):
            lidar.prepare(self.job, self.capture, "msplat")
        self.assertFalse((self.work / "run.json").exists())

    def test_bad_photo_or_missing_calibration_match_stops_before_training(self):
        self.capture_data()
        photo = self.images / "set/frame_1.jpg"
        photo.unlink()
        with self.assertRaisesRegex(ValueError, "Missing registered"):
            lidar.load_model(self.model)
        Image.new("RGB", (32, 32)).save(photo)
        with self.assertRaisesRegex(ValueError, "calibrated dimensions"):
            lidar.prepare(self.job, self.capture, "preview")

    def test_photo_references_cannot_leave_capture(self):
        self.capture_data()
        for path in ("../outside.jpg", "/outside.jpg", "set/../../outside.jpg", "set/abc.mov"):
            with self.assertRaises(ValueError):
                lidar.photo_path(self.images, path)
        (self.images / "link.jpg").symlink_to(self.images / "set/frame_1.jpg")
        with self.assertRaisesRegex(ValueError, "links"):
            lidar.photo_path(self.images, "link.jpg")


if __name__ == "__main__":
    unittest.main()
