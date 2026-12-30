# Climbing wall training comparison

23 December 2026 · Apple M4 Max, 40 GPU cores, 48 GB

The comparison used 12 matching views. At 9.20 seconds, the small dark marks below the yellow hold and the floor texture help distinguish the models. The source clip, rendered views and standalone scenes are excluded from the repository.

**Use Brush Preview when texture matters more than training time.** The Mac viewer defaults to Brush Preview. The msplat runs remain available as Balanced (10k) and Fast (7k). See [current presets](../../Photography.md#create-a-scene-from-a-folder) for the shorter Brush options. The measurements below apply to the original recipes tested here. For maximum fidelity see [the follow-up quality comparison](../training-quality.md). For quick iterations on this clip, the shorter Brush schedule saved 4m 48s and retained more of the wall texture than the two msplat runs. The fastest 10,000-step run was msplat. It saved 5m 18s, with a visible loss of texture. None of the faster runs equalled Preview on mean structural similarity.

| Training run | Steps | Wall time | Speed vs Preview | Splats | Luma SSIM | PSNR | LPIPS ↓ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Brush Preview](preview-training.json) | 10,000 | 409.2 s | 1.00× | 729,001 | 0.8285 | 26.86 dB | 0.2072 |
| [Brush Short](short-training.json) | 4,000 | 121.4 s | 3.37× | 385,295 | 0.8093 | 26.85 dB | 0.2492 |
| [msplat](full10-training.json) | 10,000 | 91.1 s | 4.49× | 686,926 | 0.8006 | 26.62 dB | 0.2654 |
| [msplat](full7-training.json) | 7,000 | 60.2 s | 6.80× | 425,524 | 0.7937 | 26.81 dB | 0.2857 |
| [Brush High](high-training.json) | 18,000 | 1,066.3 s | 0.38× | 1,077,483 | 0.8423 | 27.31 dB | 0.1854 |

The [quality study](../training-quality.md) added LPIPS-Squeeze v0.1 to the same 12 matched crops. Lower values indicate a closer perceptual match. Preview scored higher on SSIM than Brush Short on 10 of 12 frames and higher than both msplat models on all 12. High used 200 images at a higher resolution with a separate camera solve. It is included for context. The existing Draft option takes only 24 seconds of training on this clip, with 48 images at 960 px. Draft was outside this quality comparison.

## What the times cover

For Brush profiles the [launcher](../../tools/train.py) runs [Brush 0.3.0](https://github.com/ArthurBrussee/brush/releases/tag/v0.3.0) at spherical harmonic degree 3. The [High preset](../../splat-local-main/docs/step-count.md) already cuts the original 30,000 steps to 18,000. The Preview and High timings are from the saved 16 December jobs. Their stages overlapped with other work, and Preview had an unrelated download stall during camera recovery. The three new trainer tests ran sequentially on battery power. There was one run per configuration, with no control for power state or background load across days.

All times cover trainer startup, training and the trainer’s own PLY writes. Brush saves intermediate models every 500 steps on Preview and Short, and every 1,000 on High. The launcher used in this experiment polled every two seconds. msplat saved only the final model. Frame selection, camera recovery, post-processing, HTML export and evaluation are excluded. The ratios compare complete training configurations. They do not isolate kernel speed or measure total import time. For scale, High spent another 238 seconds selecting frames and solving cameras.

- Preview, Short and msplat used the same 100 undistorted images, poses and 24,572 starting points. Brush caps the long edge at 1,536 pixels. msplat used the undistorted 865 × 1,548 images at full resolution with no progressive downscaling. Both used degree 3 and the same display pipeline.
- Brush Short grew splats through step 3,000 and refined every 75 steps. Preview grew through step 6,000 and refined every 100. The [saved 4,000-step](brush4-scores.json) and [6,000-step](brush6-scores.json) snapshots in the comparison show how Preview developed. The separate Short run let the learning rate finish its decay.
- [msplat 1.1.4](https://github.com/rayanht/msplat) used native Metal and the original coordinates. Both runs warned that the trainer dropped contributions from tiles exceeding 2,048 splats. The [10k log](full10.log) captured the warning. The 7k log saved standard output only. The effect on quality is unknown. The project expects 59 PLY attributes, so the compatibility check removed three verified zero normal channels from a copy. The masters for msplat 10k and Brush Short passed the project verifier. No existing jobs or presets changed.

## How quality was checked

Both frame audits were used to choose 12 source frames absent from both training sets. For each timestamp, features were tracked from the neighboring registered cameras in both directions. Robust pose estimation used the existing 3D landmarks. The [Preview poses](holdout.json) had 341 or more inliers per frame. [High poses](high-holdout.json) used its own coordinate system. The models were fixed before scoring. The opening training view was excluded.

The same offline Chrome WebGPU viewer rendered all compressed HTML exports at 1080 × 1716. Each render was aligned to an 864 × 1536 source frame, including camera roll and radial distortion. Scores are means across the central 692 × 1230 crops. Higher SSIM indicates closer luminance structure and higher PSNR indicates lower pixel error. The [per-frame data](./) include both. The older five-frame project scores used training images and a different scale.

These views are close to training views along the original path. Shared camera estimation error, motion blur, viewer compression and run-to-run variation affect the results. They cannot show how well the scene holds up far from the original camera path.

## Other speed comparisons

[Faster-GS](https://arxiv.org/abs/2602.09999) reports up to 5× speedups. Its [released backend](https://github.com/nerficg-project/faster-gaussian-splatting#requirements) targets CUDA or ROCm. [Polarized Opacity Prior](https://arxiv.org/html/2608.22344v1#S4) reports roughly 3.3–4.7× against original 3DGS across three datasets, with quality tradeoffs. The [metalsplat 0.4.0 release](https://github.com/tchauffi/metalsplat/releases/tag/v0.4.0) reports 3.5–4.6× per step against its own previous release on an M3 Pro. None benchmarks the Brush preset on the test machine. The local test used the separate msplat project.

[Reproduce the comparison](../../tools/quality/speed/README.md)
