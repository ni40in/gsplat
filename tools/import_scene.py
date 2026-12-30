"""Build a local Photography scene in a fresh job prepared by the viewer."""
import argparse
import base64
import json
import math
import mmap
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time

if __package__:
    from .training_profiles import CAMERA_PRESETS, DEFAULT, METAL_STEPS, viewer_command
else:
    from training_profiles import CAMERA_PRESETS, DEFAULT, METAL_STEPS, viewer_command


TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
APP = ROOT / 'splat-local-main'
TRANSFORM = ROOT / '.viewer/node_modules/.bin/splat-transform'


def write(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2, allow_nan=False) + '\n')
    tmp.replace(path)


def check_training_tools(preset, *, video=False):
    executables = [TRANSFORM, TOOLS / 'export-viewer.sh']
    if preset not in METAL_STEPS:
        executables.append(APP / 'vendor/brush')
    for path in executables:
        if not os.access(path, os.X_OK):
            raise RuntimeError(f'Missing executable {path.name}. Check Local setup in README.md.')
    tools = ('ffmpeg', 'ffprobe', 'node', 'python3') if video else ('node', 'python3')
    for tool in tools:
        if not shutil.which(tool):
            raise RuntimeError(f'Install {tool} and restart the local viewer.')


def preflight(video, work, preset):
    if not video.is_file() or video.suffix.lower() not in ('.mov', '.mp4'):
        raise ValueError('Choose a local MOV or MP4 video.')
    if any((work / name).exists() for name in ('run.json', 'frames', 'exports')):
        raise ValueError('This job already has processing data. Start a fresh import.')
    check_training_tools(preset, video=True)
    if 'SPLAT_OFFLINE' not in (APP / 'server/stages/poses_colmap.py').read_text():
        raise RuntimeError('Restore the bundled poses_colmap.py with offline mode before processing a video.')
    # Require an actual local QuickTime/MP4 stream before passing it on to
    # the native frame selector. A file extension alone cannot identify it.
    result = subprocess.run([
        'ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
        '-select_streams', 'V:0', '-show_entries', 'stream=width,height:format=duration',
        '-of', 'json', str(video)
    ], capture_output=True, text=True, timeout=60)
    if result.returncode:
        print(result.stderr, file=sys.stderr)
        raise ValueError('Cannot read this MOV or MP4. Choose a complete, playable camera recording.')
    info = json.loads(result.stdout)
    streams = info.get('streams', [])
    duration = float(info.get('format', {}).get('duration', 0))
    if not streams or not streams[0].get('width') or not math.isfinite(duration) or duration <= 0:
        raise ValueError('Choose a MOV or MP4 with a video track and a readable duration.')


def verify_viewer(path):
    # The pinned exporter embeds a single SOG ZIP. Check both ends of that
    # archive without decoding the entire model into another memory buffer.
    prefix = b'"contentUrl":"data:application/octet-stream;base64,'
    with path.open('rb') as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        start = data.find(prefix)
        if start < 0 or not data[-64:].rstrip().endswith(b'</html>'):
            raise ValueError('Incomplete offline viewer. Check export.log and available disk space.')
        start += len(prefix)
        end = data.find(b'"', start)
        if (end - start < 40 or (end - start) % 4 or
                not base64.b64decode(data[start:start+12], validate=True).startswith(b'PK\x03\x04') or
                b'PK\x05\x06' not in base64.b64decode(data[end-40:end], validate=True)):
            raise ValueError('The viewer contains an incomplete scene archive. Check export.log.')


class Cancelled(Exception):
    pass


class Import:
    def __init__(self, work):
        self.work = work
        self.cancelled = False

    def cancel(self, signum, frame):
        self.cancelled = True

    def check(self):
        if self.cancelled:
            raise Cancelled()

    def status(self, stage, progress, message, **fields):
        write(self.work / 'status.json', dict(stage=stage, progress=progress, message=message, **fields))
        print(stage, message, flush=True)

    def run(self, log, command, hint):
        self.check()
        path = self.work / log
        with path.open('ab') as stream:
            # The server sends SIGTERM to the whole detached process group.
            # Keep the supervisor alive until the stage stops writing status.
            with subprocess.Popen(command, stdout=stream, stderr=subprocess.STDOUT) as child:
                if self.cancelled:  # Cancellation raced child startup.
                    child.terminate()
                code = child.wait()
        self.check()
        if code:
            with path.open('rb') as stream:
                stream.seek(max(0, path.stat().st_size - 2048))
                lines = stream.read().decode(errors='replace').strip().splitlines()
            cause = lines[-1].removeprefix('RuntimeError: ')[:240] if lines else f'Process exited with code {code}.'
            raise RuntimeError(f'{hint} {cause} See {log}.')

    def build(self, video, preset):
        work = self.work
        self.status('frames', 0, 'Checking the source video and local tools')
        preflight(video, work, preset)
        python = [sys.executable, '-u']
        self.run('reconstruction.log',
                 [*python, TOOLS/'reconstruct.py', video, work, preset, '--attached'],
                 'Frame selection or camera recovery failed.')
        self.status('reconstructed', 1, 'Choosing a registered camera near the middle of the recording')
        self.run('export.log', [*python, TOOLS/'camera.py', work, '--middle'],
                 'Cannot choose a starting view.')
        self.train_and_export(preset)

    def train_and_export(self, preset):
        # Both video and calibrated photo jobs provide dataset/, metrics.json and camera.json.
        self.check()
        work = self.work
        python = [sys.executable, '-u']
        engine = 'msplat' if preset in METAL_STEPS else 'Brush'
        self.status('train', 0, f'Preparing {engine} training')
        self.run('training.log', [*python, TOOLS/'train.py', work],
                 f'{engine} training or PLY conversion failed. Check {engine.lower()}.log and available disk space.')

        self.status('export', 0, 'Creating the self-contained viewer')
        start = time.monotonic()
        viewer = work / 'exports/scene.html'
        self.run('export.log', viewer_command(viewer.with_suffix('.ply'), viewer, work/'camera.json', preset),
                 'Cannot export the viewer.')
        info = json.loads((work / 'run.json').read_text())
        info['elapsed_s']['html_export'] = time.monotonic() - start
        info.update(html_bytes=viewer.stat().st_size, viewer_ready=time.time())
        write(work / 'run.json', info)

        self.status('verify', 0, 'Checking the embedded model and Gaussian master')
        verify_viewer(viewer)
        self.run('export.log', [*python, TOOLS/'check_master.py', work],
                 'The master PLY did not pass verification.')
        message = f"Scene ready with {info['gaussians']:,} Gaussians."
        if early := info.get('early_finish'):
            message += f" Saved Brush step {early['step']:,} of {early['total']:,}."
            if preset == 'detail':
                message += ' Skipped the extra refinement pass.'
        lidar = info.get('lidar', {})
        poses = lidar.get('poses', {})
        if poses.get('used'):
            message += (f" Adjusted {poses['adjusted']} camera poses. Median alignment error "
                        f"fell from {poses['before_px']:.1f} to {poses['after_px']:.1f} px.")
        elif poses.get('requested'):
            message += ' Kept the original camera poses. See run.json for details.'
        if lidar.get('gravity_aligned'):
            message += ' Aligned the viewer to gravity.'
        depth = lidar.get('depth', {})
        if depth.get('used'):
            message += f" Checked initial points against {depth['views']} LiDAR depth maps."
        elif depth.get('requested'):
            message += ' Could not verify depth maps. Used the original point cloud.'
        if info.get('msplat', {}).get('tile_overflow'):
            message += ' msplat skipped some splats in dense regions during training. Check fine details in those areas.'
        if info.get('refinement', {}).get('fallback'):
            message += ' Refinement used the registered images because the original frames could not be matched reliably.'
        if 'camera_reuse' in info or 'recovery' in info:
            metrics = json.loads((work / 'metrics.json').read_text())
            if 'camera_reuse' in info:
                message += (f" Reused camera poses for {metrics['registered']} of "
                            f"{info['camera_reuse']['frames']} frames.")
            else:
                message += (f" The retry registered {metrics['registered']} of "
                            f"{info['recovery']['frames']} frames.")
            if metrics['registered_ratio'] < 0.8:
                message += " The scene may cover only part of the recording."
        self.status('done', 1, message, **({'savedStep': early['step']} if early else {}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video', type=Path)
    parser.add_argument('work', type=Path)
    parser.add_argument('preset', choices=CAMERA_PRESETS, nargs='?', default=DEFAULT)
    args = parser.parse_args()
    job = Import(args.work.resolve(strict=True))
    signal.signal(signal.SIGTERM, job.cancel)
    signal.signal(signal.SIGINT, job.cancel)
    os.environ['SPLAT_OFFLINE'] = '1'
    os.environ['PATH'] = '/opt/homebrew/bin:/usr/local/bin:' + os.environ.get('PATH', '')
    try:
        job.build(args.video.absolute(), args.preset)
    except Exception as error:
        if job.cancelled:
            job.status('cancelled', 0, 'Import cancelled')
            return 130
        job.status('error', 0, str(error) or type(error).__name__)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
