"""CPU-only synthetic SplatKing depth, confidence and COLMAP fixtures."""

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pycolmap as pc

if __package__:
    from .lidar_depth import apply_depth
else:
    from lidar_depth import apply_depth


class DepthTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.folder = root / "COLMAP_Text_Model"
        self.sensor = root / "sensor_data"
        self.sensor.mkdir()
        sparse = self.folder / "sparse/0"
        sparse.mkdir(parents=True)
        (sparse / "cameras.txt").write_text("1 PINHOLE 320 240 200 200 160 120\n")
        self.paths = {}
        rows = []
        for i in range(1, 5):
            name, x = f"wide_{i}", (i - 2.5) * 0.02
            self.paths[i] = self.folder / "images" / (name + ".jpg")
            rows.extend([f"{i} 1 0 0 0 {-x} 0 0 1 {name}.jpg", f"{180 - 200 * x} 120 3"])
            self.write_sensor(name, x)
        (sparse / "images.txt").write_text("\n".join(rows) + "\n")
        points = [
            "1 0 0.3 1 20 30 40 -1",  # Below centre, in front of the measured surface.
            "2 0 0 3 20 30 40 -1",  # Occluded.
            "3 0.1 0 1 20 30 40 0 1 0 2 0 3 0 4 0",  # Tracked foreground.
            "4 20 0 1 20 30 40 -1",  # Outside every view.
            *[f"{i} {(i - 8) * 0.2} 0 2 20 30 40 -1" for i in range(5, 12)],
        ]
        (sparse / "points3D.txt").write_text("\n".join(points) + "\n")
        self.model = pc.Reconstruction(sparse)

    def write_sensor(self, name, x):
        pose = np.diag([1.0, -1.0, -1.0, 1.0])
        pose[0, 3] = x
        camera = dict(
            imageResolution=dict(width=320, height=240),
            intrinsics=[200, 0, 0, 0, 200, 0, 160, 120, 1],
            transform=pose.flatten(order="F").tolist(),
            trackingState="normal",
        )
        outputs = []
        for kind, suffix, fmt, dtype in [
            ("depth", "depth", b"fdep", "<f4"),
            ("depthConfidence", "confidence", b"L008", "u1"),
        ]:
            data = np.full((12, 20), 2, dtype=dtype)
            data[:, 16:] = 0  # Padded row stride.
            filename = f"{name}_{suffix}.bin"
            data.tofile(self.sensor / filename)
            outputs.append(
                dict(
                    type=kind,
                    filename=filename,
                    width=16,
                    height=12,
                    bytesPerRow=data.strides[0],
                    pixelFormat=int.from_bytes(fmt, "big"),
                )
            )
        record = dict(
            metadata=dict(source="arkit", camera=camera),
            extraMetadata=dict(
                captureSource="arkit_lidar", depthAvailable=True, cgImagePropertyOrientation=6
            ),
            auxiliaryOutputs=outputs,
        )
        (self.sensor / (name + ".json")).write_text(json.dumps(record))

    def apply(self):
        result = apply_depth(self.folder, self.model, self.paths, lambda: None)
        json.dumps(result, allow_nan=False)
        self.assertTrue(self.model.is_valid())
        self.assertEqual(result["after"], self.model.num_points3D())
        return result

    def test_only_unsupported_free_space_seed_is_removed(self):
        result = self.apply()
        self.assertTrue(result["used"])
        self.assertEqual((result["views"], result["before"], result["removed"]), (4, 11, 1))
        self.assertEqual(set(self.model.points3D), set(range(2, 12)))
        self.assertEqual(self.model.point3D(3).track.length(), 4)

    def test_one_agreeing_view_overrides_three_conflicts_in_native_orientation(self):
        path = self.sensor / "wide_1_depth.bin"
        depth = np.fromfile(path, "<f4").reshape((12, 20))
        depth[9, 7:9] = 1.0
        depth.tofile(path)
        self.assertEqual(self.apply()["removed"], 0)

    def test_uncertain_neighbours_prevent_removal(self):
        for path in self.sensor.glob("*_confidence.bin"):
            confidence = np.fromfile(path, "u1").reshape((12, 20))
            confidence[8, :] = 1
            confidence.tofile(path)
        self.assertEqual(self.apply()["removed"], 0)

    def test_missing_optional_directory(self):
        self.sensor.rename(self.sensor.with_name("absent"))
        self.assertFalse(self.apply()["used"])

    def test_require_three_usable_views(self):
        np.full((12, 20), np.nan, dtype="<f4").tofile(self.sensor / "wide_1_depth.bin")
        (self.sensor / "wide_2.json").write_text("{")
        result = self.apply()
        self.assertEqual(result["views"], 2)
        self.assertFalse(result["used"])
        self.assertEqual(self.model.num_points3D(), 11)

    def test_misaligned_or_unsupported_views_are_skipped(self):
        for i in (1, 2, 3, 4):
            path = self.sensor / f"wide_{i}.json"
            record = json.loads(path.read_text())
            if i == 1:
                record["metadata"]["camera"]["transform"][12] += 1
            if i == 2:
                record["metadata"]["camera"]["intrinsics"][0] *= 2
            if i == 3:
                record["auxiliaryOutputs"][0]["units"] = "mm"
            if i == 4:
                record["auxiliaryOutputs"][1]["pixelFormat"] = 0
            path.write_text(json.dumps(record))
        result = self.apply()
        self.assertFalse(result["used"])
        self.assertEqual(result["views"], 0)

    def test_missing_corrupt_linked_and_unsafe_files_are_skipped(self):
        (self.sensor / "wide_1_depth.bin").unlink()
        (self.sensor / "wide_2_confidence.bin").write_bytes(b"short")
        path = self.sensor / "wide_3_depth.bin"
        path.symlink_to(path.rename(self.sensor.parent / "moved"))
        sidecar = self.sensor / "wide_4.json"
        record = json.loads(sidecar.read_text())
        record["auxiliaryOutputs"][0]["filename"] = "../moved"
        sidecar.write_text(json.dumps(record))
        self.assertEqual(self.apply()["views"], 0)

    def test_no_agreement_or_excessive_conflicts_leave_cloud_intact(self):
        for i in range(5, 12):
            self.model.point3D(i).xyz = np.array([0, 0, 1.0])
        self.assertFalse(self.apply()["used"])
        self.model.point3D(5).xyz = np.array([0, 0, 2.0])
        self.assertFalse(self.apply()["used"])
        self.assertEqual(self.model.num_points3D(), 11)

    def test_cancellation_propagates(self):
        def cancel():
            raise RuntimeError("cancelled")

        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            apply_depth(self.folder, self.model, self.paths, cancel)


if __name__ == "__main__":
    unittest.main()
