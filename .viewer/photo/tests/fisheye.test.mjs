import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Mat4} from 'playcanvas';
import {chromium} from 'playwright-core';
import {projection,fisheyeGLSL} from '../fisheye.mjs';

function camera(fov,aspect,dx=0,dy=0) {
  const m=new Mat4().setPerspective(fov,aspect,.01,100).data;
  m[8]=dx;
  m[9]=dy;
  return m;
}
const landscape=camera(60,16/9),portrait=camera(43,4/5,.125,-.1875);
function close(actual,expected,tolerance=1e-10) {
  assert.equal(actual.length,expected.length);
  actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<=tolerance,
    'Component '+i+' of ['+actual+'] differs from ['+expected+']'));
}

test('Fisheye opens the diagonal continuously and gives equal radii per degree at full strength',()=>{
  for (const m of [landscape,portrait,camera(85,1)]) {
    assert.equal(projection(0,m),null);
    const corner=[1/m[0],1/m[5]],r=Math.hypot(...corner);
    for (const strength of [.01,.25,.5,.99,1]) {
      const {forward,inverse}=projection(strength,m);
      const ray=inverse(...corner);
      const angle=Math.atan(r)*(1-strength)+Math.atan(5*r)*strength;
      close([Math.atan(Math.hypot(...ray))],[angle]);
      close(forward(...ray),corner);
    }
    const {forward,inverse}=projection(1,m);
    close(inverse(...corner),corner.map(x=>5*x));
    close(forward(Math.tan(Math.PI/3),0),forward(Math.tan(Math.PI/6),0).map(x=>2*x));
  }
});

test('Forward projection, inverse and pick coordinates agree at the center and on shifted cameras',()=>{
  for (const m of [landscape,portrait]) for (const strength of [.01,.5,1]) {
    const lens=projection(strength,m);
    close(lens.forward(0,0),[0,0]);
    close(lens.inverse(0,0),[0,0]);
    for (const [x,y] of [[0,0],[.23,-.4],[-1.4,.72],[3,-2],[-8,-5]]) {
      // PlayCanvas shifts the principal point before the radial transformation.
      const slope=[x-m[8]/m[0],y-m[9]/m[5]];
      const [u,v]=lens.forward(...slope);
      close(lens.inverse(u,v),slope);
      const clip={x:u*m[0],y:v*m[5],z:.4,w:1};
      lens.unproject(clip,m);
      close([clip.x,clip.y,clip.z,clip.w],[x*m[0]-m[8],y*m[5]-m[9],.4,1]);
    }
  }
});

function sample(m,strength,x,y,z) {
  const lens=projection(strength,m);
  const focal=[m[0],m[5]],clip=[(x*m[0]-m[8])*z,(y*m[5]-m[9])*z,m[14]-m[10]*z,z];
  const settings=lens?[lens.k,lens.scale]:[0,0];
  const forward=lens && z>0?lens.forward:(a,b)=>[a,b];
  const u=x-m[8]/m[0],v=y-m[9]/m[5];
  const center=forward(u,v).map((value,i)=>value*focal[i]*z);
  function difference(dx,dy) {
    const h=1e-5,a=forward(u+h*dx,v+h*dy),b=forward(u-h*dx,v-h*dy);
    return a.map((value,i)=>(value-b[i])/(2*h));
  }
  // The two axes below have outer products summing to [[2,-.5],[-.5,1.25]].
  // Project them independently of the shader's analytic Jacobian.
  const [a,b]=difference(1,-1),[c,d]=difference(1,.5);
  return {focal,clip,settings,center,derivative:[...difference(1,0),...difference(0,1)],
    covariance:[a*a+c*c,a*b+c*d,b*b+d*d]};
}

test('WebGL2 preserves clip depth and maps anisotropic splat covariances like finite differences',async t=>{
  const samples=[
    sample(portrait,0,.7,-.4,3),sample(landscape,1,.4,-.9,-1),
    sample(landscape,1,0,0,2),sample(landscape,.6,1e-8,-2e-8,1),
    sample(portrait,.01,-1.4,.3,2),sample(portrait,.43,.7,-.4,.25),
    sample(portrait,.43,.7,-.4,4),sample(landscape,.99,-.42,-.71,1),
    sample(landscape,1,3.8,-1.6,2),sample(portrait,1,-1.3,1.5,.7)
  ];
  const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true});
  const results=await page.evaluate(({source,samples})=>{
    const gl=document.createElement('canvas').getContext('webgl2');
    if (!gl) throw Error('WebGL2 unavailable');
    const program=gl.createProgram();
    function attach(type,code) {
      const shader=gl.createShader(type);
      gl.shaderSource(shader,'#version 300 es\nprecision highp float;\n'+code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
    }
    attach(gl.VERTEX_SHADER,source+`
      uniform vec4 clip;
      uniform vec2 focal;
      out vec4 projected, derivative;
      out vec3 covariance;
      void main() {
        projected=clip;
        projectFisheye(projected,focal);
        derivative=vec4(photoDerivative[0],photoDerivative[1]);
        mat2 C=photoDerivative*mat2(2.,-.5,-.5,1.25)*transpose(photoDerivative);
        covariance=vec3(C[0],C[1].y);
        gl_Position=vec4(0.,0.,0.,1.);
        gl_PointSize=1.;
      }`);
    attach(gl.FRAGMENT_SHADER,'out vec4 color; void main(){color=vec4(0.);}');
    gl.transformFeedbackVaryings(program,['projected','derivative','covariance'],gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const uniform=name=>gl.getUniformLocation(program,name);
    const values=new Float32Array(11),target=gl.TRANSFORM_FEEDBACK_BUFFER;
    gl.bindBufferBase(target,0,gl.createBuffer());
    gl.bufferData(target,values.byteLength,gl.STREAM_READ);
    gl.enable(gl.RASTERIZER_DISCARD);
    return samples.map(({clip,focal,settings})=>{
      gl.uniform4fv(uniform('clip'),clip);
      gl.uniform2fv(uniform('focal'),focal);
      gl.uniform2fv(uniform('photoFisheye'),settings);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS,0,1);
      gl.endTransformFeedback();
      gl.getBufferSubData(target,0,values);
      if (gl.getError() || gl.isContextLost()) throw Error('WebGL feedback failed');
      return Array.from(values);
    });
  },{source:fisheyeGLSL,samples});
  results.forEach((row,i)=>{
    const {clip,center,derivative,covariance,settings}=samples[i];
    if (!settings[1] || clip[3]<=0) assert.deepEqual(row.slice(0,4),clip.map(Math.fround));
    // Intermediate strengths combine the shader's atan and tan approximations.
    // Compare after the perspective divide, within 0.15 pixels at 2,000 px.
    const tolerance=settings[0] ? 1e-4 : 1e-6;
    close(row.slice(0,2).map(v=>v/row[3]),center.map(v=>v/clip[3]),1.5*tolerance);
    assert.deepEqual(row.slice(2,4),clip.slice(2).map(Math.fround));
    close(row.slice(4,8),derivative,tolerance);
    close(row.slice(8),covariance,3*tolerance);
  });
});
