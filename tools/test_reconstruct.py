"""Exercise registration retries without running FFmpeg or COLMAP."""
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

if __package__:
    from . import reconstruct
else:
    import reconstruct

InsufficientRegistration = reconstruct.poses_colmap.InsufficientRegistration


class RegistrationRetryTest(unittest.TestCase):
    def setUp(self):
        self.work = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.video = self.work / 'input.mov'
        self.job = SimpleNamespace(work=self.work, preset=SimpleNamespace(max_resolution=960), update=Mock())
        self.first = self.work / 'first-attempt'
        self.info = {}
        (self.work / 'frames').mkdir()
        (self.work / 'colmap').mkdir()
        (self.work / 'colmap/database.db').write_bytes(b'original')
        for i in range(4):
            (self.work / 'frames' / f'old_{i}.jpg').touch()
        self.probe = self.enterContext(patch.object(reconstruct.frames, '_ffprobe_duration', return_value=110))
        self.disk = self.enterContext(patch.object(reconstruct.shutil, 'disk_usage'))
        self.disk.return_value.free = 5_000_000_000
        self.extract = self.enterContext(patch.object(reconstruct.frames, 'run_subprocess', side_effect=self.extract_frames))
        self.solve = self.enterContext(patch.object(reconstruct.poses_colmap, 'run'))
        self.failure = InsufficientRegistration('Too few frames')

    def extract_frames(self, job, command):
        for i in range(1, 7):
            Path(command[-1] % i).touch()

    def recover(self):
        reconstruct.recover_poses(self.job, self.video, self.info)

    def test_successful_first_pass_is_unchanged(self):
        self.recover()
        self.solve.assert_called_once_with(self.job, self.work, self.job.preset)
        self.probe.assert_not_called()
        self.extract.assert_not_called()
        self.assertNotIn('recovery', self.info)

    def test_long_video_spreads_the_budget_over_the_entire_recording(self):
        self.probe.return_value = 240
        self.solve.side_effect = [self.failure, None]
        self.recover()
        command = self.extract.call_args.args[1]
        self.assertIn('fps=2.5,', command[command.index('-vf') + 1])
        self.assertEqual(command[command.index('-frames:v') + 1], '600')

    def test_retry_uses_fresh_database_and_preserves_original_attempt(self):
        self.solve.side_effect = [self.failure, None]
        self.recover()
        args = (self.job, self.work, self.job.preset)
        self.assertEqual(self.solve.call_args_list, [call(*args), call(*args, dense=True)])
        self.assertEqual((self.first / 'colmap/database.db').read_bytes(), b'original')
        self.assertFalse((self.work / 'colmap/database.db').exists())
        self.assertEqual(len(list((self.first / 'frames').glob('*.jpg'))), 4)
        recovery = json.loads((self.work / 'run.json').read_text())['recovery']
        self.assertEqual((recovery['first_frames'], recovery['frames']), (4, 6))
        self.assertEqual(recovery['fps'], 5)

    def test_second_failure_propagates_without_another_retry(self):
        self.solve.side_effect = [self.failure, InsufficientRegistration('Still disconnected')]
        with self.assertRaisesRegex(InsufficientRegistration, 'Still disconnected'):
            self.recover()
        self.assertEqual(self.solve.call_count, 2)
        self.extract.assert_called_once()

    def test_two_views_per_second_already_sufficient_to_skip_retry(self):
        self.probe.return_value = 2
        self.solve.side_effect = self.failure
        with self.assertRaises(InsufficientRegistration) as raised:
            self.recover()
        self.assertIs(raised.exception, self.failure)
        self.extract.assert_not_called()
        self.assertFalse(self.first.exists())

    def test_unrelated_errors_do_not_start_recovery(self):
        self.solve.side_effect = RuntimeError('Database error')
        with self.assertRaisesRegex(RuntimeError, 'Database error'):
            self.recover()
        self.probe.assert_not_called()
        self.extract.assert_not_called()

    def test_low_disk_space_preserves_first_attempt_in_place(self):
        self.disk.return_value.free = 1_000_000_000
        self.solve.side_effect = self.failure
        with self.assertRaisesRegex(RuntimeError, 'Free 3 GB'):
            self.recover()
        self.extract.assert_not_called()
        self.assertFalse(self.first.exists())
        self.assertEqual((self.work / 'colmap/database.db').read_bytes(), b'original')


if __name__ == '__main__':
    unittest.main()
