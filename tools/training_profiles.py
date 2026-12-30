"""Scene import profiles shared by the Photography and repeat launchers."""

import subprocess
from pathlib import Path

DEFAULT = "preview"
METAL_STEPS = {"msplat": 10_000, "msplat-fast": 7_000}
# The first pass of Detail is exactly High. Both Metal recipes use Preview cameras.
CAMERA_PRESETS = {
    "instant": "draft",
    "quick": "quick",
    "enhanced": "preview",
    "draft": "draft",
    "preview": "preview",
    "high": "high",
    "detail": "high",
    **{key: "preview" for key in METAL_STEPS},
}


def trainer_info(profile, app):
    if profile in METAL_STEPS:
        try:
            import msplat
        except (ImportError, OSError) as exc:
            raise RuntimeError(
                "msplat requires Apple Silicon and the project Python environment. "
                "Run (cd splat-local-main && uv sync --frozen) or select Brush."
            ) from exc
        return dict(engine="msplat", msplat_version=msplat.__version__)
    version = subprocess.check_output([app / "vendor/brush", "--version"], text=True).strip()
    return dict(engine="brush", brush=version)


def viewer_command(ply, html, camera, profile):
    exporter = Path(__file__).with_name("export-viewer.sh")
    command = [exporter, ply, html, camera]
    if profile == "detail":
        return ["/usr/bin/env", "SPLAT_SH_COLOR_ERROR=1", *command]
    return command
