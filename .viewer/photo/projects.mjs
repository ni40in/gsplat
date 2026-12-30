// The panel follows the loaded scene. Browsing another project shouldn't
// reload the model or discard a cleanup preview until a scene is opened.
const folder='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5a1 1 0 011-1h5l2 3h9a1 1 0 011 1v11a1 1 0 01-1 1H4a1 1 0 01-1-1Z"/></svg>';
const trash='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 001 1h10a1 1 0 001-1l1-14M10 10v7m4-7v7"/></svg>';

export function projectBrowser({rig,actions,presetName,request,refresh,openNew,deleteItems}) {
  const el=id=>document.getElementById(id);
  const scene=el('scene'),destination=el('scene-project'),trigger=el('projects');
  document.body.insertAdjacentHTML('beforeend',`
    <dialog id="projects-dialog" class="photo-dialog" aria-labelledby="projects-title">
      <div class="project-browser">
        <nav aria-label="Projects">
          <h2 id="projects-title">Projects</h2>
          <button id="new-project">+ New project</button>
          <select id="project-switch" aria-label="Browse projects"></select>
          <div id="project-list"></div>
        </nav>
        <section aria-labelledby="project-title">
          <div class="project-toolbar">
            <div class="project-heading">
              <h3 id="project-title"></h3>
              <button id="rename-project" aria-label="Rename project" title="Rename project">
                <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m3 21 5-1L21 7l-4-4L4 16zM14 6l4 4"/></svg>
              </button>
              <button id="delete-project" aria-label="Delete project" title="Delete project" aria-haspopup="dialog">${trash}</button>
            </div>
            <button id="project-new-scene" class="primary">+ New scene</button>
          </div>
          <div id="project-scenes"></div>
          <div id="project-empty" hidden>${folder}<strong></strong>
            <p></p>
          </div>
        </section>
        <button id="projects-close" aria-label="Close projects">×</button>
      </div>
    </dialog>
    <dialog id="project-editor" class="photo-dialog" aria-labelledby="project-action">
      <form>
        <h2 id="project-action"></h2>
        <label id="project-naming">Project name
          <input type="text" id="project-name" required maxlength="64" autocomplete="off">
        </label>
        <div id="project-moving" hidden>
          <p id="move-name"></p>
          <label>Move to project<select id="move-project"></select></label>
        </div>
        <p id="project-error" role="alert" hidden></p>
        <div class="project-actions">
          <button type="button" id="project-cancel">Cancel</button>
          <button type="submit" class="primary" id="project-save">Save</button>
        </div>
      </form>
    </dialog>
    <dialog id="delete-dialog" class="photo-dialog" aria-labelledby="delete-title" aria-describedby="delete-target delete-counts delete-effects delete-keep">
      <h2 id="delete-title"></h2>
      <strong id="delete-target"></strong>
      <p id="delete-counts" role="status"></p>
      <p id="delete-effects"></p>
      <p id="delete-keep"></p>
      <p id="delete-error" role="alert" hidden></p>
      <div class="project-actions">
        <button id="delete-cancel" autofocus>Cancel</button>
        <button id="delete-confirm" disabled></button>
      </div>
    </dialog>`);
  const dialog=el('projects-dialog'),editor=el('project-editor');
  const deletion=el('delete-dialog'),cancel=el('delete-cancel'),confirm=el('delete-confirm');
  const list=el('project-list'),mobile=el('project-switch'),rows=el('project-scenes');
  const name=el('project-name'),move=el('move-project'),error=el('project-error'),save=el('project-save');
  for (const modal of [dialog,editor,deletion]) {
    modal.onkeydown=modal.onkeyup=e=>e.stopPropagation();
  }
  let groups=new Map(),current,browsing,loaded;
  const groupOptions=()=>Array.from(groups.values(),p=>new Option(p.name,p.id));
  function open(id) {
    if (dialog.open) dialog.close();
    if (id && id!==rig.scene) location.assign('/'+id);
  }
  scene.onchange=()=>open(scene.value);
  scene.onfocus=refresh;
  scene.innerHTML=`
    <button type="button"><selectedcontent></selectedcontent></button>
    <optgroup label="Processed scenes"></optgroup>
    <optgroup label="Original capture"></optgroup>`;
  const [processed,captures]=scene.querySelectorAll('optgroup');
  // Use native options, keeping name and quality distinct in the styled picker.
  function renderPicker() {
    const group=groups.get(current.project);
    const items=group?.scenes??[];
    el('current-project').textContent=group?.name??'Projects';
    trigger.title=group?'Browse projects · '+group.name:'Browse projects';
    el('scene-count').textContent='('+items.length+')';
    el('scene-folder').hidden=!rig.scene || !!current.original;
    const available=items.filter(s=>!s.original);
    processed.replaceChildren(...available.map(item=>{
      const option=new Option(item.label,item.id);
      const quality=document.createElement('span');
      quality.innerHTML='<span> · </span>';
      quality.append(presetName(item.preset,item.savedStep));
      option.append(quality);
      return option;
    }));
    if (!rig.scene) {
      const empty=new Option(items.length?'Choose a scene':'No scenes yet','');
      empty.disabled=true;
      processed.prepend(empty);
    }
    processed.hidden=!processed.childElementCount;
    captures.replaceChildren(...items.filter(s=>s.original).map(s=>new Option(s.name,s.id)));
    captures.hidden=!captures.childElementCount;
    scene.value=rig.scene??'';
    scene.title=scene.selectedOptions[0].textContent;
    if (rig.scene) document.title=scene.title+' · '+group.name+' · Photography';
  }

  function sceneRow(item) {
    const row=document.createElement('div'),button=document.createElement('button');
    row.className='project-scene';
    button.dataset.open=item.id;
    button.innerHTML=`<span class="capture-frame">${folder}</span>
      <span class="scene-caption"><strong></strong><small></small></span>`;
    const image=new Image();
    image.alt='';
    image.loading='lazy';
    image.onerror=()=>image.remove();
    image.src='/scenes/'+item.id+'/preview';
    button.firstElementChild.append(image);
    button.querySelector('strong').textContent=item.label;
    const kind=item.source?'Clean copy':item.id.startsWith('wide-')?'Repeat run':'Imported';
    button.querySelector('small').textContent=item.original?'Original capture':presetName(item.preset,item.savedStep)+' · '+kind;
    button.onclick=()=>open(item.id);
    row.append(button);
    if (item.id===rig.scene) {
      button.setAttribute('aria-current','page');
      const badge=document.createElement('span');
      badge.className='viewing';
      badge.textContent='Viewing';
      button.append(badge);
    }
    if (groups.size>1) {
      const change=document.createElement('button');
      change.textContent='Move';
      change.dataset.move=item.id;
      change.setAttribute('aria-label','Move '+item.label+' to another project');
      change.onclick=()=>edit('move',item);
      row.append(change);
    }
    const remove=document.createElement('button');
    remove.dataset.delete=item.id;
    remove.title='Delete scene';
    remove.setAttribute('aria-label','Delete scene '+item.label);
    remove.setAttribute('aria-haspopup','dialog');
    remove.innerHTML=trash;
    remove.onclick=()=>reviewDeletion('scene',item);
    row.append(remove);
    return row;
  }

  function browse(id) {
    const group=groups.get(id);
    browsing=id;
    if (!rig.scene && current.project!==id) {
      current.project=id;
      renderPicker();
      scene.disabled=!group?.scenes.length;
    }
    mobile.hidden=!group;
    el('project-title').closest('.project-toolbar').hidden=!group;
    mobile.value=id;
    for (const button of list.children)
      button.setAttribute('aria-pressed',String(button.dataset.project===id));
    el('project-title').title=el('project-title').textContent=group?.name??'';
    rows.replaceChildren(...(group?.scenes??[]).map(sceneRow));
    rows.scrollTop=0;
    const empty=el('project-empty');
    empty.hidden=!!group?.scenes.length;
    empty.querySelector('strong').textContent=group?'No scenes yet':'No projects yet';
    empty.querySelector('p').textContent=group
      ? 'Choose New scene to import footage, or choose Move next to a scene in another project.'
      : 'Choose New project to start organizing your scenes.';
  }
  function renderBrowser() {
    list.replaceChildren(...Array.from(groups.values(),group=>{
      const button=document.createElement('button');
      button.dataset.project=group.id;
      button.title=group.name;
      button.innerHTML=folder+'<span></span><small></small>';
      button.querySelector('span').textContent=group.name;
      button.querySelector('small').textContent=group.scenes.length;
      button.onclick=()=>browse(group.id);
      return button;
    }));
    mobile.replaceChildren(...Array.from(groups.values(),p=>new Option(p.name+' ('+p.scenes.length+')',p.id)));
    browse(groups.has(browsing)?browsing:current.project);
  }
  trigger.onclick=()=>{
    if (rig.picking) actions.setPicking(false);
    browsing=current.project;
    dialog.showModal();
    renderBrowser();
    list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    refresh();
  };
  mobile.onchange=()=>browse(mobile.value);
  el('projects-close').onclick=()=>dialog.close();
  el('project-new-scene').onclick=()=>openNew(browsing);
  el('new-project').onclick=()=>edit('create');
  el('rename-project').onclick=()=>edit('rename',groups.get(browsing));
  el('delete-project').onclick=()=>reviewDeletion('project',groups.get(browsing));
  el('import-project').onclick=()=>edit('create');
  el('project-cancel').onclick=()=>editor.close();

  cancel.onclick=()=>deletion.close();
  deletion.oncancel=e=>{if (cancel.disabled) e.preventDefault();};
  let review=0;
  async function reviewDeletion(kind,item) {
    const project=kind==='project';
    const path='/scenes/'+(project?'projects/':'')+item.id+'/delete';
    const title=el('delete-title'),target=el('delete-target'),counts=el('delete-counts');
    const effects=el('delete-effects'),keep=el('delete-keep'),issue=el('delete-error');
    const action='Delete '+kind;
    title.textContent=action+'?';
    target.textContent=item.label??item.name;
    counts.textContent='Checking files…';
    effects.textContent=keep.textContent='';
    issue.hidden=true;
    confirm.textContent=action;
    confirm.disabled=true;
    confirm.hidden=false;
    cancel.disabled=false;
    cancel.textContent='Cancel';
    deletion.showModal();
    // Cancel can close one review and start another before the first GET returns.
    const ticket=++review;
    function showIssue(message) {
      issue.textContent=message;
      issue.hidden=false;
      confirm.hidden=true;
      cancel.disabled=false;
      cancel.textContent='Close';
      cancel.focus();
    }
    let plan;
    try {
      plan=await request(path);
      if (!deletion.open || ticket!==review) return;
      if (!plan.token) throw Error('Could not verify which files to delete.');
    } catch (e) {
      if (!deletion.open || ticket!==review) return;
      counts.textContent='';
      showIssue(e.message);
      refresh();
      return;
    }
    const label=item.name===plan.name && item.label ? item.label : plan.name;
    const quality=item.preset && !item.original?' · '+presetName(item.preset,item.savedStep):'';
    target.textContent=project ? plan.name : label+quality+' in “'+plan.project+'”';
    const count=(n,label)=>n+' '+label+(n===1?'':'s');
    const summary=[count(plan.scenes.length,'scene')];
    if (plan.failed) summary.push(count(plan.failed,'failed or cancelled job'));
    if (plan.captures) summary.push(count(plan.captures,'linked capture'));
    counts.textContent=summary.join(' · ');
    if (plan.scenes.length || plan.failed || plan.captures) {
      effects.textContent='This permanently deletes generated models, job files, camera settings and timelines.'+
        (plan.captures?' Linked stills and movie exports will also be deleted.':'');
    } else effects.textContent='This empty project will be permanently deleted.';
    keep.textContent='Raw inputs, original footage and independent copies '+
      (project?'in other projects':'of this scene')+' will be kept.';
    confirm.disabled=false;
    confirm.onclick=async()=>{
      if (confirm.disabled) return;
      confirm.disabled=cancel.disabled=true;
      confirm.textContent='Deleting…';
      try {
        const {deleted,warning}=await deleteItems(path,plan.token);
        const leaving=deleted.includes(rig.scene);
        const next=groups.get(current.project)?.scenes.find(s=>!deleted.includes(s.id));
        const leave=()=>location.replace(next?'/'+next.id:'/');
        if (warning) {
          title.textContent=project?'Project deleted':'Scene deleted';
          effects.textContent='';
          showIssue(warning);
          if (leaving) deletion.addEventListener('close',leave,{once:true});
        } else if (leaving) return leave();
        if (!leaving) await refresh();
        if (!warning) {
          deletion.close();
          el(groups.size?'project-new-scene':'new-project').focus();
        }
      } catch (e) {
        showIssue(e.message);
        refresh();
      }
    };
  }

  function edit(action,item) {
    const moving=action==='move',rename=action==='rename';
    el('project-action').textContent=moving?'Move scene':rename?'Rename project':'New project';
    el('project-naming').hidden=name.disabled=moving;
    el('project-moving').hidden=!moving;
    name.value=rename?item.name:'';
    if (moving) {
      el('move-name').textContent=item.label;
      move.replaceChildren(...groupOptions().filter(o=>o.value!==item.project));
    }
    save.textContent=moving?'Move scene':rename?'Save':'Create project';
    error.hidden=true;
    editor.showModal();
    if (moving) move.focus(); else {name.focus();name.select();}
    editor.querySelector('form').onsubmit=async e=>{
      e.preventDefault();
      if (save.disabled) return;
      save.disabled=true;
      error.hidden=true;
      try {
        const path=moving?'/scenes/'+item.id+'/move':'/scenes/projects'+(rename?'/'+item.id+'/rename':'');
        const result=await request(path,'POST',{'Content-Type':'application/json'},
          JSON.stringify(moving?{project:move.value}:{name:name.value.trim()}));
        const target=moving?result.project:result.id;
        const importing=el('scene-dialog').open;
        if (!importing) browsing=target;
        await refresh();
        if (importing && groups.has(target)) destination.value=target;
        editor.close();
      } catch (e) {
        error.textContent=e.message;
        error.hidden=false;
      } finally {save.disabled=false;}
    };
  }

  function update({projects,scenes}) {
    const key=JSON.stringify([projects,scenes]);
    if (loaded===key) return;
    groups=new Map(projects.map(p=>[p.id,{...p,scenes:[]}]));
    for (const item of scenes) groups.get(item.project).scenes.push(item);
    for (const group of groups.values()) {
      // Only disambiguate equal names and qualities within the same project.
      const counts=new Map();
      const title=s=>s.original?s.id:s.name+' · '+s.preset;
      for (const s of group.scenes) counts.set(title(s),(counts.get(title(s))||0)+1);
      for (const s of group.scenes) s.label=counts.get(title(s))>1?s.name+' · '+s.id.slice(-5):s.name;
    }
    current=scenes.find(s=>s.id===rig.scene) ??
      {project:groups.has(browsing)?browsing:projects[0]?.id};
    const selected=destination.value;
    destination.replaceChildren(...groupOptions());
    destination.disabled=!groups.size;
    if (!groups.size) destination.append(new Option('No projects yet',''));
    destination.value=groups.has(selected)?selected:current.project??'';
    renderPicker();
    if (dialog.open) renderBrowser();
    loaded=key;
  }

  return {
    update,
    get current(){return current;},
    hasName:title=>groups.get(current.project)?.scenes.some(s=>s.name===title),
    projectName:id=>groups.get(id)?.name,
    close:()=>dialog.close()
  };
}
