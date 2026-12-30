import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {Vec3,Mat4} from 'playcanvas';
import {manual,project,track,validFocus} from '../focus.mjs';
import {depthFactor,development,optics} from '../lens.mjs';

const close=(value,expected,tol=1e-5)=>assert.ok(Math.abs(value-expected)<tol,`${value} vs ${expected}`);
const plane={tilt:.4,swing:-.25,curvature:.23};
const anchor={x:.3,y:-.4,q:.5};

test('Reciprocal tilt and swing intersect at the selected point, including off-axis',()=>{
  close(depthFactor(plane,.3,-.4,anchor),1);
  close(depthFactor({tilt:.4},0,.5,manual(1)),1.25);
  close(depthFactor({swing:-.4},-.5,0,manual(1)),1.25);
  close(depthFactor({swing:-.4},0,.5,manual(1)),1);
  close(depthFactor({curvature:.2},0,0,anchor),1/1.05);
  close(depthFactor({swing:.7,tilt:.7},10,10,manual(1)),1/.15);
  assert.ok(validFocus(manual(1)));
  assert.ok(!validFocus({...manual(1),y:Infinity}));
});

test('Moving-camera focus tracks signed radii independently of projection offset',()=>{
  const proj=new Mat4(), cam=new Mat4(), object=new Mat4();
  proj.data[8]=.125;proj.data[9]=-.25;
  const rig={
    Vec3,camera:{camera:{projectionMatrix:proj,nearClip:.01},getWorldTransform:()=>cam},
    app:{graphicsDevice:{width:600,height:800},
      root:{findComponent:()=>({entity:{getWorldTransform:()=>object}})}}
  };
  const focus={locked:true,target:[1,-1,-2]};
  const p=track(rig,focus);
  close(p.x,.3);close(p.y,-.4);close(p.q,.5);
  close(p.u,.6875);close(p.v,.625);
  cam.setTranslate(.4,.1,-.2);
  object.setTranslate(-1.1,.2,-.8);
  const moved=track(rig,focus);
  close(moved.F,2.6);
  assert.ok(moved.x<0 && moved.y<0);
  close(Math.hypot(moved.x,moved.y),moved.q);
  close(depthFactor(plane,moved.x,moved.y,focus),1);
  const offscreen=project(rig,[20,10,-3]);
  close(Math.hypot(offscreen.x,offscreen.y),1);
  assert.ok(offscreen.u>1);
  const previous={...focus};
  cam.setTranslate(0,0,-8);
  assert.equal(track(rig,focus),null);
  assert.deepEqual(focus,previous);
});

test('WebGL2 preserves tilt focus, oval gain, per-splat seeds and independent effect controls',async t=>{
  const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true});
  // 600 x 800 has diagonal 1000, hence (150,-200) maps to (.3,-.4).
  const cases=[
    {p:[150,-200],anchor,plane,z:2,oval:2.4},
    {p:[-80,170],anchor,plane,z:2*depthFactor(plane,-.16,.34,anchor)},
    {oval:2,z:4},
    {oval:3,z:.001},
    {develop:1},{strokes:1,z:.1},{strokes:1,z:5},
    {fade:1,z:1},{fade:1,z:4},
    {dissolve:.6},{dissolve:1},{dissolve:.6,reverse:true},{}
  ];
  const batches=await page.evaluate(({source,cases})=>{
    const gl=document.createElement('canvas').getContext('webgl2');
    const prog=gl.createProgram();
    function attach(type,code) {
      const shader=gl.createShader(type);
      gl.shaderSource(shader,'#version 300 es\nprecision highp float;\n'+code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(prog,shader);
    }
    const n=128;
    attach(gl.VERTEX_SHADER,`
        struct Splat {uint index;}; Splat splat;
        ${source}
        uniform vec2 pixel;
        uniform float z;
        uniform bool reverseOrder;
        out vec4 geometry;
        out vec4 color;
        void main(){
          splat.index=uint(reverseOrder ? ${n-1}-gl_VertexID : gl_VertexID);
          vec3 C=vec3(1.,0.,1.);
          color=vec4(.1,.2,.3,.5);
          bool keep=photoShape(C,z,800.);
          float gain=exposeLens(C,pixel,vec2(600.,800.),z);
          photoColor(color,z);
          if (!keep) color.a=0.;
          geometry=vec4(C,gain);
          gl_Position=vec4(0.,0.,0.,1.);
          gl_PointSize=1.;
        }`);
    attach(gl.FRAGMENT_SHADER,'out vec4 c; void main(){c=vec4(1.);}');
    gl.transformFeedbackVaryings(prog,['geometry','color'],gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const u=k=>gl.getUniformLocation(prog,k);
    const buf=gl.createBuffer(),target=gl.TRANSFORM_FEEDBACK_BUFFER;
    const values=new Float32Array(8*n);
    gl.bindBufferBase(target,0,buf);
    gl.bufferData(target,values.byteLength,gl.STREAM_READ);
    gl.enable(gl.RASTERIZER_DISCARD);
    return cases.map(({p=[0,0],plane={},anchor={},z=2,oval=1,develop=0,strokes=0,fade=0,dissolve=0,reverse=false},i)=>{
      gl.uniform2fv(u('pixel'),p);
      gl.uniform1f(u('z'),z);
      gl.uniform1i(u('reverseOrder'),+reverse);
      gl.uniform4f(u('photoLens'),i<4 ? .007 : 0,0,plane.curvature||0,1.6);
      gl.uniform2f(u('photoFocus'),2,anchor.q||0);
      gl.uniform2f(u('photoAnchor'),anchor.x||0,anchor.y||0);
      gl.uniform3f(u('photoPlane'),plane.swing||0,plane.tilt||0,oval);
      gl.uniform4f(u('photoEffects'),develop,strokes,fade,dissolve);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS,0,n);
      gl.endTransformFeedback();
      gl.getBufferSubData(target,0,values);
      if (gl.getError()) throw Error('Feedback read failed');
      return Array.from({length:n},(_,j)=>Array.from(values.subarray(j*8,j*8+8)));
    });
  },{cases,source:optics+development});
  const [picked,offset,oval,capped,dots,near,far,hazeNear,hazeFar,partial,clear,reversed,stock]=batches;
  for (const batch of [picked,offset,near]) {
    batch.forEach((row,i)=>row.forEach((value,j)=>close(value,stock[i][j])));
  }
  const [xx,xy,yy,gain]=oval[0];
  close(xx,1+2.8**2);close(yy,1+5.6**2);close(xy,0);
  close(gain*Math.sqrt(xx*yy-xy*xy),1);
  close(capped[0][2],401,1e-3);
  const visible=batch=>batch.filter(row=>row[7]>0);
  assert.ok(visible(dots).length>2 && visible(dots).length<dots.length/3);
  assert.ok(visible(dots).every(row=>row[0]===row[2] && row[1]===0));
  assert.ok(visible(far).some(row=>row[0]+row[2]>10));
  assert.ok(hazeFar[0][4]>hazeNear[0][4] && hazeNear[0][4]>stock[0][4]);
  assert.ok(visible(partial).length>0 && visible(partial).length<partial.length);
  assert.equal(visible(clear).length,0);
  assert.deepEqual(partial,reversed.reverse());
});
