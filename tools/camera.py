"""Pick an actual, matched camera for a local PlayCanvas viewer."""
import argparse, json, math
from pathlib import Path
import numpy as np
import pycolmap

def opening_camera(recon, im):
    pose = im.cam_from_world()
    depths = np.array([(pose * recon.point3D(p.point3D_id).xyz)[2]
                       for p in im.points2D if p.has_point3D()])
    visible = depths[np.isfinite(depths) & (depths > 0)]
    if not visible.size:
        raise ValueError(f'No visible landmarks for {im.name}')
    depth = float(np.median(visible))
    return view_at_depth(recon, im, depth)


def view_at_depth(recon, im, depth):
    """Express a COLMAP pose and positive focus distance in the viewer convention."""
    camera = recon.camera(im.camera_id)
    matrix = im.cam_from_world().rotation.matrix()
    convert = np.array([-1., -1., 1.])
    center = im.projection_center()
    fov = math.degrees(2*math.atan(max(camera.width,camera.height)/(2*camera.mean_focal_length())))
    return dict(file=im.name,
                position=(center*convert).tolist(), up=(-matrix[1]*convert).tolist(),
                target=((center+depth*matrix[2])*convert).tolist(), fov=fov,
                original_size=[camera.width, camera.height], focal=camera.mean_focal_length(),
                depth=depth)

def middle_camera(recon):
    # Both extraction paths use zero-padded names in capture order. The
    # undistorted model may omit frames that did not register.
    images = sorted((im for im in recon.images.values() if im.has_pose), key=lambda im: im.name)
    middle = (len(images)-1)/2
    for i in sorted(range(len(images)), key=lambda i: abs(i-middle)):
        try:
            return opening_camera(recon, images[i])
        except ValueError:
            continue
    raise ValueError('No registered camera has visible landmarks. Try a slower pass with more overlap.')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    options = parser.add_mutually_exclusive_group()
    options.add_argument('--index', type=int, default=274, help='Preferred zero-based index in wide.mov')
    options.add_argument('--middle', action='store_true', help='Use the middle registered view without a frame audit')
    args = parser.parse_args()
    work = args.work
    recon = pycolmap.Reconstruction(work/'dataset/sparse')
    if args.middle:
        data = middle_camera(recon)
    else:
        images = {im.name: im for im in recon.images.values()}
        audit = json.loads((work/'frame-audit.json').read_text())
        row = min((entry for entry in audit['selected'] if entry['file'] in images),
                  key=lambda r: abs(r['source_index']-args.index))
        data = opening_camera(recon, images[row['file']])
        data.update(source_index=row['source_index'], seconds=row['seconds'])
    (work/'camera.json').write_text(json.dumps(data,indent=2,allow_nan=False)+'\n')
    print(json.dumps(data))
    if args.middle:
        return
    # Match the viewer's leveling transform, then aim alternate views down real camera rays.
    # The viewer supports pitch and yaw. assess.py accounts for any remaining camera roll.
    convert = np.array([-1., -1., 1.])
    depth, fov = data['depth'], data['fov']
    x,y,z = data['up']
    c,s = np.cos(np.arctan2(-z,y)), np.sin(np.arctan2(-z,y))
    level = np.array([[np.hypot(y,z),-x,0],[x,np.hypot(y,z),0],[0,0,1]]) @ np.array(
        [[1,0,0],[0,c,-s],[0,s,c]]) @ np.diag(convert)
    views = {}
    for label, index in [('initial',row['source_index']),('left',38),('midleft',146),
                         ('midright',386),('right',566)]:
        match = min((entry for entry in audit['selected'] if entry['file'] in images),
                    key=lambda r: abs(r['source_index']-index))
        pic = images[match['file']]
        rotation = level @ pic.cam_from_world().rotation.matrix().T
        dx,dy,dz = rotation[:,2]
        angles = [math.degrees(math.asin(dy)),math.degrees(math.atan2(-dx,-dz)),0]
        state = dict(position=(level@pic.projection_center()).tolist(),angles=angles,
                     distance=float(depth), fov=fov, mode='fly')
        views[label] = dict(state=state, basis=rotation.tolist(), file=pic.name,
                            source_index=match['source_index'], seconds=match['seconds'])
    (work/'views.json').write_text(json.dumps(views,indent=2)+'\n')

if __name__ == '__main__':
    main()
