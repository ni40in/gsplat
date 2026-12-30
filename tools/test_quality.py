"""Check the quality study without private media, GPU training or PyTorch."""

import json
import unittest
from pathlib import Path
from statistics import fmean
from types import SimpleNamespace

import cv2 as cv
import numpy as np

if __package__:
    from .quality.report import check_metrics
    from .quality_dataset import training_indices, warp_map
else:
    from quality.report import check_metrics
    from quality_dataset import training_indices, warp_map

DOC = Path(__file__).resolve().parents[1] / "docs/training"


def record(name):
    return json.loads((DOC / (name + ".json")).read_text())


class QualityStudyTests(unittest.TestCase):
    def test_audit_blocks_bad_inputs(self):
        audit = dict(
            selected=[dict(source_index=2), dict(source_index=10)],
            summary=dict(ambiguous_or_poor_matches=0),
        )
        views = {"initial": dict(source_index=2), "samplea": dict(source_index=3)}
        self.assertEqual(training_indices(audit, views), [2, 10])
        with self.assertRaisesRegex(ValueError, "overlap"):
            training_indices(audit, {"samplea": dict(source_index=10)})
        for bad in ([2, 2], [10, 2], []):
            with self.assertRaises(ValueError):
                training_indices(dict(audit, selected=[dict(source_index=i) for i in bad]), views)
        audit["summary"]["ambiguous_or_poor_matches"] = 1
        with self.assertRaises(ValueError):
            training_indices(audit, views)

    def test_pixel_centres(self):
        raw = SimpleNamespace(
            model=SimpleNamespace(name="SIMPLE_RADIAL"), params=[5, 4, 3, 0], width=8, height=6
        )
        output = SimpleNamespace(
            model=SimpleNamespace(name="PINHOLE"), params=[5, 5, 4, 3], width=8, height=6
        )
        source = np.arange(48, dtype=np.uint8).reshape(6, 8)
        warped = cv.remap(source, *warp_map(raw, output, 8, 6), cv.INTER_CUBIC)
        np.testing.assert_array_equal(source, warped)
        with self.assertRaisesRegex(ValueError, "orientation"):
            warp_map(raw, output, 6, 8)
        raw.params[-1] = 0.1
        u, v = cv.convertMaps(*warp_map(raw, output, 16, 12), cv.CV_32FC1)
        # At output (6, 5), both normalised offsets are 0.5. The radial factor is 1.05.
        self.assertAlmostEqual(float(u[5, 6]), 12.75)
        self.assertAlmostEqual(float(v[5, 6]), 10.75)

    def test_distinct_sets_and_consistent_means(self):
        used = record("detail-manifest")["training_ids"]
        self.assertEqual(len(set(used)), 200)
        previous = set(used)
        for stage, filename in [("validation", "high-holdout"), ("confirmation", "confirmation")]:
            views = record(filename)
            del views["initial"]
            data = record(stage + "-results")
            indices = {r["source_index"] for r in views.values()}
            self.assertEqual(len(indices), 12)
            self.assertTrue(indices.isdisjoint(previous))
            previous.update(indices)
            self.assertEqual(
                [(r["name"], r["index"]) for r in data["frames"]],
                [(key, v["source_index"]) for key, v in views.items()],
            )
            self.assertEqual(data["sample_columns"], ["luma_ssim", "psnr_db", "lpips"])
            for model in data["arms"].values():
                self.assertEqual(len(model["samples"]), 12)
                for i, metric in enumerate(["ssim", "psnr", "lpips"]):
                    self.assertAlmostEqual(fmean(row[i] for row in model["samples"]), model[metric])
            if stage == "validation":
                self.assertEqual(
                    data["pick"], min(data["arms"], key=lambda k: data["arms"][k]["lpips"])
                )
                selected = data["arms"][data["pick"]]["html_sha256"]
            else:
                self.assertEqual(set(data["arms"]), {"high", data["pick"]})
                self.assertEqual(data["arms"][data["pick"]]["html_sha256"], selected)

    def test_mismatched_results_rejected(self):
        views = record("high-holdout")
        del views["initial"]
        scores = record("high-scores")
        lpips = record("high-lpips")
        samples = check_metrics("high", views, scores, lpips)
        self.assertEqual(samples, record("validation-results")["arms"]["high"]["samples"])
        with self.assertRaisesRegex(ValueError, "Inconsistent mean"):
            check_metrics("high", views, scores, dict(lpips, mean=1))
        scores["views"]["samplea"]["index"] += 1
        with self.assertRaisesRegex(ValueError, "frame index"):
            check_metrics("high", views, scores, lpips)


if __name__ == "__main__":
    unittest.main()
