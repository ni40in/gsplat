"""From the project root, pass an msplat benchmark folder and a new output folder."""

import argparse
import base64
import io
import json
import shutil
import sys
import zipfile
from pathlib import Path

import numpy as np


def strip_normals(source, target):
    with source.open("rb") as src, target.open("xb") as dst:
        header, end, _ = src.read(4096).partition(b"end_header\n")
        lines = header.splitlines(keepends=True)
        elements = [s for s in lines if s.startswith(b"element ")]
        props = [s for s in lines if s.startswith(b"property ")]
        normals = [b"property float " + name + b"\n" for name in (b"nx", b"ny", b"nz")]
        if (
            not end
            or lines[:2] != [b"ply\n", b"format binary_little_endian 1.0\n"]
            or len(elements) != 1
            or not elements[0].startswith(b"element vertex ")
            or len(props) != 62
            or len(set(props)) != 62
            or not all(s.startswith(b"property float ") for s in props)
            or not set(normals).issubset(props)
        ):
            raise ValueError("Expected one binary little-endian SH3 vertex table with normals")
        n = int(elements[0].split()[2])
        offset = len(header) + len(end)
        if n <= 0 or source.stat().st_size != offset + n * 62 * 4:
            raise ValueError("Invalid vertex count or PLY size")
        src.seek(offset)
        dst.writelines(s for s in lines if s not in normals)
        dst.write(end)
        remove = [props.index(s) for s in normals]
        for i in range(0, n, 65536):
            block = np.fromfile(src, "<u4", min(n - i, 65536) * 62).reshape(-1, 62)
            if np.any(block.view("<f4")[:, remove] != 0):
                raise ValueError("Refusing to discard nonzero normals")
            np.delete(block, remove, axis=1).tofile(dst)
    return n


def main():
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from check_master import verify
    from import_scene import verify_viewer

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("benchmark", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source, job = args.benchmark / "exports", args.output
    job.mkdir()
    out = job / "exports"
    out.mkdir()
    ply, html = out / "scene.ply", out / "scene.html"
    n = strip_normals(source / ply.name, ply)
    shutil.copyfile(source / html.name, html)
    verify_viewer(html)
    payload = (
        html.read_bytes()
        .split(b'"contentUrl":"data:application/octet-stream;base64,', 1)[1]
        .split(b'"', 1)[0]
    )
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(payload, validate=True))) as archive:
        if archive.testzip() or json.loads(archive.read("meta.json"))["count"] != n:
            raise ValueError("Embedded model CRC or count mismatch")
    info = dict(gaussians=n, ply_bytes=ply.stat().st_size, html_bytes=html.stat().st_size)
    if (args.benchmark / "result.json").is_file():
        info["benchmark"] = json.loads((args.benchmark / "result.json").read_text())
    (job / "run.json").write_text(json.dumps(info, indent=2) + "\n")
    verify(job)


if __name__ == "__main__":
    main()
