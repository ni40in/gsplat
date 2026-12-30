import {compileTimeline, fps, maxSeconds} from './motion.mjs';
import {readLocal, writeLocal} from './settings.mjs';

// The same sampled transform drives the editor and export. SuperSplat's
// orbit controller clamps pitch, so choose the equivalent Euler solution
// within ±90° after quaternion interpolation near a 180° yaw.
export function orbitPose(shot) {
  const angles=shot.angles.toArray();
  if (Math.abs(angles[0])>90) {
    angles[0]-=Math.sign(angles[0])*180;
    angles[1]=(angles[1]>0?180:-180)-angles[1];
    angles[2]+=angles[2]>0?-180:180;
  }
  return {...shot,position:shot.position.toArray(),angles,mode:'orbit'};
}

export function timeline(container,rig,s,a) {
  const root=document.createElement('section');
  root.id='timeline';
  root.className='section';
  root.innerHTML=`
    <div class="row"><strong>Timeline</strong><output id="timeline-time"></output></div>
    <div class="row"><button id="timeline-add">Add key</button>
      <button id="timeline-update" title="Replace the selected key with this view">Update</button>
      <button id="timeline-remove">Remove</button></div>
    <div id="timeline-controls">
      <div class="row"><select id="timeline-key" aria-label="Keyframe"></select>
        <button id="timeline-recall">Go to key</button></div>
      <div class="row">
        <label for="timeline-duration" title="Seconds from the previous key">Move (s)</label>
        <input id="timeline-duration" type="number" step=".25" min=".25" max="30" aria-label="Seconds from previous key" required>
        <label for="timeline-ev">EV</label>
        <input id="timeline-ev" type="number" min="-3" max="3" step="any" aria-label="Key exposure in stops" required>
      </div>
      <input id="timeline-scrub" type="range" min="0" step="1" value="0" aria-label="Scrub timeline">
      <button id="timeline-export">Export timeline</button>
    </div>
    <small id="timeline-status" role="status"></small>`;
  container.append(root);
  const el=id=>root.querySelector('#timeline-'+id);
  const storage='timeline.'+rig.scene;
  let keys=readLocal(storage,[]), sequence, index=0, frame=0, warning='';
  try {sequence=compileTimeline(keys);}
  catch {
    keys=[];
    sequence=compileTimeline(keys);
    warning='Saved timeline could not be read.';
  }
  const enabled=()=>!s.busy && !s.compare;
  const seconds=()=>sequence.count/fps;
  function sync() {
    const key=keys[index];
    root.inert=!enabled();
    el('add').disabled=seconds()>=maxSeconds;
    el('update').disabled=el('remove').disabled=!key;
    el('controls').hidden=!key;
    el('duration').disabled=index===0;
    el('scrub').disabled=!sequence.count;
    el('scrub').max=Math.max(0,sequence.count-1);
    el('scrub').value=frame;
    const time=frame && frame===sequence.count-1?seconds():frame/fps;
    el('time').value=time.toFixed(2)+' / '+seconds()+' s';
    el('scrub').setAttribute('aria-valuetext',el('time').value);
    el('export').disabled=seconds()<2;
    el('status').textContent=warning || (keys.length<2
      ? 'Add two views to animate camera, focus and exposure.'
      : seconds()<2 ? 'Set at least 2 seconds of motion.'
      : sequence.count+' frames at '+fps+' fps');
  }
  function selectKey() {
    el('key').selectedIndex=index;
    frame=sequence.ticks[index]??0;
    el('duration').value=index?keys[index].duration:'';
    el('duration').max=maxSeconds-seconds()+(keys[index]?.duration||0);
    el('ev').value=keys[index]?.exposure??'';
    sync();
  }
  function rebuild() {
    let time=0;
    el('key').replaceChildren(...keys.map((p,i)=>{
      if (i) time+=p.duration;
      return new Option('Key '+(i+1)+' · '+time+' s',String(i));
    }));
    selectKey();
  }
  function commit() {
    if (keys.length) keys[0].duration=0;
    sequence=compileTimeline(keys);
    warning='';
    try {writeLocal(storage,keys);}
    catch {warning='Timeline changes could not be saved in this browser.';}
    rebuild();
  }
  function show(pose,record) {
    rig.setPose({...pose,mode:'orbit'});
    a.edit({focus:structuredClone(pose.focus),look:{...s.look,exposure:pose.exposure}},record);
  }
  function recall() {
    if (!enabled()) return;
    selectKey();
    show(keys[index],true);
  }
  function snapshot(duration) {
    const p=a.snapshot();
    return {...p,exposure:p.exposure??s.look.exposure??0,duration};
  }
  el('add').onclick=()=>{
    if (!enabled() || seconds()>=maxSeconds) return;
    index=keys.length;
    keys.push(snapshot(index?Math.min(3,maxSeconds-seconds()):0));
    commit();
  };
  el('update').onclick=()=>{
    if (!enabled()) return;
    keys[index]=snapshot(keys[index].duration);
    commit();
  };
  el('remove').onclick=()=>{
    if (!enabled()) return;
    keys.splice(index,1);
    index=Math.max(0,Math.min(index,keys.length-1));
    commit();
  };
  el('key').onchange=e=>{
    index=e.target.selectedIndex;
    selectKey();
  };
  el('recall').onclick=recall;
  function editNumber(input,field) {
    if (!enabled()) return;
    if (!input.checkValidity()) {
      selectKey();
      el('status').textContent=field==='duration'
        ? 'Use 0.25 s steps up to 30 s total.' : 'Enter an exposure from −3 to +3 EV.';
      return;
    }
    keys[index][field]=input.valueAsNumber;
    commit();
    if (field==='exposure') recall();
  }
  el('duration').onchange=e=>editNumber(e.target,'duration');
  el('ev').onchange=e=>editNumber(e.target,'exposure');
  el('scrub').oninput=e=>{
    if (!enabled() || !sequence.count) return;
    frame=e.target.valueAsNumber;
    show(orbitPose(sequence.sample(rig,frame)),false);
    sync();
  };
  el('export').onclick=async()=>{
    if (!enabled() || seconds()<2) return;
    try {await a.output(true,'Timeline',structuredClone(keys));}
    catch(e) {warning=e.message;sync();}
  };
  rebuild();
  return {sync};
}
