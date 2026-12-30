"""CPU-only camera and alignment checks using synthetic data."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

if __package__:
    from . import compare_lidar as compare
else:
    import compare_lidar as compare


class CompareLidarTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        sparse = self.root / "dataset/sparse"
        sparse.mkdir(parents=True)
        # Deliberately off-center principal point.
        (sparse / "cameras.txt").write_text("1 PINHOLE 1280 960 640 640 650 460\n")
        (sparse / "images.txt").write_text(
            "".join(f"{i} 1 0 0 0 {-i} 0 0 1 frame_{i:06d}.jpg\n\n" for i in compare.FRAMES)
        )
        (sparse / "points3D.txt").write_text("")
        camera = dict(file="frame_000059.jpg", depth=2, up=[0, -1, 0], fov=90)
        (self.root / "camera.json").write_text(json.dumps(camera))
        self.views = compare.matched_views(self.root)
        self.pose = dict(position=[-59, 0, 0], axes=np.diag([1, -1, -1]).tolist(), fov=90)

    def test_view_labels_and_up(self):
        self.assertEqual(list(self.views), ["initial"] + ["view" + x for x in "abcdefghij"])
        self.assertEqual(
            [v["id"] for v in self.views.values()], [59, 1, 13, 25, 36, 48, 71, 83, 94, 106, 118]
        )
        for up in ([0, -1, 0], [-0.73, -0.07, -0.67], [1, 0, 0]):
            rotation = compare.viewer_rotation(up)
            colmap_up = np.array(up) * [-1, -1, 1] / np.linalg.norm(up)
            np.testing.assert_allclose(rotation @ colmap_up, [0, 1, 0], atol=1e-12)
            self.assertAlmostEqual(np.linalg.det(rotation), 1)

    def test_pixel_centers_and_canvas_transform(self):
        report = dict(
            offline=True,
            errors=[],
            viewport=dict(width=1280, height=1152),
            start=dict(horizontalFov=True),
            poses=dict(initial=self.pose),
        )
        (self.root / "report.json").write_text(json.dumps(report))
        photo = np.random.default_rng(0).integers(256, size=(960, 1280, 3), dtype=np.uint8)
        shot = np.zeros((1152, 1280, 3), dtype=np.uint8)
        # This camera looks in the same direction but is upside-down in the viewer.
        shot[232:880, 218:1082] = photo[156:804, 208:1072][::-1, ::-1]
        with patch.object(compare.cv, "imread", side_effect=[photo, shot]):
            (row,) = compare.score(self.root, self.root, {"initial": self.views["initial"]})
        self.assertEqual(row["ssim"], 1)
        self.assertGreater(row["psnr"], 100)
        np.testing.assert_allclose(
            row["affine"], [[-1, 0, 1082], [0, -1, 880], [0, 0, 1]], atol=1e-10
        )

    def test_mismatched_cameras_and_clipped_crops_fail(self):
        for change in (dict(position=[-58, 0, 0]), dict(axes=np.eye(3)), dict(fov=40)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                compare.projection(self.views["initial"], self.pose | change)

    def test_bike_and_stairs_use_separate_upright_regions(self):
        photo = np.zeros((648, 864, 3), dtype=np.uint8)
        shot = photo.copy()
        # The bottom of the sensor image becomes the left of the upright view.
        shot[450:550, 210:380] = 255
        regions = compare.region_scores(13, photo, shot)
        self.assertEqual(regions["stairs"]["ssim"], 1)
        self.assertLess(regions["bicycle"]["ssim"], 0.95)


if __name__ == "__main__":
    unittest.main()
