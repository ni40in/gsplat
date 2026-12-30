import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Quat,Vec3} from 'playcanvas';
import {compileTimeline,capture,interpolate,settledFrame} from '../motion.mjs';
import {orbitPose} from '../timeline.mjs';
import {createEncoder} from '../encoder.mjs';

const rig={Quat,Vec3};
const at=(x,duration,exposure,F)=>({
  position:[x,0,0],angles:[10,170+x*5,0],distance:4,fov:70,duration,exposure,
  focus:{F,q:.5,x:.3,y:.4,locked:true,target:[x,0,-1]}
});
const keys=[at(0,0,-2,2),at(4,3,2,6),at(-1,4.5,0,5)];

test('multi-key frame boundaries, exposure, signed tilt anchors and reciprocal focus',()=>{
  const moves=structuredClone(keys);
  moves[1].focus.x=-.3;
  const {count,ticks,sample}=compileTimeline(moves);
  assert.equal(count,180);
  assert.deepEqual(ticks,[0,72,179]);
  for (const [i,tick] of ticks.entries()) {
    const shot=sample(rig,tick);
    assert.deepEqual(shot.position.toArray(),moves[i].position);
    assert.equal(shot.exposure,moves[i].exposure);
    assert.deepEqual(shot.focus,moves[i].focus);
  }
  const half=sample(rig,36);
  assert.equal(half.exposure,0);
  assert.equal(half.position.x,2);
  assert.equal(half.focus.x,0);
  assert.equal(half.focus.q,.4);
  assert.equal(half.focus.F,3);
  assert.equal(half.focus.locked,false);
  assert.throws(()=>sample(rig,count));
  assert.throws(()=>sample(rig,-1));
  assert.throws(()=>sample(rig,.5));
});

test('scrub and export preserve equivalent quaternion orientation across the yaw seam',()=>{
  const {count,sample}=compileTimeline(keys);
  for (let i=0;i<count;i++) {
    const shot=sample(rig,i), orbit=orbitPose(shot);
    const q1=new Quat().setFromEulerAngles(shot.angles);
    const q2=new Quat().setFromEulerAngles(...orbit.angles);
    assert.ok(Math.abs(orbit.angles[0])<=90);
    assert.ok(Math.abs(q1.x*q2.x+q1.y*q2.y+q1.z*q2.z+q1.w*q2.w)>1-1e-7);
  }
});

test('legacy A/B shots preserve a common lock and leave exposure to the global controls',()=>{
  const shot=interpolate(rig,keys[0],{...keys[1],focus:keys[0].focus},.25);
  assert.deepEqual(shot.focus,keys[0].focus);
  assert.notEqual(shot.focus,keys[0].focus);
  assert.equal(shot.exposure,undefined);
});

test('reject malformed or excessive timelines, allow short unfinished edits but block short exports',async()=>{
  for (const bad of [null,{},[{...keys[0],exposure:4}], [keys[0],at(1,.1,1,1)],
      [keys[0],at(1,31,0,1)], [keys[0],at(1,2,0,0)]]) {
    assert.throws(()=>compileTimeline(bad));
  }
  assert.equal(compileTimeline([keys[0],at(1,30,0,1)]).count,720);
  const timeline=[keys[0],at(1,1,0,1)];
  assert.equal(compileTimeline(timeline).count,24);
  await assert.rejects(capture(rig,{timeline}),/at least two seconds/);
});

test('settling waits for both visibility and worker result before reading the frame',async()=>{
  const fixture={...rig,camera:{camera:{camera:1}},lightPending:true};
  const gsplatManager={cpuSorter:{jobsInFlight:1},world:{}};
  const layersMap=new Map([[2,{gsplatManager}]]);
  let draws=0;
  fixture.app={
    scene:{layers:{getLayerByName:()=>2}},
    renderer:{gsplatDirector:{camerasMap:new Map([[1,{layersMap}]])}},
    once:(_,fn)=>{
      if (++draws===2) gsplatManager.cpuSorter.jobsInFlight=0;
      if (draws===4) fixture.lightPending=false;
      queueMicrotask(fn);
    }
  };
  const n=await settledFrame(fixture,()=>draws,new AbortController().signal);
  assert.equal(n,4);
});

test('encoder accepts timeline frame counts and outputs a silent 2.25 s H.264 movie',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'timeline-'));
  const server=createServer(createEncoder(join(dir,'results/Photography')));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(dir,{recursive:true});
  });
  const post=async(path,data)=>{
    const image=Buffer.isBuffer(data);
    return fetch('http://127.0.0.1:'+server.address().port+'/capture/'+path,{method:'POST',
      headers:{'Content-Type':image?'image/png':'application/json'},
      body:image?data:JSON.stringify(data??{})});
  };
  const spec={width:16,height:8,count:54};
  for (const count of [47,721,54.1,'54']) assert.equal((await post('start',{...spec,count})).status,400);
  const {id}=await (await post('start',spec)).json();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAFElEQVR4nGP8x0AaYCFR/agGogAAnIEBHK1qVCUAAAAASUVORK5CYII=','base64');
  for (let i=0;i<spec.count;i++) assert.equal((await post(id+'/'+i,png)).status,200);
  const {path,warning}=await (await post(id+'/finish')).json();
  if (!spawnSync('ffmpeg',['-encoders'],{encoding:'utf8'}).stdout?.includes('libx264 ')) {
    assert.match(warning,/54 PNG frames/);
    assert.equal((await readdir(join(dir,path))).length,54);
    return;
  }
  assert.equal(warning,undefined);
  if (spawnSync('ffprobe',['-version']).status!==0) return;
  const {streams}=JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_streams',join(dir,path)]));
  const {codec_name,avg_frame_rate,nb_frames,duration}=streams[0];
  assert.deepEqual([streams.length,codec_name,avg_frame_rate,nb_frames,+duration],[1,'h264','24/1','54',2.25]);
});
