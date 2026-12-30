import {createLens} from './lens.mjs';
import {projection} from './fisheye.mjs';
import {Film} from './film.mjs';
import {manual, pick, pointerUV, track, validFocus} from './focus.mjs';
import {capture, settledFrame, validPose} from './motion.mjs';
import {aperture, applyAperture} from './aperture.mjs';
import {createSun, direction} from './studies.mjs';
import {looks, version, splatFields, readLocal, writeLocal, validPreset} from './settings.mjs';
import {panel} from './panel.mjs';

function open(rig) {
  const {app,scene} = rig;
  const canvas = app.graphicsDevice.canvas, stage = canvas.parentElement;
  const overlay = document.createElement('canvas');
  overlay.id = 'film-plane';
  overlay.hidden = true;
  canvas.after(overlay);
  const marker = document.createElement('div');
  marker.id = 'focus-mark';
  marker.hidden = true;
  stage.append(marker);
  const history = [], local = readLocal(scene,{});
  const presets = new Map();
  const library = readLocal('library',[]);
  for (const p of Array.isArray(library)?library:[]) {
    try {const {name,look}=validPreset(p); presets.set(name,look);} catch { /* skip obsolete presets */ }
  }
  const state = {
    active:false, cleanup:false, compare:false, busy:false, aspect:'portrait',
    focus:validFocus(local.focus)?local.focus:manual(rig.readPose().distance),
    look:{...looks['Forest Swirl']}, presets, history,
    poses:['A','B'].map((_,i)=>validPose(local.poses?.[i])?local.poses[i]:null)
  };
  let ui, film, filmError, controller, pickSerial = 0;
  const warn = msg=>ui.message(msg,true);
  const lens = createLens(rig,warn);
  const sampleSun=createSun(rig,warn);
  let sun=null;
  function paint() {
    ui.sync();
    app.renderNextFrame = true;
  }
  function persist() {
    if (state.compare || state.busy) return;
    try {writeLocal(scene,{focus:state.focus,poses:state.poses});}
    catch {warn('Unable to save scene settings in this browser.');}
  }
  function record(keys=['look','focus','aspect']) {
    if (state.compare || state.busy) return;
    // Undoing a light or film edit must leave the current focus lock alone.
    history.push(structuredClone(Object.fromEntries(keys.map(k=>[k,state[k]]))));
    if (history.length>60) history.shift();
  }
  function edit(changes, save=true) {
    if (state.compare || state.busy) return;
    if (save) record(Object.keys(changes));
    Object.assign(state,changes);
    if ('focus' in changes) persist();
    if ('aspect' in changes) layout();
    paint();
  }
  function layout() {
    const portrait = state.active && state.aspect==='portrait';
    const unit = Math.floor(Math.min(innerWidth/4,innerHeight/5));
    const width = 4*unit, height = 5*unit;
    stage.style.width = portrait ? width+'px':'';
    stage.style.height = portrait ? height+'px':'';
    // Shift the image just enough to free a control rail when there is room.
    const available = innerWidth-width;
    const inset = available>=318 && !document.body.classList.contains('compact')
      ? Math.min(available/2,available-310) : available/2;
    stage.style.left = portrait ? Math.round(inset)+'px':'';
    stage.style.top = portrait ? Math.floor((innerHeight-height)/2)+'px':'';
    document.body.classList.toggle('photographing',state.active);
    document.body.classList.toggle('cleaning',state.cleanup);
    app.renderNextFrame = true;
  }
  function mode(on,cleanup=false) {
    if (state.busy) return;
    state.active=on;
    state.cleanup=cleanup;
    state.compare=false;
    setPicking(false);
    layout();
    paint();
  }
  function compare(on) {
    if (!state.active || state.busy || state.compare===on) return;
    state.compare=on;
    paint();
  }
  function setPicking(on) {
    rig.picking=on;
    pickSerial++;
    stage.classList.toggle('picking',on);
    if (on==='sun') ui.message('Click a highlight or an opening to aim the sun.');
    else if (on) ui.message('Click a surface to focus. Drag to orbit.');
    else ui.message('');
    paint();
  }
  async function pickAt(x,y) {
    const serial = ++pickSerial;
    if (rig.picking==='sun') {
      const angles=direction(rig,x,y);
      const origin=rig.camera.getPosition().clone();
      const world=await rig.viewer.picker.pick(x,y);
      if (serial!==pickSerial || state.busy || state.compare) return;
      const range=world ? Math.min(12,Math.max(.05,Math.floor(world.distance(origin)*.96*20)/20)) : 0;
      edit({look:{...state.look,...angles,flare:state.look.flare||.65,sunDepth:range}});
      setPicking(false);
      ui.message(range?'Light placed in front of this surface. Set Range to zero for infinity.':'Sun set at infinity.');
      return true;
    }
    const result = await pick(rig,x,y);
    if (serial!==pickSerial || state.busy || state.compare) return;
    if (!result) {ui.message('No surface here. Focus unchanged.');return false;}
    edit({focus:result});
    setPicking(false);
    return true;
  }
  function lock() {
    const f = state.focus;
    const focus = {...f,locked:!f.locked, q:0, x:0, y:0};
    if (!focus.target) {
      const cam = rig.camera;
      const center = cam.forward.clone().mulScalar(f.F).add(cam.getPosition());
      focus.target = app.root.findComponent('gsplat').entity.getWorldTransform().clone()
        .invert().transformPoint(center).toArray();
    }
    if (focus.locked) track(rig,focus);
    edit({focus});
  }
  function snapshot() {
    track(rig,state.focus);
    return {...rig.readPose(),focus:structuredClone(state.focus),exposure:state.look.exposure};
  }
  function savePose(i) {
    if (state.busy || state.compare) return;
    state.poses[i]=snapshot();
    persist();
    paint();
    ui.message('Pose '+('AB'[i])+' and focus saved.');
  }
  function recall(i) {
    const pose=state.poses[i];
    if (!pose || state.busy || state.compare) return;
    rig.setPose({...pose,mode:'orbit'});
    edit({focus:structuredClone(pose.focus)});
  }
  function savePreset(name,look) {
    if (state.compare || state.busy) return;
    const data=validPreset({version,name,look});
    if (Object.hasOwn(looks,data.name) || data.name==='Custom') throw Error('Choose a name other than a built-in look.');
    presets.set(data.name,data.look);
    writeLocal('library',Array.from(presets,([name,look])=>({version,name,look})));
    ui.sync();
    ui.message('Saved “'+data.name+'” in this browser.');
  }
  async function output(movie=false,name=scene,timeline=null,offline=null) {
    if (state.busy || state.compare) return;
    const [a,b]=movie&&!timeline?state.poses:[snapshot(),null];
    if (!a || (movie&&!timeline&&!b)) throw Error('Set both poses before exporting a movie.');
    controller = new AbortController();
    const aspect = state.active && state.aspect==='portrait' ? .8 : innerWidth/innerHeight;
    state.busy=true;
    setPicking(false);
    ui.progress('Preparing…');
    try {
      const signal=controller.signal;
      function ensureReady() {
        if (state.look.flare && rig.lightError) throw Error('Toggle Flare to retry metering before exporting.');
        if (lens.failed && (state.look.lens || splatFields.some(k=>state.look[k])))
          throw Error('Disable the unavailable lens and scene effects before exporting.');
        if (filmError && needsFilm()) throw Error('Disable the unavailable film pass before exporting.');
      }
      const renderStill=offline ? async()=>{
        // Meter the central view before moving the pupil. Apply grain
        // and light once to the averaged result.
        await settledFrame(rig,ensureReady,signal);
        const source=await aperture(rig,{look:state.look,pose:a,signal,progress:ui.progress,...offline});
        const surface=needsFilm()?finish(source):source;
        return new Promise((resolve,reject)=>surface.toBlob(blob=>
          blob?resolve(blob):reject(Error('PNG encoding failed.')),'image/png'));
      } : undefined;
      const result = await capture(rig,{a,b,timeline,aspect,name,signal,progress:ui.progress,renderStill,
        render() {
          ensureReady();
          return overlay.hidden ? canvas : overlay;
        }});
      ui.message((result.warning||'Saved')+' '+result.path);
      return result;
    } finally {
      controller=null;
      ui.progress('');
      state.busy=false;
      paint();
    }
  }

  const actions={mode,compare,setPicking,lock,pickAt,savePreset,savePose,recall,edit,record,output,layout,snapshot,
    cancel:()=>controller?.abort(),
    undo:()=>{if (history.length && !state.busy && !state.compare) edit(history.pop(),false);},
    reset:()=>edit({look:{...looks['Forest Swirl']},focus:manual(rig.readPose().distance),aspect:'portrait'})
  };
  ui=panel(rig,state,actions);
  let pointer;
  canvas.addEventListener('pointerdown', e=>{
    if ((state.active || state.cleanup) && rig.state.cameraMode==='anim' && rig.state.animationPaused)
      rig.setPose({...rig.readPose(),mode:'orbit'});
    pointer=rig.picking && e.isPrimary && e.button===0 ? e : null;
  },true);
  canvas.addEventListener('pointermove', e=>{
    if (pointer && Math.hypot(e.clientX-pointer.clientX,e.clientY-pointer.clientY)>4) pointer=null;
  });
  canvas.addEventListener('pointercancel',()=>pointer=null);
  canvas.addEventListener('pointerup', e=>{
    if (!pointer || e.pointerId!==pointer.pointerId || !rig.picking) return;
    pointer=null;
    const uv = pointerUV(e,canvas);
    if (uv) pickAt(...uv).catch(e=>warn('Pick failed. '+e.message));
  });
  window.addEventListener('resize',()=>{layout();ui.sync();});
  window.addEventListener('blur',()=>compare(false));
  window.addEventListener('keydown',e=>{
    if (e.target.closest?.('dialog')) return;
    if (state.busy) {
      if (e.key==='Escape') actions.cancel();
      e.stopImmediatePropagation();
      return;
    }
    if (!state.active || e.target.closest?.('input,select,textarea')) return;
    if (e.key==='Escape') setPicking(false);
    if (e.code==='Backslash') {e.preventDefault(); compare(true);}
  },true);
  window.addEventListener('keyup',e=>{if (e.code==='Backslash') compare(false);});

  const effects = ()=>state.active && !state.compare;
  const exposure=()=>rig.shot?.exposure??state.look.exposure;
  const needsFilm = ()=>effects() && (state.look.film || exposure() || state.look.flare || state.look.leak);
  function finish(source) {
    film ??= new Film(overlay);
    film.render(source,{...state.look,exposure:exposure()},rig.shot?.index||0,sun);
    return overlay;
  }
  app.on('prerender',()=>{
    const size = app.graphicsDevice;
    const cam = rig.camera.camera;
    cam.horizontalFov = size.width>size.height;
    cam.aspectRatio = size.width/size.height;
    applyAperture(rig);
    // Keep geometric projection for offline rays even when interactive
    // defocus is replaced by pupil sampling. Stable identity caches picks.
    const strength=effects() && state.look.lens && !lens.failed ? state.look.fisheye : 0;
    const next=projection(strength,cam.projectionMatrix.data);
    if (next?.k!==rig.fisheye?.k || next?.scale!==rig.fisheye?.scale) rig.fisheye=next;
    const focus = rig.shot?.focus || state.focus;
    const point = state.active && track(rig,focus);
    marker.hidden = !effects() || !point || state.busy;
    if (!marker.hidden) {
      marker.style.left=point.u*100+'%';
      marker.style.top=point.v*100+'%';
    }
    if (!rig.aperture) sun=sampleSun(effects()?state.look:null);
    if (state.active && !state.busy) {
      ui.depth(focus,focus.locked && !point);
      ui.study(focus,sun);
    }
    const look=rig.aperture?{...state.look,lens:false}:state.look;
    lens.update(effects()?look:null,focus.F,focus.q,focus);
  });
  app.on('postrender',()=>{
    overlay.hidden=true;
    if (!needsFilm() || filmError || rig.aperture) return;
    try {
      finish(canvas);
      overlay.hidden=false;
    } catch (e) {
      filmError=e;
      warn('Film unavailable. '+e.message);
    }
  });
  paint();
  window.photography={rig,state,lens,actions,snapshot,canvas,overlay};
  if (location.hash==='#cleanup') {
    window.history.replaceState(null,'',location.pathname+location.search);
    mode(false,true);
  }
}

function boot() {
  if (!window.photoRig) return requestAnimationFrame(boot);
  try { open(window.photoRig); }
  catch(e) {
    console.error(e);
    const warning = document.createElement('div');
    warning.id='photo-error';
    warning.textContent='Photography unavailable. Original remains active. '+e.message;
    document.body.append(warning);
  }
}
boot();
