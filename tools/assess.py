"""Measure the offline HTML against original video frames. All data stays local."""
import argparse, json, math, subprocess
from pathlib import Path
import cv2 as cv
import numpy as np
import pycolmap

cv.setNumThreads(2)
W, H = 576, 1024
MARGIN = 0.1

def ssim(a,b):
    # Standard local luminance SSIM, 11x11 Gaussian with sigma 1.5.
    a,b = [cv.cvtColor(p,cv.COLOR_BGR2GRAY).astype(np.float32) for p in (a,b)]
    blur = lambda x: cv.GaussianBlur(x,(11,11),1.5)
    x,y = blur(a),blur(b)
    v,w,c = blur(a*a)-x*x,blur(b*b)-y*y,blur(a*b)-x*y
    num = (2*x*y+6.5025)*(2*c+58.5225)
    den = (x*x+y*y+6.5025)*(v+w+58.5225)
    return float((num/den)[5:-5,5:-5].mean())

def inspect(im):
    gray = cv.cvtColor(im,cv.COLOR_BGR2GRAY)
    mask = (im.max(axis=2) < 8).astype(np.uint8)
    components = cv.connectedComponentsWithStats(mask,connectivity=8)[2][1:,cv.CC_STAT_AREA]
    return dict(mean_luma=round(float(gray.mean()),2),
                near_black_pct=round(float(mask.mean()*100),3),
                largest_near_black_pct=round(float(max(components,default=0)*100/mask.size),3),
                laplacian_variance=round(float(cv.Laplacian(gray,cv.CV_32F).var()),2))

def load_sources(video, indices):
    indices = sorted(set(indices))
    select = '+'.join(f'eq(n\\,{n})' for n in indices)
    frames = subprocess.check_output(['ffmpeg','-loglevel','error','-threads','3','-i',video,
        '-vf',f'select={select},scale={W}:{H}:flags=area','-fps_mode','passthrough',
        '-pix_fmt','bgr24','-f','rawvideo','-'])
    return dict(zip(indices,np.frombuffer(frames,np.uint8).reshape((len(indices),H,W,3))))

def quality(work,shots):
    report=json.loads((shots/'report.json').read_text())
    if report['errors'] or not report['offline']:
        raise RuntimeError('Browser check failed')
    views=json.loads((work/'views.json').read_text())
    video=json.loads((work/'run.json').read_text())['video']
    source=load_sources(video,[v['source_index'] for v in views.values()])
    model=pycolmap.Reconstruction(work/'colmap/sparse/0')
    camera=next(iter(model.cameras.values()))
    if camera.model.name!='SIMPLE_RADIAL':
        raise ValueError('This check is for SIMPLE_RADIAL')
    f,cx,cy,k=camera.params
    K=np.array([[f,0,cx],[0,f,cy],[0,0,1.]])
    # Project the original distorted pixel centers onto each actual screenshot,
    # including the viewer's roll correction, before comparing the same central crop.
    y,x=np.mgrid[:H,:W]
    raw=np.stack([(x+.5)*camera.width/W,(y+.5)*camera.height/H],-1)
    rays=cv.undistortPoints(raw.reshape(-1,1,2),K,np.array([k,0.,0.,0.])).reshape(H,W,2)
    rays=np.concatenate([rays,np.ones((H,W,1))],axis=2)
    crop=np.s_[int(H*MARGIN):-int(H*MARGIN),int(W*MARGIN):-int(W*MARGIN)]
    rows=[]
    checks={}
    for name in ['left','midleft','initial','midright','right']:
        view=views[name]
        ref=source[view['source_index']]
        pose=report['poses'][name]
        shot=cv.imread(str(shots/(name+'.png')))
        h,w=shot.shape[:2]
        if np.linalg.norm(np.array(pose['position'])-view['state']['position'])>.001:
            raise RuntimeError(f'{name} camera has not settled')
        turn=np.array(pose['axes'])@np.array(view['basis'])
        projected=rays@turn.T
        focal=max(h,w)*.5/math.tan(math.radians(pose['fov']*.5))
        xy=(projected[:,:,:2]/projected[:,:,2:]*focal+np.array([w/2-.5,h/2-.5])).astype(np.float32)
        if (xy[crop]<0).any() or (xy[crop]>np.array([w-1,h-1])).any():
            raise RuntimeError(f'{name} crop falls outside viewer')
        rendered=cv.remap(shot,xy,None,cv.INTER_LINEAR)
        ref,rendered=ref[crop],rendered[crop]
        checks[name]=dict(source_index=view['source_index'],seconds=view['seconds'],
                          psnr_db=round(cv.PSNR(ref,rendered),2), luma_ssim=round(ssim(ref,rendered),4),
                          source=inspect(ref),html=inspect(rendered))
        cv.imwrite(str(shots/(name+'-aligned.png')),rendered)
        cv.imwrite(str(shots/(name+'-source.png')),ref)
        rows.append(np.hstack([ref,rendered]))
    off={}
    for name in ['initial','offset','above']:
        shot=cv.imread(str(shots/(name+'.png')))
        off[name]=inspect(shot)
    data=dict(views=checks, movement=off,mean_psnr_db=round(float(np.mean([v['psnr_db'] for v in checks.values()])),2),
              mean_luma_ssim=round(float(np.mean([v['luma_ssim'] for v in checks.values()])),4),
              notes=['In-sample checks on the compressed interactive HTML. Higher values indicate closer agreement.',
                     'Five original video frames at 576 x 1024, compared over the central 462 x 820 after projection.',
                     'Movement measures the whole viewer. Offset moves the eye 3% of focus distance right, above moves it 5% up.',
                     'Near-black regions can be actual shadows. Sharpness also varies with noise and surface detail.'])
    (shots/'quality.json').write_text(json.dumps(data,indent=2)+'\n')
    cv.imwrite(str(shots/'source-vs-viewer.jpg'),np.vstack(rows),[cv.IMWRITE_JPEG_QUALITY,94])
    print(json.dumps(data,indent=2))
    if data['mean_luma_ssim']<.4:
        raise RuntimeError('Low image similarity. Check the browser renders and camera transforms.')

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('shots', type=Path)
    args=parser.parse_args()
    quality(args.work,args.shots)
