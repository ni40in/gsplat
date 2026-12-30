import {groups, looks, ranges, treatments, treatment, version, validPreset, lightFields, splatFields, sunDefaults} from './settings.mjs';
import {manual} from './focus.mjs';
import {dimensions} from './motion.mjs';
import {timeline} from './timeline.mjs';
import {focusMesh} from './studies.mjs';
import {sceneLibrary} from './new-scene.mjs';
import {cleanupPanel} from './cleanup.mjs';

const neutral = {farSigma:0,fisheye:0,swirl:0,curvature:0,saturation:1,warmth:0,shoulder:0,halation:0,
  veil:0,cornerLoss:0,grain:0,toe:0,split:0,ortho:0,tilt:0,swing:0,oval:1,
  exposure:0,flare:0,leak:0,develop:0,strokes:0,fade:0,dissolve:0};
const adjustmentHelp = {
  fisheye:'Widen the view and bend lines near the edges.',
  develop:'Drag right for dots, left for full detail.',
  strokes:'Turn distant detail into brushstrokes.',
  fade:'Soften distant colors with pale haze.',
  dissolve:'Fade splats out. At 1, all are hidden.'
};
function control(k) {
  const [label,min,max,step] = ranges[k];
  const help=adjustmentHelp[k];
  const caption = k in neutral
    ? `<button class="toggle" id="toggle-${k}" title="Bypass or restore ${label.toLowerCase()}">${label}</button>`
    : `<label for="${k}">${label}</label>`;
  return `<div class="rail">${caption}<input type="range" aria-label="${label}" id="${k}" min="${min}" max="${max}" step="${step}"
      ${help?'aria-describedby="help-'+k+'"':''}>
    <output for="${k}" id="read-${k}"></output></div>
    ${help?'<small class="effect-help" id="help-'+k+'">'+help+'</small>':''}`;
}
function component(k, title) {
  const film = k==='film';
  return `<section class="section">
    <div class="row"><label class="switch"><input type="checkbox" id="${k}">${title}</label>
    <select aria-label="${title} treatment" id="${k}-type">
      ${Object.keys(treatments[k]).map(name=>`<option value="${name}">${name}</option>`).join('')}
      <option disabled>Custom</option>
    </select>
    <button class="fold" id="${k}-fold" aria-expanded="${k==='lens'}" aria-controls="${k}-body" aria-label="Adjust ${title.toLowerCase()}">⌄</button></div>
    ${film?'<div class="pair"><button id="color">Color</button><button id="mono">Monochrome</button></div>':''}
    <div id="${k}-body" ${k==='lens'?'':'hidden'}>${groups[k].map(control).join('')}</div>
  </section>`;
}
const target = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 7V2H7M13 2H18V7M18 13V18H13M7 18H2V13"/><circle cx="10" cy="10" r="3.5"/></svg>';
const shutter = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7h4l2-3h6l2 3h4v13H3Z"/><circle cx="12" cy="13" r="4"/></svg>';

export function panel(rig,s,a) {
  const root = document.createElement('aside');
  root.id='photo';
  root.setAttribute('aria-label','Virtual camera');
  root.innerHTML=`
    <header class="row">
      <div class="pair"><button id="original">Original</button><button id="cleanup" aria-controls="cleanup-pane">Cleanup</button><button id="photo-on">Photography</button></div>
      <button class="fold" id="compact" aria-label="Collapse controls" title="Collapse controls" aria-expanded="true">⌄</button>
    </header>
    <div id="body">
      <div id="files">
        <button id="projects" aria-haspopup="dialog" aria-controls="projects-dialog" disabled>
          <svg width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" fill="none" stroke-width="1.4" aria-hidden="true">
            <rect x="1" y="1" width="5.5" height="5.5" rx="1"/><rect x="9.5" y="1" width="5.5" height="5.5" rx="1"/>
            <rect x="1" y="9.5" width="5.5" height="5.5" rx="1"/><rect x="9.5" y="9.5" width="5.5" height="5.5" rx="1"/>
          </svg>
          Projects <span aria-hidden="true">›</span> <strong id="current-project"></strong>
        </button>
        <div class="row">
          <label for="scene">Saved scenes <span id="scene-count" aria-hidden="true"></span></label>
          <button id="new-scene" aria-haspopup="dialog"><span aria-hidden="true">+</span> New scene</button>
        </div>
        <div class="row">
          <select id="scene"></select>
          <button id="scene-folder" aria-label="Show scene in Finder" title="Show scene in Finder" hidden><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 19V5a1 1 0 011-1h5l2 3h9a1 1 0 011 1v3H6L3 19h16l3-8h-1"/></svg></button>
        </div>
      </div>
      <button id="scene-activity" aria-haspopup="dialog" hidden></button>
      <section class="section" id="cleanup-pane" hidden></section>
      <div id="tools">
        <div class="row" id="choose"><select aria-label="Look" id="looks"></select>
          <select id="crop" aria-label="Aspect ratio"><option value="portrait">4 ∶ 5</option><option value="native">Native</option></select>
          <button id="library" aria-controls="library-body" aria-expanded="false">Presets</button></div>
        <div id="library-body" hidden>
          <div class="row"><input type="text" id="name" maxlength="64" aria-label="Preset name" placeholder="Preset name"><button id="save">Save</button></div>
          <div class="row"><button id="import">Import JSON</button><button id="download">Export JSON</button>
          <input id="upload" type="file" accept=".json,application/json" hidden></div>
        </div>
        <section class="section">
          <div class="row"><button id="pick">${target} Pick focus</button>
            <button id="lock" title="Track a point in the scene">Lock</button></div>
          <label class="row distance">Focus distance <span>scene units</span>
            <input id="distance" type="number" step="any" min=".001" max="100000" aria-describedby="focus-help"></label>
          <div class="row rack"><span>Near</span><input type="range" id="rack" aria-label="Focus distance" aria-describedby="focus-help" min="-4.605" max="4.605" step=".001"><span>Far</span></div>
          <details class="help">
            <summary>How focus distance works</summary>
            <p id="focus-help">This sets how far ahead the lens focuses. Units follow the model’s scale and may differ from meters. Lock tracks a point as you move. Editing the distance clears the lock.</p>
          </details>
          <div id="behind" hidden>Target behind camera. Last focus held.</div>
        </section>
        <nav class="pair" id="tabs" aria-label="Photography tools">
          <button id="optics-tab">Optics</button><button id="light-tab">Light</button><button id="splats-tab">Splats</button>
        </nav>
        <div id="optics-pane">
          ${component('lens','Lens')}${component('film','Film')}
          <small>Creative approximations · Tap a dot to bypass</small>
        </div>
        <section class="section" id="light-pane" hidden>
          ${control('exposure')}
          <div class="row heading"><strong>Sun direction</strong></div>
          <div class="row sun-actions"><button id="aim">${target} Place sun</button>
            <button id="remove-sun" disabled>Remove sun</button></div>
          ${lightFields.slice(1,5).map(control).join('')}
          <small id="sun-state"></small>
          <p>Place the sun just in front of a surface or set Range to infinity for a distant sun. Tap the Flare dot to hide it temporarily.</p>
          <div class="heading"><strong>Light leak</strong></div>
          ${lightFields.slice(5).map(control).join('')}
        </section>
        <section class="section" id="splats-pane" hidden>
          <strong>Scene effects</strong>
          ${splatFields.map(control).join('')}
          <p>Tap a dot to turn an effect off or back on.</p>
          <div class="row heading"><strong>Focus surface</strong>
            <label class="switch"><input id="mesh" type="checkbox" checked>Show</label></div>
          <canvas width="504" height="320" id="field" aria-label="3D focus surface viewed from outside the camera"></canvas>
          <small id="mesh-help">Drag to rotate · Gold marks focus</small>
          <p>The grid shows where the lens focuses. Shape it with Curvature, Tilt and Swing in Optics. Hiding the grid leaves the photo unchanged.</p>
        </section>
        <div class="row section" id="actions"><button id="compare" title="Hold or press backslash">Hold to compare</button>
          <button id="undo">Undo</button><button id="reset">Reset</button></div>
        <div class="row"><button id="still">${shutter} Save PNG</button><button id="motion" aria-controls="movie-body" aria-expanded="false">Motion</button></div>
        <div id="quality" class="row">
          <select id="pupil" aria-label="Still aperture">
            <option value="live">Live lens</option><option value="hexagon">Offline · Hexagon</option>
            <option value="disc">Offline · Disc</option><option value="oval">Offline · Oval</option>
          </select>
          <select id="samples" aria-label="Aperture samples" hidden>
            <option value="16">16 rays</option><option value="32">32 rays</option>
            <option value="64" selected>64 rays</option><option value="128">128 rays</option>
          </select>
        </div>
        <small id="offline-note" hidden>Stills only. A shared, flat focus plane replaces live swirl, tilt and curvature.</small>
        <div id="movie-body" hidden>
          <div class="row">${['A','B'].map(k=>`<button id="set${k}">Set ${k}</button><button id="go${k}">Go to ${k}</button>`).join('')}</div>
          <button id="movie">Save 6 s movie</button>
          <small id="movie-size"></small>
        </div>
        <small id="still-size"></small>
      </div>
    </div>`;
  document.body.append(root);
  document.body.insertAdjacentHTML('beforeend',`
    <div id="photo-message" role="status" hidden></div>
    <div id="photo-error" role="alert" hidden></div>
    <div id="photo-progress" hidden><div><span></span><button id="cancel">Cancel</button></div></div>`);
  const el=id=>document.getElementById(id);
  const pressed=(k,value)=>el(k).setAttribute('aria-pressed',String(value));
  const editor=timeline(el('movie-body'),rig,s,a);
  const drawMesh=focusMesh(el('field'),rig);
  let tab='optics';
  const tabs=['optics','light','splats'];
  for (const id of tabs) {
    el(id+'-tab').onclick=()=>{
      if (rig.picking==='sun') a.setPicking(false);
      tab=id;
      sync();
      rig.app.renderNextFrame=true;
    };
  }
  el('aim').onclick=()=>a.setPicking(rig.picking==='sun'?false:'sun');
  const hasSun=()=>Object.keys(sunDefaults).some(k=>s.look[k]!==sunDefaults[k]);
  el('remove-sun').onclick=()=>{
    if (s.busy || s.compare) return;
    // Cancel an outstanding placement before it can restore a removed sun.
    if (rig.picking==='sun') a.setPicking(false);
    if (!hasSun()) return;
    change(sunDefaults);
    previous.flare=.65;
    message('Sun removed. Undo restores its placement.');
  };
  el('mesh').onchange=()=>{
    el('field').hidden=el('mesh-help').hidden=!el('mesh').checked;
    rig.app.renderNextFrame=true;
  };
  el('pupil').onchange=e=>{
    el('samples').hidden=el('offline-note').hidden=e.target.value==='live';
  };
  let timer;
  function message(text,error=false) {
    const node=el(error?'photo-error':'photo-message');
    node.hidden=!text;
    node.textContent=text;
    if (error) node.onclick=()=>node.hidden=true;
    else {
      clearTimeout(timer);
      timer=setTimeout(()=>node.hidden=true,7000);
    }
  }
  function progress(text) {
    el('photo-progress').hidden=!text;
    el('photo-progress').querySelector('span').textContent=text;
    root.inert=!!text;
  }
  function depth(f,behind) {
    if (document.activeElement!==el('distance')) el('distance').value=f.F.toFixed(3);
    el('rack').value=Math.log(f.F);
    el('behind').hidden=!behind;
  }
  function change(fields,save=true) {a.edit({look:{...s.look,...fields}},save);}
  function fold(id) {
    const b=el(id), area=el(b.getAttribute('aria-controls'));
    b.onclick=()=>{
      area.hidden=!area.hidden;
      b.setAttribute('aria-expanded',!area.hidden);
      if (!area.hidden) area.scrollIntoView({block:'nearest'});
      sync();
    };
  }
  for (const id of ['lens-fold','film-fold','library','motion']) fold(id);
  el('compact').onclick=()=>{
    const collapsed=document.body.classList.toggle('compact');
    el('body').hidden=collapsed;
    el('compact').setAttribute('aria-expanded',!collapsed);
    el('compact').title=collapsed?'Expand controls':'Collapse controls';
    el('compact').setAttribute('aria-label',el('compact').title);
    a.layout();
  };
  el('original').onclick=()=>a.mode(false);
  el('cleanup').onclick=()=>{
    if (el('body').hidden) el('compact').click();
    a.mode(false,true);
  };
  el('photo-on').onclick=()=>{
    if (el('body').hidden) el('compact').click();
    a.mode(true);
  };
  const warn=text=>message(text,true);
  const scenes=sceneLibrary(rig,a,warn);
  const showCleanup=cleanupPanel(el('cleanup-pane'),rig,scenes,warn);
  el('crop').onchange=e=>a.edit({aspect:e.target.value});
  el('looks').onchange=e=>{
    const name=e.target.value;
    const look=s.presets.get(name) || looks[name];
    if (look) a.edit({look:{...look}});
    el('name').value=s.presets.has(name)?name:'';
  };
  el('pick').onclick=()=>a.setPicking(rig.picking!==true);
  el('lock').onclick=a.lock;
  el('distance').onchange=e=>{
    if (e.target.checkValidity() && e.target.valueAsNumber>0) a.edit({focus:manual(e.target.valueAsNumber)});
    else e.target.value=s.focus.F.toFixed(3);
  };
  function slide(k,apply) {
    let changing=false;
    const input=el(k);
    input.oninput=()=>{
      if (!changing) a.record([k==='rack'?'focus':'look']);
      changing=true;
      apply(input.valueAsNumber);
    };
    input.onchange=input.onblur=()=>changing=false;
  }
  slide('rack',v=>a.edit({focus:manual(Math.exp(v))},false));
  for (const k of Object.keys(ranges)) slide(k,v=>change({[k]:v},false));
  // Use the neutral value in exported looks too. Restore the last live
  // setting when a photographer toggles a single adjustment back on.
  const previous={...looks['Garden · Silver'],fisheye:1,tilt:.4,swing:.2,oval:2,split:.32,ortho:.85,
    exposure:.5,flare:.65,leak:.36,develop:.75,strokes:.82,fade:.45,dissolve:.6};
  for (const [k,off] of Object.entries(neutral)) {
    el('toggle-'+k).onclick=()=>change({[k]:s.look[k]===off?previous[k]:off});
  }
  for (const component of Object.keys(groups)) {
    el(component).onchange=e=>change({[component]:e.target.checked});
    el(component+'-type').onchange=e=>{
      change({[component]:true,...treatment(component,e.target.value)});
    };
  }
  el('mono').onclick=()=>change({monochrome:true,film:true});
  el('color').onclick=()=>change({monochrome:false,film:true});
  el('reset').onclick=a.reset;
  el('undo').onclick=a.undo;
  const compare=el('compare');
  compare.onpointerdown=e=>{compare.setPointerCapture(e.pointerId);a.compare(true);};
  compare.onpointerup=compare.onpointercancel=compare.onlostpointercapture=()=>a.compare(false);
  compare.onkeydown=e=>{if ([' ','Enter'].includes(e.key)) a.compare(true);};
  compare.onkeyup=compare.onblur=()=>a.compare(false);
  root.addEventListener('keydown',e=>e.stopPropagation());
  function error(e){message(e.message,true);}
  el('save').onclick=()=>{
    try {a.savePreset(el('name').value,s.look);}
    catch(e) {error(e);}
  };
  el('download').onclick=()=>{
    const name=el('name').value.trim() || el('looks').value;
    const json=JSON.stringify(validPreset({version,name,look:s.look}),null,2);
    const link=document.createElement('a');
    link.download=name+'.json';
    link.href=URL.createObjectURL(new Blob([json],{type:'application/json'}));
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  el('import').onclick=()=>el('upload').click();
  el('upload').onchange=async e=>{
    const file=e.target.files[0];
    e.target.value='';
    if (!file) return;
    try {
      if (file.size>16384) throw Error('Look file exceeds 16 KB.');
      const data=validPreset(JSON.parse(await file.text()));
      a.edit({look:data.look});
      el('name').value=data.name;
      message('Loaded “'+data.name+'”. Save to keep it in this browser.');
    } catch (e) {error(e);}
  };
  for (const [i,k] of ['A','B'].entries()) {
    el('set'+k).onclick=()=>a.savePose(i);
    el('go'+k).onclick=()=>a.recall(i);
  }
  el('still').onclick=()=>{
    const shape=el('pupil').value;
    const offline=shape==='live'?null:{shape,samples:+el('samples').value};
    a.output(false,rig.scene+' '+el('looks').value+(offline?' '+shape:''),null,offline).catch(error);
  };
  el('movie').onclick=()=>a.output(true,rig.scene+' motion').catch(error);
  el('cancel').onclick=a.cancel;
  function sync() {
    pressed('original',!s.active && !s.cleanup);
    pressed('cleanup',s.cleanup);
    showCleanup(s.cleanup);
    pressed('photo-on',s.active);
    el('tools').hidden=el('crop').hidden=!s.active;
    if (!s.active) return;
    el('crop').value=s.aspect;
    el('undo').disabled=!s.history.length;
    editor.sync();
    for (const id of tabs) {
      pressed(id+'-tab',tab===id);
      el(id+'-pane').hidden=tab!==id;
    }
    pressed('pick',rig.picking===true);
    pressed('aim',rig.picking==='sun');
    el('remove-sun').disabled=s.compare || (!hasSun() && rig.picking!=='sun');
    pressed('lock',s.focus.locked);
    pressed('compare',s.compare);
    pressed('mono',s.look.monochrome);
    pressed('color',!s.look.monochrome);
    const all=[...Object.entries(looks),...s.presets];
    const select=el('looks');
    if (select.length!==all.length+1) {
      select.replaceChildren(...all.map(([k])=>new Option(k,k)),new Option('Custom','Custom'));
      select.lastElementChild.disabled=true;
    }
    const match=keys=> ([,v])=>keys.every(k=>v[k]===s.look[k]);
    select.value=all.find(match(Object.keys(s.look)))?.[0]??'Custom';
    for (const [k,keys] of Object.entries(groups)) {
      el(k).checked=s.look[k];
      el(k+'-type').value=Object.entries(treatments[k]).find(match(keys))?.[0]??'Custom';
      el(k+'-body').classList.toggle('off',!s.look[k]);
    }
    for (const [k,[,,,step]] of Object.entries(ranges)) {
      el(k).value=s.look[k];
      const degrees=['azimuth','elevation','leakAngle'].includes(k);
      el('read-'+k).value=k==='sunDepth' && !s.look[k] ? '∞'
        : s.look[k].toFixed(String(step).split('.')[1]?.length||0)+(degrees?'°':'');
      if (k in neutral) {
        const on=s.look[k]!==neutral[k];
        pressed('toggle-'+k,on);
        if (on) previous[k]=s.look[k];
      }
    }
    for (const [i,k] of ['A','B'].entries()) el('go'+k).disabled=!s.poses[i];
    el('movie').disabled=!s.poses.every(Boolean);
    const ratio=s.aspect==='portrait'?.8:innerWidth/innerHeight;
    const size=movie=>{const d=dimensions(ratio,movie);return d.width+' × '+d.height;};
    el('still-size').textContent=size(false)+' px  ·  results/Photography';
    el('movie-size').textContent=size(true)+' px  ·  24 fps  ·  silent';
    el('still-size').hidden=!el('movie-body').hidden;
    depth(s.focus,false);
  }
  function study(focus,sun) {
    if (tab==='splats') drawMesh(s.look,focus);
    if (tab==='light') {
      const text=!s.look.flare?(hasSun()?'Flare off':'No sun placed'):rig.lightError?'Visibility unavailable':!sun?'Source outside view':sun.pending?'Checking visibility…'
        : Math.round(100*sun.visibility)+'% visible · '+(s.look.sunDepth?'finite range':'distant sun');
      if (el('sun-state').textContent!==text) el('sun-state').textContent=text;
    }
  }
  return {sync,message,progress,depth,study};
}
