import {finite3,validFocus} from './focus.mjs';

export function validPose(p) {
  return p && finite3(p.position) && finite3(p.angles) && Number.isFinite(p.distance) &&
    p.distance>0 && p.fov>0 && p.fov<180 && Number.isFinite(p.fov) && validFocus(p.focus);
}
export function interpolate(rig, a, b, t) {
  const u = t*t*(3-2*t);
  const mix = (x,y)=>x+(y-x)*u;
  const rotation = p=>new rig.Quat().setFromEulerAngles(...p.angles);
  const angles = t===0 || t===1 ? new rig.Vec3(t===0 ? a.angles : b.angles)
    : new rig.Quat().slerp(rotation(a),rotation(b),u).getEulerAngles();
  const position = new rig.Vec3().lerp(new rig.Vec3(a.position),new rig.Vec3(b.position),u);
  const same = a.focus.locked && b.focus.locked &&
    a.focus.target.every((v,i)=>v===b.focus.target[i]);
  // An unlocked point may still remember its last screen position. At
  // q=0 the focus surface is anchored at the optical axis.
  const anchor=(focus,axis)=>focus.q ? focus[axis]??0 : 0;
  const offset=axis=>mix(anchor(a.focus,axis),anchor(b.focus,axis));
  const x=offset('x'), y=offset('y');
  // An off-axis lock can pass through the center. Only legacy saved
  // points lack signed coordinates and require interpolating radii.
  const signed=f=>!f.q || (Number.isFinite(f.x) && Number.isFinite(f.y));
  const q=signed(a.focus) && signed(b.focus) ? Math.min(1,Math.hypot(x,y)) : mix(a.focus.q,b.focus.q);
  // One subject is reprojected in the moving camera. Two subjects define
  // a pull in diopters, with the corresponding field correction at each end.
  const focus = same || t===0 || t===1 ? {...(t===1 ? b.focus : a.focus)} : {
    locked:false,target:null,F:1/mix(1/a.focus.F,1/b.focus.F),q,x,y
  };
  return {position,angles,focus,fov:mix(a.fov,b.fov),distance:mix(a.distance,b.distance)};
}

export const fps = 24;
export const maxSeconds = 30;

// Each duration is the time to reach that key from the preceding key. Store
// time as whole frames for scrubbing, sampling key boundaries and encoding.
export function compileTimeline(keys) {
  const bad = ()=>{throw Error('Invalid timeline keyframes.');};
  if (!Array.isArray(keys) || keys.length>maxSeconds*4+1) bad();
  let count=0;
  const ticks=keys.map((p,i)=>{
    if (!validPose(p) || !Number.isFinite(p.exposure) || Math.abs(p.exposure)>3) bad();
    if (i) {
      if (!Number.isFinite(p.duration) || p.duration<.25 || !Number.isInteger(4*p.duration)) bad();
      count+=p.duration*fps;
      if (count>maxSeconds*fps) bad();
    }
    return count;
  });
  // The endpoint belongs in the last encoded frame, without an extra
  // duplicate frame at any interior boundary.
  if (count) ticks[ticks.length-1]=count-1;
  function sample(rig,index) {
    if (!Number.isInteger(index) || index<0 || index>=count) throw Error('Frame outside timeline.');
    const i=ticks.findIndex((tick,j)=>j>0 && index<=tick);
    const t=(index-ticks[i-1])/(ticks[i]-ticks[i-1]);
    const a=keys[i-1], b=keys[i];
    const shot=interpolate(rig,a,b,t);
    shot.exposure=t===1 ? b.exposure : a.exposure+(b.exposure-a.exposure)*t*t*(3-2*t);
    return shot;
  }
  return {count,ticks,sample};
}
export function dimensions(aspect, movie) {
  const long = movie ? 1200 : 2000;
  const short = Math.max(2,2*Math.round(long*Math.min(aspect,1/aspect)/2));
  return aspect > 1 ? {width:long,height:short} : {width:short,height:long};
}
async function post(route,body) {
  const isPng = body instanceof Blob;
  const response = await fetch('/capture/'+route,{method:'POST',
    headers:{'Content-Type':isPng?'image/png':'application/json'},
    body:isPng?body:JSON.stringify(body??{})});
  const result = await response.json();
  if (!response.ok) throw Error(result.error||'Capture failed');
  return result;
}
export function manager(rig) {
  const layers = rig.app.renderer.gsplatDirector.camerasMap.get(rig.camera.camera.camera)?.layersMap;
  return layers?.get(rig.app.scene.layers.getLayerByName('World'))?.gsplatManager;
}
export function settledFrame(rig, render, signal) {
  // The embedded SOG is one non-streamed level. Wait for the worker result
  // *and* for its application to the order texture on the next draw.
  return new Promise((resolve,reject)=>{
    const app = rig.app;
    let wait = 0;
    function done() {
      if (signal.aborted) return reject(Error('Export cancelled.'));
      const m = manager(rig);
      if (!m?.cpuSorter) return reject(Error('Cannot verify the active splat sorter.'));
      if (rig.lightPending || m.sortNeeded || m.cpuSorter.jobsInFlight || m.hasPendingSort ||
          m.world.currentVersion !== m.world.lastWorldStateVersion || wait === 0) {
        if (wait++ > 300) return reject(Error('Splat sort did not settle.'));
        draw();
        return;
      }
      try {resolve(render());} catch(e) {reject(e);}
    }
    function draw() { app.once('frameend',done); app.renderNextFrame = true; }
    draw();
  });
}

function frame(rig, render, signal) {
  return settledFrame(rig,()=>{
    const surface=render();
    if (surface.width !== rig.output.width || surface.height !== rig.output.height)
      throw Error('Unexpected image dimensions.');
    return new Promise((resolve,reject)=>{
      surface.toBlob(blob=>blob ? resolve(blob) : reject(Error('PNG encoding failed.')),'image/png');
    });
  },signal);
}

export async function capture(rig, {a,b,timeline,aspect,name,render,renderStill,progress,signal}) {
  const edit = timeline ? compileTimeline(structuredClone(timeline)) : null;
  if (edit && edit.count < 2*fps) throw Error('Set a timeline duration of at least two seconds.');
  const count = edit ? edit.count : b ? 144 : 1;
  const output = dimensions(aspect,count>1);
  const {id} = await post('start',{...output,count,name,scene:rig.scene});
  const paused = rig.state.animationPaused;
  try {
    rig.state.animationPaused = true;
    rig.output = output;
    for (let i=0;i<count;i++) {
      if (signal.aborted) throw Error('Export cancelled.');
      const last=rig.shot?.focus;
      rig.shot = edit ? edit.sample(rig,i) : interpolate(rig,a,b||a,i/(count-1||1));
      // Reprojection in prerender replaces these values whenever the target
      // is visible. If it passes behind us, hold the last good focus.
      const focus=rig.shot.focus;
      if (last?.locked && focus.locked && last.target.every((v,j)=>v===focus.target[j]))
        rig.shot.focus={...last};
      rig.shot.index = i;
      progress('Rendering '+(i+1)+' / '+count);
      const data = count===1 && renderStill ? await renderStill() : await frame(rig,render,signal);
      if (signal.aborted) throw Error('Export cancelled.');
      await post(id+'/'+i,data);
    }
    if (signal.aborted) throw Error('Export cancelled.');
    progress(count>1?'Encoding H.264…':'Saving PNG…');
    return await post(id+'/finish');
  } catch(e) {
    await post(id+'/cancel').catch(()=>{});
    throw e;
  } finally {
    rig.output = null;
    rig.shot = null;
    rig.state.animationPaused = paused;
    rig.app.renderNextFrame = true;
  }
}
