# SplatKing LiDAR scenes on Mac

Use **LiDAR** mode in SplatKing on an iPhone with LiDAR. The Mac viewer accepts the photo set, calibrated camera poses and 3D points that SplatKing exports together. Both **msplat** and **Brush** can start from that geometry.

## Capture and import

1. Move around the subject with overlapping views and steady tracking. When you finish, check that the capture summary reports a **written COLMAP export** with images and points. SplatKing skips the model if fewer than three photos have clean tracking. For a useful scene, cover the subject from many more positions. [SplatKing quality guide](https://radiancefields.com/splatking/guide/quality)
2. In [Files → On My iPhone → SplatKing → Captures](https://radiancefields.com/splatking/guide/output), copy the whole `LidarSeries_…` folder to the Mac. Unzip it if necessary. Keep the original file names and subdirectories.
3. Open **Photography.command → Projects → + New scene → Choose folder**. Select the whole capture or a parent containing multiple captures. Pick the entry marked **LiDAR**. Choosing only `COLMAP_Text_Model` also works, but the browser cannot see the adjacent depth maps.
4. Choose an engine and quality. With at least three matching sensor sets, **Refine camera poses** starts checked except on Brush Instant, Draft and Quick. Turn it on to try correcting misalignment between photos, especially on return passes. The picker remembers a manual choice for this capture while you change presets.
5. **Use LiDAR depth and confidence to filter initial points** starts checked when maps are available. Clear it to keep the original point cloud. Either option copies the same sensor files. Clear both to skip them. Check the photo count, matching map count and total copy size, then click **Create scene**. Leave the tab open during the local copy. Keep the Mac viewer running until processing finishes. Inspect the result with **Open scene**.

**Updating an already running viewer** — Wait for training and exports to finish. Stop the native viewer with Control-C in its Terminal window, then reopen **Photography.command** and refresh the page. The launcher reuses an existing process. Older servers can lack depth and checkpoint controls. The read-only Docker preview needs no changes to train on the Mac.

## What to copy

The importer looks for the following [SplatKing model layout](https://radiancefields.com/splatking/guide/pipelines) with [COLMAP text files](https://colmap.github.io/format.html#text-format).

```text
LidarSeries_…/
  COLMAP_Text_Model/
    images/                 JPEG or PNG photos referenced by images.txt
    sparse/0/
      cameras.txt           calibration and image dimensions
      images.txt            poses and photo names
      points3D.txt          3D positions, colours and any feature tracks
  sensor_data/              optional, beside COLMAP_Text_Model
    wide_001.json           pose, intrinsics and sensor buffer layout
    wide_001_depth.bin      depth in metres
    wide_001_confidence.bin confidence for each depth reading
```

The picker also accepts `rigs.txt` and `frames.txt` together. For a photo named `wide_001.jpg`, the three files under `sensor_data/` form one complete set. Keep the actual SplatKing names. The picker matches the photo name without its extension in the same capture, using letters, digits, underscores and hyphens. It skips incomplete sets. The count shown before import reflects matching names. The importer checks calibration and depth values after copying.

**Privacy and storage** — The browser streams the selected model, photos and any enabled sensor sets to the local Mac server. It leaves out `splatpack.json`, the separate fused point cloud and unrelated files. The original folder stays intact. Camera poses, depth maps and photos can reveal private spaces. The job keeps local copies under `source/COLMAP_Text_Model/` and optionally `source/sensor_data/`. Deleting a scene in Projects preserves those input folders under `raw/`.

The local server checks paths, sizes and required files before starting the importer. The limit is 50,000 files including sensor sets, with a file list up to 4 MiB. The upload accepts at most 1 MiB per sensor JSON and 16 MiB per sensor binary. If a capture exceeds these limits, try clearing both sensor options.

If the model is missing, check the export summary and the folder transfer. A SplatKing **Video** recording with `wide.mov`, `ultra.mov` and timing metadata follows the existing video workflow. Those files cannot supply the LiDAR measurements. A standalone point cloud such as `lidar_pointcloud_world_xyz.ply` lacks the paired cameras and photos required here.

## How training uses LiDAR

- SplatKing supplies [ARKit poses and a point cloud in metres](https://radiancefields.com/splatking/guide/pipelines). The importer starts from the phone’s model, preserving its world coordinates, point colours and scale. The optional camera adjustment estimates small changes to camera rotations and translations.
- The importer skips video decoding and reconstruction from scratch. It checks the registered photos against their calibrations and adjusts the intrinsics and any feature observations when photos need resizing or undistortion. Matching RGB JPEGs are copied without recompression.
- All registered photos are used. The [video frame targets](../Photography.md#create-a-scene-from-a-folder) do not limit LiDAR jobs. Resolution and training steps follow the selected profile. Brush Maximum uses the registered photos at up to 3,072 px for refinement. A large capture can use more memory than a sampled video.
- The cloud initializes the Gaussians. Optional depth filtering runs once before training. Both trainers optimize from RGB photos without a depth loss. The installed Brush CLI 0.3.0 has no input for per-view depth targets or depth loss weight. A depth-supervised experiment would require trainer changes and a separate comparison against the same starting cloud. Training can move, remove or add points. Treat the finished splat as a visual reconstruction.
- The opening view uses a camera near the middle of the photo sequence. When there are no matched feature tracks, the importer uses the median forward depth of sampled cloud points visible to the camera. It rejects a cloud for which it cannot find a usable view.

### Upright viewing

When a SplatKing text header explicitly specifies a gravity-aligned +Y world, new scenes use gravity for the viewer and orient the thumbnail accordingly. The viewer’s coordinate conversion takes this as `up = [0, -1, 0]` in `camera.json`. Training photos stay on the calibrated sensor grid. The importer prefers a camera looking away from straight up or down. If every usable camera points vertically, or the declaration is missing, it keeps the camera’s own up direction. See `lidar.gravity_aligned` in `run.json`. Existing scenes keep their saved orientation.

### How camera refinement works

The importer first checks any requested seed filtering against the original phone poses. For refinement, it expects a single undistorted `PINHOLE` stream without existing feature tracks, with aligned ARKit data. It matches SIFT features on the CPU between nearby photos and possible return visits. It projects high-confidence depth measurements away from depth discontinuities into matching views. A robust fit adjusts camera positions and rotations together, penalizing departures from the phone estimates. The shared intrinsics and seed coordinates stay fixed.

The fit needs at least six usable pairs, 100 depth-backed observations, and three source views with usable depths in the fitting pairs. The importer sets aside about one in eight pairs, at least three, with both directions kept together. The pooled median pixel error must drop by more than 5% and the median of the per-direction medians must stay level or improve. It then fits all the pairs and checks again for improvement and excessive movement. Any individual correction above 20 cm or 8° rejects the entire adjustment. The same cameras can appear in both parts of the check.

If evidence is weak, the camera setup is unsupported or the dense camera matrix would exceed 128 MiB, training keeps the phone poses. The `lidar.poses` entry in `run.json` includes the outcome, available measurements and any fallback reason. The check measures alignment in original photo pixels. Fine spokes, narrow gaps and reflective surfaces can still be hard to reconstruct. Inspect [the Hallway comparison](hallway-quality.md) for a worked example.

### How depth filtering decides which points to keep

The filter reads ARKit frames with normal tracking and a matching COLMAP `PINHOLE` pose and calibration. It uses the original sensor orientation, each frame’s intrinsics and the recorded row strides. The supported maps have equal dimensions and the photo’s aspect ratio. Depth is little-endian Float32 (`fdep`) along the camera’s forward axis. Confidence is UInt8 (`L008`). The filter reads JSON files up to 64 KiB and maps up to 2,048 pixels per side. Unsupported or corrupt sets are skipped.

Only high-confidence readings (code 2) between 0.2 and 5 metres count. An untracked point is removed only when at least three views place it in front of every measured surface in a 3 × 3 pixel neighbourhood. All nine readings must be reliable and the gap must exceed the larger of 10 cm and 7% of the nearest measured depth. One agreeing view protects the point. A nearer surface can hide a point behind it, so that observation cannot count against it. Points with feature tracks are always kept.

The importer keeps the whole original cloud if fewer than three maps qualify, no point agrees with any map, or the filter would remove more than 10% of the points. Check `lidar.depth` in `run.json` for the number of usable views and the point counts before and after filtering, or the reason for skipping a requested check.

## Choosing a preset and checking progress

The updated Mac viewer starts with **Brush → Preview**. In the [Roof test](roof-registration.md#brush-preview-and-msplat-balanced-on-roof), Brush reproduced more fine detail than msplat. Try **Instant** to check coverage or **Quick** for a 2,000-step run at higher resolution. **Enhanced** uses Preview’s resolution with half the steps. All profiles use the registered photos.

| Engine and quality | CLI preset | Long edge | Steps | Brush checkpoint interval |
| --- | --- | --- | --- | --- |
| Brush Instant | `instant` | 960 px | 1,000 | 250 |
| Brush Draft | `draft` | 960 px | 2,000 | 250 |
| Brush Quick | `quick` | 1,280 px | 2,000 | 500 |
| Brush Enhanced | `enhanced` | 1,536 px | 5,000 | 500 |
| Brush Preview | `preview` | 1,536 px | 10,000 | 500 |
| Brush High | `high` | 2,048 px | 18,000 | 1,000 |
| Brush Maximum | `detail` | 2,048 then up to 3,072 px | 18,000 + 2,000 | 1,000 in the first pass |
| msplat Fast | `msplat-fast` | 1,536 px | 7,000 | — |
| msplat Balanced | `msplat` | 1,536 px | 10,000 | — |

During Brush training, **View progress** opens a temporary viewer in a new tab while training continues. The **Checkpoint** list offers the latest complete step and earlier steps you previewed in this tab. A previewed step stays selected as newer checkpoints arrive. Check the step number before using **Save and stop**.

Confirming **Save and stop** finishes the scene at that step and skips any remaining training, including Maximum’s refinement. The run cannot resume. A job that finishes early records `early_finish.step` and `early_finish.total` in `run.json`. Projects shows the saved step beside the preset so you can distinguish it from a full run. **Cancel job** ends the job without publishing a scene. If you leave training running, it finishes at the preset limit. The controls are available only during the first Brush pass. Dense scenes can take longer between checkpoints as the model grows.

Each UI job keeps prepared images and binary cameras and points under `dataset/`, and an image-name map in `lidar-images.json`. Check `metrics.json` for registered views and point count, `run.json` for profile and timing, and `processing.log` for errors. The final files are `exports/scene.html` and `exports/scene.ply`.

## Check an export without starting training

From the repository root, replace the example capture path with the folder on your Mac. Use a fresh directory outside the capture. The check writes a prepared dataset on disk and leaves the Projects library untouched.

```sh
out="$(mktemp -d /tmp/splat-lidar-check.XXXXXXXX)"
nice -n 19 splat-local-main/.venv/bin/python -B tools/import_lidar.py \
  "/path/to/LidarSeries_example" "$out" preview --prepare-only
cat "$out/metrics.json" "$out/run.json"
```

The CLI accepts the capture directory or its `COLMAP_Text_Model` directory. Either path lets it find the neighbouring `sensor_data` directory automatically. Use a fresh output directory for each comparison. Omitting `--prepare-only` starts the chosen trainer and exports the scene. The preset defaults to `preview`.

| CLI options | Initial point filter | Camera refinement |
| --- | --- | --- |
| None | Automatic with sensor data | Automatic except Instant, Draft and Quick |
| `--no-refine-poses` | Automatic with sensor data | Off |
| `--refine-poses` | Automatic with sensor data | Requested for any preset |
| `--no-depth --refine-poses` | Off | Requested for any preset |
| `--no-depth` | Off | Off |

The CPU check should report at least three registered images and a nonempty point cloud. A zero observation count is valid for a cloud without feature tracks. A missing photo or a size mismatch usually means files were renamed, resized or left out during transfer. Copy the complete original export again.

## Verification on 24 December 2026

The [Hallway quality check](hallway-quality.md) examines a sideways opening view and camera misalignment on repeat passes. It compares camera adjustment separately from point filtering. The refined High import spent 34 seconds matching photos and adjusting poses. On 78 pairs excluded from the first fit, the median error dropped from 8.02 px to 2.65 px. A separate Preview preparation with both options enabled used all 118 photos, kept 306,658 points and improved median error from 9.25 to 2.79 px on 80 validation pairs.

On a real iPhone SplatKing capture, CPU preparation checked **118 depth maps** against **306,672 initial points**. The final filter removed **14** and kept **306,658**. A total of 305,904 points had direct support in at least one map. The 256 × 192 maps aligned with 1,920 × 1,440 photos. Border readings can protect a point. Only interior readings with a complete neighbourhood can count against it.

A full Instant import took **32.7 seconds** on this Mac, including local copy, input preparation, training, both exports and verification. Its first 250-step checkpoint was available at 14.7 seconds. This test and the Quick tests used an isolated copy of that capture with depth filtering on. Timings came from polling the local scene API every 350 ms. The production High run had already finished and used the original cloud without the optional filter.

| Brush run | Time in trainer | Time to verified scene | Exported Gaussians |
| --- | ---: | ---: | ---: |
| Instant, 1,000 steps | 25.1 s | 32.7 s | 500,000 |
| Quick, 2,000 steps | 56.2 s | 64.3 s | 757,889 |
| Quick, saved step 500 after passing step 1,000 | 29.1 s | 36.2 s | 427,862 |
| High, phone poses, 18,000 steps | 1,695.2 s | about 28 min 31 s | 4,000,000 |
| High, refined poses, 18,000 steps | 1,712.0 s | 29 min 21 s | 4,000,000 |

The early-save Quick test retrieved the temporary viewer at 20.7 seconds while training continued. At 33.1 seconds the worker reported 596,279 Gaussians at step 1,000. Saving the earlier step exported its original count of 427,862. The preview opened offline in Chrome using WebGL 2 and responded to a camera move. Both final files passed their SHA-256 checks.

These are individual measurements on one capture. Resolution, step counts, growth schedules and splat limits differ. The measurements do not establish equal quality or isolate any speed benefit from the depth filter. Video imports also require frame selection and camera recovery unless compatible cameras can be reused.

Synthetic tests covered the browser picker, an older server without LiDAR support, streaming and cancellation, invalid files, camera resizing, rectification, point/pose preservation and the input layouts for both trainers. Depth tests also cover padded rows, camera alignment, confidence, occlusion, tracked points and fallback. A three-photo fixture with 81 points and no tracks survived upload and CPU preparation for msplat Balanced and Brush Maximum.

```sh
splat-local-main/.venv/bin/python -B -m unittest tools.test_import_lidar tools.test_lidar_depth tools.test_lidar_poses tools.test_compare_lidar tools.test_checkpoints
node --test .viewer/photo/tests/footage.test.mjs .viewer/photo/tests/lidar-depth.test.mjs .viewer/photo/tests/scene-jobs.test.mjs
node .viewer/photo/tests/new-scene.mjs
```
