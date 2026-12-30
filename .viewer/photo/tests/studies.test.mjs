import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextFrame} from 'node:timers/promises';
import {GraphNode,Mat4,Vec3} from 'playcanvas';
import {createSun,direction,projectSun} from '../studies.mjs';
import {projection} from '../fisheye.mjs';

const sun={azimuth:0,elevation:0,sunDepth:0,flare:1};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} vs ${b}`);
function fixture() {
  const camera=new GraphNode();
  camera.setRotation(0,1,0,0); // Face +Z exactly so zoom leaves the sun centered.
  camera.camera={farClip:8,projectionMatrix:new Mat4().setPerspective(90,.8,.01,8)};
  const canvas={width:800,height:1000,clientWidth:400,clientHeight:500};
  const calls=[], warnings=[];
  const picker={async pickVisibility(points,radius) {
    calls.push({points,radius});
    if (picker.blocked instanceof Error) throw picker.blocked;
    return [picker.blocked];
  }};
  const rig={Vec3,camera,viewer:{picker},app:{graphicsDevice:{canvas}}};
  const sample=createSun(rig,message=>warnings.push(message));
  return {rig,camera,canvas,picker,sample,calls,warnings};
}

test('aiming and projecting agree with a rotated, shifted camera and axial range',()=>{
  const {rig,camera}=fixture();
  assert.deepEqual(projectSun(rig,sun),{x:.5,y:.5,depth:8});
  assert.equal(projectSun(rig,{...sun,sunDepth:12}).depth,8);
  camera.setEulerAngles(19,123,-11);
  const m=camera.camera.projectionMatrix.data;
  m[8]=.125;
  m[9]=-.25;
  const aim=direction(rig,.75,.25);
  const projected=projectSun(rig,{...aim,sunDepth:3});
  close(projected.x,.75);
  close(projected.y,.25);
  close(projected.depth,3/Math.hypot(.5,.25,1));
});

test('off-canvas, behind-camera and disabled lights never request a pick',async()=>{
  const {rig,sample,calls}=fixture();
  for (const azimuth of [-60,60,180]) {
    const look={...sun,azimuth};
    assert.equal(projectSun(rig,look),null);
    assert.equal(sample(look),null);
  }
  assert.equal(sample({...sun,elevation:70}),null);
  assert.equal(sample({...sun,flare:0}),null);
  await nextFrame();
  assert.equal(calls.length,0);
});

test('Fisheye meters the expanded field and invalidates centered visibility on lens changes',async()=>{
  const {rig,camera,picker,calls,sample}=fixture();
  picker.blocked=0;
  sample(sun);
  await nextFrame();
  rig.fisheye=projection(1,camera.camera.projectionMatrix.data);
  assert.ok(sample(sun).pending);
  await nextFrame();
  assert.equal(calls.length,2);
  const aim=direction(rig,.95,.1);
  const light=projectSun(rig,{...aim,sunDepth:4});
  close(light.x,.95);
  close(light.y,.1);
  assert.ok(light.depth>0 && light.depth<2);
  rig.fisheye=null;
  assert.equal(projectSun(rig,{...aim,sunDepth:4}),null);
});

test('visibility coalesces pending reads and invalidates on zoom and CSS resize',async()=>{
  const {rig,camera,canvas,picker,sample,calls}=fixture();
  picker.blocked=.75;
  assert.equal(sample(sun).pending,true);
  assert.equal(sample(sun).pending,true);
  assert.equal(rig.lightPending,true);
  assert.equal(calls.length,0); // Never issue a pick inside prerender.
  await nextFrame();
  assert.equal(rig.lightPending,false);
  assert.equal(rig.app.renderNextFrame,true);
  assert.deepEqual(calls,[{points:[{x:.5,y:.5,depth:8}],radius:.013}]);
  assert.deepEqual(sample(sun),{x:.5,y:.5,visibility:.25,pending:false});
  camera.camera.projectionMatrix.setPerspective(50,.8,.01,8);
  picker.blocked=1.1;
  assert.equal(sample(sun).pending,true);
  await nextFrame();
  assert.equal(sample(sun).visibility,0);
  canvas.clientWidth=320;
  canvas.clientHeight=400;
  picker.blocked=-.1;
  assert.equal(sample(sun).pending,true);
  await nextFrame();
  assert.equal(sample(sun).visibility,1);
  assert.equal(calls.length,3);
});

test('a missing sample retries once, a second failure requires toggling flare',async()=>{
  const {rig,picker,sample,calls,warnings}=fixture();
  picker.blocked=null;
  sample(sun);
  await nextFrame();
  assert.equal(warnings.length,0);
  assert.equal(rig.lightPending,false);
  picker.blocked=Error('readback unavailable');
  assert.equal(sample(sun).pending,true);
  await nextFrame();
  assert.equal(rig.lightError,picker.blocked);
  assert.equal(rig.lightPending,false);
  assert.equal(warnings.length,1);
  assert.match(warnings[0],/readback unavailable/);
  assert.equal(sample(sun),null);
  assert.equal(sample({...sun,flare:0}),null);
  assert.equal(rig.lightError,null);
  picker.blocked=.4;
  assert.equal(sample(sun).pending,true);
  await nextFrame();
  assert.equal(sample(sun).visibility,.6);
  assert.equal(calls.length,3);
});
