import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import fs,{mkdir,mkdtemp,readdir,readFile,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough,Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {createSceneJobs} from '../scene-jobs.mjs';
import {receiveLidar} from '../lidar-upload.mjs';
import {findFootage} from '../footage.mjs';

const clipInfo={name:'Climb · 1× Wide',file:'WIDE.MOV',preset:'draft'};
const wall={id:'climbing-wall',name:'Climbing wall'},project=wall.id;
const old={id:'scene-0000000000000001',name:'Older scene',preset:'preview',project};
const cut={name:'Near trees · 近',depth:6.25};
const stroke={matrix:[600,0,320,-100,0,-600,240,30,0,0,1,1],size:[640,480],
  range:[.1,10],radius:7.5,points:[[0,0],[83.45,17.1],[640,480]]};

// Stand in for the native pipeline inside an isolated workspace. No training,
// reconstruction, viewer conversion or access to a user's video is needed.
const worker=`
import json, os, sys, time
from pathlib import Path
src, target, setting, *options = sys.argv[1:]
job = Path(target)
info = json.loads((job / 'import.json').read_text())
if Path(__file__).name == 'cleanup_scene.py':
    files = ['import.json', 'processing.log']
    if 'strokes' in info:
        files.append('strokes.json')
        strokes = json.loads((job / 'strokes.json').read_text())
        assert isinstance(strokes, list) and len(strokes) == info['strokes'] > 0
    assert sorted(p.name for p in job.iterdir()) == files
    if info['depth'] is None:
        assert setting == '0' and ('sizeLimit' in info or info.get('strokes', 0) > 0)
    else:
        assert float(setting) == info['depth'] > 0
    if 'sizeLimit' in info:
        flag, value = options
        assert flag == '--size-limit' and float(value) == info['sizeLimit'] > 0
    else:
        assert not options
    expected = {'High': 'wide-high', 'Preview': 'wide-preview'}.get(info['source'], info['source'])
    assert Path(src) == job.parent / expected and Path(src) != job
    assert (Path(src) / 'camera.json').is_file()
    assert (Path(src) / 'exports/scene.ply').is_file()
elif Path(__file__).name == 'import_lidar.py':
    assert info['kind'] == 'lidar' and info['preset'] == setting
    expected = ['--refine-poses' if info['refinePoses'] else '--no-refine-poses']
    if not info['depthFilter']:
        expected.append('--no-depth')
    assert options == expected
    assert Path(src) == job / 'source/COLMAP_Text_Model'
    assert (Path(src) / 'sparse/0/cameras.txt').is_file()
    assert (Path(src) / 'images/sub/three.png').is_file()
else:
    assert not options
    assert Path(src).parent == job / 'source'
    assert Path(src).name == 'clip' + Path(info['file']).suffix.lower()
    assert Path(src).stat().st_size == info['size']
    assert info['preset'] == setting
assert os.environ['SPLAT_OFFLINE'] == '1'
def status(stage, progress):
    tmp = job / 'tmp.json'
    tmp.write_text(json.dumps(dict(stage=stage, progress=progress, frames=dict(count=4))))
    tmp.replace(job / 'status.json')
status('cleanup' if 'source' in info else 'training', .5)
if info['name'] == 'Wait':
    time.sleep(20)
if info['name'] == 'Crash':
    sys.exit(9)
out = job / 'exports'
out.mkdir()
(job / 'camera.json').write_text('{}')
(out / 'scene.html').write_text('Synthetic viewer')
(out / 'scene.ply').write_text('Synthetic splat')
status('done', 1)
`;

async function setup(t,captureBusy,progressive=true) {
  const root=await mkdtemp(join(tmpdir(),'photo-jobs-'));
  const create=()=>createSceneJobs(root,captureBusy,{progressive});
  let api=create();
  const restart=()=>{api.stop(); api=create();};
  const server=createServer((req,res)=>api.route(req,(status,type,body)=>{
    res.writeHead(status,{'Content-Type':type});
    res.end(body);
  }));
  t.after(async()=>{
    api.stop();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const jobs=join(root,'splat-local-main/jobs');
  async function request(url,status,options) {
    const response=await fetch(origin+url,options);
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    if (status>=400) assert.ok(data.error);
    return data;
  }
  const list=()=>request('/scenes',200);
  const post=(path,data,status=200)=>request('/scenes/'+path,status,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:typeof data==='string'?data:JSON.stringify(data)
  });
  const cancel=(id,status=200)=>request('/scenes/'+id+'/cancel',status,{method:'POST'});
  const cleanup=(id,changes={},status=202,body)=>request('/scenes/'+id+'/cleanup',status,{
    method:'POST',body,headers:{'X-Cleanup':encodeURIComponent(JSON.stringify({...cut,...changes}))}
  });
  const erase=(strokes,changes={},status=202)=>request('/scenes/'+old.id+'/cleanup',status,{
    method:'POST',body:typeof strokes==='string'?strokes:JSON.stringify(strokes),
    headers:{'Content-Type':'application/json',
      'X-Cleanup':encodeURIComponent(JSON.stringify({...cut,depth:null,...changes}))}
  });
  const submit=(body,changes={},status=202)=>request('/scenes',status,{
    method:'POST',body,headers:{
      'Content-Type':'application/octet-stream',
      'X-Footage':encodeURIComponent(JSON.stringify({...clipInfo,...changes}))
    }
  });
  async function wait(id,stage) {
    const end=Date.now()+8000;
    let current;
    do {
      current=await list();
      if (current.job?.id===id && current.job.stage===stage) return current;
      await delay(25);
    } while (Date.now()<end);
    assert.fail('Expected '+stage+', got '+JSON.stringify(current));
  }
  async function installWorkers() {
    const bin=join(root,'splat-local-main/.venv/bin');
    await mkdir(bin,{recursive:true});
    const python=execFileSync('python3',['-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
    await symlink(python,join(bin,'python'));
    await mkdir(join(root,'tools'));
    await writeFile(join(root,'tools/import_scene.py'),worker);
    await writeFile(join(root,'tools/import_lidar.py'),worker);
    await writeFile(join(root,'tools/cleanup_scene.py'),worker);
  }
  async function video() {
    await installWorkers();
    const path=join(root,'generated.mov');
    execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=blue:s=32x32:d=1:r=4',
      '-c:v','mpeg4','-an',path]);
    return readFile(path);
  }
  async function seed(item={...old,project:undefined},stage='done') {
    const dir=join(jobs,item.id);
    await mkdir(join(dir,'exports'),{recursive:true});
    if (item.id.startsWith('scene-')) {
      await writeFile(join(dir,'import.json'),JSON.stringify({created:1,...item}));
    } else if (item.preset) {
      await writeFile(join(dir,'run.json'),JSON.stringify({start:item.start,preset:item.preset}));
    }
    await writeFile(join(dir,'status.json'),JSON.stringify({stage,progress:1}));
    await writeFile(join(dir,'camera.json'),'{}');
    await writeFile(join(dir,'exports/scene.html'),'Existing viewer');
    await writeFile(join(dir,'exports/scene.ply'),'Existing splat');
  }
  return {api,root,jobs,origin,request,list,post,restart,cancel,submit,cleanup,erase,wait,installWorkers,video,seed};
}

test('project writes distinguish read-only storage, a full disk and unrelated errors without exposing paths',async t=>{
  const {jobs,post}=await setup(t);
  const log=t.mock.method(console,'error',()=>{});
  const makeDir=t.mock.method(fs,'mkdir');
  syncBuiltinESMExports();
  t.after(()=>{
    makeDir.mock.restore();
    syncBuiltinESMExports();
  });
  for (const [code,status,message] of [
    ['EROFS',500,/read-only.*Photography\.command/],
    ['ENOSPC',507,/disk is full/],
    ['EIO',500,/Check the terminal/]
  ]) {
    const failure=Object.assign(Error(code+' mkdir '+jobs),{code});
    makeDir.mock.mockImplementationOnce(async()=>{throw failure;});
    const {error}=await post('projects',{name:'Garden'},status);
    assert.match(error,message);
    assert.ok(!error.includes(jobs));
    if (code!=='ENOSPC') assert.doesNotMatch(error,/disk space/i);
    assert.equal(log.mock.calls.at(-1).arguments[0],failure);
  }
  const invalid=await post('projects',{name:''},400);
  assert.match(invalid.error,/project name/);
  assert.equal(log.mock.callCount(),3);
});

test('Projects remembers the selected Brush step after the worker and server exit',async t=>{
  const {jobs,seed,list,restart}=await setup(t);
  await seed({...old,preset:'quick'});
  await writeFile(join(jobs,old.id,'status.json'),JSON.stringify({stage:'done',progress:1,savedStep:500}));
  restart();
  const result=await list();
  assert.equal(result.scenes[0].savedStep,500);
  assert.equal(result.job.savedStep,500);
  assert.equal(result.job.checkpoint,undefined);
});

test('projects persist across restarts without rewriting existing scenes',async t=>{
  const {jobs,seed,list,post,restart}=await setup(t);
  const repeat='wide-high-20261217-194555-2Fa5bc';
  await seed();
  await seed({id:repeat,start:2,preset:'high'});
  const before=await list();
  assert.deepEqual(before.projects,[wall]);
  assert.deepEqual(before.scenes.map(s=>s.project),[project,project]);
  assert.equal(before.job.project,project);
  assert.deepEqual((await readdir(jobs)).sort(),[old.id,repeat]);
  const original=await readFile(join(jobs,old.id,'import.json'));
  const added=await post('projects',{name:'  Garden 🌳 '});
  assert.equal(added.name,'Garden 🌳');
  const renamed=await post('projects/'+added.id+'/rename',{name:'Garden'});
  assert.deepEqual(renamed,{id:added.id,name:'Garden'});
  restart();
  assert.deepEqual((await list()).projects,[wall,renamed]);
  for (const id of [old.id,repeat]) {
    assert.deepEqual(await post(id+'/move',{project:added.id}),{id,project:added.id});
  }
  restart();
  const after=await list();
  assert.deepEqual(after.scenes.map(s=>s.project),[added.id,added.id]);
  assert.equal(after.job.project,added.id);
  assert.deepEqual(await readFile(join(jobs,old.id,'import.json')),original);
  await post(old.id+'/move',{project});
  assert.equal((await list()).job.project,project);
});

test('new imports use their chosen project and cleanup inherits the current source project',async t=>{
  const {jobs,post,video,submit,wait,cleanup,seed}=await setup(t);
  const data=await video();
  const garden=await post('projects',{name:'Garden'});
  const {id}=await submit(data,{project:garden.id});
  const imported=await wait(id,'done');
  assert.equal(imported.job.project,garden.id);
  assert.equal(imported.scenes[0].project,garden.id);
  const info=id=>readFile(join(jobs,id,'import.json'),'utf8').then(JSON.parse);
  assert.equal((await info(id)).project,garden.id);
  await seed();
  await post(old.id+'/move',{project:garden.id});
  const copy=await cleanup(old.id,{project});
  const cleaned=await wait(copy.id,'done');
  assert.equal(cleaned.job.project,garden.id);
  assert.equal(cleaned.scenes[0].source,old.id);
  assert.equal((await info(copy.id)).project,garden.id);
  await post(old.id+'/move',{project});
  assert.equal((await wait(copy.id,'done')).scenes[0].project,garden.id);
});

test('moving an original preserves its URL and puts new clean copies in its project',async t=>{
  const {jobs,seed,post,list,cleanup,wait,installWorkers,restart}=await setup(t);
  await installWorkers();
  await seed({id:'wide-high'});
  const results=join(jobs,'../../results');
  await mkdir(results);
  await symlink(join(jobs,'wide-high/exports'),join(results,'High'));
  const target=await post('projects',{name:'Finals'});
  await post('High/move',{project:target.id});
  restart();
  assert.deepEqual((await list()).scenes,[{id:'High',name:'High',preset:'high',project:target.id,original:true}]);
  const {id}=await cleanup('High');
  const copy=await wait(id,'done');
  assert.equal(copy.job.project,target.id);
  assert.equal(copy.scenes[0].source,'High');
  assert.equal(await readFile(join(results,'High/scene.html'),'utf8'),'Existing viewer');
});

test('capture previews follow clean copies and ignore unavailable, linked or cyclic sources',async t=>{
  const {jobs,api,seed}=await setup(t);
  const copy={...old,id:'scene-0000000000000002',source:old.id};
  await seed();
  await seed(copy);
  assert.equal(await api.preview(copy.id),null);
  assert.equal(await api.preview('../'+old.id),null);
  const frames=join(jobs,old.id,'frames');
  await mkdir(frames);
  for (const n of [3,2,1]) await writeFile(join(frames,'frame_0000'+n+'.jpg'),'frame '+n);
  assert.equal((await api.preview(copy.id)).toString(),'frame 2');
  const middle=join(frames,'frame_00002.jpg');
  await rm(middle);
  await symlink(join(frames,'frame_00001.jpg'),middle);
  assert.equal(await api.preview(copy.id),null);
  await seed({...old,source:copy.id});
  assert.equal(await api.preview(copy.id),null);
});

test('concurrent project changes survive and invalid requests leave the index intact',async t=>{
  const {jobs,list,post,seed,submit,request}=await setup(t);
  await seed();
  const stale='scene-0000000000000002';
  await seed({...old,id:stale},'training');
  const names=['Café','Garden','Workshop','Forest'];
  const created=await Promise.all(names.map(name=>post('projects',{name})));
  const snapshot=await list();
  assert.deepEqual(new Set(snapshot.projects.map(p=>p.id)),new Set([project,...created.map(p=>p.id)]));
  for (const name of ['',null,12,'   ','a'.repeat(65),'\u202etext','bad\nname'])
    await post('projects',{name},400);
  for (const name of ['  CLIMBING   wall  ','cafe\u0301']) await post('projects',{name},409);
  await post('projects/'+created[0].id+'/rename',{name:'forest'},409);
  await post('projects/unknown/rename',{name:'Unused'},404);
  await post('projects','{',400);
  await post('projects',{name:'a'.repeat(2048)},413);
  await request('/scenes/projects',400,{method:'POST',body:'{}'});
  await post('projects',{id:'../bad',name:'Unused'},400);
  for (const id of ['High','Preview',stale,'fake-id']) await post(id+'/move',{project},404);
  for (const invalid of ['missing','../bad',null,false]) {
    await post(old.id+'/move',{project:invalid},400);
    await submit(Buffer.from('test'),{project:invalid},400);
  }
  assert.deepEqual(await list(),snapshot);
  const path=join(jobs,'projects.json');
  for (const bad of ['{','{"projects":[],"moves":{"High":"climbing-wall"}}']) {
    await writeFile(path,bad);
    await post('projects',{name:'Unused'},500);
    assert.equal(await readFile(path,'utf8'),bad);
  }
});

test('scene jobs reject invalid metadata, paths, references and unreadable bytes',async t=>{
  const {api,jobs,list,submit,request}=await setup(t);
  assert.deepEqual(await list(),{projects:[wall],scenes:[],job:null});
  const body=Buffer.from('not a movie');
  for (const changes of [{file:'../clip.mov'},{file:'dir/clip.mov'},{file:'hidden.txt'},
    {file:'0123456789ab4def8123456789abcdef.mp4'},{name:'  '},{name:'a'.repeat(65)},
    {name:'invalid\nname'},{preset:'other'}]) await submit(body,changes,400);
  await submit(Buffer.alloc(0),{},400);
  await request('/scenes',400,{method:'POST',body});
  await request('/scenes',404,{method:'DELETE'});
  await request('/scenes/scene-0000000000000001%2F..%2Fclip/cancel',404,{method:'POST'});
  assert.equal(await api.viewer('../source'),null);
  await submit(body,{},422);
  assert.deepEqual(await list(),{projects:[wall],scenes:[],job:null});
  assert.deepEqual(await readdir(jobs),[]);
});

const lidarInfo={kind:'lidar',file:'LidarSeries_20261224',preset:'msplat'};
const modelFiles=['sparse/0/cameras.txt','sparse/0/images.txt','sparse/0/points3D.txt',
  'images/one.jpg','images/two.JPEG','images/sub/three.png'];
function packLidar(paths=modelFiles,transform=index=>index) {
  const files=paths.map((_,i)=>Buffer.alloc(i===4?155000:20+i,i));
  const index=transform(paths.map((path,i)=>({path,size:files[i].length})));
  const data=Buffer.from(JSON.stringify(index));
  const prefix=Buffer.alloc(4);
  prefix.writeUInt32LE(data.length);
  return Buffer.concat([prefix,data,...files]);
}

test('a LiDAR capture reaches its own worker, survives restart and preserves input on deletion',async t=>{
  const {root,installWorkers,jobs,submit,wait,list,restart,request,post}=await setup(t);
  await installWorkers();
  const paths=[...modelFiles,'sparse/0/frames.txt','sparse/0/rigs.txt'];
  const inputs=paths.map((path,i)=>Object.assign(new File([Buffer.alloc(i===4?155000:20+i,i)],path.split('/').at(-1)),
    {webkitRelativePath:lidarInfo.file+'/COLMAP_Text_Model/'+path}));
  const [capture]=findFootage(inputs,{includeLidar:true});
  const {id}=await submit(capture.upload(),{kind:capture.kind,file:capture.folder,preset:lidarInfo.preset});
  const {job}=await wait(id,'done');
  assert.equal(job.kind,'lidar');
  assert.equal(job.file,lidarInfo.file);
  assert.equal(job.preset,'msplat');
  const dir=join(jobs,id,'source/COLMAP_Text_Model');
  assert.deepEqual(await readFile(join(dir,'images/two.JPEG')),Buffer.alloc(155000,4));
  assert.deepEqual(await readFile(join(dir,'images/sub/three.png')),Buffer.alloc(25,5));
  restart();
  assert.equal((await list()).scenes[0].id,id);
  const plan=await request('/scenes/'+id+'/delete',200);
  await post(id+'/delete',{token:plan.token});
  const [backup]=await readdir(join(root,'raw'));
  const recovered=join(root,'raw',backup,'COLMAP_Text_Model');
  assert.deepEqual(await readFile(join(recovered,'sparse/0/images.txt')),Buffer.alloc(21,1));
});

function lidarWithMaps(count) {
  const paths=['one','two','three'].slice(0,count).flatMap(stem=>
    ['.json','_depth.bin','_confidence.bin'].map(suffix=>'sensor_data/'+stem+suffix));
  return packLidar([...modelFiles,...paths]);
}

test('LiDAR pose and depth choices are independent, preserved and isolated from cleanup',async t=>{
  const {jobs,installWorkers,submit,wait,cleanup}=await setup(t);
  await installWorkers();
  const info=id=>readFile(join(jobs,id,'import.json'),'utf8').then(JSON.parse);
  for (const [maps,choices,expected] of [
    [0,{},[false,false]], [3,{},[false,true]],
    [0,{refinePoses:false,depthFilter:false},[false,false]],
    [3,{refinePoses:false,depthFilter:false},[false,false]],
    [1,{refinePoses:false,depthFilter:true},[false,true]],
    [3,{refinePoses:true,depthFilter:false},[true,false]],
    [3,{refinePoses:true,depthFilter:true},[true,true]]
  ]) {
    const {id}=await submit(lidarWithMaps(maps),{...lidarInfo,preset:'high',...choices});
    await wait(id,'done');
    const record=await info(id);
    assert.deepEqual([record.refinePoses,record.depthFilter],expected);
    if (choices.refinePoses && choices.depthFilter) {
      const copy=await cleanup(id);
      await wait(copy.id,'done');
      const clean=await info(copy.id);
      assert.equal(clean.source,id);
      assert.ok(!('refinePoses' in clean || 'depthFilter' in clean));
    }
  }
});

test('reject incomplete LiDAR options and requests without their required sensor sets',async t=>{
  const {jobs,submit,list}=await setup(t);
  const body=lidarWithMaps(3);
  for (const choices of [{refinePoses:false},{depthFilter:true},{refinePoses:true,depthFilter:0},
    {refinePoses:'false',depthFilter:false},{refinePoses:null,depthFilter:null}])
    await submit(body,{...lidarInfo,...choices},400);
  await submit(body,{refinePoses:true,depthFilter:true},400);
  await submit(lidarWithMaps(0),{...lidarInfo,refinePoses:false,depthFilter:true},400);
  await submit(lidarWithMaps(2),{...lidarInfo,refinePoses:true,depthFilter:false},400);
  assert.deepEqual(await readdir(jobs),[]);
  assert.equal((await list()).job,null);
});

test('reject unsafe LiDAR paths, duplicate entries and bad lengths before starting a worker',async t=>{
  const {submit,list,jobs}=await setup(t);
  const body=packLidar();
  for (const file of ['../other','..','bad/dir','',null]) await submit(body,{...lidarInfo,file},400);
  for (const path of ['images/../outside.jpg','images/hidden/.a.png','images/a\\b.jpg','images//a.png',
    'images/sub','images/one.JPG','images/one.jpg/x.png','images/\u202ed.jpg','/absolute.jpg',
    'sparse/0/images.txt','sparse/0/rigs.txt','sparse/0/points3D.bin','images/two.JPEG','images/zero.mov'])
    await submit(packLidar([...modelFiles,path]),lidarInfo,400);
  for (const invalid of [body.subarray(0,body.length-1),Buffer.concat([body,Buffer.alloc(1)]),
    Buffer.alloc(4,255),packLidar(modelFiles.slice(1)),packLidar(modelFiles.slice(0,-1)),
    packLidar(modelFiles,a=>[{...a[0],size:1.5},...a.slice(1)])])
    await submit(invalid,lidarInfo,400);
  assert.equal((await list()).job,null);
  assert.deepEqual(await readdir(jobs),[]);
});

test('LiDAR transport tolerates split headers, rejects symlinks and stops a stalled copy',async t=>{
  const {root}=await setup(t);
  const body=packLidar();
  const model=join(root,'model');
  const signal=new AbortController();
  await receiveLidar(Readable.from([body.subarray(0,2),body.subarray(2,7),body.subarray(7)]),
    model,body.length,signal.signal);
  assert.deepEqual(await readFile(join(model,'images/one.jpg')),Buffer.alloc(23,3));
  const link=join(root,'alias');
  await symlink(model,link);
  await assert.rejects(receiveLidar(Readable.from([body]),link,body.length,signal.signal),{code:'EEXIST'});
  await assert.rejects(receiveLidar(Readable.from([body.subarray(0,-1)]),join(root,'truncated'),
    body.length,signal.signal),{status:400});
  const stream=new PassThrough();
  const stalled=receiveLidar(stream,join(root,'partial'),body.length,signal.signal);
  stream.write(body.subarray(0,2));
  signal.abort();
  await assert.rejects(stalled);
  assert.ok(stream.destroyed);
});

test('LiDAR jobs use the shared busy and cancel controls',async t=>{
  const {submit,installWorkers,wait,cancel}=await setup(t);
  await installWorkers();
  const body=packLidar();
  const {id}=await submit(body,{...lidarInfo,name:'Wait'});
  await wait(id,'training');
  await submit(body,lidarInfo,409);
  await cancel(id);
  assert.deepEqual((await wait(id,'cancelled')).scenes,[]);
});

test('engine and quality survive a restart and are recognized on repeat runs',async t=>{
  const {video,submit,wait,seed,restart,list}=await setup(t);
  const clip=await video();
  for (const preset of ['preview','msplat','msplat-fast','detail']) {
    const {id}=await submit(clip,{preset:preset==='preview'?undefined:preset});
    const {job}=await wait(id,'done');
    assert.equal(job.preset,preset);
    const repeat='wide-'+preset+'-20261224-120000-abc123';
    await seed({id:repeat,preset,start:2});
    restart();
    const {scenes}=await list();
    for (const key of [id,repeat]) assert.equal(scenes.find(s=>s.id===key)?.preset,preset);
  }
});

test('one synthetic clip becomes a durable scene without overwriting prior jobs',async t=>{
  const {api,jobs,seed,video,submit,wait,cancel}=await setup(t);
  await seed();
  const data=await video();
  const {id}=await submit(data);
  assert.match(id,/^scene-[a-f0-9]{16}$/);
  const {job,scenes}=await wait(id,'done');
  assert.equal(job.duration,1);
  assert.equal(job.frames,4);
  assert.equal(job.progress,1);
  assert.deepEqual(scenes,[{id,name:clipInfo.name,preset:'draft',project},old]);
  assert.deepEqual(await readFile(join(jobs,id,'source/clip.mov')),data);
  assert.equal(await api.viewer(id),'Synthetic viewer');
  assert.equal(await api.viewer(old.id),'Existing viewer');
  await cancel(old.id,409);
});

test('busy worker rejects another submission, cancellation preserves the library and releases the slot',async t=>{
  const {api,seed,video,submit,wait,cancel,cleanup}=await setup(t);
  await seed();
  const data=await video();
  const {id}=await submit(data,{name:'Wait'});
  const active=await wait(id,'training');
  assert.equal(active.job.progress,.5);
  assert.equal(await api.viewer(id),null);
  await submit(data,{},409);
  await cleanup(old.id,{},409);
  await cancel(old.id,409);
  await cancel(id);
  assert.deepEqual((await wait(id,'cancelled')).scenes,[old]);
  assert.equal(await api.viewer(id),null);
  await cancel(id,409);
  const next=await submit(data);
  assert.notEqual(next.id,id);
  assert.equal((await wait(next.id,'done')).scenes.length,2);
});

test('worker failure is reported without promoting a partial scene',async t=>{
  const {api,seed,video,submit,wait}=await setup(t);
  await seed();
  const {id}=await submit(await video(),{name:'Crash'});
  const {job,scenes}=await wait(id,'error');
  assert.match(job.message,/processing\.log/);
  assert.deepEqual(scenes,[old]);
  assert.equal(await api.viewer(id),null);
  assert.equal(await api.viewer(old.id),'Existing viewer');
});

test('library recovery ignores invalid job directories, interrupted jobs and incomplete exports',async t=>{
  const {api,jobs,seed,list}=await setup(t);
  await seed();
  const partial={...old,id:'scene-0000000000000002',created:2};
  await seed(partial);
  await rm(join(jobs,partial.id,'exports/scene.ply'));
  assert.equal((await list()).job.stage,'error');
  const stale={...old,id:'scene-0000000000000003',created:3};
  await seed(stale,'training');
  await symlink(join(jobs,old.id),join(jobs,'scene-0000000000000004'));
  await mkdir(join(jobs,'wide-preview'));
  const {job,scenes}=await list();
  assert.equal(job.stage,'error');
  assert.equal(job.id,stale.id);
  assert.deepEqual(scenes,[old]);
  assert.equal(await api.viewer(stale.id),null);
  assert.equal(await api.viewer(partial.id),null);
});

test('completed repeat.sh scenes open and support cleanup without replacing import activity',async t=>{
  const {api,seed,list,cleanup,wait,installWorkers}=await setup(t);
  const high={id:'wide-high-20261217-194555-2Fa5bc',name:'Wide · 2026-12-17 19:45',preset:'high',project};
  const preview={id:'wide-preview-20261217-194455-r8tyU1',name:'Wide · 2026-12-17 19:44',preset:'preview',project};
  await seed({...high,start:120});
  await seed({...preview,start:60});
  assert.deepEqual(await list(),{projects:[wall],scenes:[high,preview],job:null});
  await seed({...old,created:90000});
  const {scenes,job}=await list();
  assert.deepEqual(scenes,[high,old,preview]);
  assert.equal(job.id,old.id);
  assert.equal(await api.viewer(high.id),'Existing viewer');
  await installWorkers();
  const {id}=await cleanup(high.id);
  const current=await wait(id,'done');
  assert.equal(current.job.source,high.id);
  assert.equal(current.job.file,high.name);
  assert.equal(current.job.preset,high.preset);
  assert.equal(await api.viewer(high.id),'Existing viewer');
});

test('repeat.sh entries require a matching job, completed status and real exported files',async t=>{
  const {api,jobs,seed,list,cleanup,request}=await setup(t);
  const item={id:'wide-preview-20261217-192500-d0gzG7',preset:'preview',start:120};
  const dir=join(jobs,item.id);
  await seed({...item,id:item.id+'more'});
  await seed({...item,id:'wide-high-20261217-192500-d0gzG7'});
  await seed(item,'testing');
  assert.deepEqual(await list(),{projects:[wall],scenes:[],job:null});
  assert.equal(await api.viewer(item.id),null);
  await cleanup(item.id,{},404);
  await request('/scenes/'+item.id+'/reveal',404,{method:'POST'});
  await seed(item);
  await rm(join(dir,'exports'),{recursive:true});
  await symlink(join(dir+'more','exports'),join(dir,'exports'));
  assert.deepEqual(await list(),{projects:[wall],scenes:[],job:null});
  assert.equal(await api.viewer(item.id),null);
});

test('cleanup accepts both built-in masters and completed imports, preserving their source files',async t=>{
  const {jobs,api,seed,installWorkers,cleanup,wait}=await setup(t);
  await installWorkers();
  await seed();
  const scenes=[old];
  for (const source of [{id:'High',name:'High',preset:'high'},{id:'Preview',name:'Preview',preset:'preview'},old]) {
    const dir=source===old ? old.id : 'wide-'+source.preset;
    if (source!==old) await seed({id:dir});
    const files=['camera.json','exports/scene.html','exports/scene.ply'];
    const readSource=()=>Promise.all(files.map(file=>readFile(join(jobs,dir,file),'utf8')));
    const originals=await readSource();
    const {id}=await cleanup(source.id,{name:'  '+cut.name+'  ',source:'../other',preset:'draft'});
    assert.match(id,/^scene-[a-f0-9]{16}$/);
    assert.notEqual(id,source.id);
    const current=await wait(id,'done');
    const info=JSON.parse(await readFile(join(jobs,id,'import.json'),'utf8'));
    for (const item of [current.job,info]) {
      assert.equal(item.source,source.id);
      assert.equal(item.file,source.name);
      assert.equal(item.preset,source.preset);
      assert.equal(item.depth,cut.depth);
      assert.equal(item.name,cut.name);
      assert.equal('strokes' in item,false);
      assert.equal('sizeLimit' in item,false);
    }
    scenes.unshift({id,name:cut.name,preset:source.preset,source:source.id,project});
    assert.deepEqual(current.scenes,scenes);
    assert.deepEqual(await readSource(),originals);
    assert.equal(await api.viewer(id),'Synthetic viewer');
    assert.ok(!(await readdir(join(jobs,id))).includes('source'));
  }
});

test('cleanup rejects invalid bodies, malformed values, invalid IDs and unfinished sources',async t=>{
  const {jobs,request,seed,cleanup}=await setup(t);
  await seed();
  const route='/scenes/'+old.id+'/cleanup';
  await request(route,404);
  await request(route,400,{method:'POST'});
  await request(route,400,{method:'POST',headers:{'X-Cleanup':'%'}});
  await request(route,400,{method:'POST',headers:{'X-Cleanup':'{"depth":1e309,"name":"Bad"}'}});
  await cleanup(old.id,{},400,'body');
  for (const depth of [0,-5,undefined,null,'6.5',true]) await cleanup(old.id,{depth},400);
  for (const name of ['',undefined,1,'  ','a'.repeat(65),'\u202ehidden','a\nb']) await cleanup(old.id,{name},400);
  for (const id of ['high','wide-high','%2E%2E%2Fwide-high','High/exports','scene-abcd','scene-abcdef1234567890'])
    await cleanup(id,{},404);
  const stale={...old,id:'scene-0000000000000002'};
  await seed(stale,'training');
  await cleanup(stale.id,{},404);
  assert.deepEqual((await readdir(jobs)).sort(),[old.id,stale.id]);
});

test('cleanup requires a real scene folder, camera and exported master',async t=>{
  const {jobs,seed,cleanup}=await setup(t);
  await seed();
  await cleanup('Preview',{},404);
  await symlink(join(jobs,old.id),join(jobs,'wide-preview'));
  await cleanup('Preview',{},404);
  const dir=join(jobs,'wide-high');
  await seed({id:'wide-high'});
  for (const file of ['camera.json','exports/scene.ply']) {
    const path=join(dir,file);
    await rm(path);
    await cleanup('High',{},404);
    await symlink(join(jobs,old.id,file),path);
    await cleanup('High',{},404);
    await rm(path);
    await writeFile(path,'');
    await cleanup('High',{},404);
    await writeFile(path,'Restored');
  }
  await rm(join(dir,'exports'),{recursive:true});
  await symlink(join(jobs,old.id,'exports'),join(dir,'exports'));
  await cleanup('High',{},404);
  assert.deepEqual((await readdir(jobs)).sort(),[old.id,'wide-high','wide-preview']);
});

test('cleanup shares the import slot and preserves the original through cancellation or failure',async t=>{
  const {api,jobs,cleanup,submit,cancel,seed,wait,installWorkers}=await setup(t);
  await installWorkers();
  await seed();
  const {id}=await cleanup(old.id,{name:'Wait'});
  const {job}=await wait(id,'cleanup');
  assert.equal(job.source,old.id);
  assert.equal(job.depth,cut.depth);
  assert.equal(job.file,old.name);
  await submit(Buffer.from('busy'),{},409);
  await cleanup(old.id,{},409);
  await cancel(id);
  const stopped=await wait(id,'cancelled');
  assert.deepEqual(stopped.scenes,[old]);
  assert.match(stopped.job.message,/original scene/);
  assert.ok(!(await readdir(join(jobs,id))).includes('source'));
  const failed=await cleanup(old.id,{name:'Crash'});
  assert.deepEqual((await wait(failed.id,'error')).scenes,[old]);
  assert.equal(await api.viewer(failed.id),null);
  assert.equal(await api.viewer(old.id),'Existing viewer');
  assert.equal(await readFile(join(jobs,old.id,'exports/scene.ply'),'utf8'),'Existing splat');
});

test('eraser strokes are saved separately, with or without a depth limit',async t=>{
  const {jobs,seed,erase,installWorkers,wait}=await setup(t);
  await installWorkers();
  await seed();
  const strokes=[stroke,{...stroke,radius:512,size:[65536,65536],points:[[65536,0]]}];
  for (const depth of [null,cut.depth]) {
    const {id}=await erase(strokes,{depth,strokes:99});
    const {job,scenes}=await wait(id,'done');
    const info=JSON.parse(await readFile(join(jobs,id,'import.json'),'utf8'));
    for (const item of [job,info]) {
      assert.equal(item.source,old.id);
      assert.equal(item.strokes,2);
      assert.equal(item.depth,depth);
      assert.equal('sizeLimit' in item,false);
    }
    assert.deepEqual(scenes[0],{id,name:cut.name,preset:old.preset,source:old.id,project});
    assert.deepEqual(JSON.parse(await readFile(join(jobs,id,'strokes.json'),'utf8')),strokes);
    assert.ok(!(await readdir(join(jobs,old.id))).includes('strokes.json'));
  }
});

test('size limit works alone and alongside a background cut, strokes or both',async t=>{
  const {jobs,seed,erase,cleanup,installWorkers,wait}=await setup(t);
  await installWorkers();
  await seed();
  for (const depth of [null,cut.depth]) {
    for (const painted of [false,true]) {
      const options={depth,sizeLimit:.0375};
      const {id}=painted ? await erase([stroke],options) : await cleanup(old.id,options);
      const {job}=await wait(id,'done');
      const info=JSON.parse(await readFile(join(jobs,id,'import.json'),'utf8'));
      for (const item of [job,info]) {
        assert.equal(item.source,old.id);
        assert.equal(item.depth,depth);
        assert.equal(item.sizeLimit,options.sizeLimit);
        assert.equal(item.strokes,painted?1:undefined);
      }
    }
  }
});

test('an invalid size limit or missing depth is rejected before creating a job',async t=>{
  const {jobs,seed,erase,cleanup,request}=await setup(t);
  await seed();
  for (const sizeLimit of [null,0,-.01,true,'0.5',[],{}]) {
    await cleanup(old.id,{sizeLimit},400);
    await erase([stroke],{sizeLimit},400);
  }
  await request('/scenes/'+old.id+'/cleanup',400,{method:'POST',
    headers:{'X-Cleanup':encodeURIComponent('{"depth":null,"sizeLimit":1e309,"name":"Bad"}')}});
  for (const depth of [undefined,0,-1,'1']) await cleanup(old.id,{depth,sizeLimit:1},400);
  assert.deepEqual(await readdir(jobs),[old.id]);
});

test('eraser rejects malformed or off-screen strokes before allocating any job',async t=>{
  const {jobs,seed,erase,cleanup}=await setup(t);
  await seed();
  for (const body of ['[',null,{},[],[null],{strokes:[stroke]},[{}],
    JSON.stringify([stroke]).replace('600','1e309')]) await erase(body,{},400);
  for (const invalid of [
    {matrix:stroke.matrix.slice(1)},{matrix:[...stroke.matrix,0]},{matrix:Array(12).fill('1')},
    {size:[0,1]},{size:[1,65537]},{size:[1,2,3]},{size:[1,'2']},
    {range:[0,1]},{range:[10,5]},{range:[1,1]},{range:[1,null]},{range:[1]},
    {radius:0},{radius:513},{radius:'2'},{radius:true},{radius:null},
    {points:[]},{points:[null]},{points:[[0]]},{points:[[0,1,2]]},{points:[[0,'1']]},
    {points:[[-.1,0]]},{points:[[0,0],[641,480]]},{points:[[0,481]]},{points:[[0,-.1]]}
  ]) await erase([stroke,{...stroke,...invalid}],{},400);
  for (const depth of [0,-5,undefined,'6.5',true]) await erase([stroke],{depth},400);
  await cleanup(old.id,{depth:null},400,JSON.stringify([stroke]));
  await erase([],{depth:cut.depth},400);
  assert.deepEqual(await readdir(jobs),[old.id]);
});

test('eraser enforces stroke, total point and byte limits, including exact maxima',async t=>{
  const {jobs,seed,erase,installWorkers,wait,cancel,cleanup}=await setup(t);
  await installWorkers();
  await seed();
  await erase(Array(257).fill(stroke),{},400);
  const max={...stroke,radius:1,points:Array(128).fill([0,0])};
  const all=Array(256).fill(max);
  await erase([...all.slice(1),{...max,points:[...max.points,[1,1]]}],{},400);
  const body=JSON.stringify(all).padEnd(2*1024*1024);
  await erase(body+' ',{},413);
  assert.deepEqual(await readdir(jobs),[old.id]);
  const {id}=await erase(body,{name:'Wait'});
  const {job}=await wait(id,'cleanup');
  assert.equal(job.strokes,256);
  assert.equal(job.depth,null);
  await cleanup(old.id,{},409);
  await cancel(id);
  assert.deepEqual((await wait(id,'cancelled')).scenes,[old]);
});

test('deleting a single scene removes its whole job and leaves independent copies and raw files',async t=>{
  const {root,seed,jobs,request,post,list,api}=await setup(t);
  const copy={...old,id:'scene-0000000000000002',name:'Clean',source:old.id};
  await seed();
  await seed(copy);
  const dir=join(jobs,old.id),source=join(dir,'source'),raw=join(root,'raw');
  await mkdir(join(raw,'originals'),{recursive:true});
  await writeFile(join(raw,'originals/wide.mov'),'wide');
  await writeFile(join(raw,'originals/ultra.mov'),'else');
  await mkdir(source);
  await writeFile(join(source,'clip.mov'),'wide');
  await writeFile(join(source,'ultra.mov'),'lens');
  await symlink(join(source,'clip.mov'),join(dir,'input.mov'));
  await symlink(raw,join(dir,'dataset'));
  await mkdir(join(dir,'checkpoints'));
  await writeFile(join(dir,'checkpoints/master.ply'),'checkpoint');
  const path=old.id+'/delete';
  const review=await request('/scenes/'+path,200);
  assert.deepEqual(review.scenes,[{id:old.id,name:old.name}]);
  assert.equal(review.project,wall.name);
  assert.equal(await api.viewer(old.id),'Existing viewer');
  await post(path,{},400);
  await post(path,{token:review.token,path:raw},400);
  await post(path,{token:'unconfirmed'},409);
  assert.equal(await api.viewer(old.id),'Existing viewer');
  assert.deepEqual(await post(path,{token:review.token}),{deleted:[old.id]});
  assert.equal(await api.viewer(old.id),null);
  assert.equal(await api.viewer(copy.id),'Existing viewer');
  assert.deepEqual((await list()).scenes,[copy]);
  assert.deepEqual((await readdir(jobs)).sort(),['projects.json',copy.id]);
  assert.equal(await readFile(join(raw,'originals/wide.mov'),'utf8'),'wide');
  assert.equal(await readFile(join(raw,'originals/ultra.mov'),'utf8'),'else');
  const saved=(await readdir(raw)).find(name=>name.startsWith(old.id+'-'));
  assert.deepEqual(await readdir(join(raw,saved)),['ultra.mov']);
  assert.equal(await readFile(join(raw,saved,'ultra.mov'),'utf8'),'lens');
  await post(path,{token:review.token},404);
});

test('project removal respects moves, includes failed jobs, repeats and original aliases, and persists an empty library',async t=>{
  const {root,jobs,seed,request,post,list,restart}=await setup(t);
  const other=await post('projects',{name:'Garden'});
  const incoming={...old,project:other.id,id:'scene-0000000000000002'};
  const failed={...old,id:'scene-0000000000000003'};
  const repeat='wide-high-20261217-194555-2Fa5bc';
  await seed();
  await seed(incoming);
  await seed(failed,'cancelled');
  await seed({id:repeat,start:2,preset:'high'});
  await seed({id:'wide-high'});
  const results=join(root,'results');
  await mkdir(results);
  await mkdir(join(root,'raw'));
  await writeFile(join(root,'raw/movie.mov'),'original');
  await symlink(join(root,'raw/movie.mov'),join(jobs,'wide-high/input.mov'));
  await symlink('../splat-local-main/jobs/wide-high/exports',join(results,'High'));
  await writeFile(join(results,'shared.jpg'),'comparison');
  await post(incoming.id+'/move',{project});
  const path='projects/'+project+'/delete';
  const stale=await request('/scenes/'+path,200);
  await post(old.id+'/move',{project:other.id});
  await post(path,{token:stale.token},409);
  assert.equal((await list()).scenes.length,4);
  const review=await request('/scenes/'+path,200);
  assert.equal(review.failed,1);
  assert.equal(review.scenes.length,3);
  const {deleted}=await post(path,{token:review.token});
  assert.deepEqual(deleted.sort(),['High',repeat,incoming.id,failed.id].sort());
  restart();
  assert.deepEqual((await list()).projects,[other]);
  assert.deepEqual((await list()).scenes,[{...old,project:other.id}]);
  assert.deepEqual((await readdir(jobs)).sort(),['projects.json',old.id]);
  assert.deepEqual(await readdir(results),['shared.jpg']);
  assert.equal(await readFile(join(root,'raw/movie.mov'),'utf8'),'original');
  assert.deepEqual(JSON.parse(await readFile(join(jobs,'projects.json'))).moves,{[old.id]:other.id});
  const last='projects/'+other.id+'/delete';
  const {token}=await request('/scenes/'+last,200);
  await post(last,{token});
  restart();
  assert.deepEqual(await list(),{projects:[],scenes:[],job:null});
  const fresh=await post('projects',{name:'New project'});
  assert.deepEqual((await list()).projects,[fresh]);
  await seed({id:repeat,start:3,preset:'high'});
  assert.deepEqual((await list()).projects,[fresh,wall]);
  assert.equal((await list()).scenes[0].project,project);
});

test('deletion fails safely for unknown, swapped, linked or unverified targets',async t=>{
  const {jobs,root,seed,post,request,api}=await setup(t);
  const path=old.id+'/delete';
  await seed();
  const review=await request('/scenes/'+path,200);
  await request('/scenes/projects/unknown/delete',404);
  await post('fake-id/delete',{token:review.token},404);
  await post('projects/'+project+'/delete',{token:review.token},409);
  await post('projects/..%2Fraw/delete',{token:review.token},404);
  const results=join(root,'results');
  await mkdir(results);
  await symlink(join(jobs,old.id,'exports'),join(results,'Preview'));
  await seed({id:'wide-preview'});
  await request('/scenes/Preview/delete',409);
  await request('/scenes/projects/'+project+'/delete',409);
  assert.equal(await api.viewer(old.id),'Existing viewer');
  const moved=join(root,'other');
  await rename(join(jobs,old.id),moved);
  await symlink(moved,join(jobs,old.id));
  await post(path,{token:review.token},404);
  await rm(join(jobs,old.id));
  await seed();
  await post(path,{token:review.token},409);
  assert.equal(await readFile(join(moved,'exports/scene.ply'),'utf8'),'Existing splat');
  assert.equal(await api.viewer(old.id),'Existing viewer');
});

test('an unsafe raw destination rolls back staged renames and project metadata',async t=>{
  const {jobs,root,seed,request,post,list,api}=await setup(t);
  await seed();
  await seed({id:'wide-high'});
  await mkdir(join(root,'results'));
  await symlink(join(jobs,'wide-high/exports'),join(root,'results/High'));
  await mkdir(join(root,'elsewhere'));
  await symlink(join(root,'elsewhere'),join(root,'raw'));
  await writeFile(join(jobs,old.id,'input.mp4'),'only original');
  const before=await list();
  const path='projects/'+project+'/delete';
  const {token}=await request('/scenes/'+path,200);
  await post(path,{token},409);
  assert.deepEqual(await list(),before);
  assert.equal(await api.viewer(old.id),'Existing viewer');
  assert.equal(await readFile(join(jobs,old.id,'input.mp4'),'utf8'),'only original');
  assert.equal(await readFile(join(root,'results/High/scene.html'),'utf8'),'Existing viewer');
  assert.deepEqual(await readdir(join(root,'elsewhere')),[]);
  assert.deepEqual((await readdir(jobs)).sort(),[old.id,'wide-high']);
});

test('processing and capture block deletion of affected scenes and projects only',async t=>{
  let busy='';
  const {seed,api,request,post,installWorkers,cleanup,wait,cancel}=await setup(t,id=>busy===id);
  await seed();
  await installWorkers();
  const path=old.id+'/delete';
  const {token}=await request('/scenes/'+path,200);
  busy=old.id;
  await post(path,{token},409);
  await request('/scenes/projects/'+project+'/delete',409);
  busy='';
  const {id}=await cleanup(old.id,{name:'Wait'});
  await wait(id,'cleanup');
  await post(path,{token},409);
  await request('/scenes/projects/'+project+'/delete',409);
  const other=await post('projects',{name:'Empty'});
  const unrelated='projects/'+other.id+'/delete';
  const preview=await request('/scenes/'+unrelated,200);
  await post(unrelated,{token:preview.token});
  await cancel(id);
  await wait(id,'cancelled');
  assert.equal(await api.canCapture(old.id),true);
  await post(path,{token},409);
  const next=await request('/scenes/'+path,200);
  assert.equal(next.failed,1);
  assert.deepEqual((await post(path,{token:next.token})).deleted,[old.id,id]);
  assert.equal(await api.canCapture(old.id),false);
});

test('a verified recovery workspace goes with its last owner, external reports are never deletion paths',async t=>{
  const {jobs,root,seed,request,post}=await setup(t);
  const other={...old,id:'scene-0000000000000002'},outside={...old,id:'scene-0000000000000003'};
  const work=join(jobs,'test-recovery-Fn6o0C'),external=join(root,'external-recovery-AbCdEf');
  const draft={...old,id:'scene-0000000000000004',preset:'draft'};
  await seed(draft,'error');
  for (const [item,dir] of [[old,work],[other,work],[outside,external]]) {
    await seed(item);
    const model=join(dir,'both/colmap/incfree/1');
    await mkdir(model,{recursive:true});
    await writeFile(join(model,'cameras.bin'),'model');
    await writeFile(join(jobs,item.id,'run.json'),JSON.stringify({
      recovery_report:'recovery.json',camera_recovery:{source_job:draft.id}
    }));
    await writeFile(join(jobs,item.id,'recovery.json'),JSON.stringify({work:dir,model}));
  }
  for (const item of [old,outside,other]) {
    const path=item.id+'/delete';
    const {token,failed}=await request('/scenes/'+path,200);
    assert.equal(failed,item===other?1:0);
    await post(path,{token});
    assert.equal((await readdir(jobs)).includes(draft.id),item!==other);
    assert.equal((await readdir(jobs)).includes('test-recovery-Fn6o0C'),item!==other);
  }
  assert.equal(await readFile(join(external,'both/colmap/incfree/1/cameras.bin'),'utf8'),'model');
});

// A synthetic "Wait" worker keeps the live slot occupied. These files stand
// in for Brush's writes. A tiny shell stub replaces the viewer exporter.
async function trainingJob(t,{preset='preview',progressive=true}={}) {
  const api=await setup(t,undefined,progressive);
  const clip=await api.video();
  const {id}=await api.submit(clip,{preset,name:'Wait'});
  await api.wait(id,'training');
  const dir=join(api.jobs,id);
  const draft=preset==='draft', stride=draft?250:500, total=draft?2000:10000;
  const checkpoint={step:2*stride,total,gaussians:3};
  const status=(state={stage:'train',checkpoint})=>writeFile(join(dir,'status.json'),JSON.stringify(state));
  const folder=join(dir,'checkpoints');
  const ply=step=>join(folder,'export_'+String(step).padStart(String(total).length,'0')+'.ply');
  const attributes=(name,n)=>Array.from({length:n},(_,i)=>name+'_'+i);
  const fields=['x','y','z',...attributes('f_dc',3),...attributes('f_rest',45),
    'opacity',...attributes('scale',3),...attributes('rot',4)];
  const header=['ply','format binary_little_endian 1.0','element vertex 3',
    ...fields.map(name=>'property float '+name),'end_header',''].join('\n');
  const data=Buffer.concat([Buffer.from(header),Buffer.alloc(3*fields.length*4)]);
  await mkdir(folder);
  for (const step of [stride,2*stride,3*stride]) await writeFile(ply(step),data);
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{total_steps:total,export_every:stride}}));
  await writeFile(join(dir,'camera.json'),'{}');
  await status();
  await writeFile(join(api.root,'tools/export-viewer.sh'),`#!/bin/bash
set -eu
dir=$(dirname "$3")
[[ -s "$1" && -s "$3" && "$3" == "$dir/camera.json" ]]
basename "$1" >> "$dir/rendered"
printf '<html>%s</html>' "$(basename "$1")" > "$2"
if [[ -f "$dir/fail" ]]; then exit 1; fi
if [[ -f "$dir/wait" ]]; then sleep .4; fi
`,{mode:0o700});
  const stop=async()=>{await api.cancel(id);await api.wait(id,'cancelled');};
  const previews=async()=>(await readdir(dir)).filter(n=>n.startsWith('.checkpoint-'));
  return {...api,id,dir,status,checkpoint,folder,stride,ply,data,stop,previews};
}

test('live Brush previews show only verified steps, cache one HTML and preserve the master slot',async t=>{
  const {id,dir,origin,checkpoint,post,request,list,stop,previews}=await trainingJob(t);
  const {job,scenes}=await list();
  assert.deepEqual(scenes,[]);
  assert.deepEqual(job.checkpoint,checkpoint);
  const path=id+'/checkpoint';
  const {url}=await post(path,{step:500});
  assert.equal(url,'/scenes/'+path+'/500');
  const page=await fetch(origin+url);
  assert.match(page.headers.get('content-type'),/^text\/html/);
  assert.equal(await page.text(),'<html>export_00500.ply</html>');
  assert.deepEqual(await post(path,{step:500}),{url});
  assert.equal(await readFile(join(dir,'rendered'),'utf8'),'export_00500.ply\n');
  const next=await post(path,{step:1000});
  assert.equal((await previews()).length,1);
  await request(url,404);
  assert.equal(await (await fetch(origin+next.url)).text(),'<html>export_01000.ply</html>');
  assert.ok(!(await readdir(dir)).includes('exports'));
  assert.equal((await list()).job.stage,'train');
  await stop();
  await request(next.url,404);
  assert.equal((await list()).job.checkpoint,undefined);
  await post(path,{step:500},409);
  await post(id+'/finish',{step:500},409);
});

test('finish atomically requests an earlier verified Draft step once, leaving cancellation available',async t=>{
  const {id,dir,post,list,stop}=await trainingJob(t,{preset:'draft'});
  const select=id+'/finish';
  assert.deepEqual(await post(select,{step:250}),{step:250});
  await post(select,{step:500},409);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'finish-request.json'))),{step:250});
  assert.equal((await readdir(dir)).filter(n=>n.startsWith('.finish-')).length,0);
  assert.equal((await list()).job.checkpoint,undefined);
  await stop();
});

test('invalid steps, incomplete files and a simultaneous normal finish cannot replace the worker decision',async t=>{
  const {id,dir,ply,data,post,stop,status,checkpoint,list,request}=await trainingJob(t);
  const select=id+'/finish';
  for (const body of [null,{},[],{step:'500'},{step:-1},{step:0},{step:1.5},{step:500,path:'../'}])
    await post(select,body,400);
  await post(select,' '.repeat(2050),413);
  await post(old.id+'/finish',{step:500},409);
  await post('other/finish',{step:500},404);
  await request('/scenes/'+id+'/checkpoint/500?path=../../camera.json',404);
  for (const step of [100,1500,10000]) await post(select,{step},409);
  await writeFile(ply(500),data.subarray(0,-1));
  await post(select,{step:500},409);
  await post(id+'/checkpoint',{step:500},409);
  await writeFile(ply(500),data.toString('latin1').replace('f_rest_44','f_rest_43'),'latin1');
  await post(select,{step:500},409);
  await status({stage:'train',checkpoint:{...checkpoint,gaussians:4}});
  await post(select,{step:1000},409);
  for (const state of [{stage:'export',checkpoint},{stage:'train',checkpoint:{...checkpoint,step:0}}]) {
    await status(state);
    assert.equal((await list()).job.checkpoint,undefined);
    await post(select,{step:1000},409);
  }
  await status();
  const target=join(dir,'finish-request.json');
  await writeFile(target,JSON.stringify({step:10000}),{flag:'wx'});
  await post(select,{step:1000},409);
  assert.deepEqual(JSON.parse(await readFile(target)),{step:10000});
  await stop();
});

test('simultaneous and failed preview exports leave no extra pages and do not interrupt training',async t=>{
  const {id,dir,post,list,stop,previews}=await trainingJob(t);
  const path=id+'/checkpoint';
  await writeFile(join(dir,'fail'),'test');
  await post(path,{step:500},500);
  assert.deepEqual(await previews(),[]);
  await rm(join(dir,'fail'));
  await rm(join(dir,'rendered'));
  await writeFile(join(dir,'wait'),'test');
  const rendering=post(path,{step:500});
  for (let n=0;n<100 && !(await readdir(dir)).includes('rendered');n++) await delay(10);
  await post(path,{step:1000},409);
  await rendering;
  assert.equal((await previews()).length,1);
  assert.equal((await list()).job.stage,'train');
  await stop();
});

test('linked checkpoints, camera, status, cache and finish targets are rejected',async t=>{
  const {id,dir,ply,folder,post,stop,request,list,previews}=await trainingJob(t);
  const path=id+'/checkpoint',select=id+'/finish';
  async function linked(file,check) {
    await rename(file,file+'.orig');
    await symlink(file+'.orig',file);
    await check();
    await rm(file);
    await rename(file+'.orig',file);
  }
  for (const file of [folder,ply(500),join(dir,'status.json'),join(dir,'run.json')])
    await linked(file,async()=>{
      await post(path,{step:500},409);
      await post(select,{step:500},409);
      if (file.endsWith('status.json')) assert.equal((await list()).job.checkpoint,undefined);
    });
  await linked(join(dir,'camera.json'),()=>post(path,{step:500},409));
  const {url}=await post(path,{step:500});
  const cache=join(dir,(await previews())[0]);
  await linked(join(cache,'viewer.html'),()=>request(url,404));
  await linked(cache,()=>request(url,404));
  await symlink(join(dir,'camera.json'),join(dir,'finish-request.json'));
  await post(select,{step:500},409);
  assert.equal(await readFile(join(dir,'camera.json'),'utf8'),'{}');
  await stop();
});

for (const options of [{preset:'msplat'},{progressive:false}])
  test('checkpoints stay unavailable for '+(options.preset??'unsupported hosts'),async t=>{
    const {id,post,list,stop}=await trainingJob(t,options);
    assert.equal((await list()).job.checkpoint,undefined);
    for (const action of ['finish','checkpoint'])
      await post(id+'/'+action,{step:500},options.progressive===false?404:409);
    await stop();
  });
