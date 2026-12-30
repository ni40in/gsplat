# Repeat the local tests

Run these commands from the splat project root in the same shell. They use the existing wide-preview cameras, source video and project environment. Each run goes into a fresh temporary directory. The scripts assume this project’s climbing wall capture and its two frame audits.

```sh
suite="$PWD/tools/quality/speed"
python="$PWD/splat-local-main/.venv/bin/python"
job="$PWD/splat-local-main/jobs/wide-preview"
out=$(mktemp -d /tmp/splat-training.XXXXXXXX)
echo "$out"
```

## Test shorter Brush training

```sh
"$python" -B "$suite/run_short.py" "$out/short"
```

## Test msplat in isolation

Only the installation needs a download. This uses the existing environment's NumPy. The two symlinks in the test folder expose the existing COLMAP reconstruction in the layout msplat expects. The original files stay in place.

```sh
uv pip install --target "$out/packages" --python "$python" --no-deps --only-binary :all: msplat==1.1.4
for steps in 7000 10000; do
    arm="$out/msplat-$steps"
    PYTHONPATH="$out/packages" sandbox-exec -p '(version 1)(allow default)(deny network*)' \
        "$python" -Bu "$suite/run_metal.py" "$job" "$arm" --steps "$steps" > "$arm.log" 2>&1 || break
    bash "$suite/export.sh" "$job" "$arm" || break
    "$python" -B "$suite/verify_master.py" "$arm" "$arm-checked" || break
done
```

The verified model and viewer are in the `exports` directory below each `-checked` folder. The worker measures process wall time into `result.json`. Brush Short records it in `run.json`.

## Compare the offline viewers

Chrome and the project's Playwright installation must be available. The loop skips any new run that you omitted. The frame selection and camera poses are frozen in the saved JSON. To regenerate them, run `"$python" -B "$suite/../poses.py" --job "$job" --out "$out/views.json"` and use that file as `views` below.

```sh
views="$PWD/docs/training/holdout.json"
for model in "$job" "$out/short" "$out/msplat-7000-checked" "$out/msplat-10000-checked"; do
    test -f "$model/exports/scene.html" || continue
    checks="$out/$(basename "$model")-checks"
    node .viewer/check.mjs "$model/exports/scene.html" "$checks" 1080 1716 "$views" || break
    "$python" -B "$suite/../score.py" "$job" "$views" "$checks" || break
done
```

Each `scores.json` gives the mean and per-frame scores. For the High viewer use the wide-high job and `docs/training/high-holdout.json` together. For the two original Preview snapshots, use `tools/export-viewer.sh` with the matching PLY in `"$job/checkpoints"`, a fresh HTML output and `"$job/camera.json"`. Score them with the Preview poses.
