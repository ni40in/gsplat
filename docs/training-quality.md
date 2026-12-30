# Highest image quality on the climbing wall

23 December 2026 · Apple M4 Max, 40 GPU cores, 48 GB · Brush 0.3.0

**Use High followed by 2,000 steps at 3,072 pixels, then export with a spherical harmonic colour error target of 1.** This produced the closest perceptual match among the models tested on the 1× phone video. The saved model has 1,672,120 splats. The PLY master was 394.6 MB and the Fine viewer was 46.1 MB. Select **Brush → Maximum** in [New scene](../Photography.md#create-a-scene-from-a-folder) to use this recipe.

[Training speed study](training/speed-study.md) · [Reproduction guide](training/reproduce-quality.md)

## How much changed

I chose perceptual similarity to the source video as the main measure of image quality. Training time and file size had no weight. A lower [LPIPS](https://github.com/richzhang/PerceptualSimilarity#1-basics) distance means a closer match in learned image features. Higher luma SSIM and RGB PSNR indicate closer structural and pixel agreement. I also inspected matched images and small camera moves.

I selected a model using one set of 12 frames, then compared only that choice and the existing High model on a separate set of 12 frames. Neither set was used for training. These are the [confirmation results](training/confirmation-results.json).

| Export | LPIPS ↓ | Luma SSIM ↑ | PSNR ↑ |
| --- | ---: | ---: | ---: |
| High | 0.165665 | 0.857855 | **27.774 dB** |
| Detail 2k · Fine | **0.150334** | **0.860665** | 27.738 dB |
| Frames won by Detail 2k · Fine | **12/12** | 6/12 | 6/12 |

Mean LPIPS fell **9.25%**. The median paired change was −0.0132. This is a reduction in a distance metric, with no direct percentage interpretation for human preference. The SSIM gain was small and heavily influenced by frame 12. Average PSNR dipped 0.036 dB. High remains a reasonable choice if exact pixel agreement matters most.

### Where to look

The [reproduction guide](training/reproduce-quality.md#score-the-delivered-html-files) describes how to generate a local comparison gallery. Select a thumbnail, then click a photo to zoom all three panels together. The left and right arrow keys step through frames. On a phone, select **Original video** in either menu.

- At **0.40 s** (frame 12), compare the floor texture, the green holds at left and the edges of the red volume. The refined model shows more texture. The small bolt holes on the turquoise wall still fade away.
- At **3.57 s** (frame 107), compare the yellow holds and floor. The finer model has a better perceptual score, yet the largest PSNR loss of the set, 1.41 dB. Some of the texture on the white wall looks smeared in both.
- At **18.00 s** (frame 540), inspect the small holds and speckling around the orange volume. Both reconstructions lose detail in the ceiling and lettering. The refined viewer improves all three scores here.

Views from the side and above showed no obvious large holes in the central wall. Soft edges remained near the right edge of the scene. These two angles have no ground-truth photos.

## What made the difference

[Model selection scores for each frame](training/validation-results.json)

| Stage and export | Total steps | Splats | HTML, MB | LPIPS ↓ | SSIM ↑ | PSNR, dB ↑ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Preview | 10,000 | 729,001 | 17.4 | 0.207157 | 0.828537 | 26.860 |
| High at growth cutoff | 15,000 | 1,077,483 | 23.4 | 0.191176 | 0.841258 | 27.289 |
| High | 18,000 | 1,077,483 | 23.8 | 0.185429 | 0.842315 | 27.306 |
| High · Fine | 18,000 | 1,077,483 | 36.2 | 0.182431 | 0.844193 | **27.443** |
| Detail 1k | 19,000 | 1,542,085 | 31.4 | 0.172814 | 0.847802 | 27.324 |
| Detail 2k | 20,000 | 1,672,120 | 33.8 | 0.169363 | 0.847217 | 27.261 |
| **Detail 2k · Fine** | **20,000** | **1,672,120** | **46.1** | **0.166512** | **0.849197** | 27.414 |

**Training accounted for most of the gain.** With standard export, the extra 2,000 steps reduced LPIPS from 0.185429 to 0.169363. The Fine export of that same model brought it to 0.166512. The extra 1,000 steps after Detail 1k improved LPIPS with a small drop in SSIM and PSNR under standard compression.

**Export alone helped too.** The High · Fine viewer improved LPIPS and SSIM on all 12 selection frames without retraining. It had the best mean PSNR on this set. Only the selected Detail export and original High went through the confirmation comparison.

### Training recipe

1. Start from the saved wide-high job. Its 200 registered images, 2,048-pixel long edge, degree 3 spherical harmonics, growth through step 15,000 and 18,000 total steps produced 1,077,483 splats. Preview uses 100 images and its own reconstruction.
2. Recover exactly the same 200 source frames from the rotated 2,160 × 3,840 video. Reuse the camera positions and lens calibration. Rescale the undistorted COLMAP camera and feature coordinates. Sample each decoded frame once into a 1,713 × 3,072 PNG. This avoids enlarging the original training JPEGs. Against the prior undistorted images, 90 × 160 grayscale thumbnails averaged 54.60 dB with a 53.04 dB minimum. This checks frame identity and alignment only. See the [frame manifest](training/detail-manifest.json).
3. Initialize a fresh Brush run from the 18,000-step PLY. Brush [loads the PLY](https://github.com/ArthurBrussee/brush/blob/v0.3.0/crates/brush-dataset/src/formats/mod.rs#L62-L86) and starts [a fresh optimizer](https://github.com/ArthurBrussee/brush/blob/v0.3.0/crates/brush-train/src/train.rs#L73-L101). Use lower learning rates from the first update, disable position noise, allow new splats through step 1,200 and refine every 200 steps. Train for 2,000 steps with SSIM weight 0.25, seed 42 and a four-million-splat cap. The [complete settings](training/detail-training.json) include all rate, growth and export parameters, binary checksum and timings. High training took 1,066.3 s and refinement took 310.4 s. Other checks overlapped with refinement.
4. Keep all finite splats in a binary PLY with 59 float attributes. For the self-contained HTML, set `SPLAT_SH_COLOR_ERROR=1` on [the export command](../tools/export-viewer.sh). [SOG compression](https://developer.playcanvas.com/user-manual/gaussian-splatting/formats/sog/) is lossy. The [exporter](https://github.com/playcanvas/splat-transform#sog-compression-options) in this workspace is pinned to 3.13.1. Its default target is 5 colour levels. The tighter target increased the stored palette for view-dependent colour from 14,528 to 262,144 entries on Detail and from 12,800 to 262,144 on High. Both Fine exports reached the SOG v3 limit. A target of 1 does not guarantee that error on every pixel.

The timing comparison and [earlier 18k versus 30k experiment](../splat-local-main/docs/step-count.md) address different questions. This run changed input sampling, resolution, learning rates and growth together. The tables isolate export compression, but cannot identify how much each training change contributed.

## Evaluation and limits

- The [pose selector](../tools/quality/poses.py) excluded every source index in the Preview and High frame audits. It chose 12 interleaved frames for [selection](training/high-holdout.json) and 12 [confirmation frames](training/confirmation.json) at least eight frame indices away from the first set. The opening training image was excluded. The same selection images served the speed study. All 12 source crops matched byte for byte.
- Optical flow tracked landmarks from each pair of neighbouring training cameras. Robust perspective-n-point estimation recovered each test pose in the matching reconstruction. The High poses had at least 407 inliers on selection and 634 on confirmation. The largest per-frame median reprojection residuals were 1.086 and 1.165 pixels respectively. All High variants used the same poses. Preview used [its own poses](training/holdout.json) at the same timestamps.
- The [capture tool](../.viewer/check.mjs) rendered the actual compressed HTML viewers in offline Chrome 159.0.8154.108 with WebGPU at 1,080 × 1,716. [Scoring](../tools/quality/score.py) corrected for the lens, roll, projection and crop, comparing the central 692 × 1,230 pixels at an 864 × 1,536 video scale. [LPIPS-Squeeze v0.1](../tools/quality_lpips.py) used full-size RGB crops on CPU with [pinned packages and weight hashes](training/high-lpips.json). Each frame contributes equally to the means.
- The verifier checked all 59 PLY attributes for finite values and nondegenerate rotations. The embedded SOG archives passed ZIP integrity checks. The selected viewer and master have [recorded checksums](training/detail.sha256). The original Preview and High exports still match their saved checksums.
- These are single runs on one phone clip. The frames are correlated and close to training views. The test measures the delivered viewer near the recorded path. It cannot establish full-resolution master fidelity, distant views, geometry accuracy or flicker during motion. Small changes in pose can lower PSNR substantially. The original five-view scores used another scale and training images.

## Other methods investigated

**Perceptual loss in Brush.** After Detail 2k, I attempted two short passes using [Brush’s VGG loss](https://github.com/ArthurBrussee/brush/blob/v0.3.0/crates/brush-train/src/train.rs#L152-L185) at weight 0.25. Both aborted inside CubeCL with `BufferTooBig` before a checkpoint. The 2,048-pixel, 200-step attempt requested 8,561,623,040 bytes. The 896-pixel, 50-step retry requested 26,091,520,000 bytes. These are individual buffer requests. They do not measure overall memory use. [Both configurations and errors](training/failed-runs.json) are recorded. This failure affected the optional training loss only. LPIPS scoring ran separately on CPU.

**Max.** The upstream [presets](../splat-local-main/server/presets.py) include 250 frames, 2,560 pixels, 45,000 steps, a six-million-splat cap and LPIPS weight 0.25. The [project importer](../tools/import_scene.py) and [reconstruction script](../tools/reconstruct.py) offer a separate **Brush Maximum** recipe based on the measured High refinement above. The [launcher](../tools/train.py) does not pass LPIPS weight. Max was not evaluated. It would need a new camera solution, a fresh overlap check for the extra training images and a working perceptual-loss backend.

**Published comparisons.** The [17-scene NVS-Bench table](https://nvs-bench.github.io/) lists [EDGS](https://github.com/N-Demir/EDGS) with lower LPIPS (0.2226 versus 0.2492) and slightly higher SSIM than Brush. Brush has the higher PSNR there. EDGS starts with dense correspondences and is a strong candidate for a separate comparison. [3DGS-MCMC](https://github.com/ubc-vision/3dgs-mcmc) also performs strongly on [NerfBaselines’ Mip-NeRF 360 evaluation](https://nerfbaselines.github.io/mipnerf360), which uses VGG for LPIPS. Neither ranking can be transferred directly to this capture or compared numerically to our SqueezeNet scores.

**Other Apple Silicon candidates.** [Spirula Studio](https://github.com/harry7557558/spirula-studio#features) supports exposure and white-balance correction, useful to test when brightness changes between shots. [PERF-GS Quality+](https://github.com/electronicarts/perf-gs#quickstart) is another candidate with a separate Vulkan setup. The local Metal compiler was unavailable during the check. Neither was benchmarked here. For a fair comparison, use the same source IDs, remap the test poses if coordinates change, and score exports with the same viewer. New model searches should reserve fresh test frames or a second capture.

## Files and privacy

The [speed study](training/speed-study.md), [numeric records](training/), [quality tools](../tools/quality/) and [training script](../tools/quality_train.py) live in the project. The video, models, full logs and galleries remain local under the existing ignored paths. On a copy without the private assets the Markdown and JSON remain readable. Opening the viewers and repeating this experiment require the corresponding local data.
