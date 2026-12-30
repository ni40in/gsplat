import {eraser} from './eraser.mjs';
import {manager} from './motion.mjs';
import {readSizes} from './oversized.mjs';

// The viewer levels the opening camera and the model together. Project each
// splat onto that original axis once. Orbiting never changes the selection.
export function depthProfile(centers,matrix,{position,target}) {
  const axis=target.map((v,i)=>v-position[i]), length=Math.hypot(...axis);
  if (!length || !centers?.length) throw Error('This scene has no opening view or splats.');
  const [x,y,z]=axis.map(v=>v/length);
  const offset=x*position[0]+y*position[1]+z*position[2];
  const project=i=>x*matrix[i]+y*matrix[i+1]+z*matrix[i+2];
  const a=project(0),b=project(4),c=project(8),d=project(12)-offset;
  const depths=new Float32Array(centers.length/3),positive=new Float32Array(depths.length);
  let count=0;
  for (let i=0;i<centers.length;i+=3) {
    const depth=centers[i]*a+centers[i+1]*b+centers[i+2]*c+d;
    depths[i/3]=depth;
    if (depth>0 && Number.isFinite(depth)) positive[count++]=depth;
  }
  // Keep the unsorted depths for the union with manually erased splats.
  const sorted=positive.subarray(0,count).sort();
  const q=t=>sorted[Math.floor((count-1)*t)];
  const near=q(.25),far=q(1);
  const flat=!(far>near);
  // Reciprocal depth gives distant outliers and the main subject useful travel.
  const limit=t=>flat || t<=0 ? Infinity : 1/((1-t)/far+t/near);
  const amount=depth=>(1/depth-1/far)/(1/near-1/far);
  function removed(depth) {
    let lo=0, hi=count;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (sorted[mid]<=depth) lo=mid+1; else hi=mid;
    }
    return count-lo;
  }
  // Upper Tukey fence. Protect at least 95% of the positive-depth centers.
  const fence=Math.max(q(.95),q(.75)+1.5*(q(.75)-q(.25)));
  const suggested=fence<far ? amount(fence) : 0;
  return {axis:[x,y,z],offset,limit,suggested,removed,total:depths.length,depths,flat};
}

function preview(rig,profile,texture) {
  const material=rig.app.scene.gsplat.material;
  const chunks=material.getShaderChunks('glsl');
  const original=rig.chunks.get('gsplatModifyVS');
  const hook='void modifySplatColor(vec3 center, inout vec4 color) {';
  if (!original.includes(hook)) throw Error('Cleanup is unavailable for this viewer version.');
  // The unified renderer supplies world coordinates in this hook, including
  // the picker pass. Never bake the diagnostic red into the saved model.
  const shader='uniform vec4 cleanupPlane;\nuniform vec4 cleanupMode;\nuniform highp sampler2D cleanupMask;\n'+original.replace(hook,hook+`
    // The pinned unified renderer indexes a single non-streamed SOG.
    // splat.index stays with the center when the camera is re-sorted.
    bool cut = dot(center, cleanupPlane.xyz) > cleanupPlane.w;
    if (cleanupMode.z > 0.5) {
        uint id = splat.index - uint(cleanupMode.w);
        uint w = uint(textureSize(cleanupMask, 0).x);
        cut = cut || texelFetch(cleanupMask, ivec2(id % w, id / w), 0).r > 0.5;
    }
    if (cleanupMode.x > 0.5 && cut) {
        #ifndef PICK_PASS
        if (cleanupMode.y > 0.5) {
            color.rgb = vec3(1.0, 0.035, 0.09);
            return;
        }
        #endif
        color.a = 0.0;
    }`);
  let enabled=false;
  // The renderer copies the material. Change the shared arrays in place.
  const plane=new Float32Array(4),mode=new Float32Array(4);
  return (depth,mark,held,painted)=>{
    const on=Number.isFinite(depth) || painted;
    if (!enabled && !on) return;
    if (on) {
      if (Number.isFinite(depth)) plane.set([...profile.axis,profile.offset+depth]);
      else plane.fill(0);
      const world=manager(rig)?.world;
      const base=world?.getState(world.currentVersion)?.splats[0]?.intervalOffsets[0]??0;
      mode.set([held?0:1,+mark,+painted,base]);
      if (!enabled) {
        material.setParameter('cleanupPlane',plane);
        material.setParameter('cleanupMode',mode);
        material.setParameter('cleanupMask',texture);
      }
      const scope=rig.app.graphicsDevice.scope;
      scope.resolve('cleanupPlane').setValue(plane);
      scope.resolve('cleanupMode').setValue(mode);
    }
    if (enabled!==on) {
      if (on) chunks.set('gsplatModifyVS',shader);
      else {
        chunks.delete('gsplatModifyVS');
        material.deleteParameter('cleanupPlane');
        material.deleteParameter('cleanupMode');
        material.deleteParameter('cleanupMask');
      }
      material.update();
      enabled=on;
    }
    rig.viewer.picker.invalidateCleanup();
    rig.app.renderNextFrame=true;
  };
}

function histogram(canvas,profile) {
  const ctx=canvas.getContext('2d');
  const bins=Array.from({length:60},(_,i)=>
    profile.removed(profile.limit((i+1)/60))-profile.removed(profile.limit(i/60)));
  const peak=Math.max(1,...bins);
  return t=>{
    const {width:w,height:h}=canvas;
    ctx.clearRect(0,0,w,h);
    for(let i=0;i<bins.length;i++){
      const height=Math.max(2,Math.sqrt(bins[i]/peak)*(h-2));
      ctx.fillStyle=i<bins.length*t?'#f5c27b':'#75848d';
      ctx.fillRect(i*w/bins.length,h-height,w/bins.length-2,height);
    }
  };
}

export function cleanupPanel(root,rig,library,warn) {
  root.innerHTML=`
    <div id="cut-brush"></div>
    <div class="row section heading"><strong>Oversized splats</strong>
      <button id="cut-auto" aria-pressed="false" disabled>Auto</button></div>
    <p id="cut-size-help">Checking splat sizes…</p>
    <input id="cut-size" type="range" min="0" max="100" value="0" disabled aria-label="Oversized splat removal strength" aria-describedby="cut-size-help">
    <div class="row cut-scale"><span>Off</span><output id="cut-size-count" for="cut-size"></output><span>Stronger</span></div>
    <div class="row section heading"><strong>Far background</strong><button id="cut-suggest">Suggest cut</button></div>
    <p>Move right to trim distant splats. The cut stays fixed as you orbit.</p>
    <canvas id="cut-distribution" width="480" height="66" aria-hidden="true" title="Taller bars mean more splats at that depth. Gold marks the cut."></canvas>
    <input id="cut-slider" type="range" min="0" max="1000" value="0" aria-label="Far background cutoff" aria-describedby="cut-count">
    <div class="row cut-scale"><span>Off</span><output id="cut-depth" for="cut-slider"></output><span>Closer</span></div>
    <div id="cut-count" role="status"></div>
    <p id="cut-caution" hidden>Check the edges of your subject. Strong cleanup can leave gaps.</p>
    <label class="switch"><input id="cut-mark" type="checkbox">Show removed splats in red</label>
    <div class="row"><button id="cut-compare">Hold original</button><button id="cut-reset">Reset</button></div>
    <div class="section">
      <label for="cut-name">New scene name</label>
      <input id="cut-name" type="text" maxlength="64" required autocomplete="off">
      <button id="cut-save">Save clean copy</button>
      <small>Preview only until saved. The original stays in your scene menu.</small>
    </div>`;
  const el=id=>root.querySelector('#cut-'+id);
  const slider=el('slider'),name=el('name'),mark=el('mark'),save=el('save');
  const hold=el('compare'),reset=el('reset'),suggest=el('suggest');
  const strength=el('size'),auto=el('auto');
  let sizes,mask,manual,sizeLimit,large=[];
  let profile,render,draw,brush,texture,active=false,held=false,saving=false,unavailable=false,depth,removed;
  function paint() {
    render(active ? depth : Infinity,mark.checked,held,active && (brush.useMask || large.length>0));
    hold.setAttribute('aria-pressed',String(held));
  }
  function canSave() {save.disabled=saving || brush.busy || !removed || removed===profile.total || !name.value.trim();}
  function update() {
    const t=slider.valueAsNumber/1000;
    depth=profile.limit(t);
    removed=profile.removed(depth)+brush.extra(profile.depths,depth);
    for (const id of large) if (!manual[id] && profile.depths[id]<=depth) removed++;
    const pct=100*removed/profile.total;
    const label=t ? +depth.toPrecision(4)+' units' : '';
    el('depth').textContent=label;
    slider.setAttribute('aria-valuetext',label||'Off');
    el('count').textContent=removed ?
      '≈ '+removed.toLocaleString('en-US')+' splats cut · '+(pct<.01?'<0.01':+pct.toFixed(2))+'%' :
      profile.total.toLocaleString('en-US')+' splats · none hidden';
    el('caution').hidden=pct<=5;
    mark.disabled=hold.disabled=!removed;
    reset.disabled=!t && !brush.changed && !strength.valueAsNumber;
    draw(t);
    canSave();
    paint();
  }
  function uploadMask() {
    mask.set(manual);
    for (const id of large) mask[id]=255;
    texture.upload();
    update();
  }
  function selectSize() {
    const level=strength.valueAsNumber;
    large=sizes?.select(level)??[];
    sizeLimit=large.length?sizes.limit(level):undefined;
    const isAuto=!!sizes?.canSuggest && level===50;
    auto.setAttribute('aria-pressed',String(isAuto));
    auto.title=isAuto?'Turn off automatic removal':'Preview a conservative size cutoff';
    const label=isAuto?'Auto':level?level+'%':'Off';
    strength.setAttribute('aria-valuetext',label);
    el('size-count').textContent=level?label+' · '+large.length.toLocaleString('en-US')+' splats':'';
    uploadMask();
  }
  async function analyze(splat,opening) {
    try {
      sizes=await readSizes(splat,opening);
      auto.disabled=!sizes.canSuggest;
      strength.disabled=false;
      el('size-help').textContent=sizes.canSuggest?
        'Trim large streaks, especially around the edges of the scene.':
        'No clear size outliers. Adjust manually if needed.';
    } catch (e) {
      el('size-help').textContent=e.message;
    }
  }
  function compare(on) {
    if (held===on) return;
    held=on;
    paint();
  }
  slider.oninput=update;
  strength.oninput=selectSize;
  auto.onclick=()=>{strength.value=strength.valueAsNumber===50?0:50;selectSize();};
  mark.onchange=paint;
  name.oninput=canSave;
  reset.onclick=()=>{
    slider.value=strength.value=0;mark.checked=false;
    brush.reset();
    selectSize();
  };
  suggest.onclick=()=>{slider.value=Math.max(1,Math.floor(profile.suggested*1000));update();};
  hold.onpointerdown=e=>{
    if (e.button!==0) return;
    hold.setPointerCapture(e.pointerId);
    compare(true);
  };
  hold.onkeydown=e=>{if (e.key===' ' || e.key==='Enter') compare(true);};
  hold.onpointerup=hold.onpointercancel=hold.onlostpointercapture=hold.onkeyup=hold.onblur=()=>compare(false);
  window.addEventListener('blur',()=>compare(false));
  save.onclick=async()=>{
    if (save.disabled) return;
    saving=true;
    canSave();
    try {await library.saveCopy(name.value.trim(),Number.isFinite(depth)?depth:null,brush.strokes,sizeLimit);}
    catch(e){warn(e.message);}
    finally {saving=false;canSave();}
  };
  return on=>{
    if (on===active) return;
    active=on;
    root.hidden=!on;
    held=false;
    if (unavailable) return;
    if (!on) {brush.leave();paint();return;}
    if (!profile) {
      try {
        const splat=rig.app.root.findComponent('gsplat');
        const opening=rig.viewer.global.settings.cameras[0].initial;
        profile=depthProfile(splat.resource.centers,splat.entity.getWorldTransform().data,opening);
        const w=Math.ceil(Math.sqrt(profile.total)),h=Math.ceil(profile.total/w);
        mask=new Uint8Array(w*h);
        manual=new Uint8Array(w*h);
        texture=rig.maskTexture(w,h,mask);
        render=preview(rig,profile,texture);
        brush=eraser(el('brush'),rig,manual,uploadMask);
        analyze(splat,opening);
        draw=histogram(el('distribution'),profile);
        slider.disabled=profile.flat;
        suggest.disabled=!profile.suggested;
        suggest.title=profile.suggested?'Try a conservative cut based on this scene’s depths.':'No distant outliers detected.';
        library.suggestName().then(value=>{name.defaultValue=value;canSave();});
      } catch(e) {
        unavailable=true;
        root.textContent=e.message;
        return;
      }
    }
    update();
  };
}
