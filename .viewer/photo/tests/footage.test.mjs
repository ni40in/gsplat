import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findFootage} from '../footage.mjs';

const file=(path,size=100)=>({name:path.split('/').at(-1),webkitRelativePath:path,size});

test('a session under raw keeps both original File objects in lens order',()=>{
  const folder='Video_20000101_120000_000', dir='raw/'+folder+'/';
  const wide=file(dir+'wide.mov'), ultra=file(dir+'ultra.mov');
  const list={0:ultra,1:file(dir+'metadata.json'),2:wide,length:3};
  const items=findFootage(list);
  assert.deepEqual(items,[
    {file:wide,folder,relativePath:dir+'wide.mov',stream:'1× Wide',name:folder+' · 1× Wide'},
    {file:ultra,folder,relativePath:dir+'ultra.mov',stream:'0.5× Ultra',name:folder+' · 0.5× Ultra'}
  ]);
  assert.equal(items[0].file,wide);
  assert.equal(list[0],ultra);
  assert.equal(findFootage([file(folder+'/wide.mov')])[0].name,items[0].name);
});

test('directory order precedes lens rank and uses a natural order for other files',()=>{
  const paths=['raw/10/wide.mov','raw/2/clip11.mp4','raw/2/ultra.MOV','raw/2/clip2.Mov',
    'raw/2/WiDe.moV','raw/1/clip.mp4','raw/2/different/wide.mov','raw/2/wide.Mp4'];
  assert.deepEqual(findFootage(paths.map(p=>file(p))).map(x=>x.relativePath),
    [5,4,7,2,3,1,6,0].map(i=>paths[i]));
});

test('pathless files, Unicode names and generic roots use legible suggestions',()=>{
  const clip=new File(['video'],'Лес 2026.MP4');
  assert.deepEqual(findFootage([clip]),[{file:clip,folder:'',relativePath:clip.name,stream:'Video',name:'Лес 2026'}]);
  assert.equal(findFootage([file('raw/wide.mov')])[0].name,'1× Wide');
  assert.equal(findFootage([file('raw/Wall ride.mov')])[0].name,'Wall ride');
  const entries=findFootage([file('raw/'+'🙂'.repeat(60)+'/ultra.mov'),file('raw/'+'a'.repeat(90)+'.mp4')]);
  assert.equal(entries.length,2);
  assert.ok(entries.every(({name})=>name.length<=64 && name.isWellFormed()));
  assert.ok(entries.some(({name})=>name.endsWith('0.5× Ultra')));
});

test('skip private references regardless of path, extension, case or lens name',()=>{
  const privateClips=['references/raw/scene.mov','Raw/ReFerences/WIDE.mov','reference_clips/foo.mp4',
    'raw/reference_clips/lens/ultra.MOV','raw/0123456789ab4def8123456789abcdef.mp4',
    'ABCDEF0123454789ABCDEF0123456789.MOV'];
  assert.deepEqual(findFootage(privateClips.map(p=>file(p))),[]);
  assert.equal(findFootage([file('0123456789abcdef0123456789abcdef.mov')]).length,1);
});

test('skip empty, hidden, malformed and unsupported entries',()=>{
  const paths=['raw/.take/wide.mov','raw/._wide.mov','raw/../bad.mov','raw//bad.mov','/tmp/bad.mp4',
    'C:/bad.mov','raw/a\\b.mp4','raw/a\nb.mov','raw/a\u0000b.mp4','raw/a\u202Eb.mp4',
    'raw/__MACOSX/demo.mp4','raw/.mov','raw/   .mp4','raw/video.mp4.json','raw/video.m4v','raw/clip.webm'];
  assert.deepEqual(findFootage([...paths.map(p=>file(p)),file('empty.mp4',0),file('bad.mov',-1),
    {name:'other.mov',webkitRelativePath:'raw/wide.mov',size:1},null]),[]);
  assert.deepEqual(findFootage(null),[]);
});

const modelFiles=['sparse/0/cameras.txt','sparse/0/images.txt','sparse/0/points3D.txt',
  'images/01.jpg','images/folder/02.PNG','images/Кадр.jpeg'];
const findCaptures=files=>findFootage(files,{includeLidar:true});
function lidarFiles(dir,paths=modelFiles) {
  return paths.map(path=>{
    const f=new File([path],path.split('/').at(-1));
    return Object.assign(f,{webkitRelativePath:dir+'COLMAP_Text_Model/'+path});
  });
}

test('LiDAR picker groups sibling sessions and sends only the selected COLMAP model',async()=>{
  const dir='raw/LidarSeries_01/';
  const files=lidarFiles(dir,[...modelFiles,'sparse/0/frames.txt','sparse/0/rigs.txt',
    'images/notes.txt','invalid.jpg','sparse/0/other.txt','images/.DS_Store','images/../bad.jpg']);
  const list=findCaptures([file('raw/Video_01/wide.mov'),...lidarFiles('raw/LidarSeries_02/'),
    ...files,file(dir+'splatpack.json'),file(dir+'lidar_pointcloud_world_xyz.ply'),...lidarFiles('references/')]);
  assert.equal(list.length,3);
  assert.equal(list[2].stream,'1× Wide');
  const capture=list[0];
  assert.equal(capture.kind,'lidar');
  assert.equal(capture.folder,'LidarSeries_01');
  assert.equal(capture.images,3);
  assert.equal(capture.name,'LidarSeries_01 · LiDAR');
  const bytes=Buffer.from(await capture.upload().arrayBuffer());
  const end=bytes.readUInt32LE(0)+4;
  assert.deepEqual(JSON.parse(bytes.subarray(4,end).toString('utf8')),
    [...modelFiles,'sparse/0/frames.txt','sparse/0/rigs.txt'].map(path=>({path,size:Buffer.byteLength(path)})));
  assert.equal(bytes.subarray(end).toString(),[...modelFiles,'sparse/0/frames.txt','sparse/0/rigs.txt'].join(''));
  assert.equal(capture.size,bytes.length-end);
});

test('direct model roots and incomplete LiDAR captures are distinguishable without starting a job',()=>{
  const files=lidarFiles('');
  const [capture]=findCaptures(files);
  assert.equal(capture.folder,'COLMAP_Text_Model');
  assert.equal(capture.problem,'');
  assert.deepEqual(findFootage(files),[]);
  for (const bad of [files.slice(1),files.slice(0,-1),[...files,files[0]],
    [file('LidarSeries_01/splatpack.json')],lidarFiles('',[...modelFiles,'sparse/0/frames.txt'])]) {
    const [item]=findCaptures(bad);
    assert.match(item.problem,/LiDAR/);
    assert.throws(()=>item.upload(),/LiDAR/);
  }
  // An incomplete model should not hide working videos from the same parent.
  assert.equal(findCaptures([...files.slice(1),file('Video_01/wide.mov')])[0].stream,'1× Wide');
});
