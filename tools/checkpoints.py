"""Publish complete Brush checkpoints and honour explicit save-and-finish requests."""

import json
import os
import subprocess
import time

# Brush exports degree-three SH checkpoints as tightly packed float32 vertices.
FIELDS = {"x", "y", "z", "opacity"} | {
    f"{key}_{i}"
    for key, n in (("scale", 3), ("rot", 4), ("f_dc", 3), ("f_rest", 45))
    for i in range(n)
}


def checkpoint_path(work, step, total):
    return work / "checkpoints" / f"export_{step:0{len(str(total))}d}.ply"


def complete(path):
    """Return a vertex count only once both the header and payload are present."""
    if path.is_symlink() or path.parent.is_symlink() or not path.is_file():
        return 0
    try:
        with path.open("rb") as stream:
            head, end, _ = stream.read(4096).partition(b"end_header\n")
            size = os.fstat(stream.fileno()).st_size
    except OSError:
        return 0
    if not end:
        return 0
    lines = head.decode("ascii", errors="replace").splitlines()
    if lines[:2] != ["ply", "format binary_little_endian 1.0"]:
        return 0
    elements = [s for s in lines if s.startswith("element ")]
    if len(elements) != 1 or not elements[0].startswith("element vertex "):
        return 0
    n = elements[0].removeprefix("element vertex ")
    fields = [s.removeprefix("property float ") for s in lines if s.startswith("property ")]
    if not n.isdecimal() or len(fields) != len(FIELDS) or set(fields) != FIELDS:
        return 0
    count = int(n)
    return count if size == len(head) + len(end) + count * 4 * len(fields) else 0


def choice(work, total, stride, published, closing):
    # The server atomically links the requested step to this name. Close the
    # selection window with the same exclusive operation on natural completion.
    decision = work / "finish-request.json"
    if closing and not decision.exists():
        try:
            with decision.open("x") as f:
                json.dump({"step": total}, f)
        except FileExistsError:
            pass
    if decision.is_symlink() or not decision.is_file():
        return None
    # A broken request must never cut a training run short.
    try:
        if decision.stat().st_size > 256:
            return None
        request = json.loads(decision.read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(request, dict) or set(request) != {"step"}:
        return None
    step = request["step"]
    if type(step) is not int or not 0 < step <= published or step >= total or step % stride:
        return None
    path = checkpoint_path(work, step, total)
    return step if complete(path) else None


def stop_child(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def monitor(proc, work, settings, report, started):
    """Return the chosen checkpoint step. Never signal the server or its group."""
    total, stride = settings["total_steps"], settings["export_every"]
    published = 0
    try:
        while True:
            closing = proc.poll() is not None
            if closing and proc.returncode:
                raise RuntimeError("Brush did not complete. Check brush.log")
            selected = choice(work, total, stride, published, closing)
            if selected:
                print(f"Saving checkpoint {selected}/{total}", flush=True)
                stop_child(proc)
                return selected
            if closing:
                if not complete(checkpoint_path(work, total, total)):
                    raise RuntimeError("Final Brush checkpoint is missing or incomplete")
                return total
            # Exports are sequential. A partially written file will be retried
            # on the next poll and never replaces an earlier usable result.
            while published + stride < total:
                step = published + stride
                count = complete(checkpoint_path(work, step, total))
                if not count:
                    break
                published = step
                print(f"{time.monotonic() - started:.1f}s: step {step}/{total}", flush=True)
                report(dict(step=step, total=total, gaussians=count))
            time.sleep(1)
    finally:
        stop_child(proc)
