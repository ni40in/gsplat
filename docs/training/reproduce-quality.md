# Repeat the climbing wall quality study

[Results and interpretation](../training-quality.md) · [Earlier speed experiments](../../tools/quality/speed/README.md)

Run the blocks from the SplatKing project root in one shell. Stop at the first failed command. These commands are specific to the existing 1× video and the saved `wide-high` and `wide-preview` jobs. They use the local Python 3.12 project environment, FFmpeg with ffprobe, Brush 0.3.0, Node 24, the pinned [.viewer packages](../../.viewer/package.json) and Chrome with WebGPU. The raw video and jobs are private. Check that each job’s `input.mov` link and the video path in its `run.json` still resolve to that same movie after relocating a project.

## Build the selected model

The new dataset and models need several gigabytes. The temporary directory keeps them separate from the saved results. The final file paths are printed at the end. The export wrapper refuses to overwrite existing files.

```sh
unset WEBGL SPLAT_SH_COLOR_ERROR
py="$PWD/splat-local-main/.venv/bin/python"
high="$PWD/splat-local-main/jobs/wide-high"
q=$(mktemp -d /tmp/splat-quality.XXXXXXXX)
echo "$q"
"$py" -B tools/quality_dataset.py "$high" "$q/input"
sandbox-exec -p '(version 1)(allow default)(deny network*)' \
    "$py" -Bu tools/quality_train.py detail "$q/input" "$q/detail"
SPLAT_SH_COLOR_ERROR=1 tools/export-viewer.sh \
    "$q/detail/exports/scene.ply" "$q/detail/exports/fine.html" "$high/camera.json"
echo "$q/detail/exports/scene.ply"
echo "$q/detail/exports/fine.html"
```

The [dataset builder](../../tools/quality_dataset.py) validates the 200 source indices, frame correspondence and camera model. Compare `$q/input-manifest.json` with [the recorded manifest](detail-manifest.json). The [trainer](../../tools/quality_train.py) checks Brush’s initialization and count of loaded cameras, exports the master, verifies the standard viewer and writes `run.json`, checkpoints, `brush.log` and checksums. It sets seed 42. GPU results and compressed exports can vary between runs. The recorded hashes identify the saved files only.

If you have the original local exports, check the saved master, checkpoints and both viewers from the repository root.

```sh
(cd results/Quality/detail && shasum -a 256 -c ../../../docs/training/detail.sha256)
```

## Optional comparison exports

```sh
tools/export-viewer.sh "$high/checkpoints/export_15000.ply" "$q/high15.html" "$high/camera.json"
SPLAT_SH_COLOR_ERROR=1 tools/export-viewer.sh \
    "$high/exports/scene.ply" "$q/high-fine.html" "$high/camera.json"
tools/export-viewer.sh "$q/detail/checkpoints/export_1000.ply" \
    "$q/detail/step1000.html" "$high/camera.json"
```

The failed VGG experiments are unnecessary for the selected result. The two modes in the trainer are `perceptual` and `perceptual-small`. Both used the same dataset and `--initial "$q/detail/checkpoints/export_2000.ply"` with a separate new output directory for each run. See [failure details](failed-runs.json) before attempting them on a different backend.

## Set up the optional perceptual scorer

Only this setup needs internet access when the other project tools are installed. Keep this separate from the project environment. The [scorer](../../tools/quality_lpips.py) verifies both weight files before scoring. All videos and renders stay local.

```sh
uv venv --python 3.12 "$q/lpips"
lp="$q/lpips/bin/python"
uv pip install --python "$lp" lpips==0.1.4 torch==2.11.0 torchvision==0.26.0 \
    pillow==12.3.0 numpy==2.4.4 scipy==1.17.1
export TORCH_HOME="$q/torch"
mkdir -p "$TORCH_HOME/hub/checkpoints"
curl -fL https://download.pytorch.org/models/squeezenet1_1-b8a52dc0.pth \
    -o "$TORCH_HOME/hub/checkpoints/squeezenet1_1-b8a52dc0.pth"
```

## Score the delivered HTML files

These commands repeat the reported decision. Use a fresh directory for each set and a unique key per model. Each call saves browser evidence, reference and aligned crops, PSNR, SSIM and LPIPS. The [evaluator](../../tools/quality/evaluate.py) uses the High coordinate system. Use the [speed study instructions](../../tools/quality/speed/README.md) for Preview and msplat. If testing a new hypothesis, choose the candidate on validation before scoring any new confirmation images.

```sh
score_high_viewer() {
    "$py" -B tools/quality/evaluate.py "$1" "$2" "$q/$3" --lpips-python "$lp" "${@:4}"
}
score_high_viewer "$high/exports/scene.html" high validation
score_high_viewer "$q/detail/exports/scene.html" detail validation
score_high_viewer "$q/detail/exports/fine.html" detail-fine validation
if test -f "$q/high15.html"; then
    score_high_viewer "$q/high15.html" high15 validation
    score_high_viewer "$q/high-fine.html" high-fine validation
    score_high_viewer "$q/detail/step1000.html" step1000 validation
fi
score_high_viewer "$high/exports/scene.html" high confirmation --confirmation
score_high_viewer "$q/detail/exports/fine.html" detail-fine confirmation --confirmation
"$py" -B tools/quality/report.py "$q" --pick detail-fine
echo "$q/confirmation/index.html"
```

The [report generator](../../tools/quality/report.py) saves `index.html`, `scores.js` and `results.json` inside each set. The optional `--reuse-baselines` flag can fill missing Preview and High validation results from the original speed gallery after verifying all 12 reference PNGs. The original speed gallery used `results/Training/frames`. In the archived JSON, each sample gives luma SSIM, PSNR in dB and LPIPS in the order of the `frames` array.

## Check the frozen poses and test suite

The renderer normally consumes [the selection poses](high-holdout.json) and [the confirmation poses](confirmation.json). Regenerate them into scratch files for comparison without overwriting the originals.

```sh
"$py" -B tools/quality/poses.py --job "$high" --out "$q/validation-poses.json"
"$py" -B tools/quality/poses.py --job "$high" --confirmation --out "$q/confirmation-poses.json"
"$py" -B -m unittest discover -s tools
```

If a new job uses different images, camera poses or calibration, rebuild the audit, both splits and camera transforms first. The saved coordinates belong to this capture.
