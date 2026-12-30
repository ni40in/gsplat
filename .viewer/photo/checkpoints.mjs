// Only the live worker may advertise a Brush checkpoint. Temporary previews
// stay out of exports/ so they can never become scenes or cleanup masters.
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {link,lstat,mkdtemp,open,readFile,rm,unlink} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const unavailable=()=>fail(409,'This training step is no longer available.');
const positive=n=>Number.isSafeInteger(n) && n>0;
const directory=path=>lstat(path).then(s=>s.isDirectory(),()=>false);
const regular=path=>lstat(path).then(s=>s.isFile() && s.size>0,()=>false);
const noFollow=constants.O_RDONLY|constants.O_NOFOLLOW;
const read=path=>readFile(path,{encoding:'utf8',flag:noFollow}).then(JSON.parse).catch(()=>null);
const running=task=>task?.progressive && !task.stopping && !task.finishStep &&
  task.child?.exitCode===null && !task.child.signalCode;

export function reportedCheckpoint(task,state) {
  if (!running(task) || state.stage!=='train') return;
  const {step,total,gaussians}=state.checkpoint??{};
  if (positive(step) && positive(total) && step<total && positive(gaussians))
    return {step,total,gaussians};
}

// Match tools/checkpoints.py. An earlier step may be selected after training
// advances, so check the header and byte count again before publishing it.
const fields=new Set(['x','y','z','opacity']);
for (const [prefix,count] of Object.entries({scale:3,rot:4,f_dc:3,f_rest:45}))
  for (let i=0;i<count;i++) fields.add(prefix+'_'+i);

async function countVertices(path) {
  if (!await regular(path)) return;
  const file=await open(path,noFollow);
  try {
    const data=Buffer.alloc(4096);
    const {bytesRead}=await file.read(data);
    const header=data.toString('latin1',0,bytesRead).match(/^ply\nformat binary_little_endian 1\.0\n[\s\S]*?\nend_header\n/)?.[0];
    if (!header) return;
    const elements=header.match(/^element .*$/gm);
    if (elements?.length!==1) return;
    const n=Number(elements[0].match(/^element vertex (\d+)$/)?.[1]);
    const remaining=new Set(fields);
    for (const field of header.match(/^property .*$/gm)??[])
      if (!remaining.delete(field.match(/^property float (\w+)$/)?.[1])) return;
    if (positive(n) && !remaining.size && header.length+4*n*fields.size===(await file.stat()).size)
      return n;
  } finally {await file.close();}
}

export function createCheckpoints({root,jobs,env,active}) {
  const validDir=async dir=>await directory(dirname(jobs)) && await directory(jobs) && await directory(dir);
  const current=task=>active()===task && running(task);

  async function verified(task,dir,step) {
    const status=join(dir,'status.json'),report=join(dir,'run.json');
    const folder=join(dir,'checkpoints');
    if (!await validDir(dir) || !await directory(folder) || !await regular(status) || !await regular(report))
      unavailable();
    const state=await read(status);
    const latest=reportedCheckpoint(task,state??{});
    const settings=(await read(report))?.settings;
    if (!latest || step>latest.step || settings?.total_steps!==latest.total ||
        !positive(settings.export_every) || step%settings.export_every) unavailable();
    const digits=String(step).padStart(String(latest.total).length,'0');
    const ply=join(folder,'export_'+digits+'.ply');
    const count=await countVertices(ply);
    if (!count || (step===latest.step && count!==latest.gaussians) || !current(task)) unavailable();
    return ply;
  }

  async function finish(task,dir,step) {
    const tmp=join(dir,'.finish-'+randomBytes(8).toString('hex'));
    const file=await open(tmp,'wx',0o600);
    try {
      try {await file.writeFile(JSON.stringify({step}));}
      finally {await file.close();}
      if (!current(task)) unavailable();
      // The worker claims this same name at normal completion. An atomic,
      // exclusive link means only one of the two decisions can succeed.
      await link(tmp,join(dir,'finish-request.json'));
      task.finishStep=step;
      return {step};
    } catch (e) {
      if (e.code==='EEXIST') fail(409,'A final training step has already been selected.');
      throw e;
    } finally {await unlink(tmp).catch(()=>{});}
  }

  async function discard(preview) {
    if (preview && await validDir(dirname(preview.folder)))
      await rm(preview.folder,{recursive:true,force:true}).catch(console.error);
  }

  async function preview(task,dir,step,ply) {
    const url='/scenes/'+task.info.id+'/checkpoint/'+step;
    const prior=task.preview;
    if (prior?.step===step && await directory(prior.folder) && await regular(prior.html)) return {url};
    const camera=join(dir,'camera.json');
    if (!await regular(camera)) unavailable();
    const folder=await mkdtemp(join(dir,'.checkpoint-'));
    const html=join(folder,'viewer.html');
    try {
      await run(join(root,'tools/export-viewer.sh'),[ply,html,camera],{cwd:root,env,timeout:180000});
      if (!await directory(folder) || !await regular(html)) throw Error('Missing checkpoint viewer');
      if (!current(task)) unavailable();
      task.preview={step,folder,html};
      await discard(prior);
      return {url};
    } catch (e) {
      await discard({folder});
      if (e.status) throw e;
      fail(500,'Could not prepare the preview. Training can continue without it.');
    }
  }

  return {
    async request(id,action,body) {
      const step=body?.step;
      if (!positive(step) || Object.keys(body).length!==1) fail(400,'Choose a valid training step.');
      const task=active();
      if (!running(task) || task.info.id!==id) unavailable();
      if (task.checkpointBusy) fail(409,'Wait for the current preview to finish.');
      task.checkpointBusy=true;
      try {
        const dir=join(jobs,id);
        const ply=await verified(task,dir,step);
        return await (action==='finish'?finish(task,dir,step):preview(task,dir,step,ply));
      } finally {task.checkpointBusy=false;}
    },
    async page(id,step) {
      const task=active(),cached=task?.preview;
      if (!cached || task.stopping || task.info.id!==id || cached.step!==step ||
          !await validDir(join(jobs,id)) || !await directory(cached.folder) || !await regular(cached.html))
        return;
      return readFile(cached.html,{flag:noFollow}).catch(()=>null);
    },
    release:task=>discard(task.preview)
  };
}
