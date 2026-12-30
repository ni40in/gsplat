import {findFootage} from './footage.mjs';
import {projectBrowser} from './projects.mjs';
import {training,defaultPreset} from './training.mjs';

const presetName=(id,step)=>training[id].engine+' '+training[id].label+
  (step?' · Step '+step.toLocaleString('en-US'):'');
const stages={
  copy:'Copying clip',lidar:'Preparing LiDAR model',align:'Aligning LiDAR cameras',cleanup:'Applying cleanup',
  frames:'Selecting frames',poses:'Recovering cameras',reconstructed:'Choosing a view',
  train:'Training splats',refine:'Refining detail',trained:'Preparing viewer',export:'Building viewer',verify:'Checking files',
  stopping:'Stopping',error:'Processing failed',cancelled:'Processing stopped',done:'Scene ready'
};
const isFinished=job=>['error','cancelled','done'].includes(job?.stage);
const folderIcon='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5a1 1 0 011-1h5l2 3h9a1 1 0 011 1v3H6L3 19h16l3-8h-1"/></svg>';

async function request(path,method='GET',headers={},body) {
  const res=await fetch(path,{method,headers,body});
  const data=await res.json();
  if (!res.ok) throw Error(data.error||'Could not reach the local processor.');
  if (path==='/scenes' && method==='GET') {
    data.lidarEnabled=res.headers.get('X-Photography-Lidar')==='1';
    data.posesEnabled=res.headers.get('X-Photography-Lidar-Poses')==='1';
    data.progressiveEnabled=res.headers.get('X-Photography-Progressive')==='1';
  }
  return data;
}

export function sceneLibrary(rig,actions,warn) {
  const el=id=>document.getElementById(id);
  const scene=el('scene'),start=el('new-scene'),activity=el('scene-activity');
  const dialog=document.createElement('dialog');
  dialog.id='scene-dialog';
  dialog.className='photo-dialog';
  dialog.setAttribute('aria-labelledby','scene-heading');
  dialog.innerHTML=`
    <div class="scene-top"><h2 id="scene-heading">New scene</h2>
      <button id="scene-close" type="button" aria-label="Close">×</button></div>
    <form id="scene-form">
      <label for="scene-project">Project</label>
      <div class="project-field">
        <select id="scene-project" required></select>
        <button type="button" id="import-project" aria-haspopup="dialog">+ New project</button>
      </div>
      <p class="folder-hint">Choose a video or SplatKing LiDAR capture folder, or a parent folder with several captures.</p>
      <input type="file" id="footage" webkitdirectory multiple hidden>
      <button type="button" id="browse-footage">${folderIcon}<span>Choose folder</span></button>
      <div id="clip-settings" hidden>
        <label for="clip-select">Capture</label>
        <select id="clip-select"></select>
        <div class="clip-summary">
          <video id="clip-preview" muted playsinline preload="metadata" hidden></video>
          <div><strong id="clip-file"></strong><small id="clip-info"></small></div>
        </div>
        <label class="lidar-option" id="depth-option" hidden><input type="checkbox" id="use-depth" disabled>
          Use LiDAR depth and confidence to filter initial points</label>
        <label class="lidar-option" id="poses-option" hidden><input type="checkbox" id="refine-poses" disabled>
          <span>Refine camera poses<small>Matching photos with LiDAR depth takes extra time.</small></span></label>
        <label for="scene-name">Scene name</label>
        <input id="scene-name" type="text" required maxlength="64" autocomplete="off">
      </div>
      <fieldset><legend>Training engine</legend>
        <div class="qualities">
          <label><input type="radio" name="engine" value="msplat"><span>msplat · Metal</span></label>
          <label><input type="radio" name="engine" value="Brush"><span>Brush</span></label>
        </div>
      </fieldset>
      <fieldset aria-describedby="quality-info"><legend>Quality</legend>
        <div class="qualities">${Object.entries(training).map(([id,{label}])=>
          '<label><input type="radio" name="quality" value="'+id+'"><span>'+label+'</span></label>').join('')}</div>
        <small id="quality-info"></small>
      </fieldset>
      <p id="capture-note" class="scene-note" aria-live="polite">Only the selected capture is copied to this Mac.</p>
      <button class="primary" id="create-scene" type="submit" disabled>Create scene</button>
    </form>
    <section id="scene-progress" hidden>
      <strong id="job-name"></strong>
      <small id="job-project"></small>
      <small id="job-source"></small>
      <div class="stage-row"><span id="job-stage"></span><span id="job-percent"></span></div>
      <progress id="stage-progress" max="1" aria-label="Current stage"></progress>
      <p id="job-message" role="status"></p>
      <div id="job-checkpoint" hidden>
        <label for="checkpoint-step">Checkpoint</label>
        <select id="checkpoint-step"></select>
        <div class="scene-actions">
          <button id="view-checkpoint">View progress</button>
          <button id="finish-scene" class="primary">Save and stop</button>
        </div>
        <a id="open-checkpoint" target="_blank" rel="noopener noreferrer" hidden></a>
      </div>
      <p id="job-note" class="scene-note"></p>
      <div class="scene-actions">
        <button id="cancel-scene">Cancel job</button>
        <button id="show-scene">${folderIcon} Show in Finder</button>
        <button id="another-scene">New scene</button>
        <button id="open-cleanup">Cleanup</button>
        <button id="open-scene" class="primary">Open scene</button>
      </div>
    </section>
    <p id="scene-error" role="alert" hidden></p>`;
  document.body.append(dialog);
  const form=el('scene-form'),video=el('clip-preview'),clip=el('clip-select'),name=el('scene-name');
  const browse=el('browse-footage'),create=el('create-scene'),cancel=el('cancel-scene');
  const progress=el('scene-progress'),bar=el('stage-progress'),error=el('scene-error');
  const depth=el('use-depth'),poses=el('refine-poses');
  const steps=el('checkpoint-step'),view=el('view-checkpoint');
  const finish=el('finish-scene'),previewLink=el('open-checkpoint');
  let lidarEnabled=false,posesEnabled=false,progressiveEnabled=false;
  let clips=[],url=null,job=null,upload=null,timer,watch=false,deleting=false,revision=0;
  let latest='',pending='',actionError='',finishing='';
  const viewed=new Map();
  const omitDepth=new WeakSet();
  const poseOverrides=new WeakMap();
  try {latest=sessionStorage.getItem('photo.processing')||'';} catch {}
  function remember(id) {
    latest=id;
    try {
      if (id) sessionStorage.setItem('photo.processing',id);
      else sessionStorage.removeItem('photo.processing');
    } catch {}
  }
  async function deleteItems(path,token) {
    // Ignore focus events and pending polls while the server stages the files.
    deleting=true;
    revision++;
    clearTimeout(timer);
    let result;
    try {
      result=await request(path,'POST',{'Content-Type':'application/json'},JSON.stringify({token}));
    } finally {deleting=false;}
    for (const id of result.deleted) {
      try {
        localStorage.removeItem('photo.v1.'+id);
        localStorage.removeItem('photo.v1.timeline.'+id);
      } catch {}
    }
    if (result.deleted.includes(latest)) remember('');
    if (result.deleted.includes(job?.id)) {
      job=null;
      activity.hidden=true;
    }
    return result;
  }
  function message(text='') {
    error.hidden=!text;
    error.textContent=text;
  }
  function release() {
    video.onloadedmetadata=video.onloadeddata=video.onerror=null;
    video.hidden=true;
    video.removeAttribute('src');
    video.load();
    if (url) URL.revokeObjectURL(url);
    url=null;
  }
  function clearSelection() {
    release();
    clips=[];
    clip.replaceChildren();
    el('footage').value='';
    el('clip-settings').hidden=true;
    browse.querySelector('span').textContent='Choose folder';
    quality();
    validateScene();
  }
  function validateScene() {
    const item=clips[clip.selectedIndex],lidar=item?.kind==='lidar';
    const blocked=lidar && !lidarEnabled;
    depth.disabled=el('depth-option').hidden=!lidar || blocked || !(progressiveEnabled || posesEnabled) || !item.depthViews;
    poses.disabled=el('poses-option').hidden=depth.disabled || !posesEnabled || item.depthViews<3;
    poses.checked=!poses.disabled && (poseOverrides.get(item) ?? !['instant','quick','draft'].includes(form.elements.quality.value));
    const depthFilter=!depth.disabled && depth.checked,refinePoses=poses.checked;
    const withDepth=depthFilter || refinePoses;
    if (lidar) {
      const size=item.size+(withDepth?item.depthBytes:0);
      const maps=withDepth?item.depthViews+(item.depthViews===1?' depth map · ':' depth maps · '):'';
      el('clip-info').textContent=item.images+' photos · '+maps+(size/1e6).toFixed(1)+' MB';
    }
    create.disabled=!item || !!item.problem || blocked || !name.value.trim() || !el('scene-project').value;
    const note=item?.problem || (blocked
      ? 'LiDAR needs the updated Mac viewer. After training finishes, stop the Mac viewer, reopen Photography.command and choose this folder again.'
      : withDepth ? 'The model, photos and matching depth, confidence and calibration files are copied to this Mac.'
      : lidar ? 'Only the model and photos are copied. The iPhone supplies camera poses and LiDAR points.'
      : item ? 'Only the selected video is copied to this Mac. Long clips may need extra frames for camera recovery.'
      : 'Only the selected capture is copied to this Mac.');
    if (el('capture-note').textContent!==note) el('capture-note').textContent=note;
    return {depthFilter,refinePoses};
  }
  function chooseClip() {
    release();
    message();
    const item=clips[clip.selectedIndex];
    name.value=item.name;
    depth.checked=!!item.depthViews && !omitDepth.has(item);
    quality();
    if (item.kind==='lidar') {
      el('clip-file').textContent=item.folder+' · LiDAR';
      validateScene();
      return;
    }
    const {file}=item;
    el('clip-file').textContent=file.name+' · '+item.stream;
    const size=(file.size/1e6).toFixed(1)+' MB';
    el('clip-info').textContent=size;
    // Some Macs can process HEVC through FFmpeg even when Chrome cannot
    // display a thumbnail. Browser preview support never gates training.
    video.onloadedmetadata=()=>{
      if (!Number.isFinite(video.duration)) return;
      el('clip-info').textContent=[size,video.duration.toFixed(1)+' s',video.videoWidth+' × '+video.videoHeight].join(' · ');
      video.currentTime=Math.min(1,video.duration/2);
    };
    video.onloadeddata=()=>video.hidden=false;
    video.onerror=()=>video.hidden=true;
    video.src=url=URL.createObjectURL(file);
    validateScene();
  }
  // Keep the older server's choices until it reports the new capabilities.
  const choices={msplat:'msplat',Brush:'detail'};
  function setProgressive(enabled) {
    if (enabled===progressiveEnabled) return;
    progressiveEnabled=enabled;
    if (!projects.current) {
      form.elements.engine.value=enabled?training[defaultPreset].engine:'msplat';
      choices.Brush=enabled?defaultPreset:'detail';
    } else if (!enabled && training[choices.Brush].progressive) {
      choices.Brush='detail';
    }
    quality();
  }
  function quality(){
    const engine=form.elements.engine.value;
    for (const option of form.elements.quality) {
      const preset=training[option.value];
      option.disabled=option.parentElement.hidden=preset.engine!==engine || (preset.progressive && !progressiveEnabled);
    }
    form.elements.quality.value=choices[engine];
    const description=training[choices[engine]].description+(progressiveEnabled && engine==='Brush'
      ? ' Training continues to the preset limit unless you save a checkpoint early.' : '');
    el('quality-info').textContent=clips[clip.selectedIndex]?.kind==='lidar'
      ? description.replace(/^Up to \d+ frames/,'All tracked photos') : description;
  }
  form.elements.engine.value='msplat';
  quality();
  form.onchange=e=>{
    if (e.target.name==='quality') choices[form.elements.engine.value]=e.target.value;
    if (e.target.name==='quality' || e.target.name==='engine') {
      quality();
      validateScene();
    }
  };
  name.oninput=validateScene;
  depth.onchange=()=>{
    const item=clips[clip.selectedIndex];
    if (depth.checked) omitDepth.delete(item); else omitDepth.add(item);
    validateScene();
  };
  poses.onchange=()=>{
    poseOverrides.set(clips[clip.selectedIndex],poses.checked);
    validateScene();
  };
  el('scene-project').onchange=validateScene;
  clip.onchange=chooseClip;
  browse.onclick=()=>el('footage').click();
  el('footage').onchange=e=>{
    const candidates=findFootage(e.target.files,{includeLidar:true,includeDepth:progressiveEnabled || posesEnabled});
    clearSelection();
    message();
    if (!candidates.length) return message('No usable video or LiDAR model found. Choose a MOV or MP4 folder or a complete SplatKing COLMAP_Text_Model folder.');
    clips=candidates;
    clip.replaceChildren(...clips.map((item,i)=>new Option(item.relativePath,String(i))));
    const videoIndex=clips.findIndex(item=>item.file);
    if (!lidarEnabled && videoIndex>=0) clip.selectedIndex=videoIndex;
    el('clip-settings').hidden=false;
    browse.querySelector('span').textContent='Change folder';
    chooseClip();
  };
  function showForm(project) {
    if (project) el('scene-project').value=project;
    validateScene();
    watch=false;
    message();
    progress.hidden=true;
    form.hidden=false;
    el('scene-heading').textContent='New scene';
  }
  function stageLabel({stage,kind}) {
    return stage==='copy' && kind==='lidar'?'Copying LiDAR model':stages[stage]||'Processing';
  }
  const count=n=>n.toLocaleString('en-US');
  function showCheckpoint() {
    const checkpoint=job.checkpoint;
    const available=progressiveEnabled && job.stage==='train' && !job.source &&
      training[job.preset]?.engine==='Brush' && Number.isSafeInteger(checkpoint?.step) && checkpoint.step>0;
    el('job-checkpoint').hidden=!available;
    if (!available) return;
    // Keep a previewed step selected even as newer checkpoints arrive.
    const selected=Number(steps.value);
    if (steps.options[0]?.value!==String(checkpoint.step)) {
      const options=[checkpoint,...viewed.values()].filter((item,i)=>!i || item.step!==checkpoint.step);
      steps.replaceChildren(...options.map(({step,total,gaussians},i)=>
        new Option((i?'Earlier':'Latest')+' · '+count(step)+' / '+count(total)+' steps · '+count(gaussians)+' splats',String(step))));
      if (viewed.has(selected)) steps.value=String(selected);
    }
    steps.disabled=!!pending || steps.length===1;
    view.disabled=finish.disabled=!!pending;
    view.textContent=pending==='view'?'Preparing preview…':'View progress';
    finish.textContent=pending==='finish'?'Saving…':'Save and stop';
  }
  function showJob() {
    if (!job) return;
    watch=true;
    form.hidden=true;
    progress.hidden=false;
    const {stage,name,preset,file,progress:value}=job;
    const end=isFinished(job),done=stage==='done';
    el('scene-heading').textContent=end?stages[stage]:job.source?'Saving clean copy':'Creating scene';
    el('job-name').textContent=name;
    el('job-project').textContent=projects.projectName(job.project)||'';
    el('job-source').textContent=job.source ? [file,
      job.sizeLimit && 'oversized splats',
      job.depth && 'cutoff at '+Number(job.depth.toPrecision(4))+' units',
      job.strokes && job.strokes+(job.strokes===1?' stroke':' strokes')].filter(Boolean).join(' · ')
      : file+' · '+presetName(preset,job.savedStep);
    el('job-stage').textContent=stageLabel(job);
    el('job-percent').textContent=value>0?Math.round(value*100)+'%':'';
    el('job-stage').parentElement.hidden=bar.hidden=end;
    if (value>0) bar.value=value; else bar.removeAttribute('value');
    el('job-message').textContent=job.message;
    el('job-note').textContent=done?'Saved the interactive scene.html and the full scene.ply master.':
      end?'':stage==='copy'?'Keep this tab open while the capture is copied.':
      'You can close this window and keep browsing. Leave the local server running until processing finishes.';
    showCheckpoint();
    if (!el('job-checkpoint').hidden) {
      el('job-note').textContent='Training continues while you preview in a new tab. Save and stop keeps the selected step. Cancel job discards the result.';
    }
    cancel.hidden=end;
    cancel.disabled=!!pending || stage==='stopping' || job.id===finishing;
    el('open-scene').hidden=!done;
    el('open-cleanup').hidden=!done || !!job.source;
    el('show-scene').hidden=!end;
    el('another-scene').hidden=!end || done || !!job.source;
  }
  function open(status,project) {
    if (rig.picking) actions.setPicking(false);
    message();
    if (status) showJob(); else showForm(project);
    dialog.showModal();
  }
  dialog.onclose=()=>{
    if (!upload) clearSelection();
    if (watch && isFinished(job)) {remember('');activity.hidden=true;}
    watch=false;
  };
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  dialog.addEventListener('keyup',e=>e.stopPropagation());
  el('scene-close').onclick=()=>dialog.close();
  const openNew=project=>open(job && !isFinished(job),project);
  start.onclick=()=>openNew(projects.current.project);
  activity.onclick=()=>open(true);
  el('another-scene').onclick=()=>{remember('');activity.hidden=true;showForm(job.project);};
  function navigate(hash='') {
    remember('');
    location.assign('/'+job.id+hash);
  }
  el('open-scene').onclick=()=>navigate();
  el('open-cleanup').onclick=()=>navigate('#cleanup');
  const reveal=id=>request('/scenes/'+id+'/reveal','POST').catch(e=>{
    if (dialog.open) message(e.message); else warn(e.message);
  });
  el('show-scene').onclick=()=>reveal(job.id);
  el('scene-folder').onclick=()=>reveal(rig.scene);
  const projects=projectBrowser({rig,actions,presetName,request,refresh,openNew,deleteItems});
  function lockNavigation(locked) {
    el('projects').disabled=locked;
    scene.disabled=locked || !scene.querySelector('option:not([disabled])');
  }
  lockNavigation(true);
  start.disabled=true;
  function update() {
    if (job?.id===finishing && job.stage==='train') {
      job.stage='trained';
      job.message='Saving the selected checkpoint…';
    }
    const running=job && !isFinished(job);
    if (running && job.id) remember(job.id);
    activity.hidden=!running && !(job?.id && job.id===latest);
    if (!activity.hidden) activity.textContent=stageLabel(job)+' · '+job.name;
    if (watch) showJob();
  }
  async function refresh() {
    clearTimeout(timer);
    const token=++revision;
    if (upload || deleting || pending) return;
    try {
      const current=await request('/scenes');
      if (token!==revision) return;
      lidarEnabled=current.lidarEnabled;
      posesEnabled=current.posesEnabled;
      setProgressive(current.progressiveEnabled);
      // Another tab may have deleted the loaded model or the last reported job.
      if (latest && latest!==current.job?.id && !current.scenes.some(s=>s.id===latest)) remember('');
      if (rig.scene && !current.scenes.some(s=>s.id===rig.scene)) return location.replace('/');
      projects.update(current);
      validateScene();
      lockNavigation(false);
      start.disabled=false;
      if (watch && job?.id && job.id!==current.job?.id) showForm();
      if (job?.id!==current.job?.id || !progressiveEnabled || current.job?.stage!=='train') {
        viewed.clear();
        steps.replaceChildren();
        previewLink.hidden=true;
      }
      if (job?.id!==current.job?.id || job?.stage!==current.job?.stage) actionError='';
      if (current.job?.id!==finishing || isFinished(current.job)) finishing='';
      job=current.job;
      if (watch) message(actionError);
      update();
      if (job && !isFinished(job)) timer=setTimeout(refresh,1500);
    } catch (e) {
      if (token!==revision) return;
      if (!projects.current) {
        el('scene-count').textContent='Retrying…';
        el('projects').title=e.message;
      }
      if (watch) message('Waiting for the local server to reconnect…');
      timer=setTimeout(refresh,4000);
    }
  }
  window.addEventListener('focus',refresh);
  window.addEventListener('pageshow',e=>{
    if (e.persisted) {
      scene.value=rig.scene??'';
      refresh();
    }
  });
  const initialized=refresh();

  form.onsubmit=e=>{
    e.preventDefault();
    const item=clips[clip.selectedIndex];
    const {depthFilter,refinePoses}=validateScene();
    if (create.disabled || upload || !form.querySelector('[name=quality]:checked:enabled')) return;
    const lidar=item.kind==='lidar';
    const info={file:lidar?item.folder:item.file.name,name:name.value.trim(),preset:form.elements.quality.value,project:el('scene-project').value};
    if (lidar) {
      info.kind='lidar';
      if (posesEnabled) Object.assign(info,{depthFilter,refinePoses});
    }
    let body;
    try {body=lidar?item.upload({depth:depthFilter || refinePoses}):item.file;}
    catch (error) {return message(error.message);}
    const xhr=upload=new XMLHttpRequest();
    revision++;
    clearTimeout(timer);
    message();
    job={...info,stage:'copy',progress:0,message:'Copying the selected capture locally…'};
    showJob();
    update();
    projects.close();
    lockNavigation(true);
    xhr.open('POST','/scenes');
    xhr.setRequestHeader('Content-Type','application/octet-stream');
    xhr.setRequestHeader('X-Footage',encodeURIComponent(JSON.stringify(info)));
    xhr.responseType='json';
    xhr.upload.onprogress=e=>{
      if (!e.lengthComputable) return;
      job.progress=e.loaded/e.total;
      if (job.progress===1) job.message=lidar?'Checking the LiDAR model…':'Checking the video track…';
      update();
    };
    xhr.onloadend=async()=>{
      const answer=xhr.response;
      upload=null;
      lockNavigation(false);
      if (xhr.status===202 && answer?.id) {
        job.id=answer.id;
        remember(answer.id);
        clearSelection();
        if (xhr.cancelled) await stopWorker(answer.id).catch(e=>message(e.message));
      } else {
        showForm();
        if (!dialog.open) clearSelection();
        const text=answer?.error||'Copy interrupted. Select the folder again.';
        if (!xhr.cancelled) dialog.open?message(text):warn(text);
      }
      refresh();
    };
    xhr.send(body);
  };
  // Focus changes (including opening a preview tab) trigger refresh. Invalidate
  // earlier polls and keep the selected job and step fixed during this request.
  async function runAction(action,send) {
    if (pending || !job?.id || isFinished(job)) return;
    revision++;
    clearTimeout(timer);
    pending=action;
    actionError='';
    message();
    update();
    try {await send(job.id);}
    catch(e) {
      actionError=e.message;
      if (dialog.open) message(actionError); else warn(actionError);
    } finally {
      pending='';
      update();
      refresh();
    }
  }
  const postStep=(path,step)=>request(path,'POST',{'Content-Type':'application/json'},JSON.stringify({step}));
  steps.onchange=()=>{previewLink.hidden=true;};
  view.onclick=()=>{
    if (el('job-checkpoint').hidden) return;
    const step=Number(steps.value);
    runAction('view',async id=>{
      previewLink.hidden=true;
      // Open on the click while user activation is available. If a browser
      // blocks the tab, offer a normal link after the viewer has been built.
      let tab;
      try {
        tab=window.open('about:blank','_blank');
        if (tab) {
          tab.opener=null;
          tab.document.body.textContent='Preparing preview for step '+count(step)+'…';
        }
      } catch {tab=null;}
      // The user may close the tab or navigate it elsewhere during conversion.
      const waiting=()=>{
        try {return tab && !tab.closed && tab.location.href==='about:blank';}
        catch {return false;}
      };
      const path='/scenes/'+id+'/checkpoint';
      try {
        const {url}=await postStep(path,step);
        if (url!==path+'/'+step) throw Error('The processor returned an unexpected preview link.');
        if (step===job.checkpoint.step) viewed.set(step,job.checkpoint);
        if (waiting()) tab.location.replace(url);
        else {
          previewLink.href=url;
          previewLink.textContent='Open preview for step '+count(step)+' in a new tab';
          previewLink.hidden=false;
        }
      } catch(e) {
        if (waiting()) tab.close();
        throw e;
      }
    });
  };
  finish.onclick=()=>{
    if (el('job-checkpoint').hidden || pending) return;
    const step=Number(steps.value);
    if (!window.confirm('Save “'+job.name+'” at step '+count(step)+' and stop training? Only the selected step will be exported. You cannot resume this run.')) return;
    runAction('finish',async id=>{
      await postStep('/scenes/'+id+'/finish',step);
      finishing=id;
    });
  };
  const stopWorker=id=>request('/scenes/'+id+'/cancel','POST');
  cancel.onclick=async()=>{
    cancel.disabled=true;
    if (upload) {
      upload.cancelled=true;
      // Once all bytes have arrived the processor may already be starting.
      // Wait for its ID so Cancel can stop that exact job.
      if (job.progress===1) {
        job.stage='stopping';
        job.message='Stopping processing…';
        update();
      } else upload.abort();
      return;
    }
    await runAction('cancel',async id=>{
      await stopWorker(id);
      job.stage='stopping';
    });
  };
  return {
    initialized,
    async suggestName() {
      await initialized;
      const base=(projects.current?.name||rig.scene).replace(/ · Clean(?: \d+)?$/u,'');
      for (let n=1; ;n++) {
        const suffix=n===1?' · Clean':' · Clean '+n;
        const title=base.slice(0,64-suffix.length).replace(/[\uD800-\uDBFF]$/,'').trimEnd()+suffix;
        if (!projects.current || !projects.hasName(title)) return title;
      }
    },
    async saveCopy(name,depth,strokes=[],sizeLimit) {
      if (upload || (job && !isFinished(job))) {
        open(true);
        message('Wait for this job to finish before saving a clean copy.');
        return;
      }
      const headers={'X-Cleanup':encodeURIComponent(JSON.stringify({name,depth,sizeLimit}))};
      if (strokes.length) headers['Content-Type']='application/json';
      const {id}=await request('/scenes/'+rig.scene+'/cleanup','POST',headers,
        strokes.length?JSON.stringify(strokes):undefined);
      remember(id);
      job={id,name,depth,sizeLimit,strokes:strokes.length,source:rig.scene,
        file:projects.current?.name||rig.scene,project:projects.current?.project,
        stage:'cleanup',message:'Preparing a new master…'};
      open(true);
      update();
      refresh();
    }
  };
}
