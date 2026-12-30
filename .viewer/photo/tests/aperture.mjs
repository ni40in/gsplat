// Run with the companion server up. The tab loads local High and isolates the
// sample integration from the interactive lens and any selected film.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {samplePupil} from '../aperture.mjs';

for (const shape of ['disc','hexagon','oval']) {
  const pupil=samplePupil(64,shape), expected=shape==='oval'?[.25,1]:[.25,.25];
  assert.deepEqual(pupil,samplePupil(64,shape));
  assert.equal(pupil.length,64);
  for (const axis of [0,1]) {
    const mean=pupil.reduce((total,p)=>total+p[axis],0)/64;
    const variance=pupil.reduce((total,p)=>total+p[axis]**2,0)/64;
    assert.equal(mean,0);
    assert.ok(Math.abs(variance-expected[axis])<.01);
  }
}
assert.throws(()=>samplePupil(0,'hexagon'));
assert.throws(()=>samplePupil(12,'bad'));
const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
try {
  const page=await browser.newPage({viewport:{width:480,height:600}});
  const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(origin+'/app.mjs',r=>r.fulfill({contentType:'text/javascript',body:''}));
  await page.goto(origin+'/High');
  await page.waitForFunction(()=>window.photoRig);
  await page.waitForTimeout(500);
  const data=await page.evaluate(async()=>{
    const {applyAperture,aperture}=await import('/aperture.mjs');
    const rig=window.photoRig, cam=rig.camera, device=rig.app.graphicsDevice;
    const base=cam.camera.camera.projectionOffset.clone(), pose=rig.readPose();
    const world=await rig.viewer.picker.pick(.32,.43);
    const offset=world.clone().sub(cam.getPosition());
    const F=cam.forward.dot(offset);
    pose.focus={F,q:0,locked:false,target:null};
    const far=cam.getPosition().clone().add(offset.mulScalar(2));
    const project=p=>{
      const eye=cam.getWorldTransform().clone().invert().transformPoint(p);
      const m=cam.camera.projectionMatrix.data;
      return [(m[0]*eye.x/(-eye.z)-m[8])*240,(m[5]*eye.y/(-eye.z)-m[9])*300];
    };
    const anchor=project(world), distant=project(far);
    const delta=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
    let maxErrorPx=0,maxParallaxPx=0;
    let sample,whiteTest=false;
    rig.app.on('prerender',()=>applyAperture(rig));
    rig.app.on('postrender',()=>{
      if (!rig.aperture) return;
      maxErrorPx=Math.max(maxErrorPx,delta(anchor,project(world)));
      maxParallaxPx=Math.max(maxParallaxPx,delta(distant,project(far)));
      if (whiteTest) {
        const gl=device.gl;
        gl.clearColor(sample,0,0,1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    });
    rig.output={width:480,height:600};
    async function run(sigma,shape,samples=12,cancel=false) {
      const controller=new AbortController();
      sample=-1;
      const canvas=await aperture(rig,{look:{lens:true,farSigma:sigma},pose,shape,samples,
        signal:controller.signal,progress(){
          if (++sample===1 && cancel) controller.abort();
        }});
      const gl=canvas.getContext('webgl2');
      const pixels=new Uint8Array(canvas.width*canvas.height*4);
      gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      return pixels;
    }
    const a=await run(0,'disc'), b=await run(.012,'hexagon'), c=await run(.012,'hexagon');
    const d=await run(.012,'oval');
    const mae=(u,v)=>u.reduce((s,n,i)=>s+Math.abs(n-v[i]),0)/u.length;
    let cancellation;
    try {await run(.012,'disc',12,true);} catch(e) {cancellation=e.message;}
    whiteTest=true;
    const red=(await run(.01,'disc',2))[0];
    const restored=cam.camera.camera.projectionOffset.equals(base) && !rig.aperture && !rig.shot;
    rig.output=null;
    return {maxErrorPx,maxParallaxPx,repeat:mae(b,c),defocus:mae(a,b),shape:mae(b,d),red,cancellation,restored};
  });
  console.log(data);
  assert.deepEqual(errors,[]);
  assert.ok(data.maxErrorPx<.001);
  assert.ok(data.maxParallaxPx>5);
  assert.equal(data.repeat,0);
  assert.ok(data.defocus>1 && data.shape>.2);
  assert.ok(Math.abs(data.red-188)<=1,'Average red/black after sRGB decoding');
  assert.match(data.cancellation,/cancelled/);
  assert.ok(data.restored);
} finally { await browser.close(); }
