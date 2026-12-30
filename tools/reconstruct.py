"""Use Splat Local's native frame selection and pycolmap stages without an HTTP server."""
import argparse, dataclasses, datetime, json, os, platform, shutil, subprocess, sys, time
from pathlib import Path
from importlib.metadata import version

if __package__:
    from .reuse_cameras import reuse_cameras
    from .training_profiles import CAMERA_PRESETS, DEFAULT, METAL_STEPS, trainer_info
else:
    from reuse_cameras import reuse_cameras
    from training_profiles import CAMERA_PRESETS, DEFAULT, METAL_STEPS, trainer_info

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'splat-local-main'
# Upstream revision of the bundled source, recorded for camera reuse checks.
SPLAT_LOCAL_REVISION = '1b6ac89c4240f78513a5c50d8081e099c16c6367'
sys.path.insert(0, str(APP))
from server.pipeline import Job
from server.presets import PRESETS, Preset
from server.stages import frames, poses_colmap

DRAFT = Preset(frames=48, max_resolution=960, total_steps=2000,
               growth_stop=1200, max_splats=500_000, export_every=250)
QUICK = Preset(frames=100, max_resolution=1280, total_steps=2000,
               growth_stop=1400, max_splats=900_000, export_every=500)
PRESETS.update(draft=DRAFT, quick=QUICK)
SHORT = {
    'instant': dataclasses.replace(DRAFT, total_steps=1000, growth_stop=600),
    'enhanced': dataclasses.replace(PRESETS['preview'], total_steps=5000, growth_stop=3500),
}

def profile_settings(preset):
    base = SHORT.get(preset, PRESETS[CAMERA_PRESETS[preset]])
    if preset in METAL_STEPS:
        return dict(frames=base.frames, max_resolution=base.max_resolution,
                    total_steps=METAL_STEPS[preset])
    return dataclasses.asdict(base)


def attached_process(job, cmd):
    # The import worker already owns a detached process group. Keep Sharp
    # Frames, its ffmpeg children and the uniform fallback in that group.
    job.check_cancelled()
    return subprocess.run(cmd, check=True)

def write(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2) + '\n')
    tmp.replace(path)

class LoggedJob(Job):
    def update(self, **fields):
        super().update(**fields)
        if 'message' in fields:
            print(datetime.datetime.now().astimezone().isoformat(timespec='seconds'), fields['message'], flush=True)
        write(self.work / 'status.json', self.snapshot()[0])

def retry_registration(job, video, info, failure):
    """Retry a sparse video import once with a fresh, denser COLMAP database."""
    work = job.work
    duration = frames._ffprobe_duration(video)
    count = len(list((work/'frames').glob('*.jpg')))
    # Only retry when the first selection was sparser than two views per
    # second. Spread the bounded sample over the full length, including the end.
    if not count or duration <= count / 2:
        raise failure
    fps = min(5.0, 600 / duration)
    edge = max(1280, job.preset.max_resolution)
    if shutil.disk_usage(work).free < 3_000_000_000:
        raise RuntimeError(f'{failure} Free 3 GB for a denser retry.') from failure
    first = work/'first-attempt'
    first.mkdir()
    for folder in ('frames', 'colmap'):
        (work/folder).rename(first/folder)
    info['recovery'] = dict(first_error=str(failure), first_frames=count, duration=duration,
                            fps=fps, max_edge=edge)
    write(work/'run.json', info)
    job.update(stage='frames', progress=0, frames=None,
               message=f'{failure} Retrying with closer views at {fps:.2f} fps.')
    out = work/'frames'
    out.mkdir()
    scale = (f"scale=w='min(iw,{edge})':h='min(ih,{edge})':force_original_aspect_ratio=decrease"
             ":force_divisible_by=2:flags=lanczos")
    frames.run_subprocess(job, [
        'ffmpeg', '-nostdin', '-v', 'error', '-i', str(video), '-map', '0:V:0',
        '-vf', f'fps={fps},{scale}', '-frames:v', '600', '-q:v', '1', str(out/'frame_%05d.jpg'),
    ])
    n = len(list(out.glob('*.jpg')))
    if n <= count:
        raise poses_colmap.InsufficientRegistration(f'{failure} No additional frames were available.')
    info['recovery']['frames'] = n
    write(work/'run.json', info)
    job.update(stage='poses', progress=0, frames={'count': n},
               message=f'Retrying camera recovery with {n} frames')
    poses_colmap.run(job, work, job.preset, dense=True)

def recover_poses(job, video, info):
    try:
        poses_colmap.run(job, job.work, job.preset)
    except poses_colmap.InsufficientRegistration as failure:
        retry_registration(job, video, info, failure)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video', type=Path)
    parser.add_argument('work', type=Path)
    parser.add_argument('preset', choices=CAMERA_PRESETS, nargs='?', default=DEFAULT)
    parser.add_argument('--resume-poses', action='store_true')
    parser.add_argument('--attached', action='store_true', help='Keep frame selection in the caller’s process group')
    args = parser.parse_args()
    video = args.video.resolve(strict=True)
    if args.attached:
        frames.run_subprocess = attached_process
    trainer = trainer_info(args.preset, APP)
    job = LoggedJob(args.work.name, CAMERA_PRESETS[args.preset], 'colmap')
    job.work = work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    if not args.resume_poses:
        (work / ('input' + video.suffix)).symlink_to(video)
    os.environ['SPLAT_OFFLINE'] = '1'
    info = dict(video=str(video), preset=args.preset, settings=profile_settings(args.preset),
                mapper=os.environ.get('SPLAT_MAPPER','auto'), start=time.time(), mac=platform.mac_ver()[0],
                python=sys.version, versions={key:version(key) for key in ('pycolmap','numpy','sharp-frames','Pillow')},
                splat_local=SPLAT_LOCAL_REVISION,
                elapsed_s={}, **trainer)
    if args.resume_poses:
        original = json.loads((work/'run.json').read_text())
        if any(info[k] != original[k] for k in ('video','preset','mapper')):
            raise RuntimeError('Input, preset or mapper differs from the original job')
        info = original
        job.state.update(json.loads((work/'status.json').read_text()))
        if job.state['stage'] != 'poses':
            raise RuntimeError('Only a job interrupted during poses can be resumed')
    info.update(pairing='sequential', overlap=20, loop_detection=False)
    write(work/'run.json',info)
    reused = args.attached and not args.resume_poses and reuse_cameras(job, video, info)
    if reused:
        write(work/'run.json', info)
    stages = [] if reused else [('frames',frames), ('poses',poses_colmap)]
    for name, stage in stages:
        if name == 'frames' and args.resume_poses:
            continue
        job.update(stage=name,progress=0,message=f'Starting {name}')
        t = time.monotonic()
        if name == 'poses' and args.resume_poses and 'recovery' in info:
            poses_colmap.run(job, work, job.preset, dense=True)
        elif name == 'poses' and args.attached and not args.resume_poses:
            try:
                recover_poses(job, video, info)
            except poses_colmap.InsufficientRegistration as exc:
                raise RuntimeError(f'{exc} Try a shorter continuous section or the wider lens.') from exc
        else:
            stage.run(job, work, job.preset)
        info['elapsed_s'][name] = time.monotonic()-t
        write(work/'run.json',info)
    import pycolmap
    recon = pycolmap.Reconstruction(work/'colmap/sparse/0')
    if reused:
        poses_colmap.write_sparse_ply(work/'sparse.ply', recon)
    metrics = poses_colmap.gate_metrics(recon, len(list((work/'frames').glob('*.jpg'))))
    print(metrics, flush=True)
    write(work/'metrics.json',metrics)
    job.update(stage='reconstructed', message='Ready to train')

if __name__ == '__main__':
    main()
