# Hallway LiDAR quality check

24 December 2026 · SplatKing on iPhone · Brush 0.3.0

**Camera refinement improved the High reconstruction of a hallway.** Correcting the cameras made the bicycle frame, pedals, lower stair edges and shoes clearer. Mean luminance SSIM rose from 0.9222 to 0.9479 across 11 training views. The close wheel view still shows some ghosting, and the change to stair detail depends on the angle.

The source photos, scene exports and comparison galleries are excluded from the repository. The measurements below compare separate runs on the same capture.

## Visual observations

- **Frame 13** shows the bicycle and stairs. The pedal, cables and front rim became clearer. The stairs from this angle still look soft. Frame 1 shows a clearer change at the rounded bottom step.
- **Frame 118** shows the return to the stairs. The bicycle has less doubling and the faint second outline beside the green strap has largely disappeared.
- **Frame 48** shows the tyre, spokes and brake rotor. The shorter Quick run lost detail. In the refined High view, the hub still looks soft and a faint duplicate tyre edge is visible on the left.
- **Frames 59 and 106** show the shoes, door handles and light switches. The comparison used crops around these objects.

The original viewer also opens sideways. The SplatKing file declares a gravity-aligned world with +Y up, but the importer used the top of the stored sensor image as up. That direction was about 86° from gravity in the opening view. Re-exporting the same master with gravity as up fixes navigation and framing. It leaves the underlying blur. Mean luma SSIM changed by less than 0.0001 after matching the crops.

## Evidence from the capture

All 118 JPEGs matched the training inputs byte for byte. The original High run used 1,920 × 1,440 photos, 306,672 seed points and 18,000 steps. It reached its four-million-splat limit at step 14,000. The original export supplies camera poses and a point cloud with zero feature tracks. SplatKing explicitly records in the COLMAP header that no image-based bundle adjustment was applied. Those poses agree with the corresponding ARKit transforms. The separate optional initial-point filter was added after this run.

The 118 images span about 117 seconds. The median change in viewing direction between consecutive photos was 13°. Some stretches point at nearly blank walls and ceiling. The 112–113 transition had a median depth reprojection mismatch of about 67 pixels on 30 usable matches. The nearby pairs 111–112 and 113–114 were both below five pixels. This indicates inconsistent geometry around that turn. It does not identify a specific ARKit event.

### Measuring and correcting camera alignment

The first experiment used Quick to check whether correcting camera poses was worth a longer run.

1. Match RGB features at half resolution with RootSIFT, a 0.75 ratio test, reverse nearest-neighbour agreement and a robust fundamental matrix. Keep pairs with at least 16 inliers. For revisits, consider photos at least 20 frames apart and prefer close camera centres and similar viewing directions.
2. Take high-confidence depth at a source feature, reject large local depth jumps, project the point into the other photo, and measure its distance from the RGB match. With the supplied poses the median was **5.89 px** for 4,273 adjacent matches and **28.48 px** for 1,101 matches across 45 revisits. Using per-frame intrinsics alone gave 29.43 px on revisits.
3. Build a separate COLMAP feature database for the fit. Exclude all 45 evaluation revisit pairs in both directions. Use depth-backed feature matches in the remaining pairs to adjust camera translations and rotations jointly, with a robust loss and penalties for leaving the phone poses. Keep the shared intrinsics fixed. Median camera changes were 2.1 cm and 0.66°.
4. Repeat the check on the excluded pairs. Median error fell to **3.58 px** and the 90th percentile fell from about 80 to 15 px. Median error improved for 42 of 45 pairs. These are withheld pairings within one capture. The same cameras and sometimes the same features still contribute through other pairs.

## Refined High import

The [importer](lidar.md#how-camera-refinement-works) now adjusts the camera poses locally. For this High run, **Refine camera poses** was on and initial point filtering was off. The calibration file, 118 training photos and 306,672 starting points were byte-identical across the two High runs. The axis fix changed the opening view and thumbnail. The training cameras kept the original sensor orientation.

The importer found 55,478 depth-backed observations across 623 camera pairs. On 78 pairs held out from the first fit, the median error dropped from **8.02 to 2.65 px**. It then fit all pairs, adjusting 113 cameras. The median shift over the entire capture was 2.13 cm and the median rotation was 0.67°. The largest changes were 8.09 cm and 2.46°. Camera refinement took 34.1 seconds.

Rechecking the same 45 revisits from the earlier diagnostic gave 3.40 px median error, down from 28.48 px. The 112–113 turn improved from 66.99 to 2.49 px. These checks describe the final alignment. Unlike the Quick experiment, the final High fit could use the revisits.

### Why compare the bicycle separately?

In the original High and adjusted Quick views, the shoe crop improved from 0.685 to 0.810 SSIM, while the front hub and spokes fell from 0.849 to 0.644. The runs have different training budgets. A whole-image score conceals how much this varies by surface.

The phone recorded considerably fewer usable depth samples around the bicycle. In the fixed regions of the source photos, **345 of 2,544** depth pixels (13.6%) near the hub in frame 48 passed the high-confidence and distance checks. The bicycle in frame 13 had 27.2% and the stairs beside it had 38.1%. The door lock and handle in frame 59 had 87.4%. These counts include the background inside each rectangle. They describe the depth available for camera correction, without establishing how much RGB detail Brush can learn. A thin spoke can fall between depth pixels or sit in front of a measured wall.

## Matched training comparison

Both Quick runs used identical resized images and initial point files. Both used all 118 cameras, a 1,280 px long edge, 2,000 steps and a 900,000-splat limit. The only intentional training change was the camera poses. Both viewers used gravity for up. Neither Quick run used the optional depth-based seed filter. The adjustment used depth to estimate the camera poses before training. Brush optimized against RGB photos.

| Model | Gaussians | Mean luma SSIM ↑ | RGB PSNR ↑ |
| --- | ---: | ---: | ---: |
| Quick with phone poses | 764,124 | 0.8797 | 23.55 dB |
| Quick with adjusted poses | 752,974 | 0.9107 | 25.00 dB |
| Original High with phone poses | 4,000,000 | 0.9222 | 26.04 dB |
| High with refined poses | 4,000,000 | **0.9479** | **27.34 dB** |

Adjusted Quick scored higher than the Quick control on SSIM in all 11 views and on PSNR in 10. The original High used a larger resolution and training budget. It scored higher on average and retained more fine detail in some views.

Refined High improved SSIM over original High in all 11 views and PSNR in 10. In frame 94, PSNR fell from 24.96 to 23.77 dB. Both High runs reached the four-million limit at step 14,000 and finished all 18,000 steps. The new scene took 29 min 21 s from upload to verification, including 28 min 32 s in Brush. Both PLY and HTML checksums passed for both runs.

| Detail region | Original High SSIM | Adjusted Quick SSIM | Refined High SSIM |
| --- | ---: | ---: | ---: |
| Lower steps, frame 1 | 0.877 | 0.913 | 0.936 |
| Bicycle, frame 13 | 0.738 | 0.717 | 0.805 |
| Stairs beside bicycle, frame 13 | 0.916 | 0.871 | 0.902 |
| Front spokes and hub, frame 48 | 0.849 | 0.644 | 0.880 |
| Shoes, frame 59 | 0.685 | 0.810 | 0.908 |
| Lock and handle, frame 59 | 0.879 | 0.840 | 0.892 |
| Switch and handle, frame 106 | 0.898 | 0.966 | 0.958 |
| Upper stairs and strap, frame 118 | 0.869 | 0.811 | 0.881 |
| Bicycle on return, frame 118 | 0.635 | 0.727 | 0.824 |

The offline Chrome WebGL2 check rendered cameras 1, 13, 25, 36, 48, 59, 71, 83, 94, 106 and 118. The scoring aligned 1,280 × 1,152 screenshots with the camera axes and intrinsics, then compared central 864 × 648 crops of the corresponding photos on a 1,280 × 960 grid. These are training viewpoints. Scores cannot establish novel-view quality, and plain surfaces can dominate SSIM. There was one run per configuration.

For a separate visual check, the test used five views offset 10 cm sideways from the refined training cameras and aimed at specific details. The original High master was first re-exported upright. Both viewers then reported identical positions, axes and fields of view at each comparison point. The bicycle, stair treads, front hub, strap and shoes have no exact reference photos at these positions, so they contribute no scores. For a future capture, try a slow, overlapping close pass along both sides of the bicycle and pause at the turn to the stairs.

### Run the photo measurements on a local job

The [comparison script](../tools/compare_lidar.py) expects 4:3 pinhole cameras. Its `FRAMES` list and `REGIONS` rectangles describe the hallway capture. For another scene, select registered frames, put the opening frame from `camera.json` first and adjust the regions for the upright 648 × 864 crop.

Run from the repository root with Chrome installed. Replace `scene-<id>` with your LiDAR job directory name. Use a fresh screenshot folder per job. This reads the exported viewer and the training photos, with no training or network access.

```sh
job="splat-local-main/jobs/scene-<id>"
shots="$(mktemp -d /tmp/hallway-check.XXXXXXXX)"
py=splat-local-main/.venv/bin/python
"$py" -B tools/compare_lidar.py "$job" "$shots" --views-only
WEBGL=1 node .viewer/check.mjs "$job/exports/scene.html" "$shots/render" 1280 1152 "$shots/views.json"
"$py" -B tools/compare_lidar.py "$job" "$shots"
```

Each job has its own camera poses. The scorer uses the viewer’s recorded axes and intrinsics to align each view with the corresponding photo. The output `score.json` includes the crop scores and the individual regions.
