"""Export, test and score this capture's portable HTML. Never overwrites an existing viewer."""
import argparse, json, subprocess, sys, time
from pathlib import Path
from reconstruct import ROOT, write
from training_profiles import viewer_command

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('job',type=Path)
    args = parser.parse_args()
    job = args.job.resolve(strict=True)
    info = json.loads((job/'run.json').read_text())
    status = json.loads((job/'status.json').read_text())
    ply = job/'exports/scene.ply'
    viewer = job/'exports/scene.html'
    shots = job/'checks'
    if not ply.is_file() or status['stage'] not in ('trained','export','testing'):
        raise RuntimeError('A completed training run is required')
    def stage(key, text):
        print(text, flush=True)
        status.update(stage=key, message=text)
        write(job/'status.json',status)
    if not viewer.exists():
        stage('export','Creating the self-contained HTML viewer')
        subprocess.run([sys.executable,ROOT/'tools/camera.py',job],check=True)
        start = time.monotonic()
        subprocess.run(viewer_command(ply,viewer,job/'camera.json',info['preset']),check=True)
        info['elapsed_s']['html_export'] = time.monotonic()-start
        info['html_bytes'] = viewer.stat().st_size
        info['viewer_ready'] = time.time()
        info['node'] = subprocess.check_output(['node','--version'],text=True).strip()
        info['splat_transform'] = json.loads((ROOT/'.viewer/node_modules/@playcanvas/splat-transform/package.json').read_text())['version']
        write(job/'run.json',info)
    stage('testing','Checking the HTML in an offline Chrome session')
    if shots.exists():
        shots = job/('checks-'+time.strftime('%Y%m%d-%H%M%S'))
    start = time.monotonic()
    subprocess.run(['node',ROOT/'.viewer/check.mjs',viewer,shots,'640','1144',job/'views.json'],check=True)
    subprocess.run([sys.executable,ROOT/'tools/assess.py',job,shots],check=True)
    info['elapsed_s']['checks'] = time.monotonic()-start
    info['checks'] = str(shots)
    write(job/'run.json',info)
    status['artifacts'] = [str(ply),str(viewer)]
    stage('done',f'Verified offline viewer at {viewer}')

if __name__ == '__main__':
    main()
