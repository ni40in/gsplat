import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat,mkdir,mkdtemp,readdir,readFile,readlink,rename,rm,rmdir} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {ownedCaptures} from './encoder.mjs';
import {importId,originals} from './scene-id.mjs';

const run=promisify(execFile);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const info=path=>lstat(path).catch(e=>{if (e.code!=='ENOENT') throw e;});
const jobName=id=>originals.includes(id)?'wide-'+id.toLowerCase():id;
const changed=()=>fail(409,'The selection changed. Close this dialog and review the files again.');

async function checkFolder(path,optional=false) {
  const stat=await info(path);
  if (!stat && optional) return false;
  if (!stat?.isDirectory()) fail(409,'Cannot verify the '+basename(path)+' folder. No files were removed.');
  return true;
}

async function record(path) {
  if ((await info(path))?.isFile()) return readFile(path,'utf8').then(JSON.parse).catch(()=>null);
}

// Dual-camera recovery can store a second reconstruction outside the job.
// Only accept a direct sibling with a matching report and COLMAP model.
async function recovery(jobs,id) {
  const dir=join(jobs,id);
  const run=await record(join(dir,'run.json'));
  if (run?.recovery_report!=='recovery.json') return;
  const {work,model}=await record(join(dir,'recovery.json'))??{};
  if (typeof work!=='string' || dirname(work)!==jobs ||
      !/^[a-z0-9-]+-recovery-[A-Za-z0-9]{6}$/.test(basename(work)) ||
      typeof model!=='string' || !/^\d+$/.test(basename(model)) ||
      model!==join(work,'both/colmap/incfree',basename(model))) return;
  if (await checkFolder(work,true) && (await info(join(model,'cameras.bin')))?.isFile())
    return {work,source:run.camera_recovery?.source_job};
}

// The original folder chosen in Chrome can be anywhere, and may no longer
// exist. Discard a local input only after comparing its bytes to a raw file.
async function* rawFiles(dir) {
  for (const file of await readdir(dir,{withFileTypes:true})) {
    const path=join(dir,file.name);
    if (file.isDirectory()) yield* rawFiles(path);
    else if (file.isFile()) yield path;
  }
}

async function duplicate(file,raw) {
  const {size}=await lstat(file);
  for await (const candidate of rawFiles(raw)) {
    if ((await info(candidate))?.size!==size) continue;
    if (await run('/usr/bin/cmp',['-s',file,candidate]).then(()=>true,()=>false)) return true;
  }
  return false;
}

async function preserveInputs(dir,raw,move,undo) {
  const source=join(dir,'source');
  const inputs=[];
  if ((await info(source))?.isDirectory()) {
    for (const item of await readdir(source,{withFileTypes:true})) {
      if (!item.isSymbolicLink()) inputs.push(join(source,item.name));
    }
  }
  for (const item of await readdir(dir,{withFileTypes:true})) {
    if (item.isFile() && /\.(mov|mp4)$/i.test(item.name)) inputs.push(join(dir,item.name));
  }
  if (!inputs.length) return;
  if (!await checkFolder(raw,true)) await mkdir(raw);
  let saved;
  for (const file of inputs) {
    if ((await info(file))?.isFile() && await duplicate(file,raw)) continue;
    if (!saved) {
      saved=await mkdtemp(join(raw,basename(dir)+'-'));
      undo.push(()=>rmdir(saved));
    }
    const target=join(saved,basename(file));
    if (await info(target)) changed();
    await move(file,target);
  }
}

export function createDeletion({root,jobs,library,inventory,captureBusy,processing}) {
  const results=join(root,'results');
  async function checkRoots() {
    await checkFolder(dirname(jobs),true);
    await checkFolder(jobs,true);
  }
  async function plan({id,project},index) {
    const {scenes,history}=await inventory(index);
    const scene=project?null:scenes.find(s=>s.id===id);
    if (!project && !scene) fail(404,'This scene is no longer available.');
    const group=index.projects.find(p=>p.id===(project?id:scene.project));
    if (!group) fail(404,'This project is no longer available.');
    const items=project?scenes.filter(s=>s.project===id):[scene];
    const recoveries=new Map();
    for (const item of history) {
      if (!importId.test(item.id)) continue;
      const report=await recovery(jobs,item.id);
      if (report) recoveries.set(item.id,report);
    }
    // A failed cleanup or the failed draft feeding a dual-camera recovery
    // has no selectable scene of its own. Never cascade to a finished copy.
    const draft=recoveries.get(id)?.source;
    const sharedDraft=draft && [...recoveries].some(([key,r])=>key!==id && r.source===draft);
    const failed=history.filter(s=>s.project===group.id && s.stage!=='done' &&
      (project || s.source===id || (s.id===draft && !sharedDraft)));
    const ids=new Set([...items,...failed].map(s=>s.id));
    const active=processing();
    if (active && ((project && active.project===id) || ids.has(active.id) || ids.has(active.source)))
      fail(409,'Wait for processing to finish or cancel the job before deleting it.');
    const paths=[],folders=[];
    for (const key of ids) {
      if (captureBusy(key)) fail(409,'Wait for the scene capture to finish before deleting it.');
      const dir=join(jobs,jobName(key));
      await checkFolder(dir);
      if (originals.includes(key)) {
        const alias=join(results,key);
        await checkFolder(results);
        await checkFolder(join(dir,'exports'));
        if (!(await info(alias))?.isSymbolicLink() || resolve(results,await readlink(alias))!==join(dir,'exports'))
          fail(409,'Cannot verify the original scene link. No files were removed.');
        paths.push(alias);
      } else {
        const meta=join(dir,importId.test(key)?'import.json':'run.json');
        if (!(await info(meta))?.isFile()) changed();
      }
      const status=await record(join(dir,'status.json'));
      if (status && !['done','error','cancelled'].includes(status.stage))
        fail(409,'A job may still be processing. Wait for it to stop before deleting these files.');
      folders.push(dir);
    }
    const owned=new Set(),shared=new Set();
    for (const [key,{work}] of recoveries) (ids.has(key)?owned:shared).add(work);
    for (const dir of owned) if (!shared.has(dir)) folders.push(dir);
    const captures=await ownedCaptures(join(results,'Photography'),ids);
    paths.push(...folders,...captures);
    const summary={name:project?group.name:scene.name,project:group.name,
      scenes:items.map(({id,name})=>({id,name})),failed:failed.length,captures:captures.length};
    // Recompute from the locked library on confirmation, including the
    // identity of every folder. No client-supplied path reaches rename or rm.
    const files=await Promise.all(paths.sort().map(async path=>{
      const {dev,ino,birthtimeMs}=await lstat(path);
      return [path,dev,ino,birthtimeMs];
    }));
    const token=createHash('sha256').update(JSON.stringify([id,group.id,summary,files])).digest('hex');
    return {summary:{...summary,token},paths,folders,ids};
  }

  return {
    async preview(target) {
      await checkRoots();
      return (await plan(target,await library.read())).summary;
    },
    async remove(target,token) {
      await checkRoots();
      const undo=[];
      async function move(from,to) {
        await rename(from,to);
        undo.push(()=>rename(to,from));
      }
      let staged;
      const deleted=await library.update(async index=>{
        const {summary,paths,folders,ids}=await plan(target,index);
        if (token!==summary.token) changed();
        // Keep every rename reversible until the new index has been committed.
        if (paths.length) {
          staged=await mkdtemp(join(jobs,'.deleting-'));
          undo.push(()=>rmdir(staged));
          for (const path of paths) await move(path,join(staged,basename(path)));
          for (const path of folders)
            await preserveInputs(join(staged,basename(path)),join(root,'raw'),move,undo);
        }
        if (target.project) index.projects=index.projects.filter(p=>p.id!==target.id);
        for (const [id,project] of Object.entries(index.moves))
          if (ids.has(id) || (target.project && project===target.id)) delete index.moves[id];
        return [...ids];
      },async ()=>{
        for (const restore of undo.reverse()) await restore();
      });
      if (staged) {
        try {await rm(staged,{recursive:true,maxRetries:3});}
        catch (e) {
          console.error(e);
          return {deleted,warning:'Some files could not be removed. Check splat-local-main/jobs/'+basename(staged)+'.'};
        }
      }
      return {deleted};
    }
  };
}
