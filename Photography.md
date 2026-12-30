# Photography for the local splat viewer

Double-click **Photography.command** in Finder to open [Projects](http://127.0.0.1:8787/projects) in Chrome. You can create projects, import footage and open scenes here. If the launcher starts the server, keep its window open while you work. Press Control-C in that window to stop the server.

The launcher reuses an existing Mac viewer. If a read-only Docker preview or another app is using port 8787, the launcher opens the Mac viewer on port 8788. Use the tab it opens. The scene library is shared across ports, but each port has separate browser settings.

To start the server manually, run this from the project directory.

```sh
./photography.sh
```

For a separate [read-only Docker preview](http://127.0.0.1:8788/projects), run `docker compose up -d --build --wait preview` from the project directory. It reads the local scene library and results. Use the Mac viewer for imports, training, cleanup and project changes. If port 8788 is occupied, set `SPLAT_PREVIEW_PORT=8789` before the Docker command and open port 8789.

The [viewer](http://127.0.0.1:8787/) opens High when available, another saved scene if High is gone, or the project controls if the library is empty. The viewer uses Node 24. Scene creation also uses the [local reconstruction tools](README.md#local-setup) and FFmpeg. Use `PHOTO_PORT=8788 ./photography.sh` to choose another port manually.

## Organize scenes by project

Open **Projects** above **Saved scenes**. Choose a project on the left, or use the project menu on a narrow screen. Browsing leaves your current view in place. Click a scene to open it. Thumbnails show a frame from the source recording, so clean copies share the original preview.

- **+ New project** creates an empty project. Give it a name, then click **+ New scene** to add footage.
- The pencil next to the project name lets you rename it.
- **Move** appears beside each scene once you have two projects. Moving a scene preserves its files, URL and camera settings. Existing copies stay where they are. New clean copies inherit the source scene’s current project.

Dated `repeat.sh` runs appear in the default project. The server stores project names and moves in `splat-local-main/jobs/projects.json` and records the initial project for each new build in its `import.json`. Back up the project index with the job directories.

## Delete a scene or project

Open **Projects** and select the project. Click the trash icon at the end of a scene row to delete that scene, or the one beside the project name to delete the project and every scene currently in it. Review the name and counts, then choose **Delete scene** or **Delete project**. This permanently removes the files. **Cancel** or Escape leaves everything in place.

- The viewer removes the job folders, including trained models, checkpoints, reconstructed frames, viewer exports and logs. It also removes associated failed attempts and clears the deleted scenes’ camera settings and timelines in this browser.
- Linked stills and movies are included in the confirmation. Older exports without a scene identifier, shared galleries and independent clean copies outside the selection stay in place. Move any scene you want to keep to another project first.
- The original capture folders and `raw/` files stay intact. The viewer compares job-local input files with the files under `raw/` byte for byte. It saves any unmatched videos and the complete imported LiDAR model, if present, in a new folder under `raw/` named after the job.

If a selected scene is processing or exporting, wait for that operation to finish or cancel it first. If the selection changes while you review it, reopen the confirmation. After removing the last scene, use **Projects** or **+ New scene** to start again.

## Open a saved scene

Use **Saved scenes** in Original, Cleanup or Photography to switch within the current project. The checkmark shows the open scene. Completed builds appear newest first, followed by any original captures. Choosing another scene opens it in Original mode. Save any cleanup edits before switching.

## Create a scene from a folder

**SplatKing LiDAR** — Record in LiDAR mode and check for a completed COLMAP export. Choose the full `LidarSeries_…` folder in **+ New scene → Choose folder**, then select **LiDAR**. Both engines use all registered photos. With matching sensor data, **Refine camera poses** uses photo matches and depth to reduce misalignment. It starts checked except on Instant, Draft and Quick. The point filter is independent. Clear both to skip copying the sensor files, or choose only `COLMAP_Text_Model`. New scenes follow the export’s gravity axis when available. The frame targets below apply to video. [LiDAR setup and troubleshooting](docs/lidar.md)

**Video** — Use these steps for MOV and MP4 recordings.

1. Click **+ New scene**. The project is preselected. You can pick another project or create one here, even after selecting your footage. Click **Choose folder** and select a capture directory like `Video_…` or its parent, such as `raw/`.
2. Chrome may ask to **Upload** the folder. This gives the page access to the files. Review the video before starting. Only the chosen MOV or MP4 is copied to the local server at `127.0.0.1`. The source files stay in place. The picker skips `references/`, `reference_clips/` and videos named with a compact UUIDv4. Rename such a video to `wide.mov` in a separate folder if you want to import it.
3. Give the scene a name and choose **Training engine** and **Quality**. New sessions on the updated Mac viewer start with **Brush → Preview**. Switching engines remembers each quality choice while the page is open. For a SplatKing video the picker lists `wide.mov` (1×) first. You can select `ultra.mov` (0.5×) instead. Each build uses one lens. It estimates cameras from the images and requires no metadata files.
4. Click **Create scene**. Keep the tab open while the clip copies. Afterward you can close the dialog or tab and check progress from the panel. Keep the server running. One job runs at a time. **Cancel job** stops it and leaves earlier scenes intact. Logs and partial files for accepted jobs stay in the job directory.
5. When the scene is ready, click **Open scene** or choose **Cleanup** to inspect the background first. The first view comes from a recovered camera near the middle of the recording. You can return to the completed scene through its project, even after a server restart.

| Training engine | Quality | Target frames | Long edge | Training steps |
| --- | --- | ---: | ---: | ---: |
| msplat · Metal | Balanced | 100 | 1,536 px input | 10,000 |
| msplat · Metal | Fast | 100 | 1,536 px input | 7,000 |
| Brush | Instant | 48 | 960 px | 1,000 |
| Brush | Draft | 48 | 960 px | 2,000 |
| Brush | Quick | 100 | 1,280 px | 2,000 |
| Brush | Enhanced | 100 | 1,536 px | 5,000 |
| Brush | Preview (default) | 100 | 1,536 px | 10,000 |
| Brush | High | 200 | 2,048 px | 18,000 |
| Brush | Maximum | 200 | 2,048 then up to 3,072 px | 18,000 + 2,000 |

**Preview while training** — For a fast coverage check, try Instant. For a scene that can keep improving while you inspect it, start Preview or High. Once Brush has written a complete checkpoint, click **View progress**. This creates a temporary interactive viewer in a new tab. The first checkpoint arrives at 250 steps for Instant and Draft, 500 for Quick, Enhanced and Preview, and 1,000 for High and Maximum. Preparing a viewer takes extra time and memory. The snapshot uses standard compression. Maximum uses Fine for its final viewer.

**Keep a step** — In the original tab, choose the latest checkpoint or one you previewed on this page. The selected preview stays selected even as training advances. Confirm **Save and stop** to create the usual verified master and offline viewer at that step. This ends training, including any planned Maximum refinement. You cannot resume the run. Closing the preview tab leaves training running. **Cancel job** ends it without publishing a scene. These controls are available during the first Brush training pass of a Mac viewer import. The [LiDAR guide](docs/lidar.md#choosing-a-preset-and-checking-progress) lists all checkpoint intervals.

**msplat** uses the Mac’s Metal GPU. Balanced kept more texture than Fast in the [speed comparison](docs/training/speed-study.md). Both use the same camera settings as Brush Preview. msplat trains at the undistorted dimensions, which may differ slightly from the input sizes above. When more than 2,048 splats overlap an image tile, the trainer can skip some contributions. If the completion message reports this, check fine details or compare with Brush. The job records the warning in `msplat.log` and `run.json`.

**Brush Maximum** runs High and reuses its cameras. For video, it refines the model on the original frames. If those frames cannot be matched reliably, it uses the registered images and reports this in the completion message and `run.json`. Maximum uses Fine compression for the viewer and cleaned copies. The [quality report](docs/training-quality.md) compares it against High.

**Repeat video imports** — Photography looks for a completed scene in the same project with identical video bytes and compatible camera settings. The two msplat profiles, Brush Enhanced and Brush Preview can share cameras. High and Maximum share another setting, as do Instant and Draft. Quick has its own camera settings. The importer prefers the highest registered fraction, copies the frames and accepted camera model into the new job, then rebuilds the training images. The selected engine trains from scratch. Each scene can be deleted independently.

The completion message reports how many views were reused. The new scene inherits any gaps in coverage. See the [Roof example](docs/roof-registration.md) for what this means in practice. For a fresh camera solve on the same footage, wait for any active jobs to finish and start the Mac viewer with `SPLAT_REUSE_CAMERAS=0 ./photography.sh` after closing the previous server. The setting lasts for that server process.

**New camera recovery** — Use Draft to check coverage before a longer run. On a long walkthrough, two frames several seconds apart can show different parts of the room. When fewer than 30% of the views register or no model forms, the importer retries once if the initial selection averaged fewer than two frames per second. It samples the same video at up to five frames per second, with a limit of 600 frames across the full duration. Allow 3 GB of free space for this pass. It can take several minutes.

The retry keeps the original selection and camera database in `first-attempt/` and records its settings in `run.json`. Training keeps the selected quality's resolution and step count. Check how much of the room appears in the finished scene. If sections are missing, try the same capture's **0.5× Ultra** stream or a shorter continuous section of the video before recording again.

**Show in Finder** and the folder icon beside an imported scene open its exports. Each build has a separate `splat-local-main/jobs/scene-<id>/` directory. It contains the copied video or LiDAR model in `source/`, processing logs, a master `exports/scene.ply` and an interactive `exports/scene.html`. The HTML works offline on its own. Use the local server for Photography controls.

A Draft build from a 20.1-second 1× video of a climbing wall took about 47 seconds. All 48 images registered and the master contained 64,685 Gaussians. The job occupied 446 MiB including the video.

## Clean up the background

1. Choose **Cleanup** when a new scene finishes, or open it between **Original** and **Photography** on any completed scene. Both sliders start at **Off**.
2. Click **Suggest cut** for a starting point, or drag **Far background** to the right to remove progressively closer splats. The bars show the distribution of splats along the slider. Gold marks the part being cut. The displayed distance is in scene units from the opening camera. The cut stays fixed in 3D while you orbit.
3. Check **Show removed splats in red** to inspect the selection. **Hold original** temporarily restores everything. **Reset** clears both filters and the brush strokes. Check several angles, especially the edges of the subject. A depth cut also removes genuine scenery beyond the threshold and can expose gaps. It cannot separate noise from a surface at the same depth.
4. Choose a name and click **Save clean copy → Open scene**. The new scene has its own PLY and offline HTML. The input files stay intact. The cleanup step skips reconstruction and training. Switching to Original or Photography leaves the preview. For photographs and movies with cleanup, open the saved copy.

The suggestion looks for unusually distant centers using the upper quartile plus 1.5 times the interquartile range. The 95th percentile sets a lower bound on the suggested distance. If there are no outliers, the button stays disabled and the slider still works on scenes with depth variation. Counts are approximate because the interactive preview stores compressed positions. The saved cut uses the original master and preserves every retained splat’s attributes.

On the climbing wall Draft, **Suggest cut** gave 8.179 scene units. The preview estimated 1,016 removed splats. The saved master removed 1,017 and retained 63,668.

### Remove oversized splats

For long streaks that overlap the subject at the same depth, open **Cleanup** and click **Oversized splats → Auto**. Check **Show removed splats in red** and orbit to inspect the edges. Drag left to restore detail or right for stronger removal. Click an active **Auto** again or drag all the way left to turn off just this filter. Use **Save clean copy** to keep the result. The far cutoff and brush can be used in the same pass.

The filter measures each splat along its longest axis in 3D. It uses the opening camera’s target as an estimate of the subject’s location. Large splats far from that point get more weight. The selection stays fixed as you move the camera. Stronger settings can remove real surfaces such as floors and walls. For a small isolated patch, use the eraser.

The score is the largest standard deviation multiplied by the squared distance to the target divided by the squared opening camera distance, with the multiplier limited to 1–8. **Auto** selects scores above the highest of three thresholds — 12 times the median unweighted size, 20% of the opening camera distance and the 98th percentile of scores. This limits Auto to about 2% of the preview. If no splat qualifies, the slider still works. The master uses the same threshold with uncompressed positions and sizes.

On the cleaned climbing wall scene, Auto selected 1,273 splats in the preview. The saved copy removed 1,275 of 63,668. The long crossing streaks disappeared. A small patch remained above the wall.

### Erase by hand

1. In **Cleanup**, drag to orbit, right-drag to pan and scroll to zoom. Set **Brush size** in screen pixels or use **[** and **]**.
2. **Hold E** to see the brush. Left-click for a spot or drag for a stroke. Release E to navigate again. Releasing either the mouse button or E ends the stroke. The brush stays within a narrow depth range around the first surface you touch. Start a fresh stroke to follow a change in depth. A miss leaves the scene alone.
3. If an artifact is too faint to pick, turn on **Erase through**. This removes splat centers at every depth under the circle, including the background. Try a small brush and check **Show removed splats in red**. Large splats can extend beyond the circle.
4. Press **Esc** during a stroke to cancel it. **Undo** and **Redo** step through completed strokes. On Mac use **⌘Z** and **⇧⌘Z**. **Reset** clears all strokes and both filters together.
5. Use **Save clean copy** when ready. The far slider can stay off or work alongside the brush. Reloading or opening another scene discards unsaved edits. Each copy supports up to 256 strokes and 32,768 sampled points. Open a saved copy to begin another pass.

## Take a photograph

1. **Original** opens with the saved SuperSplat camera and controls. Choose **Photography** for a portrait crop and Forest Swirl. **Native** uses the window aspect. The top chevron collapses the controls.
2. Select **Pick focus** and click a surface. This engages **Lock**. Orbit with a drag or dolly with the wheel. The gold square follows the point. A drag during picking leaves the picker armed. A miss retains the last setting. Escape cancels the picker. Turn off Lock to hold the current depth, or type a distance in scene units. Changing distance manually clears the selected point.
3. Pick **Forest · Backlight** or **Garden · Silver**. Mix Lens and Film in **Optics**. All looks now fill the selected crop without a decorative border. The chevrons open adjustments. Checkboxes bypass components. Click an adjustment with a dot to switch it to its neutral value and back. Choose Color or Monochrome independently. Undo steps through adjustments. Reset returns to Forest Swirl, portrait framing and the orbit distance without moving the camera.
4. Hold **Hold to compare** or the backslash key to bypass everything at the same crop. **Original** returns to the full window. In **Presets**, save a named look in this browser or export version 4 JSON. Version 1, 2 and 3 files still load with Fisheye set to zero. The viewer drops retired frame settings and fills missing controls with neutral values. Use Save to keep an import and give it a unique name. Look files exclude focus targets, camera poses, sample count, pupil shape, file paths and media. Scene-specific focus, A/B poses and timelines stay in local browser storage.
5. **Save PNG** writes a clean 1600 × 2000 still. For motion, choose **Motion → Set A**, move the camera, then **Set B**. Keep the same lock to track one surface, or select a second point for a reciprocal-depth pull. Use **Go to A** and **Go to B** to check endpoints. **Save 6 s movie** writes 144 PNG frames at 960 × 1200 and a silent H.264 movie at 24 fps. Native exports use the same long side and round the short side to even pixels. Keep the tab visible until the export completes.

Each export gets a new directory under `results/Photography/`. The panel reports the path. Frames remain available if FFmpeg is missing or fails. Cancel during rendering discards that in-progress sequence. The viewport and camera are restored after capture.

## Focus distance

**Focus distance** controls how far ahead of the camera the lens focuses. Moving the slider toward **Near** sharpens closer objects. Moving it toward **Far** brings more distant ones into focus. The camera stays in place. The number measures depth along the viewing direction in the reconstruction’s own units. Video reconstructions may have no known conversion to meters.

For example, in the climbing wall High scene the red hold comes into focus at about 2.87 units and the far wall at about 6.07. These values apply to that camera position. Start with **Pick focus** on your subject. With **Lock** on, the value follows it as you move. Moving the slider or typing a number clears Lock. For a clearer blur effect, switch on Lens and increase Aperture.

## Reference studies

The Forest and Garden presets approximate the look of two 512 × 640, 30 fps reference clips. The clips are excluded from the repository. Tests used a 4 ∶ 5 climbing wall view, so the appearance of glasses, skin and moving hands remains unverified.

| Clip and times | Observation | Implementation |
| --- | --- | --- |
| Forest, 20–23 s | The glasses rim stays legible. Hands and background soften by different amounts. Leaves stretch near the edge. | Backlight increases aperture and peripheral swirl. Lock anchors the field at the clicked depth through an orbit. Try Monochrome for this section. |
| Forest, 36–42 and 50–56 s | Warm highlights emerge from monochrome. Pink glare moves past the sitter with a faint green reflection. | The color preset adds a warm highlight bias with darker exposure and a clean edge. Placed flare adds a separate, adjustable light source. |
| Garden, 3.5–5.5 s | Focus moves from foliage to the face. The bright leaves spread light into nearby edges. | Use the color Garden look for halation and two different locks for a pull in reciprocal depth. |
| Garden, 39–42 and 64 s | Neutral grain, visible shadow texture and uneven dark edges. The hands can carry the focus. | Silver lifts blacks and adds grain. The current version leaves the image edges clear. |

### Fisheye

Choose **Photography → Optics → Lens → Fisheye**. The preset opens the view at full strength with a small aperture of 0.002 and keeps the selected film. Open the Lens adjustments to use **Fisheye** with any other lens. At 0, straight lines stay straight. At 1, equal angles from the viewing direction occupy equal distances from the image center. The image fills the selected crop. The diagonal angle varies with camera zoom and aspect ratio and stays below 180°.

Click the dot beside **Fisheye** to compare the same camera with and without the projection. Set **Aperture** to 0 for a sharper image while keeping the wide view. **Pick focus**, **Lock** and **Place sun** follow the projected image. Live PNGs, offline aperture stills and movies use the same strength. A wider view can reveal blurred edges or gaps where the capture has little coverage.

In the [Hallway study](docs/hallway-quality.md), two 1,600 × 2,000 exports used the same refined High scene, camera at frame 13 and Neutral film. Increasing Fisheye strength alone expanded the diagonal view from about 84° to 155°.

## Experiments

**Optics.** Helios has a gentle swirl, Petzval a stronger wrap. Tilt & swing sets a sloping plane anchored at the selected point. Anamorphic stretches only out-of-focus detail vertically. Modern gives circular defocus. The independent film menu includes Warm pastel, Tungsten with red halation, Grainy mono, Wet plate with a blue-sensitive response, and Neutral. These approximate visual qualities without calibrating a particular lens or emulsion.

**Light.** Click **Place sun**, then click a highlight or an opening. The Light panel reports the visible fraction. Click **Remove sun** to clear the placement and flare while keeping EV and Light leak. **Undo** restores the placement. To hide it temporarily, click the dot beside Flare. Azimuth rotates around world +Y from +Z, and elevation sets the height angle. Range at zero means infinity. A surface click sets a finite test distance just in front of it. The direction is fixed in world space, and the distance is measured from the camera. The flare and its reflections fade with measured obstruction and near the edge. This screen effect cannot relight the scene or cast shadows. Light leak and EV work independently of Film.

**Splats.** A splat is one of the soft colored shapes that make up the scene. The four sliders in the Splats panel affect how the viewer draws them. Zero turns each effect off. Click the dot beside an effect to bypass it or restore its previous value.

| Control | What changes |
| --- | --- |
| Develop | Raise it toward 1 to reduce the image to sparse dots. Lower it toward 0 to build the full image back up. |
| Strokes | Stretch splats into brushstrokes. Distant details get longer strokes. |
| Mist | Add pale haze and reduce contrast, especially in the distance. |
| Dissolve | Fade out individual splats in a repeatable order. At 1 all splats disappear. Lower the slider to bring them back. |
| Focus surface · Show | Display a 3D diagram of the surface in focus. Drag to rotate it. Gold marks the focus point. Curvature, Tilt and Swing in Optics change the shape. Hiding the diagram leaves the photo unchanged. |

Strokes and Mist use depth relative to the focus distance, so their strength can change as you pull focus. The diagram stays out of exports. Picking and light visibility use the underlying geometry even when splats have faded from view.

**Offline stills.** Under **Save PNG**, choose Disc, Hexagon or Oval and 16–128 rays. Keep Lens enabled with a nonzero aperture. Each ray renders a separate view with an off-axis projection. The renderer averages in linear color and applies film and light once. The shared flat focus plane replaces live curvature, tilt, swing and swirl. Oval uses the lens stretch when above 1 and defaults to 2 otherwise. The live preview and movies keep the interactive lens. Use 64 or 128 rays for bright edges, where fewer samples may show repeated outlines. This mode requires WebGL2 floating-point render targets.

**Motion.** Choose **Add key** to save the current pose, focus and EV. Compose the next view and add another key. Set **Move (s)** for the time from the previous key in quarter-second steps. Choose **Go to key** to recall a view, **Update** to replace it, or **Remove** to delete it. Drag the scrubber to preview and choose **Export timeline** for 2–30 seconds at 24 fps. Each segment eases into the next key. Lens, film, sun direction and splat effects are shared across the sequence. A/B keeps the current EV throughout its six seconds.

### Results on High

An eight-second test movie starts at a depth of 6.071. It pulls to the red hold at 2.869 over two seconds, then follows that hold to 2.496. Exposure moves from −1.15 to −0.25 to −0.70 EV.

- FFprobe confirmed 192 H.264 frames at 960 × 1200, 24 fps, 8.000 s, with no audio. Export including encoding took 16.27 s. Decoding every frame at 160 × 200 gave a maximum frame-to-frame mean absolute luma change of 1.21 levels or less out of 255. The sampled views show the red hold coming into focus as the far wall softens.
- The High test with a placed sun produced a different PNG from the one after removal. The latter matched the pre-placement PNG byte for byte with the exposure and light leak preserved. Undo restored the placement.
- In the earlier experiment, visibility read 96% just in front of the wall and 1% at infinity along the same ray. An entirely occluded light gave the same pixels as no light in the film test. The dissolve returned to the same image byte for byte. For the original Forest and Garden presets, fewer than 0.006% of RGB channel values changed from the first proof, all by one level out of 255.
- Modern took 125 ms to export. The 64-ray hexagon took 2.25 s at the same 1600 × 2000 size. These are single measurements including PNG and local save. In a separate 480 × 600 test the off-axis anchor moved less than 0.000004 px while a point twice as deep moved up to 13.38 px. Repeated hexagonal renders matched. Switching to oval changed the defocus. The wall has few isolated bright points, so the shape difference is subtle here.

## Initial rendering checks

The first test compared five exports of the same view with Original, lens only, Forest, Garden and monochrome Garden.

A six-second movie follows the small red hold below the dark grip on the blue volume. Its focus depth changes from 2.869 to 2.496 scene units. The screw recess remains distinct through the move while the distant holds on the right soften more strongly. The outside orange hold already looks soft in the original reconstruction. No obvious large black halos or abrupt pops appeared in the sampled views.

The numerical tests use an independent model of the lens equations. Very faint splats can still lose opacity during clipping and 8-bit blending.

## Measurements on 17 December 2026

High uses 1,077,483 Gaussians. The single-file viewer is 23,785,164 bytes and embeds a compressed SOG copy of the 254,287,540-byte PLY. Chrome 159.0.8154.60 ran headless with WebGL2 on ANGLE Metal, Apple M4 Max. These are elapsed times between rendered frames, including display pacing. Each pass followed the same orbit with 20 warm-up frames and 100 measured frames. The 1080p runs used Native at full resolution.

| Render size | Look | Median | p95 |
| --- | --- | ---: | ---: |
| 864 × 1080 | Standalone WebGL baseline | 16.7 ms | 17.0 ms |
| 864 × 1080 | Original | 16.7 ms | 18.2 ms |
| 864 × 1080 | Forest | 16.7 ms | 18.0 ms |
| 864 × 1080 | Garden | 16.7 ms | 18.2 ms |
| 1920 × 1080 | Original | 16.7 ms | 18.1 ms |
| 1920 × 1080 | Forest | 16.6 ms | 18.3 ms |
| 1920 × 1080 | Garden | 16.8 ms | 18.0 ms |

The opening camera uses the measured view at 9.13 s with 73.57° vertical field of view in portrait.

The next set of measurements repeated the same 1920 × 1080 orbit on the same hardware with additional effects.

| Look | Median | p95 |
| --- | ---: | ---: |
| Original | 16.6 ms | 18.3 ms |
| Forest · Backlight | 16.6 ms | 17.8 ms |
| Garden · Silver | 16.7 ms | 18.0 ms |
| Petzval · Mono | 16.7 ms | 17.9 ms |
| Helios · Pastel with Strokes and Mist | 16.6 ms | 17.8 ms |
| Backlight with metered flare and leak | 16.7 ms | 17.9 ms |

- Original matched the stock screenshot byte for byte before and after toggling. An intentional shader error also recovered the same frame. The disabled path removes the lens chunks and skips all film draws.
- The interaction run tested a 2× pixel ratio near the crop edge, with 0.8 CSS pixels of marker error. Orbit, dolly, a behind-camera target, a missed pick, comparison, component switching, undo, JSON validation, reciprocal focus and scene isolation passed. Preview exported a native 2000 × 1250 still and restored the 2560 × 1600 buffer. Cancelling an export restored the live preview.
- All 67 JavaScript tests for projects, cleanup, folder imports, scene jobs, optics, presets, metering, timelines and encoding passed. Chrome also verified scene switching by keyboard and mouse, browser history and the layout at 320 pixels wide. WebGL2 transform feedback agreed with the independent CPU model on 23 inputs including the 13.25 center variance. The film test verified neutral color, monochrome, orientation, highlight spread, borderless output, continuous exposure through zero and a measured 0.02103 midtone grain RMS for Garden. Chrome also passed the 48-frame timeline edit and scrub test and restored the camera after cancelling both a movie and an offline still.
- Two Forest stills matched byte for byte. Two runs produced identical 144-frame PNG sequences and identical MP4s. FFprobe confirmed one 6.000-second H.264 video stream and no audio. The decoded image checks compare all frames at 320 × 400. The mean absolute luma difference between the first frame and the corresponding still was 1.87 on a 0–255 scale.
- The first pass also verified 6 native tests, 18 browser unit tests, 3 site tests and 5 browser end-to-end cases. The JS-only build passed. A local replay of a sparse reconstruction and the 500- and 1,000-step training previews loaded and navigated successfully. Two separate browser training cases were skipped because the Brush WASM build, Rust and wasm-pack were absent. After the experiments all eight original, four export and two reference clip checksums matched.

## Implementation and repeat checks

The live training viewer uses Three.js and Spark. Photography opens standalone SuperSplat Viewer 1.44.0 exports with PlayCanvas 2.24.3 (2e89103), generated with splat-transform 3.13.1. The companion serves a copy from memory and selects the sorted WebGL2 renderer. It reuses the embedded loader, spherical harmonics, worker sorting, controls, opacity-aware picker and original color pipeline.

| Files | Role |
| --- | --- |
| [photography.sh](photography.sh), [server.mjs](.viewer/photo/server.mjs) | Loopback launch, version checks, in-memory viewer hooks and restricted asset routes |
| [projects.mjs](.viewer/photo/projects.mjs), [project-store.mjs](.viewer/photo/project-store.mjs), [delete-scenes.mjs](.viewer/photo/delete-scenes.mjs), [home.mjs](.viewer/photo/home.mjs) | Project browser, scene picker, project names, moves, deletion and empty library |
| [new-scene.mjs](.viewer/photo/new-scene.mjs), [footage.mjs](.viewer/photo/footage.mjs), [scene-jobs.mjs](.viewer/photo/scene-jobs.mjs) | Folder selection, clip preview, job controls and persistent scene list |
| [cleanup.mjs](.viewer/photo/cleanup.mjs), [oversized.mjs](.viewer/photo/oversized.mjs), [eraser.mjs](.viewer/photo/eraser.mjs), [cleanup_scene.py](tools/cleanup_scene.py) | Depth distribution, fixed clipping plane, size filter, projected brush strokes, selection preview and independent clean copies |
| [import_scene.py](tools/import_scene.py), [reconstruct.py](tools/reconstruct.py), [camera.py](tools/camera.py) | Local frame selection, camera recovery, training, viewer export and output checks |
| [app.mjs](.viewer/photo/app.mjs), [focus.mjs](.viewer/photo/focus.mjs) | Per-scene state, local coordinates, reprojection and render callbacks |
| [lens.mjs](.viewer/photo/lens.mjs) | Material overrides, covariance and peak correction, curved and tilted focus, stable per-splat effects and fallback |
| [fisheye.mjs](.viewer/photo/fisheye.mjs) | Radial projection of 3D splat centers, the matching covariance transform, and inverse rays for picking |
| [studies.mjs](.viewer/photo/studies.mjs), [aperture.mjs](.viewer/photo/aperture.mjs) | Sun projection and visibility, focus mesh, offline pupil sampling and linear accumulation |
| [film.mjs](.viewer/photo/film.mjs) | WebGL2 output canvas, highlight spread, exposure, light, grading and grain |
| [panel.mjs](.viewer/photo/panel.mjs), [panel.css](.viewer/photo/panel.css), [settings.mjs](.viewer/photo/settings.mjs) | Controls, history, built-in looks and portable preset checks |
| [timeline.mjs](.viewer/photo/timeline.mjs), [motion.mjs](.viewer/photo/motion.mjs), [encoder.mjs](.viewer/photo/encoder.mjs) | Keyframe editor, camera and focus interpolation, metered and sorted capture, streamed PNGs and FFmpeg |
| [Tests](.viewer/photo/tests/), [.gitignore](.gitignore), [README](README.md) | Verification, private media exclusions and launch instructions |

PlayCanvas uses full viewport dimensions in its projected covariance. The override divides the antialiased matrix by four to work in pixel units and restores the original scale before diagonalization. It corrects opacity once, before the stock premultiplication. The picker uses four opacity trials per pixel over a radius-two disc and a 30% surface quantile. The embedded SOG is a single level. Capture waits for the sort worker and its pending texture update at every pose. The film pass reads the opaque display-encoded image in the render callback, linearizes it and encodes once after grading. The UI stays in the DOM.

Run the unit tests from the repository root with the [local dependencies](README.md#local-setup) installed.

```sh
node --test .viewer/photo/tests/*.test.mjs
splat-local-main/.venv/bin/python tools/test_cleanup_scene.py
```

The browser checks below use Playwright in `.viewer` and local Chrome. Start the server in a separate terminal. Several checks expect the original Preview and High jobs, which are excluded from the repository. The interaction and recovery checks also compare with a saved screenshot. If you have the High export, create that reference once with `WEBGL=1 node .viewer/check.mjs results/High/scene.html results/Photography/stock 864 1080` using a new stock directory.

```sh
node .viewer/photo/tests/new-scene.mjs
node .viewer/photo/tests/scene-selector.mjs
node .viewer/photo/tests/projects-ui.mjs
node .viewer/photo/tests/cleanup-ui.mjs
node .viewer/photo/tests/oversized-ui.mjs
node .viewer/photo/tests/eraser-ui.mjs
node .viewer/photo/tests/film.mjs
node .viewer/photo/tests/interaction.mjs
node .viewer/photo/tests/recovery.mjs
node .viewer/photo/tests/aperture.mjs
node .viewer/photo/tests/timeline-ui.mjs
node .viewer/photo/tests/baseline.mjs
node .viewer/photo/tests/benchmark.mjs
node .viewer/photo/tests/benchmark.mjs --experiments
node .viewer/photo/tests/proof.mjs
```

For a full import check, run `node .viewer/photo/tests/build-scene.mjs raw`. This creates and keeps a real Draft from the first wide clip. It checks progress after a reload, opens the result and picks focus. The automated test suite also covers clip filtering, invalid files, cancellation, simultaneous submissions and interrupted jobs using temporary data.

The cleanup browser test checks the live preview, picker refresh, red overlay, comparison, reset and fixed selection on orbit. Supply a scene ID as its first argument to also save and reopen a real copy. The native tests check the retained PLY records byte for byte.

The oversized splat browser test previews Auto on High by default. Pass a scene ID as the first argument to save and reopen a real copy. An optional second argument specifies a directory for matched views.

The eraser browser test covers navigation before and after erasing, quick clicks, releasing E mid-stroke, Escape, typing, overlapping strokes, undo, redo, missed picks and the far slider. Supply a scene ID to save and reopen a real eraser copy, or set `COMBINED=1` with that ID for an orbit and combined save at 2× pixel density. The exporter replays the projected strokes on the master because the compressed viewer can reorder and slightly shift splat centers.

The proof command writes a fresh proof directory. Pass its printed directory to `node .viewer/photo/tests/review.mjs` to build the first gallery and run the FFprobe and image checks. For the experiments, run `node .viewer/photo/tests/experiments.mjs` with that directory as an argument. It defaults to `results/Photography/Proof`. Pass the new experiments directory to `node .viewer/photo/tests/review-experiments.mjs` for the interactive gallery and movie checks. Both reviews require FFmpeg and FFprobe. Keep footage, generated proofs and reference clips outside version control.
