# Roof camera recovery · 24 December 2026

The **1× Wide · Brush Preview** import stopped before Gaussian training. Camera recovery split the 120.57 s recording into separate reconstructions. The largest contained 137 of 600 sampled frames (22.8%). The [incremental mapper check](../splat-local-main/server/stages/poses_colmap.py#L273) requires at least 30%, or 180 frames in one reconstruction.

**Best section for a shorter video** — Use approximately **00:58–01:25** from the wide recording. A separate CPU test of the existing matches for frames 290–425 registered **134 of 136** views together. This gives a partial view of the balcony. A fresh video import can select different frames.

## Second failure and recovery

A second Brush Preview import again registered just 11/100 views on the first attempt. On the retry, the global solution had 561 camera poses, but 6.1% of the camera steps were unusually large. This exceeded the 5% limit. The largest incremental solution contained 140/600 views (23.3%). Training could not start.

The [video importer](../tools/reuse_cameras.py) now checks for an accepted camera model from a completed import in the same project. It verifies the complete video with SHA-256, matches camera presets, sampling settings, mapper and software versions, and checks the registered images against the saved geometry. If no suitable match exists, it runs the original camera recovery pipeline. [How to request fresh cameras](../Photography.md#create-a-scene-from-a-folder)

The recovery job took 3.73 seconds to verify and prepare the earlier msplat cameras for Brush Preview. All 233 prepared images, camera poses, intrinsics, 16,289 point positions and colours, and the opening view matched the earlier scene. The new job contains independent copies of the input frames and raw camera model. Brush starts its own optimisation without importing any trained msplat Gaussians.

Coverage remains **233/600 (38.8%)**. The used frames are 53–57, 290–382, 385–463 and 545–600. Most of the coverage comes from roughly 00:58–01:33 and 01:49 to the end of the video. Reusing the solution does not recover the missing parts of the walkthrough.

Brush completed 10,000 steps in 336.63 seconds and exported 534,344 Gaussians. The PLY and embedded HTML passed the job's verification checks and their SHA-256 checksums matched. Chrome loaded the scene on both local viewers. The opening view shows smearing along the railing and distant buildings. The reconstruction remains partial.

## Brush Preview and msplat Balanced on Roof

Frame 574 shows the largest difference in this sample. The foreground planters and distant windows are easier to distinguish in Brush. Both have visible blur.

| Export | Training time | Mean luma SSIM ↑ | Mean PSNR ↑ |
| --- | ---: | ---: | ---: |
| Brush Preview | 336.63 s | 0.8544 | 24.64 dB |
| msplat Balanced | 73.44 s | 0.8083 | 23.23 dB |
| Same msplat master with Fine colour compression | Same run | 0.8101 | 23.69 dB |

Both trainers used the same 233 images, camera poses and initial points for 10,000 steps each. Brush beat the standard msplat viewer on structural similarity in 10 of 11 views and on PSNR in 9 of 11. The msplat log reports that some Gaussians were dropped in tiles exceeding 2,048 contributions during training. The warning does not quantify the impact. A second export of the same PLY with `SPLAT_SH_COLOR_ERROR=1` closed little of the structural similarity gap.

The comparison uses the opening camera and ten evenly spaced positions in the sorted list of registered views. Sampled frame numbers were 53, 311, 337, 362, 390, 403, 416, 442, 548, 574 and 600. The [offline viewer check](../.viewer/check.mjs) rendered each export at 1100 × 1545 in Chrome WebGL2. The scoring used each camera's intrinsics and orientation to compare the central 692 × 1237 crop of the corresponding undistorted training image with the aligned render. These scores measure agreement at known viewpoints. They cannot establish accuracy from new angles. The repository excludes the per-view results and source images.

## What happened

| Pass | Global mapping | Incremental mapping |
| --- | --- | --- |
| Initial selection of 100 frames | 64 poses, below the 80% global threshold | Largest model had 11 views. The importer triggered a denser retry. |
| Retry at 4.98 frames/s | 563 poses, zero 3D points and zero mean track length | 10 models, largest with 137 views. Processing stopped. |

Across the ten models, 432 distinct images registered somewhere. The models each have their own coordinate system, and some share images. Summing their counts would overstate usable coverage. Reducing the threshold would accept a partial model without filling its gaps.

The saved match database showed breaks around **00:17–00:23**, **00:34–00:36** and **00:57**. Sampled frames at those breaks show plain walls, repetitive ceiling texture and blur. These conditions likely made it difficult to track the same features across views. The precise contribution of each is uncertain.

## Why the earlier msplat job finished

The source videos and both sets of extracted images (100 and 600) matched byte for byte. The two jobs used the same camera settings. The verified image matches and recovered geometry differed between runs. The earlier global solution failed the camera motion check, but its incremental fallback registered 233/600 views (38.8%) and passed with a partial coverage warning. Those views include all 137 used in the largest model from the failed run.

Both engines use [the same camera recovery stage](../tools/import_scene.py#L125). Changing engines alone cannot guarantee a better reconstruction. For a comparison of the trainers on this recording, use the same verified camera dataset for both. For wider coverage, try the 0.5× capture or record a new LiDAR pass with nearby, distinctive features in view.

## Evidence and limits

- The largest retry reconstruction in the first failed job was in `colmap/sparse/2`. The failed run never reached the step that publishes the accepted model to `sparse/0`.
- To check which frames a job used, inspect its `reconstruction.log`, `metrics.json` and `dataset/sparse/` under `splat-local-main/jobs/`.
- The diagnostic used pycolmap 4.1.0, a temporary copy of the failed retry's `colmap/database.db`, the [production incremental settings](../splat-local-main/server/stages/poses_colmap.py#L191), an image list restricted to `frame_00290.jpg` through `frame_00425.jpg`, two CPU threads and random seed 42. The largest model had 12,948 3D points, 0.815 px mean reprojection error and zero steps exceeding ten times the median camera step. Only frames 383 and 384 were missing from that model.
- The diagnostic reused existing matches. It did not re-extract features from a trimmed movie or train a new splat. No source media, job files or acceptance thresholds were changed.
