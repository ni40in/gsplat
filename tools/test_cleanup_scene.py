"""Exercise size cleanup, the far cut and projected brush on temporary splat data."""
from pathlib import Path
import tempfile
import unittest

import numpy as np

from cleanup_scene import trim


def master(rows):
    fields = ['x', 'y', 'z', 'opacity']
    for name, count in (('rot', 4), ('scale', 3), ('f_dc', 3), ('f_rest', 45)):
        fields.extend(f'{name}_{i}' for i in range(count))
    header = f'ply\nformat binary_little_endian 1.0\nelement vertex {len(rows)}\n'
    header += ''.join(f'property float {name}\n' for name in fields) + 'end_header\n'
    return header.encode() + rows.tobytes()


class CleanupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / 'source.ply'
        self.output = Path(temp.name) / 'clean.ply'
        self.rows = np.arange(10 * 59, dtype='<f4').reshape(10, 59)
        # Camera looks along negative PLY X from (5, -2, 0). The distant
        # off-axis centers should survive whenever their axial depth does.
        self.camera = dict(position=[-5, 2, 0], target=[-1, 2, 0])
        self.rows[:, 0] = [3, 0, 4, -2, 2, 3, 1, 4, 0, 1]
        self.source.write_bytes(master(self.rows))

    def cut(self, depth, strokes=(), size_limit=None):
        return trim(self.source, self.output, self.camera, depth, lambda: None, strokes, size_limit)

    def brush(self, **changes):
        # Screen coordinates are (10 + x/z, 10 - y/z) for a +Z camera.
        return dict(matrix=[1, 0, 10, 0, 0, -1, 10, 0, 0, 0, 1, 0],
                    size=[20, 20], range=[2, 4], radius=2, points=[[0, 10]]) | changes

    def test_longest_of_three_log_scales_and_inclusive_size_limit(self):
        self.rows[:, :3] = [1, -2, 0]
        self.rows[:, 8:11] = -1
        self.rows[0, 8] = 0  # sigma = 1 exactly
        for axis in range(3):
            self.rows[1+axis, 8+axis] = .25
        self.source.write_bytes(master(self.rows))
        self.assertEqual(self.cut(0, size_limit=1), (10, 7))
        self.assertEqual(self.output.read_bytes(), master(np.delete(self.rows, [1, 2, 3], axis=0)))
        self.assertEqual(self.source.read_bytes(), master(self.rows))

    def test_size_uses_squared_off_axis_distance_to_fixed_target_with_both_clamps(self):
        # Eye to target distance is 4. Every center has identical axial depth.
        self.camera['up'] = [0, 0, 1]
        self.rows[:, :3] = [1, -2, 0]
        self.rows[:, 8:11] = 0
        self.rows[:5, 1] = [-2, 2, 6, 10, 98]  # weights 1, 1, 4, 8, 8
        self.rows[0, 8] = 2  # at the target, weight still at least 1
        self.rows[4, 8:11] = -1  # very distant, score capped at 8/e
        self.rows[5, 2] = 9
        self.source.write_bytes(master(self.rows))
        self.assertEqual(self.cut(0, size_limit=4), (10, 7))
        self.assertEqual(self.output.read_bytes(), master(np.delete(self.rows, [0, 3, 5], axis=0)))

    def test_every_combination_removes_the_union(self):
        self.camera = dict(position=[0, 0, 0], target=[0, 0, 4])
        rows = self.rows[:8]
        # Bits 1, 2 and 4 select distant, painted and oversized respectively.
        for i, row in enumerate(rows):
            z = 6 if i & 1 else 2
            row[:3] = [0 if i & 2 else 2*z, 0, z]
            row[8:11] = 2 if i & 4 else -3
        self.source.write_bytes(master(rows))
        brush = self.brush(points=[[10, 10]], radius=1, range=[1, 9])
        for flags in range(1, 8):
            with self.subTest(flags=flags):
                self.output = self.source.with_name(f'clean-{flags}.ply')
                expected = rows[[i for i in range(8) if not i & flags]]
                self.assertEqual(self.cut(4 if flags & 1 else 0, [brush] if flags & 2 else [],
                                          1 if flags & 4 else None), (8, len(expected)))
                self.assertEqual(self.output.read_bytes(), master(expected))

    def test_invalid_size_data_and_empty_selections_never_write_a_master(self):
        self.rows[:, 8:11] = 0
        self.source.write_bytes(master(self.rows))
        for limit in (0, -1, float('nan'), float('inf'), .01):
            with self.subTest(limit=limit), self.assertRaises(ValueError):
                self.cut(2, size_limit=limit)
            self.assertFalse(self.output.exists())
        for column, value in [(0, np.nan), (8, -np.inf), (9, np.nan), (10, 1000)]:
            broken = self.rows.copy()
            broken[3, column] = value
            self.source.write_bytes(master(broken))
            with self.subTest(column=column), self.assertRaises(ValueError):
                self.cut(0, size_limit=8)
            self.assertFalse(self.output.exists())

    def test_dot_uses_leveled_view_depth_and_inclusive_viewport(self):
        # With this up vector the leveled world is (-PLY.x, PLY.z, PLY.y).
        self.camera['up'] = [0, 0, 1]
        screen = [(0, 10, 2), (2, 10, 4), (-1, 10, 3), (0, 10, 1), (0, 10, 5),
                  (0, 10, -3), (0, 10, 0), (1, 12, 3), (0, 8, 3), (20, 20, 3)]
        self.rows[:, :3] = [((10-x)*d, d, (10-y)*d) for x, y, d in screen]
        self.source.write_bytes(master(self.rows))
        dots = [self.brush(), self.brush(points=[[20, 20], [20, 20]])]
        self.assertEqual(self.cut(0, dots), (10, 6))
        self.assertEqual(self.output.read_bytes(), master(self.rows[[2, 3, 4, 5, 6, 7]]))
        self.assertEqual(self.source.read_bytes(), master(self.rows))

    def test_stroke_capsules_and_far_plane_are_combined(self):
        self.camera = dict(position=[0, 0, 0], target=[0, 0, 3])
        screen = [(3, 3, 1), (6, 3, 2), (7, 3, 3), (3, 4, 3), (3, 5, 3),
                  (5, 8, 2), (8, 5, 4), (5, 4, 1), (7, 5, 2), (8, 9, 1)]
        self.rows[:, :3] = [((10-x)*d, (y-10)*d, d) for x, y, d in screen]
        self.source.write_bytes(master(self.rows))
        path = self.brush(points=[[3, 3], [7, 3], [7, 5]], radius=1, range=[1, 4])
        self.assertEqual(self.cut(2, [path]), (10, 2))
        self.assertEqual(self.output.read_bytes(), master(self.rows[[5, 9]]))

    def test_distinct_translated_views_are_unioned(self):
        # Look down +X from (1, 2, 3), with a second view offset in Z.
        self.rows[:, :3] = [[-3, -2, 3+i] for i in range(10)]
        self.source.write_bytes(master(self.rows))
        dots = [self.brush(matrix=[10, 0, 4, -10-4*z, 10, -1, 0, -8, 1, 0, 0, -1],
                           points=[[10, 10]], radius=1) for z in (4, 7)]
        self.assertEqual(self.cut(0, dots), (10, 8))
        self.assertEqual(self.output.read_bytes(), master(np.delete(self.rows, [1, 4], axis=0)))

    def test_malformed_strokes_never_write_a_master(self):
        for invalid in [None, {}, [None], [self.brush(matrix=[1, 2])],
                        [self.brush(matrix=[float('nan')]*12)], [self.brush(range=[3, 2])],
                        [self.brush(range=[0, 1])], [self.brush(size=[0, 5])],
                        [self.brush(radius=-1)], [self.brush(points=[])],
                        [self.brush(points=[[1, float('inf')]])]]:
            with self.subTest(strokes=invalid), self.assertRaises(ValueError):
                self.cut(2, invalid)
            self.assertFalse(self.output.exists())

    def test_inclusive_plane_preserves_complete_records_and_source(self):
        self.assertEqual(self.cut(2), (10, 4))
        self.assertEqual(self.output.read_bytes(), master(self.rows[[0, 2, 5, 7]]))
        self.assertEqual(self.source.read_bytes(), master(self.rows))
        with self.assertRaises(FileExistsError):
            self.cut(4)

    def test_invalid_or_empty_cuts_never_write_a_master(self):
        for depth in (0, -1, float('nan'), float('inf'), 0.1):
            with self.subTest(depth=depth), self.assertRaises(ValueError):
                self.cut(depth)
            self.assertFalse(self.output.exists())

    def test_truncated_source_is_rejected(self):
        self.source.write_bytes(self.source.read_bytes()[:-1])
        with self.assertRaises(ValueError):
            self.cut(2)
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()
