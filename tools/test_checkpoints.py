"""Simulate Brush exporting checkpoints without starting a trainer."""

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

if __package__:
    from . import checkpoints as cp, reconstruct, refine_scene, train
else:
    import checkpoints as cp
    import reconstruct
    import refine_scene
    import train


def ply(n=2):
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {n}"]
    header.extend(f"property float {name}" for name in sorted(cp.FIELDS))
    return "\n".join(header + ["end_header", ""]).encode() + bytes(n * 59 * 4)


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        self.work = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        (self.work / "checkpoints").mkdir()
        self.settings = reconstruct.profile_settings("instant")
        self.request = self.work / "finish-request.json"
        self.proc = Mock(returncode=None)
        self.proc.poll.side_effect = lambda: self.proc.returncode
        self.proc.terminate.side_effect = lambda: setattr(self.proc, "returncode", -15)
        self.steps = []
        self.sleep = self.enterContext(patch.object(cp.time, "sleep"))

    def path(self, step):
        return cp.checkpoint_path(self.work, step, self.settings["total_steps"])

    def watch(self):
        return cp.monitor(self.proc, self.work, self.settings, self.steps.append, time.monotonic())

    def test_preset_settings_and_padding(self):
        self.assertEqual(reconstruct.DEFAULT, "preview")
        for key, steps, stride, edge in [
            ("instant", 1000, 250, 960),
            ("quick", 2000, 500, 1280),
            ("enhanced", 5000, 500, 1536),
            ("preview", 10000, 500, 1536),
            ("high", 18000, 1000, 2048),
            ("detail", 18000, 1000, 2048),
        ]:
            s = reconstruct.profile_settings(key)
            self.assertEqual(
                (s["total_steps"], s["export_every"], s["max_resolution"]), (steps, stride, edge)
            )
            self.assertLess(s["growth_stop"], steps)
        self.assertEqual(self.path(250).name, "export_0250.ply")
        self.assertEqual(cp.checkpoint_path(self.work, 1000, 18000).name, "export_01000.ply")

    def test_incomplete_files_bad_schema_and_symlinks(self):
        path = self.path(250)
        valid = ply()
        for data in (
            b"",
            valid[:-1],
            valid + b"\x00",
            ply(0),
            valid.replace(b"opacity", b"unknown"),
            valid.replace(b"float", b"uchar"),
            valid.replace(b"f_dc_1", b"f_dc_0"),
        ):
            path.write_bytes(data)
            self.assertEqual(cp.complete(path), 0)
        path.write_bytes(valid)
        self.assertEqual(cp.complete(path), 2)
        self.path(500).symlink_to(path)
        self.assertEqual(cp.complete(self.path(500)), 0)

    def test_publish_only_complete_steps_and_choose_earlier_one(self):
        self.path(250).write_bytes(ply())
        self.path(500).write_bytes(ply(3)[:-1])

        def advance(_):
            if self.sleep.call_count == 1:
                self.assertEqual(self.steps, [dict(step=250, total=1000, gaussians=2)])
                self.path(500).write_bytes(ply(3))
            else:
                self.assertEqual(self.sleep.call_count, 2)
                self.request.write_text('{"step":250}')

        self.sleep.side_effect = advance
        self.assertEqual(self.watch(), 250)
        self.assertEqual(self.steps[-1], dict(step=500, total=1000, gaussians=3))
        self.proc.terminate.assert_called_once()
        self.proc.wait.assert_called_once_with(timeout=10)
        self.proc.kill.assert_not_called()

    def test_bad_selection_does_not_stop_training(self):
        self.path(250).write_bytes(ply())
        for data in (
            "{",
            "null",
            '{"step":true}',
            '{"step":1}',
            '{"step":500}',
            '{"step":250,"x":1}',
        ):
            self.request.write_text(data)
            self.assertIsNone(cp.choice(self.work, 1000, 250, 250, False))
        self.path(250).write_bytes(ply()[:-1])
        self.request.write_text('{"step":250}')
        self.assertIsNone(cp.choice(self.work, 1000, 250, 250, False))
        self.sleep.side_effect = lambda _: setattr(self.proc, "returncode", 0)
        self.path(1000).write_bytes(ply())
        self.assertEqual(self.watch(), 1000)
        self.proc.terminate.assert_not_called()

    def test_close_window_at_normal_exit(self):
        self.path(1000).write_bytes(ply())
        self.proc.returncode = 0
        self.assertEqual(self.watch(), 1000)
        self.assertEqual(json.loads(self.request.read_text()), {"step": 1000})
        self.proc.terminate.assert_not_called()

    def test_finish_accepted_just_before_exit_is_honoured(self):
        self.path(250).write_bytes(ply())

        def finish(_):
            self.request.write_text('{"step":250}')
            self.path(1000).write_bytes(ply())
            self.proc.returncode = 0

        self.sleep.side_effect = finish
        self.assertEqual(self.watch(), 250)
        self.proc.terminate.assert_not_called()

    def test_failed_or_truncated_final_export_is_not_accepted(self):
        self.proc.returncode = 1
        with self.assertRaisesRegex(RuntimeError, "did not complete"):
            self.watch()
        self.proc.returncode = 0
        self.path(1000).write_bytes(ply()[:-1])
        with self.assertRaisesRegex(RuntimeError, "incomplete"):
            self.watch()

    def test_maximum_refines_only_when_the_full_pass_finishes(self):
        for early in (True, False):
            folder = self.work / str(early)
            images = folder / "dataset/images"
            images.mkdir(parents=True)
            (images / "view.jpg").touch()
            settings = reconstruct.profile_settings("detail")
            reconstruct.write(
                folder / "run.json", dict(preset="detail", settings=settings, elapsed_s={})
            )
            reconstruct.write(folder / "metrics.json", dict(registered=1))
            reconstruct.write(folder / "status.json", {})
            selected = 1000 if early else 18000
            source = cp.checkpoint_path(folder, selected, 18000)
            refined = folder / "refined.ply"

            def export(args, **kwargs):
                self.assertEqual(args[2], source if early else refined)
                args[-1].write_bytes(ply())

            with (
                patch.object(sys, "argv", ["train", str(folder)]),
                patch.object(train.subprocess, "Popen"),
                patch.object(train, "monitor", return_value=selected),
                patch.object(train.subprocess, "run", side_effect=export),
                patch.object(refine_scene, "refine", return_value=refined) as refine,
            ):
                train.main()
            self.assertEqual(refine.call_count, int(not early))
            info = json.loads((folder / "run.json").read_text())
            self.assertEqual(
                info.get("early_finish"), dict(step=1000, total=18000) if early else None
            )
            self.assertEqual(info["gaussians"], 2)
