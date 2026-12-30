export const finite3 = a=>Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
export const manual = F=>({F, q:0, target:null, locked:false});
export const validFocus = f=>f && Number.isFinite(f.F) && f.F>0 && Number.isFinite(f.q) &&
  f.q>=0 && f.q<=1 && [f.x,f.y].every(n=>n===undefined || (Number.isFinite(n) && Math.abs(n)<=1)) &&
  typeof f.locked==='boolean' && (finite3(f.target) || (!f.locked && f.target===null));

export function pointerUV(event, canvas) {
  const box = canvas.getBoundingClientRect();
  // SuperSplat's picker accepts normalised top-left coordinates. It chooses
  // its readback dimensions using min(drawing buffer, CSS pixels).
  const x = (event.clientX-box.left)/box.width, y = (event.clientY-box.top)/box.height;
  return x>=0 && x<1 && y>=0 && y<1 ? [x,y] : null;
}

function objectMatrix(rig) {
  return rig.app.root.findComponent('gsplat').entity.getWorldTransform();
}
export async function pick(rig, x, y) {
  if (!(x>=0 && x<1 && y>=0 && y<1)) return null;
  // Four independent opacity trials per pixel over a radius-two disc.
  // The viewer's 30% surface quantile rejects transparent sky and floaters.
  const hit = await rig.viewer.picker.pick(x,y);
  if (!hit || !finite3(hit.toArray())) return null;
  const target = objectMatrix(rig).clone().invert().transformPoint(hit).toArray();
  if (!finite3(target)) return null;
  const info = project(rig,target);
  if (!info || info.F >= rig.camera.camera.farClip) return null;
  return {target, locked:true, F:info.F, q:info.q, x:info.x, y:info.y};
}
export function project(rig, target) {
  const node = rig.camera, camera = node.camera;
  const p = objectMatrix(rig).transformPoint(new rig.Vec3(target));
  const eye = node.getWorldTransform().clone().invert().transformPoint(p);
  const F = -eye.z;
  if (!(F >= camera.nearClip && Number.isFinite(F))) return null;
  const {width:w, height:h} = rig.app.graphicsDevice;
  const m = camera.projectionMatrix.data;
  let x=eye.x*m[0]/F, y=eye.y*m[5]/F;
  let u=(1+x-m[8])*.5, v=(1-y+m[9])*.5;
  if (rig.fisheye) {
    // Apply the pupil shift before the angular projection, as in the shader.
    const [sx,sy]=rig.fisheye.forward((x-m[8])/m[0],(y-m[9])/m[5]);
    x=sx*m[0];
    y=sy*m[5];
    u=(1+x)*.5;
    v=(1-y)*.5;
  }
  // Signed, optical-axis-relative coordinates are needed for tilted planes.
  // Keep the true offscreen projection for the marker, but limit the focus
  // field to the image's circumscribed circle just as in the shader.
  const radius = Math.hypot(w*x,h*y), diagonal = Math.hypot(w,h);
  const scale = 1/Math.max(radius,diagonal);
  return {F, q:Math.min(1,radius/diagonal), x:w*x*scale, y:h*y*scale, u, v};
}
export function track(rig, focus) {
  if (!focus.locked) return null;
  const point = project(rig,focus.target);
  if (point) {
    focus.F=point.F;
    focus.q=point.q;
    focus.x=point.x;
    focus.y=point.y;
  }
  return point;
}
