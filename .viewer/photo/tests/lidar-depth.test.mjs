import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {findFootage} from '../footage.mjs';
import {receiveLidar} from '../lidar-upload.mjs';

const model='COLMAP_Text_Model';
const base=['images/01.jpg','images/sub/02.PNG','images/03.jpeg',
  'sparse/0/cameras.txt','sparse/0/images.txt','sparse/0/points3D.txt'];
const maps=stem=>['.json','_depth.bin','_confidence.bin'].map(ext=>'sensor_data/'+stem+ext);
const files=(paths,dir='A')=>paths.map(path=>Object.assign(
  new File([path],path.split('/').at(-1)),{webkitRelativePath:'raw/'+dir+'/'+path}));
const modelPhotos=files(base.map(name=>model+'/'+name));
const opts={includeLidar:true,includeDepth:true};
async function directory(t) {
  const dir=await mkdtemp(join(tmpdir(),'splat-lidar-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
async function receive(dir,blob) {
  return receiveLidar(Readable.fromWeb(blob.stream()),join(dir,model),blob.size,new AbortController().signal);
}

test('copy only complete matching sets from this scan when enabled',async t=>{
  const inputs=[...modelPhotos,...files([...maps('02'),...maps('01').slice(0,2),
    ...maps('extra'),'notes.txt','sensor_data/pointcloud.ply']),...files(maps('01'),'B')];
  const [item]=findFootage(inputs,opts);
  assert.equal(item.depthViews,1);
  assert.equal(item.depthBytes,maps('02').join('').length);
  const legacy=findFootage(inputs,{includeLidar:true})[0];
  assert.equal(legacy.depthViews,0);
  assert.equal(legacy.upload({depth:true}).size,item.upload().size);
  const without=await directory(t);
  await receive(without,item.upload());
  assert.deepEqual(await readdir(without),[model]);
  const dir=await directory(t);
  const blob=item.upload({depth:true});
  assert.equal(blob.size-4-Buffer.from(await blob.slice(0,4).arrayBuffer()).readUInt32LE(),
    item.size+item.depthBytes);
  await receive(dir,blob);
  assert.equal((await readdir(join(dir,'sensor_data'))).length,3);
  for (const path of maps('02')) assert.equal(await readFile(join(dir,path),'utf8'),path);
  for (const path of base) assert.equal(await readFile(join(dir,model,path),'utf8'),model+'/'+path);
  const duplicate=findFootage([...inputs,...files(['sensor_data/02.json'])],opts)[0];
  assert.equal(duplicate.depthViews,0);
});

test('reject invalid, unpaired, unrelated and oversized depth files before writing',async t=>{
  const dir=await directory(t);
  const invalid=[
    [maps('01').slice(0,2)], [maps('04')], [[...maps('01'),'sensor_data/01.json']],
    [['sensor_data/../01.json']], [['sensor_data/01.txt']], [['sensor_data/01.json/other.png']],
    [maps('01'),1024*1024+1]
  ];
  for (const [extra,firstSize=1] of invalid) {
    const index=[...base,...extra].map((path,i)=>({path,size:i===base.length?firstSize:1}));
    const data=Buffer.from(JSON.stringify(index));
    const prefix=Buffer.alloc(4);
    prefix.writeUInt32LE(data.length);
    await assert.rejects(receive(dir,new Blob([prefix,data,Buffer.alloc(index.reduce((n,f)=>n+f.size,0))])),{status:400});
    assert.deepEqual(await readdir(dir),[]);
  }
});

test('a linked sensor destination cannot redirect an upload',async t=>{
  const dir=await directory(t),outside=await directory(t);
  await symlink(outside,join(dir,'sensor_data'));
  const [item]=findFootage([...modelPhotos,...files(maps('01'))],opts);
  await assert.rejects(receive(dir,item.upload({depth:true})),{code:'EEXIST'});
  assert.deepEqual(await readdir(outside),[]);
});
