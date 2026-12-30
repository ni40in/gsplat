import {depthFactor} from './lens.mjs';

const rad=Math.PI/180;
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));

// Local world has +Y up, the opening views face approximately +Z.
export function direction(rig,x,y) {
  const {camera:node,Vec3}=rig;
  const m=node.camera.projectionMatrix.data;
  const u=(2*x-1)/m[0],v=(1-2*y)/m[5];
  const [sx,sy]=rig.fisheye ? rig.fisheye.inverse(u,v) : [u,v];
  const ray=new Vec3(sx+m[8]/m[0],sy+m[9]/m[5],-1);
  const d=node.getRotation().transformVector(ray).normalize();
  return {azimuth:Math.atan2(d.x,d.z)/rad,elevation:Math.asin(clamp(d.y,-1,1))/rad};
}
export function projectSun(rig,look) {
  const {camera:node,Vec3}=rig;
  const a=look.azimuth*rad, e=look.elevation*rad;
  const ray=new Vec3(Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e));
  const z=node.forward.dot(ray);
  if (!(z>0)) return null;
  const m=node.camera.projectionMatrix.data;
  const u=node.right.dot(ray)/z-m[8]/m[0],v=node.up.dot(ray)/z-m[9]/m[5];
  const [sx,sy]=rig.fisheye ? rig.fisheye.forward(u,v) : [u,v];
  const x=.5*(1+sx*m[0]);
  const y=.5*(1-sy*m[5]);
  if (x<0 || y<0 || x>1 || y>1) return null;
  // Zero means infinity. A finite source is compared in axial depth.
  const depth=Math.min(node.camera.farClip,look.sunDepth ? z*look.sunDepth : Infinity);
  return {x,y,depth};
}

// Never render the pick pass inside the engine render. Its stochastic
// visibility is deterministic for each projected point. Coalesce navigation
// while a readback is in flight and wait for an exact match for each export.
export function createSun(rig,warn) {
  let key='',pending=false,visible=0,failures=0;
  return function sample(look) {
    if (!look?.flare) {
      rig.lightError=null;
      failures=0;
      return null;
    }
    if (rig.lightError) return null;
    const projected=projectSun(rig,look);
    if (!projected) return null;
    const {x,y,depth}=projected;
    const {width,height,clientWidth,clientHeight}=rig.app.graphicsDevice.canvas;
    const signature=[x,y,depth,width,height,clientWidth,clientHeight,
      rig.fisheye?.k,rig.fisheye?.scale,
      ...rig.camera.camera.projectionMatrix.data,...rig.camera.getWorldTransform().data].join(',');
    if (signature!==key && !pending) {
      pending=rig.lightPending=true;
      Promise.resolve().then(()=>rig.viewer.picker.pickVisibility([projected],.013)).then(([blocked])=>{
        if (!Number.isFinite(blocked)) throw Error('Empty visibility sample');
        visible=clamp(1-blocked,0,1);
        key=signature;
        failures=0;
      }).catch(e=>{
        if (++failures>=2) {
          rig.lightError=e;
          warn('Visibility test failed. Toggle Flare to retry. '+e.message);
        }
      }).finally(()=>{
        pending=rig.lightPending=false;
        rig.app.renderNextFrame=true;
      });
    }
    const edge=clamp(Math.min(x,y,1-x,1-y)/.05,0,1);
    return {x,y,visibility:visible*edge*edge*(3-2*edge),pending};
  };
}

// A second view of the actual focal mesh, in camera coordinates. Drawing
// it directly through the taking camera would always project to a flat grid.
export function focusMesh(canvas,rig) {
  const ctx=canvas.getContext('2d');
  let yaw=.98, pitch=.37, pointer, last;
  canvas.onpointerdown=e=>{
    canvas.setPointerCapture(e.pointerId);
    pointer=e;
  };
  canvas.onpointermove=e=>{
    if (!pointer) return;
    yaw+=(e.clientX-pointer.clientX)*.013;
    pitch=clamp(pitch-(e.clientY-pointer.clientY)*.012,-1.35,1.35);
    pointer=e;
    if (last) draw(...last);
  };
  canvas.onlostpointercapture=()=>pointer=null;
  function draw(look,focus) {
    if (canvas.hidden || !canvas.offsetWidth) return;
    last=[look,focus];
    const {width:w,height:h}=rig.app.graphicsDevice;
    const d=Math.hypot(w,h), m=rig.camera.camera.projectionMatrix.data;
    const points=[];
    function vertex(x,y) {
      const z=depthFactor(look,x,y,focus)*focus.F;
      const u=x*d/w/m[0],v=y*d/h/m[5];
      const [sx,sy]=rig.fisheye ? rig.fisheye.inverse(u,v) : [u,v];
      const p=[sx*z,sy*z,z];
      points.push(p);
      return p;
    }
    const cols=12,rows=14;
    const grid=Array.from({length:rows+1},(_,j)=>Array.from({length:cols+1},(_,i)=>
      vertex((2*i/cols-1)*w/d,(2*j/rows-1)*h/d)));
    const subject=vertex(focus.x||0,focus.y||0);
    const origin=[0,0,0];
    points.push(origin);
    const radius=Math.max(...points.map(([x,y,z])=>Math.hypot(x,y,z-focus.F*.6)));
    const c=Math.cos(yaw),s=Math.sin(yaw),u=Math.sin(pitch),v=Math.cos(pitch);
    function project([x,y,z]) {
      z-=focus.F*.6;
      const Z=z*c-x*s;
      const scale=68/(radius+.25*(u*y+v*Z));
      return [126+(x*c+z*s)*scale,80-(v*y-u*Z)*scale];
    }
    ctx.setTransform(2,0,0,2,0,0);
    ctx.clearRect(0,0,252,160);
    function line(row,color) {
      ctx.beginPath();
      for (const p of row) ctx.lineTo(...project(p));
      ctx.strokeStyle=color;
      ctx.stroke();
    }
    ctx.lineWidth=.8;
    for (const j of [0,rows]) for (const i of [0,cols]) line([origin,grid[j][i]],'#495861');
    for (const row of grid) line(row,'#7fc4c9ac');
    for (let i=0;i<=cols;i++) line(grid.map(row=>row[i]),'#7fc4c9ac');
    line([origin,subject],'#f5c27b');
    for (const p of [origin,subject]) {
      ctx.fillStyle=p===origin?'#dce4e7':'#ffc670';
      ctx.beginPath();ctx.arc(...project(p),3,0,2*Math.PI);ctx.fill();
    }
  }
  return draw;
}
