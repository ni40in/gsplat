// Store the view that produced a stroke. SOG and PLY use different splat
// orders, so the exporter repeats this geometric test on the master.
export function brushProjection(view,projection,[w,h]) {
  const x=[],y=[],depth=[];
  for (let i=0;i<16;i+=4) {
    const z=-view[i+2];
    x.push(w*.5*(projection[0]*view[i]+(1-projection[8])*z));
    y.push(h*.5*(-projection[5]*view[i+1]+(1+projection[9])*z));
    depth.push(z);
  }
  return [...x,...y,...depth];
}

// Build a screen grid once for the current view. Painting a short segment
// then visits only nearby splat centers, even on a million-splat scene.
export function screenGrid(centers,world,matrix,[width,height]) {
  const n=centers.length/3,cell=32;
  const cols=Math.floor(width/cell)+1,rows=Math.floor(height/cell)+1;
  const head=new Int32Array(cols*rows).fill(-1),next=new Int32Array(n);
  const px=new Float32Array(n),py=new Float32Array(n),depth=new Float32Array(n);
  // Compose the column-major local transform with the 3x4 world projection.
  const m=matrix.map((_,i)=>{
    const a=i&~3,b=(i%4)*4;
    return matrix[a]*world[b]+matrix[a+1]*world[b+1]+matrix[a+2]*world[b+2]+matrix[a+3]*world[b+3];
  });
  for (let i=0;i<n;i++) {
    const a=centers[i*3],b=centers[i*3+1],c=centers[i*3+2];
    const z=m[8]*a+m[9]*b+m[10]*c+m[11];
    if (!(z>0)) continue;
    const x=(m[0]*a+m[1]*b+m[2]*c+m[3])/z;
    const y=(m[4]*a+m[5]*b+m[6]*c+m[7])/z;
    if (!(x>=0 && x<=width && y>=0 && y<=height)) continue;
    const bin=Math.floor(y/cell)*cols+Math.floor(x/cell);
    px[i]=x; py[i]=y; depth[i]=z;
    next[i]=head[bin];
    head[bin]=i;
  }
  return ([x,y],[u,v],{radius:r,range:[lo,hi]},mask,ids)=>{
    const dx=u-x,dy=v-y,len=dx*dx+dy*dy;
    const left=Math.max(0,Math.floor((Math.min(x,u)-r)/cell));
    const top=Math.max(0,Math.floor((Math.min(y,v)-r)/cell));
    const right=Math.min(cols-1,Math.floor((Math.max(x,u)+r)/cell));
    const bottom=Math.min(rows-1,Math.floor((Math.max(y,v)+r)/cell));
    for(let row=top;row<=bottom;row++) for(let col=left;col<=right;col++) {
      for(let i=head[row*cols+col];i>=0;i=next[i]) {
        if (mask[i] || depth[i]<lo || depth[i]>hi) continue;
        const a=px[i]-x,b=py[i]-y;
        const t=len?Math.min(1,Math.max(0,(a*dx+b*dy)/len)):0;
        if ((a-t*dx)**2+(b-t*dy)**2<=r*r) {
          mask[i]=255;
          ids.push(i);
        }
      }
    }
  };
}

// A delta owns only newly erased splats. Undoing an overlapping stroke
// must leave the earlier stroke intact. Redo reuses the same indices.
export function brushHistory(mask) {
  const done=[],undone=[];
  function set(item,value) {for (const id of item.ids) mask[id]=value;}
  return {
    get strokes(){return done.map(item=>item.stroke);},
    get pointCount(){return done.reduce((n,e)=>n+e.stroke.points.length,0);},
    get count(){return done.length;},
    get canRedo(){return !!undone.length;},
    commit(stroke,ids) {
      if (!ids.length) return;
      done.push({stroke,ids:Uint32Array.from(ids)});
      undone.length=0;
    },
    undo() {
      if (!done.length) return;
      const item=done.pop();
      set(item,0);
      undone.push(item);
    },
    redo() {
      if (!undone.length) return;
      const item=undone.pop();
      set(item,255);
      done.push(item);
    },
    clear(){
      mask.fill(0);
      done.length=undone.length=0;
    },
    extra(depths,limit,pending=[]) {
      let count=0;
      const add=ids=>{
        if (!Number.isFinite(limit)) count+=ids.length;
        else for(const i of ids) if (depths[i]<=limit) count++;
      };
      for (const {ids} of done) add(ids);
      add(pending);
      return count;
    }
  };
}

export function eraser(root,rig,mask,change) {
  root.innerHTML=`
    <div class="row heading" id="brush-heading">
      <strong>Eraser</strong>
      <span>Hold <kbd>E</kbd> and click or drag</span>
    </div>
    <div id="brush-settings">
      <label class="row" for="brush-size">Brush size <input id="brush-size" type="range" min="8" max="240" step="2" value="60"><output id="brush-px"></output></label>
      <label class="switch"><input id="brush-through" type="checkbox">Erase through</label>
      <p id="brush-help"></p>
    </div>
    <div class="row" id="brush-history" hidden>
      <span id="brush-count"></span><button id="brush-undo" title="Undo stroke (⌘Z)">Undo</button><button id="brush-redo" title="Redo stroke (⇧⌘Z)">Redo</button>
    </div>
    <p id="brush-notice" role="status" hidden></p>`;
  const el=id=>root.querySelector('#brush-'+id);
  const size=el('size'),through=el('through');
  const undo=el('undo'),redo=el('redo'),history=brushHistory(mask);
  const layer=document.createElement('div'),ring=document.createElement('div');
  layer.id='eraser-layer';
  layer.hidden=ring.hidden=true;
  layer.append(ring);
  document.body.append(layer);
  const canvas=rig.app.graphicsDevice.canvas;
  let armed=false,current=null,grid=null,frame=0,hover=null;
  function notice(text='') {
    el('notice').hidden=!text;
    el('notice').textContent=text;
  }
  function sync() {
    el('history').hidden=!history.count && !history.canRedo;
    el('count').textContent=history.count+(history.count===1?' stroke':' strokes');
    undo.disabled=!history.count || !!current;
    redo.disabled=!history.canRedo || !!current;
    size.disabled=through.disabled=!!current;
  }
  function resize() {
    el('px').textContent=size.value+' px';
    ring.style.width=ring.style.height=size.value+'px';
  }
  function hint() {
    el('help').textContent=through.checked?
      'Erases every depth inside the circle, including the background.':
      'Erases near the first surface you touch.';
    layer.classList.toggle('through',through.checked);
    notice();
  }
  function cancel() {
    if (!current) return;
    for (const id of current.ids) mask[id]=0;
    rig.eraserPose=null;
    current=null;
    cancelAnimationFrame(frame);
    frame=0;
    sync();
    change();
  }
  function arm(on) {
    if (armed===on) return;
    armed=on;
    layer.hidden=!on;
    canvas.classList.toggle('erasing',on);
    el('heading').classList.toggle('armed',on);
    ring.hidden=true;
    if (on && hover) pointer(hover);
  }
  function leave() {
    arm(false);
    cancel();
    grid=null;
  }
  function edit(action) {
    if (current) return;
    history[action]();
    notice();
    sync();
    change();
  }
  through.onchange=hint;
  size.oninput=resize;
  undo.onclick=()=>edit('undo');
  redo.onclick=()=>edit('redo');
  resize();
  hint();
  sync();

  function pointer(e) {
    ring.hidden=false;
    ring.style.left=e.clientX+'px';
    ring.style.top=e.clientY+'px';
  }
  // Show the brush at a stationary cursor as soon as E goes down. The
  // overlay is transparent to navigation until a stroke captures the pointer.
  function track(e) {
    if (!e.isPrimary || e.pointerType==='touch') return;
    hover=e;
    if (armed) pointer(e);
  }
  canvas.addEventListener('pointerenter',track);
  canvas.addEventListener('pointermove',track);
  canvas.addEventListener('pointerleave',()=>{
    hover=null;
    if (!current || current.ended) ring.hidden=true;
  });
  function addPoint(e,last=false) {
    const {box,stroke,remaining}=current;
    const clamp=(n,max)=>Math.max(0,Math.min(max,n));
    const x=clamp(e.clientX-box.left,box.width),y=clamp(e.clientY-box.top,box.height);
    const prev=stroke.points.at(-1);
    if (prev && Math.hypot(x-prev[0],y-prev[1])<(last ? .01 : Math.max(1,stroke.radius*.1))) return;
    if (stroke.points.length>=remaining) {
      notice('Point limit reached. Save a clean copy to keep editing.');
      return;
    }
    stroke.points.push([x,y]);
  }
  function flush() {
    frame=0;
    if (!current?.ready) return;
    const {stroke,ids}=current;
    const {points}=stroke;
    while(current.processed<points.length) {
      const i=current.processed++;
      grid.paint(points[Math.max(0,i-1)],points[i],stroke,mask,ids);
    }
    if (current.ended) {
      history.commit(stroke,ids);
      if (!ids.length) notice('No new splats here. Try a larger brush or another view.');
      current=null;
      sync();
    }
    change();
  }
  function schedule() {
    if (current.ready && !frame) frame=requestAnimationFrame(flush);
  }
  function finish() {
    if (!current || current.ended) return;
    rig.eraserPose=null;
    current.ended=true;
    // The surface pick may still be in flight when either input is released.
    schedule();
  }
  window.addEventListener('pointerdown',async e=>{
    if (!armed || e.target!==canvas || !e.isPrimary || e.button!==0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (current) return;
    if (history.count>=256 || history.pointCount>=32768) {
      notice('Stroke limit reached. Save a clean copy to keep editing.');
      return;
    }
    notice();
    pointer(e);
    // Freeze only the stroke, even if an orbit was coasting before the click.
    const {position,angles,fov}=rig.readPose();
    rig.eraserPose={position:new rig.Vec3(position),angles:new rig.Vec3(angles),fov};
    const box=canvas.getBoundingClientRect(), viewport=[box.width,box.height];
    const camera=rig.camera.camera;
    const projection=camera.projectionMatrix.data;
    const focalPixels=box.height*projection[5]/2;
    const matrix=brushProjection(camera.viewMatrix.data,projection,viewport);
    const stroke={matrix,size:viewport,points:[],radius:size.valueAsNumber/2,range:[camera.nearClip,camera.farClip]};
    const pending=current={box,stroke,id:e.pointerId,processed:0,ids:[],remaining:32768-history.pointCount};
    layer.setPointerCapture(e.pointerId);
    addPoint(e);
    sync();
    change();
    try {
      if (!through.checked) {
        const [x,y]=stroke.points[0];
        const hit=await rig.viewer.picker.pick(x/box.width,y/box.height);
        if (current!==pending) return;
        if (!hit) throw Error('No surface found. Try another angle or enable Erase through.');
        const z=hit.x*matrix[8]+hit.y*matrix[9]+hit.z*matrix[10]+matrix[11];
        const radius=z*stroke.radius/focalPixels;
        const band=Math.max(z*.015,radius*1.25);
        stroke.range=[Math.max(stroke.range[0],z-band),Math.min(stroke.range[1],z+band)];
        if (!(stroke.range[1]>stroke.range[0])) throw Error('Surface outside the visible range.');
      }
      // The camera can move between strokes, even while E stays down.
      if (!grid || matrix.some((value,i)=>value!==grid.matrix[i])) {
        const splat=rig.app.root.findComponent('gsplat');
        grid={matrix,paint:screenGrid(splat.resource.centers,splat.entity.getWorldTransform().data,matrix,viewport)};
      }
      pending.ready=true;
      schedule();
    } catch (e) {
      if (current!==pending) return;
      cancel();
      notice(e.message);
    }
  },true);
  layer.onpointermove=e=>{
    if (!e.isPrimary) return;
    pointer(e);
    if (current?.id!==e.pointerId || current.ended) return;
    addPoint(e);
    schedule();
  };
  layer.onpointerup=e=>{
    if (e.pointerType!=='mouse') ring.hidden=true;
    if (current?.id!==e.pointerId || current.ended) return;
    addPoint(e,true);
    finish();
  };
  layer.onpointerleave=()=>ring.hidden=true;
  layer.onlostpointercapture=layer.onpointercancel=e=>{
    if (current?.id===e.pointerId && !current.ended) cancel();
  };
  const eraseKey=e=>e.code==='KeyE' || e.key.toLowerCase()==='e';
  const typing=e=>e.target.isContentEditable || e.target.closest?.('dialog,input[type=text],textarea');
  window.addEventListener('keydown',e=>{
    // macOS may swallow a key release while Command is held.
    if (e.key==='Meta' && armed) {finish();arm(false);}
    if (!document.body.classList.contains('cleaning') || typing(e) || e.isComposing) return;
    const plain=!e.ctrlKey && !e.metaKey && !e.altKey;
    if (plain && eraseKey(e)) {
      if (!e.repeat) arm(true);
    } else if (e.key==='Escape' && (armed || current)) leave();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z') edit(e.shiftKey?'redo':'undo');
    else if (plain && !current && (e.key==='[' || e.key===']')) {
      size.value=size.valueAsNumber+(e.key===']'?8:-8);
      resize();
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },true);
  window.addEventListener('keyup',e=>{
    if (armed && eraseKey(e)) {finish();arm(false);}
  },true);
  window.addEventListener('focusin',e=>{if (armed && typing(e)) leave();});
  window.addEventListener('blur',leave);
  window.addEventListener('resize',()=>{cancel();grid=null;});
  return {
    extra:(depths,limit)=>history.extra(depths,limit,current?.ids),
    get busy(){return !!current;},
    get useMask(){return !!current || history.count>0;},
    get strokes(){return history.strokes;},
    get changed(){return !!history.count || history.canRedo;},
    leave,
    reset(){cancel();history.clear();notice();sync();}
  };
}
