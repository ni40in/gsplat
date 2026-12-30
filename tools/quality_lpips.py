"""Measure LPIPS on 12 aligned RGB PNG pairs at native crop size, offline on CPU.

From the project root, install the optional scorer in a separate environment:

    work=$(mktemp -d /tmp/splat-lpips.XXXXXXXX)
    uv venv --python 3.12 "$work/env"
    uv pip install --python "$work/env/bin/python" lpips==0.1.4 torch==2.11.0 torchvision==0.26.0 pillow==12.3.0 numpy==2.4.4 scipy==1.17.1
    export TORCH_HOME="$work/torch"
    mkdir -p "$TORCH_HOME/hub/checkpoints"
    curl -fL https://download.pytorch.org/models/squeezenet1_1-b8a52dc0.pth -o "$TORCH_HOME/hub/checkpoints/squeezenet1_1-b8a52dc0.pth"
    frames=results/Training/frames
    "$work/env/bin/python" tools/quality_lpips.py "$frames" "$frames" high "$work/high.json"

The network weights are checked before scoring. Keep TORCH_HOME set on subsequent runs.
"""

import argparse
import hashlib
import json
import math
import statistics
from importlib.metadata import version
from pathlib import Path

import lpips
import torch
from PIL import Image
from torchvision.models import SqueezeNet1_1_Weights
from torchvision.transforms.functional import to_tensor


def check_weights():
    filename = Path(SqueezeNet1_1_Weights.IMAGENET1K_V1.url).name
    backbone = Path(torch.hub.get_dir()) / "checkpoints" / filename
    calibration = Path(lpips.__file__).parent / "weights/v0.1/squeeze.pth"
    expected = {
        backbone: "b8a52dc049b60e4b6ab68ad0df457362afab8b6304b2febdc1650a5dab4d7e7b",
        calibration: "4a5350f23600cb79923ce65bb07cbf57dca461329894153e05a1346bd531cf76",
    }
    for path, digest in expected.items():
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Missing or incorrect weights at {path}. See setup in {__file__}")
    return {path.name: digest for path, digest in expected.items()}


def load_rgb(path):
    with Image.open(path) as im:
        if im.mode != "RGB" or im.format != "PNG":
            raise ValueError(f"Expected an 8-bit RGB PNG at {path}")
        return to_tensor(im).unsqueeze(0)  # [1, 3, H, W] in [0, 1]


@torch.inference_mode()
def score(source, candidate, key):
    torch.set_num_threads(2)
    digests = check_weights()
    model = lpips.LPIPS(net="squeeze", version="0.1", verbose=False).cpu().eval()
    views = {}
    size = None
    for letter in "abcdefghijkl":
        name = f"sample{letter}"
        reference = load_rgb(source / f"source-{name}.png")
        rendered = load_rgb(candidate / f"{key}-{name}.png")
        if size is None:
            size = reference.shape
        if reference.shape != size or rendered.shape != size:
            raise ValueError(f"Inconsistent image sizes for {name}")
        # normalize=True applies the official [0, 1] to [-1, 1] conversion.
        distance = model(reference, rendered, normalize=True).item()
        if not math.isfinite(distance):
            raise ValueError(f"Non-finite distance for {name}")
        views[name] = distance
    return {
        "key": key,
        "metric": "LPIPS",
        "version": "0.1",
        "backbone": "SqueezeNet 1.1",
        "lower_is_better": True,
        "device": "cpu",
        "crop": [size[3], size[2]],
        "packages": {
            name: version(name)
            for name in ("lpips", "torch", "torchvision", "pillow", "numpy", "scipy")
        },
        "weights_sha256": digests,
        "views": views,
        "mean": statistics.fmean(views.values()),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("source", type=Path, help="Folder containing source-sample[a-l].png")
    parser.add_argument("candidate", type=Path, help="Folder containing KEY-sample[a-l].png")
    parser.add_argument("key")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error(f"Choose a fresh output path. {args.output} already exists.")
    result = score(args.source, args.candidate, args.key)
    with args.output.open("x") as out:
        json.dump(result, out, indent=2, allow_nan=False)
        out.write("\n")
    print(f"{args.key} LPIPS-Squeeze v0.1 over 12 frames = {result['mean']:.6f}")
