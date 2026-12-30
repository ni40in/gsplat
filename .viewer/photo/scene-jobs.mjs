// The browser supplies a clip, a LiDAR capture or a scene ID. The server
// creates all of the paths passed to native tools.
// Each successful import is also a durable entry in the local scene library.
import {spawn,execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir,readFile,readdir,open,statfs,lstat,writeFile,rename,unlink,rmdir,rm} from 'node:fs/promises';
import {join,extname} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {findFootage} from './footage.mjs';
import {receiveLidar,validComponent} from './lidar-upload.mjs';
import {training,isPreset,defaultPreset} from './training.mjs';
import {createCheckpoints,reportedCheckpoint} from './checkpoints.mjs';
import {createProjectStore,defaultProject} from './project-store.mjs';
import {importId,repeatId,sceneId,originals,isSceneId} from './scene-id.mjs';
import {createDeletion} from './delete-scenes.mjs';

const run=promisify(execFile);
const terminal=new Set(['done','error','cancelled']);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const regular=path=>lstat(path).then(s=>s.isFile() && s.size>0,()=>false);
const directory=path=>lstat(path).then(s=>s.isDirectory(),()=>false);

function sceneError(e) {
  if (e.status) return {status:e.status,error:e.message};
  console.error(e);
  if (e.code==='EROFS')
    return {status:500,error:'The scene library is read-only. Double-click Photography.command on your Mac and try again in the viewer it opens.'};
  if (e.code==='ENOSPC')
    return {status:507,error:'The disk is full. Free up disk space and try again.'};
  return {status:500,error:'Local processing is unavailable. Check the terminal for details.'};
}

function sceneInfo(name) {
  if (typeof name!=='string' || !name.trim() || name.length>64 || /[\p{Cc}\p{Bidi_Control}]/u.test(name))
    fail(400,'Choose a scene name between 1 and 64 characters.');
  return {id:'scene-'+randomBytes(8).toString('hex'),name:name.trim(),created:Date.now()};
}

function metadata(req) {
  let options;
  try {options=JSON.parse(decodeURIComponent(req.headers['x-footage']));}
  catch {fail(400,'Missing clip information. Select the folder again.');}
  const {name,preset=defaultPreset,file,project=defaultProject,kind='video'}=options??{};
  const {refinePoses,depthFilter}=options??{};
  if ((refinePoses!==undefined || depthFilter!==undefined) &&
      (kind!=='lidar' || typeof refinePoses!=='boolean' || typeof depthFilter!=='boolean'))
    fail(400,'Set both LiDAR camera refinement and depth filtering to true or false.');
  const size=Number(req.headers['content-length']);
  if (req.headers['content-type']!=='application/octet-stream' ||
      !Number.isSafeInteger(size) || size<=0) fail(400,'Select a nonempty capture.');
  if (!isPreset(preset)) fail(400,'Unknown quality setting.');
  const info={...sceneInfo(name),preset,file,size,project};
  if (kind==='lidar') {
    if (!validComponent(file) || size<4) fail(400,'Select a complete LiDAR capture folder.');
    return {...info,kind,refinePoses:refinePoses??false,depthFilter};
  }
  if (kind!=='video' || typeof file!=='string' || file.length>255 || !findFootage([{name:file,size}]).length)
    fail(400,'Select a nonempty MOV or MP4 video.');
  return info;
}

async function jsonBody(req,limit,tooLarge) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
    fail(400,'Send the request as JSON.');
  if (Number(req.headers['content-length'])>limit) fail(413,tooLarge);
  const parts=[];
  let bytes=0;
  for await (const part of req.iterator({destroyOnReturn:false})) {
    bytes+=part.length;
    if (bytes>limit) fail(413,tooLarge);
    parts.push(part);
  }
  try {return JSON.parse(Buffer.concat(parts).toString('utf8'));}
  catch {fail(400,'Invalid JSON request.');}
}

async function projectField(req,key) {
  const data=await jsonBody(req,2048,'Project request exceeds 2 KiB.');
  if (typeof data?.[key]!=='string' || Object.keys(data).length!==1)
    fail(400,'Invalid project information.');
  return data[key];
}

// Stroke coordinates are captured in each view's CSS pixels. Keep the
// full projection and depth range so a later camera move cannot shift them.
async function readStrokes(req) {
  if (!Number(req.headers['content-length']) && !req.headers['transfer-encoding']) return;
  const strokes=await jsonBody(req,2*1024*1024,'Eraser strokes exceed 2 MiB.');
  if (!Array.isArray(strokes) || !strokes.length || strokes.length>256)
    fail(400,'Send between 1 and 256 eraser strokes.');
  const vector=(v,n)=>Array.isArray(v) && v.length===n && v.every(Number.isFinite);
  let count=0;
  for (const stroke of strokes) {
    const {matrix,size,range,radius,points}=stroke??{};
    if (!vector(matrix,12) || !vector(size,2) || !size.every(v=>v>0 && v<=65536) ||
        !vector(range,2) || range[0]<=0 || range[0]>=range[1] ||
        !Number.isFinite(radius) || radius<1 || radius>512 ||
        !Array.isArray(points) || !points.length || Object.keys(stroke).length!==5)
      fail(400,'Invalid eraser stroke.');
    count+=points.length;
    if (count>32768) fail(400,'Send at most 32,768 eraser points.');
    if (!points.every(p=>vector(p,2) && p[0]>=0 && p[0]<=size[0] && p[1]>=0 && p[1]<=size[1]))
      fail(400,'Eraser points must be inside the viewport.');
  }
  return strokes;
}

async function probe(video,env,signal) {
  try {
    const {stdout}=await run('ffprobe',['-v','error','-protocol_whitelist','file',
      '-format_whitelist','mov','-select_streams','v:0','-show_entries',
      'stream=width,height,codec_name:stream_disposition=attached_pic:format=duration','-of','json',video],
      {env,timeout:30000,signal});
    const {streams,format}=JSON.parse(stdout);
    const stream=streams?.[0];
    if (!stream?.width || !stream.height || !stream.codec_name || stream.disposition?.attached_pic ||
        !Number.isFinite(+format?.duration) || +format.duration<=0) throw Error();
    return +format.duration;
  } catch (e) {
    if (e.code==='ENOENT') fail(503,'FFprobe is missing. Check the local FFmpeg installation.');
    fail(422,'This clip has no readable MOV or MP4 video track. Choose another clip.');
  }
}

// An abruptly stopped worker can leave a nonterminal status on disk. A
// recovered entry must never make a partial viewer available to the browser.
async function describe(jobs,entry,live) {
  const {id,name,file,preset,created,duration,source,depth,strokes,sizeLimit,kind}=entry;
  const dir=join(jobs,id);
  const status=join(dir,'status.json');
  const state=(await regular(status)?await json(status).catch(()=>null):null) ?? (source
    ? {stage:'cleanup',progress:0,message:'Preparing a clean copy'}
    : {stage:'frames',progress:0,message:kind==='lidar'?'Preparing LiDAR model':'Preparing frames'});
  let {stage,progress,message}=state;
  if (live?.stopping) {
    stage='stopping'; message='Stopping processing…';
  } else if (live && terminal.has(stage)) {
    // Keep the slot occupied until the supervisor's exit code is known.
    stage='verify';message='Finishing the job…';
  } else if (stage==='done') {
    const exports=join(dir,'exports');
    if (!await directory(exports) || !await regular(join(exports,'scene.html')) || !await regular(join(exports,'scene.ply'))) {
      stage='error';message='Scene files are missing. Check the job directory.';
    }
  } else if (!terminal.has(stage) && !live) {
    stage='error';message=source?'Cleanup was interrupted. The original scene is unchanged.':
      'Processing was interrupted. Select the folder again to start a new job.';
  }
  return {id,name,preset,project:entry.project,file,created,duration,kind,source,depth,strokes,sizeLimit,stage,message:String(message||'').slice(0,480),
    progress:Math.max(0,Math.min(1,Number(progress)||0)),frames:state.frames?.count,
    savedStep:stage==='done' && Number.isSafeInteger(state.savedStep) && state.savedStep>0 ? state.savedStep : undefined,
    checkpoint:reportedCheckpoint(live,state)};
}

export function createSceneJobs(root,captureBusy=()=>false,{progressive=process.platform==='darwin'}={}) {
  const native=join(root,'splat-local-main'), jobs=join(native,'jobs');
  const python=join(native,'.venv/bin/python');
  const env={...process.env,PATH:'/opt/homebrew/bin:/usr/local/bin:'+process.env.PATH,SPLAT_OFFLINE:'1'};
  const library=createProjectStore(jobs,isSceneId);
  const hasOriginal=id=>regular(join(root,'results',id,'scene.html'));
  const ready=async id=>originals.includes(id)?hasOriginal(id):(await entry(id))?.stage==='done';
  let active=null,starting=false,deleting=null;
  const checkpoints=createCheckpoints({root,jobs,env,active:()=>active});
  const deletion=createDeletion({root,jobs,library,inventory,captureBusy,processing:()=>active?.info});

  function projectOf(item,{projects,moves}) {
    const id=moves[item.id]??item.project;
    return projects.some(p=>p.id===id)?id:defaultProject;
  }

  async function entry(id,includeFailed=false) {
    if (!sceneId(id)) return null;
    const dir=join(jobs,id);
    if (!await directory(dir)) return null;
    // repeat.sh writes a timestamped directory and run.json instead of import.json.
    const repeat=repeatId.exec(id);
    if (repeat) {
      const [,preset,year,month,day,hour,minute]=repeat;
      const report=await json(join(dir,'run.json')).catch(()=>null);
      if (report?.preset!==preset || !Number.isFinite(report.start)) return null;
      const name=`Wide · ${year}-${month}-${day} ${hour}:${minute}`;
      const item=await describe(jobs,{id,name,preset,created:report.start*1000});
      return item.stage==='done' || includeFailed ? item : null;
    }
    const info=await json(join(dir,'import.json')).catch(()=>null);
    if (info?.id!==id || typeof info.name!=='string' || !isPreset(info.preset)) return null;
    return describe(jobs,info,active?.info.id===id?active:null);
  }
  async function inventory(index) {
    const ids=await readdir(jobs).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    const history=(await Promise.all(ids.map(id=>entry(id,true))))
      .filter(Boolean).sort((a,b)=>b.created-a.created);
    for (const item of history) item.project=projectOf(item,index);
    const scenes=history.filter(job=>job.stage==='done').map(({id,name,preset,project,source,savedStep})=>
      ({id,name,preset,project,source,savedStep}));
    for (const id of originals) {
      if (await hasOriginal(id))
        scenes.push({id,name:id,preset:id.toLowerCase(),project:projectOf({id},index),original:true});
    }
    return {scenes,history};
  }
  async function list() {
    // A second tab must not navigate away based on a staged removal that
    // could still roll back.
    if (deleting) await deleting.catch(()=>{});
    const index=await library.read();
    const {scenes,history}=await inventory(index);
    if (deleting) return list();
    // A new repeat.sh run may arrive after its original project was removed.
    // Give such jobs their own group, never another shoot's project.
    if (!index.projects.some(p=>p.id===defaultProject) &&
        [...scenes,...history].some(item=>item.project===defaultProject)) {
      await library.update(async data=>{
        if (data.projects.some(p=>p.id===defaultProject)) return;
        const fresh=await inventory(data);
        if (![...fresh.scenes,...fresh.history].some(item=>item.project===defaultProject)) return;
        let name='Climbing wall',i=1;
        while (data.projects.some(p=>p.name.toLowerCase().replace(/\s+/gu,' ')===name.toLowerCase()))
          name='Climbing wall '+(++i);
        data.projects.push({id:defaultProject,name});
      });
      return list();
    }
    const current=active?.info;
    const job=current ? history.find(j=>j.id===current.id) || (current.source
      ? {...current,stage:'cleanup',progress:0,message:'Preparing a clean copy'}
      : {...current,stage:'copy',progress:0,message:current.kind==='lidar'?'Copying LiDAR model on this Mac':'Copying clip on this Mac'}) : history.find(j=>importId.test(j.id))??null;
    return {projects:index.projects,scenes,job};
  }

  async function cleanupInput(req,id) {
    let options;
    try {options=JSON.parse(decodeURIComponent(req.headers['x-cleanup']));}
    catch {fail(400,'Missing cleanup settings.');}
    const {name,depth,sizeLimit}=options??{};
    const info=sceneInfo(name);
    if (sizeLimit!==undefined) {
      if (!Number.isFinite(sizeLimit) || sizeLimit<=0) fail(400,'Choose a positive splat size limit.');
      info.sizeLimit=sizeLimit;
    }
    if (depth!==null && (!Number.isFinite(depth) || depth<=0))
      fail(400,'Choose a positive background distance.');
    const strokes=await readStrokes(req);
    if (depth===null && sizeLimit===undefined && !strokes)
      fail(400,'Choose a background distance, set a splat size limit or use the eraser.');
    if (strokes) info.strokes=strokes.length;
    const builtIn=originals.includes(id);
    const item=builtIn ? {id,stage:'done',name:id,preset:id.toLowerCase()} : await entry(id);
    if (item?.stage!=='done') fail(404,'Choose a completed scene.');
    info.project=projectOf(item,await library.read());
    const dir=join(jobs,builtIn?'wide-'+item.preset:id);
    // Both the directories and the final files must be real, not symlinks.
    if (!await directory(dir) || !await directory(join(dir,'exports')) || !await regular(join(dir,'camera.json')))
      fail(404,'Missing original scene folder or camera.');
    const ply=await lstat(join(dir,'exports/scene.ply')).catch(()=>null);
    if (!ply?.isFile() || !ply.size) fail(404,'Missing original Gaussian master.');
    // Allow room for the full PLY, temporary viewer assets and the final HTML.
    return {dir,strokes,reserve:2*ply.size+1e8,info:{...info,source:id,depth,file:item.name,preset:item.preset}};
  }

  async function terminalState(dir,stage,message) {
    const file=join(dir,'status.json');
    await writeFile(file+'.new',JSON.stringify({stage,progress:0,message}));
    await rename(file+'.new',file);
  }

  function cancel(task) {
    if (task.stopping) return;
    task.stopping=true;
    task.controller.abort();
    const child=task.child;
    if (!child?.pid) return;
    const signal=sig=>{
      if (child.exitCode!==null || child.signalCode!==null) return;
      try {process.kill(-child.pid,sig);} catch(e) {if(e.code!=='ESRCH') throw e;}
    };
    signal('SIGTERM');
    task.timer=setTimeout(()=>signal('SIGKILL'),8000);
    task.timer.unref();
  }

  async function startWorker(task,dir,input) {
    const {source,depth,preset,sizeLimit,kind,refinePoses,depthFilter}=task.info;
    const worker=join(root,'tools',kind==='lidar'?'import_lidar.py':'import_scene.py');
    const args=source ? [join(root,'tools/cleanup_scene.py'),input,dir,String(depth??0)] : [worker,input,dir,preset];
    if (source && sizeLimit!==undefined) args.push('--size-limit',String(sizeLimit));
    if (!source && kind==='lidar') {
      args.push(refinePoses?'--refine-poses':'--no-refine-poses');
      if (!depthFilter) args.push('--no-depth');
    }
    const log=await open(join(dir,'processing.log'),'wx',0o600);
    let child,exit;
    try {
      if (task.stopping) fail(409,'Processing cancelled.');
      child=task.child=spawn(python,['-u',...args],
        {cwd:root,env,detached:true,stdio:['ignore',log.fd,log.fd]});
      exit=new Promise(resolve=>child.once('close',resolve));
      await new Promise((ok,bad)=>{child.once('spawn',ok);child.once('error',bad);});
    } finally {await log.close();}
    if (process.platform==='darwin') {
      const wake=spawn('/usr/bin/caffeinate',['-i','-w',String(child.pid)],{stdio:'ignore'});
      wake.on('error',()=>{});
      wake.unref();
    }
    const finish=async code=>{
      clearTimeout(task.timer);
      const status=await json(join(dir,'status.json')).catch(()=>null);
      if (task.stopping && status?.stage!=='done') {
        await terminalState(dir,'cancelled',source?'Cleanup cancelled. The original scene is unchanged.':
          'Processing stopped. Your original capture is unchanged.');
      } else if (!terminal.has(status?.stage) || (code!==0 && status.stage==='done')) {
        await terminalState(dir,'error','The processor stopped unexpectedly. Check processing.log in the job folder.');
      }
    };
    exit.then(finish).catch(console.error).finally(()=>{
      if (active===task) active=null;
      checkpoints.release(task).catch(console.error);
    });
  }

  async function submit(req,sourceId) {
    if (deleting) fail(409,'Wait for deletion to finish.');
    if (starting || active) fail(409,'A scene is already processing. Wait for it to finish or cancel it first.');
    starting=true;
    try {return await start(req,sourceId);}
    finally {starting=false;}
  }

  async function start(req,sourceId) {
    const cleanup=sourceId && await cleanupInput(req,sourceId);
    const info=cleanup?.info ?? metadata(req);
    if (!cleanup && !(await library.read()).projects.some(p=>p.id===info.project))
      fail(400,'Choose an existing project.');
    const task=active={info,controller:new AbortController(),
      progressive:progressive && !cleanup && training[info.preset].engine==='Brush'};
    const {signal}=task.controller;
    const dir=join(jobs,info.id),source=join(dir,'source');
    const lidar=info.kind==='lidar';
    const input=join(source,lidar?'COLMAP_Text_Model':'clip'+extname(info.file).toLowerCase());
    let created=false,createdSource=false;
    try {
      await mkdir(jobs,{recursive:true});
      const {bavail,bsize}=await statfs(jobs);
      const required=cleanup?.reserve ?? info.size*(lidar?2:1)+training[info.preset].reserveGB*1e9;
      if (bavail*bsize<required) fail(507,'Free more disk space for the new scene.');
      await mkdir(dir,{mode:0o700});
      created=true;
      if (cleanup?.strokes)
        await writeFile(join(dir,'strokes.json'),JSON.stringify(cleanup.strokes),{flag:'wx'});
      if (!cleanup) {
        await mkdir(source,{mode:0o700});
        createdSource=true;
        if (lidar) {
          await receiveLidar(req,input,info.size,signal);
          // receiveLidar accepts only complete, photo-matched sensor sets.
          // Older clients opted into depth filtering by including the maps.
          const sensors=join(source,'sensor_data');
          const views=await directory(sensors)?(await readdir(sensors)).filter(f=>f.endsWith('.json')).length:0;
          info.depthFilter??=views>0;
          if (info.refinePoses && views<3)
            fail(400,'Camera refinement needs at least three matching LiDAR depth maps.');
          if (info.depthFilter && !views)
            fail(400,'Depth filtering needs matching LiDAR depth maps.');
        } else {
          await pipeline(req,createWriteStream(input,{flags:'wx',mode:0o600}),{signal});
          if ((await lstat(input)).size!==info.size) fail(400,'Incomplete video. Choose the folder again.');
          info.duration=await probe(input,env,signal);
        }
      }
      await writeFile(join(dir,'import.json'),JSON.stringify(info,null,2),{flag:'wx'});
      await startWorker(task,dir,cleanup?.dir ?? input);
      return {id:info.id};
    } catch (e) {
      // Only files in the newly allocated job belong to this request.
      if (created && !task.child?.pid) {
        for (const path of [join(dir,'import.json'),join(dir,'processing.log'),join(dir,'strokes.json')])
          await unlink(path).catch(()=>{});
        if (createdSource) await rm(source,{recursive:true,force:true}).catch(()=>{});
        await rmdir(dir).catch(()=>{});
      }
      if (active===task) active=null;
      if (signal.aborted) fail(409,'Processing cancelled.');
      throw e;
    }
  }

  async function handle(req) {
    if (req.url==='/scenes') {
      if (req.method==='GET') return list();
      if (req.method==='POST') return submit(req);
    }
    const remove=/^\/scenes\/(projects\/)?([\w-]+)\/delete$/.exec(req.url);
    if (remove && (req.method==='POST' || req.method==='GET')) {
      const token=req.method==='POST'?await projectField(req,'token'):undefined;
      if (deleting || (starting && !active)) fail(409,'Wait for processing or deletion to finish first.');
      const target={project:!!remove[1],id:remove[2]};
      if (token===undefined) return deletion.preview(target);
      deleting=deletion.remove(target,token);
      try {return await deleting;}
      finally {deleting=null;}
    }
    if (req.method!=='POST') fail(404,'Unknown scene action.');
    const actionStep=/^\/scenes\/(scene-[a-f0-9]{16})\/(checkpoint|finish)$/.exec(req.url);
    if (actionStep && progressive)
      return checkpoints.request(actionStep[1],actionStep[2],await jsonBody(req,2048,'Step request exceeds 2 KiB.'));
    if (req.url==='/scenes/projects') return library.save(await projectField(req,'name'));
    const rename=/^\/scenes\/projects\/([\w-]+)\/rename$/.exec(req.url);
    if (rename) return library.save(await projectField(req,'name'),rename[1]);
    const [,id,action]=/^\/scenes\/([\w-]+)\/(cleanup|cancel|reveal|move)$/.exec(req.url)??[];
    if (!id) fail(404,'Unknown scene action.');
    if (action==='move') {
      const project=await projectField(req,'project');
      return library.move(id,project,ready);
    }
    if (action==='cleanup' && (sceneId(id) || originals.includes(id))) return submit(req,id);
    if (action==='cancel' && importId.test(id)) {
      if (!active || active.info.id!==id) fail(409,'This job has already stopped.');
      cancel(active);
      return {id};
    }
    if (action!=='reveal') fail(404,'Unknown scene action.');
    const item=await entry(id);
    if (!item) fail(404,'Unknown scene.');
    const dir=join(jobs,id);
    await run('/usr/bin/open',[item.stage==='done'?join(dir,'exports'):dir]);
    return {id};
  }
  return {
    stop(){if(active) cancel(active);},
    list,
    async canCapture(id){return !deleting && await ready(id) && !deleting;},
    // Copies share their capture's thumbnail. Resolve only known job IDs,
    // never a file path supplied by the browser or a job's status report.
    async preview(id) {
      const seen=new Set();
      while (!originals.includes(id)) {
        if (seen.has(id)) return null;
        seen.add(id);
        const item=await entry(id);
        if (item?.stage!=='done') return null;
        if (!item.source) break;
        id=item.source;
      }
      const dir=join(jobs,originals.includes(id)?'wide-'+id.toLowerCase():id);
      const frames=join(dir,'frames');
      if (!await directory(dir) || !await directory(frames)) return null;
      const files=(await readdir(frames)).filter(f=>/^frame_\d+\.jpg$/.test(f)).sort();
      if (!files.length) return null;
      const frame=join(frames,files[Math.floor(files.length/2)]);
      return await regular(frame) ? readFile(frame) : null;
    },
    async viewer(id) {
      if ((await entry(id))?.stage!=='done') return null;
      return readFile(join(jobs,id,'exports/scene.html'),'utf8');
    },
    async route(req,send) {
      try {
        const page=/^\/scenes\/(scene-[a-f0-9]{16})\/checkpoint\/([1-9]\d*)$/.exec(req.url);
        if (page && req.method==='GET' && progressive) {
          const html=await checkpoints.page(page[1],Number(page[2]));
          if (!html) fail(404,'This training preview has expired.');
          return send(200,'text/html; charset=utf-8',html);
        }
        const body=await handle(req);
        const accepted=req.method==='POST' && (req.url==='/scenes' || req.url.endsWith('/cleanup'));
        send(accepted?202:200,'application/json',JSON.stringify(body));
      } catch(e) {
        req.resume();
        const {status,error}=sceneError(e);
        send(status,'application/json',JSON.stringify({error}));
      }
    }
  };
}
