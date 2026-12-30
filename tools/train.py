"""Train the chosen scene profile and produce the standard Gaussian master."""
import argparse, json, shlex, subprocess, time
from pathlib import Path

if __package__:
    from .reconstruct import APP, ROOT, write
    from .training_profiles import METAL_STEPS
    from .checkpoints import checkpoint_path, monitor
else:
    from reconstruct import APP, ROOT, write
    from training_profiles import METAL_STEPS
    from checkpoints import checkpoint_path, monitor

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    work = args.work.resolve(strict=True)
    info = json.loads((work/'run.json').read_text())
    status = json.loads((work/'status.json').read_text())
    preset = info['settings']
    images = list((work/'dataset/images').glob('*.jpg'))
    if len(images) != json.loads((work/'metrics.json').read_text())['registered']:
        raise RuntimeError('The undistorted images and registered cameras do not match')
    if info['preset'] in METAL_STEPS:
        if __package__:
            from .msplat_train import train
        else:
            from msplat_train import train
        return train(work, info, status)
    checkpoints = work/'checkpoints'
    checkpoints.mkdir()
    cmd = [str(APP/'vendor/brush'), str(work/'dataset'),
           '--total-steps', str(preset['total_steps']), '--max-splats', str(preset['max_splats']),
           '--sh-degree', '3', '--max-resolution', str(preset['max_resolution']),
           # Extra views used to recover long videos must not reduce the number
           # of refinement cycles available before the preset stops growing.
           '--refine-every', str(min(len(images), preset['frames'])), '--growth-stop-iter', str(preset['growth_stop']),
           '--export-every', str(preset['export_every']), '--export-path', str(checkpoints),
           '--export-name', 'export_{iter}.ply']
    info['train_command'] = shlex.join(cmd)
    print(info['train_command'], flush=True)
    write(work/'run.json',info)
    status.update(stage='train', message='Training', progress=0)
    write(work/'status.json', status)
    start = time.monotonic()
    def report(checkpoint):
        step, total = checkpoint['step'], checkpoint['total']
        status.update(progress=step / total, message=f'Step {step}', checkpoint=checkpoint)
        write(work/'status.json', status)

    try:
        with (work/'brush.log').open('wb') as log:
            proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, cwd=work)
            step = monitor(proc, work, preset, report, start)
    except Exception:
        status.pop('checkpoint', None)
        status.update(stage='error', message='Check brush.log and training.log')
        write(work/'status.json', status)
        raise
    status.pop('checkpoint', None)
    status.update(stage='trained', message=f'Preparing Brush step {step:,}', progress=1)
    write(work/'status.json',status)
    info['elapsed_s']['train'] = time.monotonic()-start
    total = preset['total_steps']
    if step != total:
        info['early_finish'] = dict(step=step, total=total)
    write(work/'run.json',info)
    master = checkpoint_path(work, step, total)
    if info['preset'] == 'detail' and step == total:
        if __package__:
            from .refine_scene import refine
        else:
            from refine_scene import refine
        master = refine(work, info, status, master)
        write(work/'run.json',info)
    out = work/'exports'
    out.mkdir(exist_ok=True)
    tool = ROOT/'.viewer/node_modules/.bin/splat-transform'
    start = time.monotonic()
    try:
        subprocess.run([tool, '--no-tty', master, '--filter-nan', out/'scene.ply'], check=True)
    except (OSError, subprocess.SubprocessError):
        status.update(stage='error', message='PLY export failed. Check training.log')
        write(work/'status.json',status)
        raise
    info['elapsed_s']['ply_export'] = time.monotonic()-start
    info['ply_bytes'] = (out/'scene.ply').stat().st_size
    with (out/'scene.ply').open('rb') as f:
        header = f.read(4096).split(b'end_header')[0].decode('ascii')
        info['gaussians'] = int(header.split('element vertex ')[1].splitlines()[0])
    write(work/'run.json',info)
    status.update(stage='trained', message='PLY ready', progress=1)
    write(work/'status.json',status)
    print(json.dumps(info,indent=2))

if __name__ == '__main__':
    main()
