# SplatKing · Local 3D photography

Reconstruct a 3D scene from a video or SplatKing LiDAR capture on an Apple Silicon Mac. Explore the Gaussian splat in Chrome, remove stray points and use a virtual camera to shoot stills or short movies. All processing runs locally.

![A rendered bouldering wall with colourful holds and a blue triangular volume. The viewer shows the scene picker and orbit controls on the right.](docs/images/bouldering-wall.png)

*A cleaned copy of the bouldering wall in **Original** mode, with the scene picker and orbit controls visible.*

[Local setup](#local-setup) · [First scene](#create-your-first-scene) · [Training presets](#choose-a-training-preset) · [Photography guide](Photography.md) · [LiDAR guide](docs/lidar.md)

## Local setup

Use an **Apple Silicon Mac** with Google Chrome, Node.js 24 and npm, Python 3, uv, and FFmpeg with `ffprobe`. Run the following commands from the repository root.

### 1. Install the dependencies

```sh
(cd splat-local-main && uv sync --frozen)
(cd .viewer && npm ci --ignore-scripts --no-audit --no-fund)
```

The project uses Python 3.12 and includes [msplat](https://github.com/rayanht/msplat) 1.1.4. To use msplat alone, skip to [step 3](#3-launch-photography) and select **msplat · Metal** when creating a scene.

### 2. Install Brush

The default trainer uses the [Brush 0.3.0 Apple Silicon release](https://github.com/ArthurBrussee/brush/releases/tag/v0.3.0). This command verifies the archive and installs the executable in the project.

```sh
(
  set -e
  vendor="$PWD/splat-local-main/vendor"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  curl -fL https://github.com/ArthurBrussee/brush/releases/download/v0.3.0/brush-app-aarch64-apple-darwin.tar.xz -o brush.tar.xz
  echo '65b2631398c839be3c1d4d7160fe2326389dec87830aac0710985e6690a1048c  brush.tar.xz' | shasum -a 256 -c -
  tar -xJf brush.tar.xz brush-app-aarch64-apple-darwin/brush_app
  install -m 755 brush-app-aarch64-apple-darwin/brush_app "$vendor/brush"
)
```

### 3. Launch Photography

Double-click **Photography.command** in Finder or run the launcher from Terminal.

```sh
./photography.sh --open
```

The launcher opens [Projects](http://127.0.0.1:8787/projects) in Chrome. It reuses a running Mac viewer or tries port 8788 if another app occupies 8787. Keep the server window open while you work.

## Create your first scene

The project library starts empty. Bring your own video or [SplatKing LiDAR capture](docs/lidar.md#capture-and-import).

1. Select a project or click **+ New project**. Choose **+ New scene → Choose folder**.
2. Select a capture from the folder. For video, choose one MOV or MP4. For LiDAR, select the entire `LidarSeries_…` folder, including its `COLMAP_Text_Model` and any matching `sensor_data`.
3. Give the scene a name. Start with **Brush → Preview**, or use **Instant** for a quick coverage check. Click **Create scene** and keep the tab open until copying finishes.
4. Choose **Open scene** when verification completes. Drag to orbit, right-drag to pan and scroll to zoom. Return to **Projects** to switch scenes or organize a shoot.

The app processes one job at a time. Allow space for the video or twice the selected LiDAR data, plus 1–10 GB depending on the preset.

**Video.** Sharp Frames selects images and COLMAP estimates camera positions. Reimporting the same clip in a project can [reuse verified cameras](docs/roof-registration.md) across compatible presets. The new model inherits any gaps in camera coverage.

**LiDAR.** Both trainers use all registered photos, the phone’s camera poses and its point cloud. With matching depth maps, you can filter inconsistent points and refine camera poses independently. Instant, Draft and Quick leave refinement off by default. When the capture includes gravity data, the viewer uses it to keep the scene upright. [Capture requirements](docs/lidar.md#what-to-copy) · [Hallway comparison](docs/hallway-quality.md)

## Choose a training preset

| Engine | Quality | Video frame target | Long edge | Training steps |
| --- | --- | ---: | ---: | ---: |
| Brush | Instant | 48 | 960 px | 1,000 |
| Brush | Draft | 48 | 960 px | 2,000 |
| Brush | Quick | 100 | 1,280 px | 2,000 |
| Brush | Enhanced | 100 | 1,536 px | 5,000 |
| Brush | **Preview (default)** | 100 | 1,536 px | 10,000 |
| Brush | High | 200 | 2,048 px | 18,000 |
| Brush | Maximum | 200 | 2,048 → 3,072 px | 18,000 + 2,000 |
| msplat | Fast | 100 | 1,536 px input | 7,000 |
| msplat | Balanced | 100 | 1,536 px input | 10,000 |

For finer texture, **Maximum** adds a refinement pass at up to 3,072 px and uses Fine compression for the HTML viewer. For shorter training, try **msplat Fast** or **Balanced**. Both use the same video camera settings as Brush Preview.

During the first Brush pass, **View progress** opens a completed checkpoint in a new tab while training continues. In the original tab, choose the latest checkpoint or one you previewed earlier. **Save and stop** makes that step final and skips any remaining refinement. You cannot resume the run. [Checkpoint intervals](docs/lidar.md#choosing-a-preset-and-checking-progress)

## Clean up and photograph a scene

- **Original** shows the saved scene. Use it to inspect the reconstruction from several angles.
- **Cleanup** can trim distant backgrounds and oversized splats. Hold **E** and drag to erase by hand. Check **Show removed splats in red**, then choose **Save clean copy** to keep the original. [Cleanup guide](Photography.md#clean-up-the-background)
- **Photography** lets you choose a lens and film independently. Click **Pick focus**, select a surface and orbit with **Lock** on. Adjust aperture, try the [fisheye lens](Photography.md#fisheye) or place a sun for flare. Hold the backslash key to compare at the same crop, then choose **Save PNG**.
- **Motion** records a six-second move between two poses or a timeline lasting 2–30 seconds. Choose **Add key** to animate the camera, focus and exposure. [Stills and motion controls](Photography.md#take-a-photograph)

## Find and share exports

Click the folder icon beside an imported scene to open its exports in Finder. Each still or movie gets a separate folder under `results/Photography/`.

| Output | File | Contents |
| --- | --- | --- |
| Interactive scene | `exports/scene.html` | Model and viewer in one file. Open offline in Chrome. |
| Gaussian master | `exports/scene.ply` | Full model for editing or re-export |
| Still | `still.png` | PNG with a 2,000 px long edge |
| Movie | `proof.mp4` | Silent H.264 at 24 fps with a 1,200 px long edge, plus separate PNG frames |

**Before sharing**, inspect the scene from multiple angles. The HTML includes the entire scene, even areas outside the opening view. Job folders under `splat-local-main/jobs/` can contain original footage, sensor data and local paths. Git ignores these folders along with `raw/`, `results/`, `records/` and reference clips.

<details>
<summary>Preview an existing library with Docker</summary>

```sh
docker compose up -d --build --wait preview
```

Open [the read-only preview](http://127.0.0.1:8788/projects). Use the Mac app for imports, cleanup, project changes and exports. If port 8788 is busy, set `SPLAT_PREVIEW_PORT` when starting Compose.

</details>

## Bouldering wall results

Using the same 100 frames from a 20-second video, **msplat Balanced** trained in 1 min 31 s and **Brush Preview** took 6 min 49 s on an M4 Max. Preview preserved more fine texture. These times exclude camera recovery and viewer export. [Speed study](docs/training/speed-study.md)

The **Brush Maximum** settings produced 1,672,120 splats, a 394.6 MB PLY and a 46.1 MB HTML viewer. Compared with High, mean perceptual error (LPIPS) fell 9.25% on 12 held-out frames while PSNR fell 0.036 dB. [Quality comparison](docs/training-quality.md) · [Experiment procedure](docs/training/reproduce-quality.md)

## Command line and tests

<details>
<summary>Run the portrait video benchmark or re-export a viewer</summary>

The `repeat.sh` script runs the native stages without the project server. It creates a fresh job, links to the source recording and runs additional frame audits, trajectory checks and offline Chrome comparisons designed for the original 1× portrait test. Leave the video in place. Use the [folder importer](Photography.md#create-a-scene-from-a-folder) for general footage.

```sh
./repeat.sh preview                       # reads raw/wide.mov
SPLAT_VIDEO="/path/to/wide.mov" ./repeat.sh high
```

Brush accepts `instant`, `draft`, `quick`, `enhanced`, `preview`, `high` and `detail` (Maximum). Use `msplat` for Balanced or `msplat-fast` for Fast. If no video is specified and `raw/wide.mov` is missing, the script checks the original `wide-preview` input link.

To create another viewer from an existing job, set `J` to its directory and choose an unused output name.

```sh
J="splat-local-main/jobs/scene-<id>"
tools/export-viewer.sh "$J/exports/scene.ply" "$J/exports/another.html" "$J/camera.json"
```

For LiDAR, you can [check an export without starting training](docs/lidar.md#check-an-export-without-starting-training).

</details>

Run the viewer and pipeline tests from the repository root after setup.

```sh
node --test .viewer/photo/tests/*.test.mjs
splat-local-main/.venv/bin/python -B -m unittest discover -s tools
```

[Implementation and browser checks](Photography.md#implementation-and-repeat-checks) · [Bundled Splat Local source](splat-local-main/) · [Upstream revision](https://github.com/michael-L-i/splat-local/tree/1b6ac89c4240f78513a5c50d8081e099c16c6367) · [Splat Local license](splat-local-main/LICENSE)
