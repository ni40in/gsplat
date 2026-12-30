// Offline stills. Each ray represents a translated pinhole, so occlusion, SH
// evaluation and sorting are all handled by the actual scene renderer.
import {settledFrame} from './motion.mjs';

export function samplePupil(count,shape,oval=2) {
  if (!Number.isInteger(count) || count<1 || count>256) throw Error('Use 1–256 aperture samples.');
  if (!['disc','hexagon','oval'].includes(shape)) throw Error('Unknown aperture shape.');
  const rays=[], pairs=Math.floor(count/2), step=Math.PI/3;
  // Opposite pairs give an exactly centered pupil. Uniform squared radius
  // gives uniform area in the disc, or each triangular sector of the hexagon.
  if (count%2) rays.push([0,0]);
  for (let i=0;i<pairs;i++) {
    const turn=(.5+i*.6180339887498949)%1;
    const r=Math.sqrt((i+.5)/pairs);
    let x,y;
    if (shape==='hexagon') {
      const k=Math.floor(3*turn), t=3*turn-k;
      // Match the disc's second moment (1/4) on each axis, versus 5/24
      // for a unit circumradius hexagon.
      const a=k*step, s=r*Math.sqrt(6/5);
      x=s*((1-t)*Math.cos(a)+t*Math.cos(a+step));
      y=s*((1-t)*Math.sin(a)+t*Math.sin(a+step));
    } else {
      // Match the interactive anamorphic lens: horizontal size stays fixed.
      const stretch=shape==='oval' ? (oval>1 ? oval : 2) : 1;
      x=r*Math.cos(turn*Math.PI);
      y=r*Math.sin(turn*Math.PI)*stretch;
    }
    rays.push([x,y],[-x,-y]);
  }
  return rays;
}

// Parallel optical axes, off-axis frusta. NDC = m00 * (X-dx) / z - offset.
// Subtract m00 * dx/F from the offset to cancel parallax everywhere at z=F.
export function applyAperture(rig) {
  if (!rig.aperture) return;
  const {base,x,y}=rig.aperture;
  const camera=rig.camera.camera.camera, m=camera.projectionMatrix.data;
  camera.projectionOffset={x:base.x-m[0]*x,y:base.y-m[5]*y};
}

const vertex=`#version 300 es
void main() {
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(2.0*p-1.0,0,1);
}`;
const fragment=`#version 300 es
precision highp float;
uniform highp sampler2D incoming;
uniform highp sampler2D previous;
uniform float divisor;
out vec4 outColor;
void main() {
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec3 c=texelFetch(incoming,p,0).rgb;
  vec3 linear=mix(pow((c+.055)/1.055,vec3(2.4)),c/12.92,lessThanEqual(c,vec3(.04045)));
  vec3 sum=texelFetch(previous,p,0).rgb + linear;
  if (divisor>0.) {
    vec3 a=sum/divisor;
    sum=mix(1.055*pow(a,vec3(1./2.4))-.055,12.92*a,lessThanEqual(a,vec3(.0031308)));
  }
  outColor=vec4(sum,1);
}`;

// A separate, reusable context keeps the engine state intact. Ping-pong
// float targets avoid both 8-bit running-sum errors and float-blend support.
const surfaces=new WeakMap();
function accumulator(rig) {
  let gl=surfaces.get(rig);
  if (!gl || gl.isContextLost()) {
    gl=document.createElement('canvas').getContext('webgl2',{
      alpha:false,antialias:false,depth:false,preserveDrawingBuffer:true
    });
    if (!gl || !gl.getExtension('EXT_color_buffer_float'))
      throw Error('Offline aperture needs floating-point WebGL 2 targets. Use normal PNG export.');
    surfaces.set(rig,gl);
  }
  const {width,height}=rig.output;
  gl.canvas.width=width;
  gl.canvas.height=height;
  gl.disable(gl.DITHER);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
  const program=gl.createProgram();
  const framebuffer=gl.createFramebuffer();
  const textures=Array.from({length:3},()=>gl.createTexture());
  const close=()=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.deleteFramebuffer(framebuffer);
    for (const texture of textures) gl.deleteTexture(texture);
    gl.useProgram(null);
    gl.deleteProgram(program);
  };
  try {
    for (const [type,src] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader=gl.createShader(type);
      gl.shaderSource(shader,src);
      gl.compileShader(shader);
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS))
      throw Error('Aperture shader failed to link. '+gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program,'incoming'),0);
    gl.uniform1i(gl.getUniformLocation(program,'previous'),1);
    const divisor=gl.getUniformLocation(program,'divisor');
    const target=gl.TEXTURE_2D;
    gl.viewport(0,0,width,height);
    gl.activeTexture(gl.TEXTURE0);
    for (const texture of textures) {
      gl.bindTexture(target,texture);
      gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      if (texture!==textures[0]) gl.texStorage2D(target,1,gl.RGBA32F,width,height);
    }
    const add=(i,count)=>{
      const source=rig.app.graphicsDevice.canvas;
      if (source.width!==width || source.height!==height) throw Error('Aperture sample size changed.');
      const final=i===count-1;
      gl.bindFramebuffer(gl.FRAMEBUFFER,final ? null : framebuffer);
      if (!final) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,target,textures[2-i%2],0);
        if (!i && gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
          throw Error('Cannot create a floating-point aperture target.');
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(target,textures[0]);
      gl.texImage2D(target,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(target,textures[1+i%2]);
      gl.uniform1f(divisor,final?count:0);
      gl.drawArrays(gl.TRIANGLES,0,3);
      if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('Aperture accumulation failed.');
    };
    return {add,close,canvas:gl.canvas};
  } catch(e) { close(); throw e; }
}

export async function aperture(rig,{look,pose,signal,progress,samples=32,shape='hexagon'}) {
  const {width,height}=rig.output, F=pose.focus.F;
  if (!(Number.isFinite(F) && F>0)) throw Error('Choose a positive focus distance.');
  const sigma=look.lens ? look.farSigma : 0;
  const rays=samplePupil(sigma>0 ? samples : 1,shape,look.oval);
  const camera=rig.camera.camera.camera;
  const base=camera.projectionOffset.clone(), shot=rig.shot, previous=rig.aperture;
  const vec=v=>Array.isArray(v) ? new rig.Vec3(v) : v.clone();
  const angles=vec(pose.angles), rotation=new rig.Quat().setFromEulerAngles(angles);
  const focalPx=.5*Math.max(width,height)*(rig.fisheye?.scale??1)/Math.tan(pose.fov*Math.PI/360);
  // A uniform disc has sigma = radius/2. Our displacement as a fraction of
  // focus distance matches the interactive lens's far-field blur scale.
  const radius=2*height*sigma/focalPx;
  const sum=accumulator(rig);
  try {
    for (let i=0;i<rays.length;i++) {
      if (signal.aborted) throw Error('Export cancelled.');
      const x=radius*rays[i][0], y=radius*rays[i][1];
      const position=vec(pose.position).add(rotation.transformVector(new rig.Vec3(x*F,y*F,0)));
      rig.aperture={base,x,y};
      rig.shot={...pose,position,angles,index:0,focus:{...pose.focus}};
      progress('Sampling aperture '+(i+1)+' / '+rays.length);
      await settledFrame(rig,()=>sum.add(i,rays.length),signal);
    }
    return sum.canvas;
  } finally {
    camera.projectionOffset=base;
    rig.shot=shot;
    rig.aperture=previous;
    rig.app.renderNextFrame=true;
    sum.close();
  }
}
