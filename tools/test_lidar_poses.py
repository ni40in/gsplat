"""CPU checks for the depth-backed pose adjustment and its acceptance criteria."""

import itertools
import unittest
from unittest.mock import Mock, patch

import cv2 as cv
import numpy as np

if __package__:
    from . import lidar_poses as poses
    from .import_scene import Cancelled
else:
    import lidar_poses as poses
    from import_scene import Cancelled


class PoseTests(unittest.TestCase):
    def setUp(self):
        self.job = Mock()
        rng = np.random.default_rng(42)
        self.focal = np.array([1200.0, 1150.0])
        self.centers = np.zeros((7, 3))
        self.centers[:, 0] = np.arange(7) * 0.1
        self.rotations = np.repeat(np.eye(3)[None], 7, axis=0)
        self.prior = self.centers + rng.normal(0, 0.013, (7, 3))
        self.angles = np.array([cv.Rodrigues(v)[0] for v in rng.normal(0, 0.008, (7, 3))])
        points = rng.uniform([-0.5, -0.5, 1.6], [0.8, 0.5, 4], (48, 3))
        self.groups = []
        # The seventh camera sees no matches. It should stay at the phone pose.
        for a, b in itertools.permutations(range(6), 2):
            q = points - self.centers[b]
            target = self.focal * q[:, :2] / q[:, 2:]
            self.groups.append((a, b, points - self.centers[a], target))

    def fit(self, groups, stats):
        return poses._validated_fit(self.job, groups, self.focal, self.angles, self.prior, stats)

    def test_refit_improves_disjoint_pairs_despite_outliers(self):
        for _, _, _, target in self.groups:
            target[:3] += [35, -45]
        stats = {}
        with patch.object(poses, "_solve", wraps=poses._solve) as solve:
            rotations, centers = self.fit(self.groups, stats)
        self.assertEqual(len(solve.call_args_list), 2)
        first = solve.call_args_list[0].args[0]
        self.assertEqual(stats["validation_pairs"], 3)
        self.assertEqual(len(first), len(self.groups) - 6)
        self.assertEqual({(g[0], g[1]) for g in first}, {(g[1], g[0]) for g in first})
        self.assertLess(stats["after_px"], stats["before_px"] / 5)
        self.assertLess(stats["max_shift_m"], 0.08)
        self.assertEqual(stats["adjusted"], 6)
        np.testing.assert_allclose(centers[6], self.prior[6], atol=1e-8)
        np.testing.assert_allclose(rotations[6], self.angles[6], atol=1e-8)

    def test_weak_evidence_and_no_gain_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "Too few depth-backed"):
            self.fit(self.groups[:4], {})
        with self.assertRaisesRegex(ValueError, "Too few views"):
            self.fit([g for g in self.groups if g[0] < 2], {})
        with self.assertRaisesRegex(ValueError, "No reliable gain"):
            poses._validated_fit(
                self.job, self.groups, self.focal, self.rotations, self.centers, {}
            )

    def test_good_relative_fit_with_large_absolute_motion_is_rejected(self):
        for shift, rotation in [(0.21, 0), (0, 0.15)]:
            # Translating or rotating the whole world leaves reprojection error low.
            turn = cv.Rodrigues(np.array([0.0, rotation, 0.0]))[0]
            moved = (self.rotations @ turn.T, self.centers @ turn.T + shift)
            with self.subTest(shift=shift), patch.object(poses, "_solve", return_value=moved):
                with self.assertRaisesRegex(ValueError, "exceed"):
                    self.fit(self.groups, {})

    def test_check_propagates_cancellation(self):
        self.job.check.side_effect = Cancelled()
        with self.assertRaises(Cancelled):
            self.fit(self.groups, {})

    def test_feature_depth_uses_sensor_grid_and_rejects_edges(self):
        depth = np.full((6, 8), 2, np.float32)
        valid = np.ones(depth.shape, bool)
        valid[1, 2] = False
        depth[4, 5] = 4
        points = np.array([[10, 10], [21, 11], [40, 30], [-1, 0], [80, 60]])
        camera = Mock(width=80, height=60)
        z = poses._depth_at((depth, valid, None), points, camera)
        self.assertEqual(z[0], 2)
        self.assertTrue(np.isnan(z[1:]).all())

    def test_pairing_includes_return_visit_and_sorts_ids(self):
        centers = np.zeros((35, 3))
        centers[:, 0] = np.arange(35)
        centers[-1] = centers[0]
        rotations = np.repeat(np.eye(3)[None], len(centers), axis=0)
        pairs = poses._pairs(centers, rotations)
        self.assertIn((0, 34), pairs)
        self.assertIn((0, 5), pairs)
        self.assertNotIn((0, 10), pairs)
        self.assertTrue(all(i < j for i, j in pairs))


if __name__ == "__main__":
    unittest.main()
