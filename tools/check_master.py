"""Verify the binary Brush / splat-transform master against its Gaussian schema."""
import argparse, json, hashlib
from pathlib import Path
import numpy as np

def verify(job):
    path = job/'exports/scene.ply'
    data = json.loads((job/'run.json').read_text())
    with path.open('rb') as f:
        header = f.read(4096).split(b'end_header\n',1)[0].decode('ascii')
        n = int(header.split('element vertex ')[1].splitlines()[0])
        fields = [line.split()[2] for line in header.splitlines() if line.startswith('property float ')]
        offset = len(header) + len(b'end_header\n')
        expected = set(['x','y','z','opacity'] + [f'{key}_{i}' for key,count in
                      [('scale',3),('rot',4),('f_dc',3),('f_rest',45)] for i in range(count)])
        if 'format binary_little_endian 1.0' not in header or set(fields) != expected or len(fields) != len(expected):
            raise ValueError(f'Unexpected master schema for {path}')
        if n <= 0 or n != data['gaussians'] or offset + 4*n*len(fields) != path.stat().st_size:
            raise ValueError('Master file size or point count mismatch')
        f.seek(offset)
        for start in range(0,n,65536):
            records=np.fromfile(f,dtype='<f4',count=min(n-start,65536)*len(fields)).reshape(-1,len(fields))
            if not np.all(np.isfinite(records)):
                raise ValueError('Nonfinite Gaussian parameter')
            quat = records[:,[fields.index(f'rot_{i}') for i in range(4)]]
            if np.any(np.linalg.norm(quat,axis=1)<1e-8):
                raise ValueError('Degenerate rotation')
    print(f'{job.name}   {n:,} Gaussians   {len(fields)} finite attributes each   {path.stat().st_size:,} bytes')
    with (job/'exports.sha256').open('w') as manifest:
        for file in [path,path.with_suffix('.html')]:
            with file.open('rb') as f:
                digest=hashlib.file_digest(f,'sha256').hexdigest()
            print(digest, ' '+str(file.relative_to(job)), file=manifest)

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('jobs',type=Path,nargs='+')
    for job in parser.parse_args().jobs:
        verify(job)
