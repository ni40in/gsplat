import {fisheyeGLSL} from './fisheye.mjs';

// SuperSplat 1.44.0 / PlayCanvas 2.24.3, forward 3DGS quad renderer only.
// x and y are signed fractions of the half-diagonal, positive y up. A tilted
// plane varies linearly in reciprocal depth. Anchor both it and the curved
// field at the selected point. Bound the intersection near grazing angles.
export function depthFactor(look,x,y,focus) {
  const {swing=0,tilt=0,curvature=0}=look;
  const q=focus.q || 0;
  const plane=(u,v)=>Math.max(.15,1-swing*u-tilt*v);
  const d=Math.hypot(x,y), divisor=Math.max(1,d);
  const anchor=q ? plane(focus.x||0,focus.y||0) : 1;
  return (1+curvature*Math.min(1,d*d))/(1+curvature*q*q) *
    anchor/plane(x/divisor,y/divisor);
}

// This function is also run directly in a GPU transform-feedback test.
export const optics = `
uniform vec4 photoLens;  // aperture, swirl, curvature, falloff
uniform vec2 photoFocus; // axial depth, projected radius
uniform vec2 photoAnchor;
uniform vec3 photoPlane; // swing, tilt, vertical aperture ratio
float exposeLens(inout vec3 C, vec2 p, vec2 size, float z) {
    if (photoLens.x <= 0.0 || !(z > 0.0)) return 1.0;
    float d = length(p);
    float r = min(1.0, 2.0*d / length(size));
    float q = photoFocus.y;
    float F = photoFocus.x * (1.0 + photoLens.z*r*r) / (1.0 + photoLens.z*q*q);
    if (any(notEqual(photoPlane.xy,vec2(0.0)))) {
        vec2 screen = 2.0*p/max(length(size),2.0*d);
        float anchor = q>0.0 ? max(0.15, 1.0-dot(photoPlane.xy,photoAnchor)) : 1.0;
        F *= anchor/max(0.15, 1.0-dot(photoPlane.xy,screen));
    }
    float limit = 0.025 * size.y;
    float sr = min(limit, size.y * photoLens.x * abs(1.0 - F/z));
    if (sr == 0.0) return 1.0;
    float st = min(limit, sr * (1.0 + photoLens.y * pow(r,photoLens.w)));
    vec2 t = d > 0.0 ? vec2(-p.y, p.x)/d : vec2(0.0, 1.0);
    vec3 B = vec3(sr*sr, 0.0, sr*sr) + (st*st - sr*sr) * t.xxy * t.xyy;
    // Scale only the defocus ellipse. Keep its long axis below the same
    // footprint cap as swirl, even for an oval combined with rotated blur.
    if (photoPlane.z > 1.0) {
        B.yz *= vec2(photoPlane.z, photoPlane.z*photoPlane.z);
        float major = .5*(B.x+B.z+length(vec2(B.x-B.z,2.0*B.y)));
        B *= min(1.0, limit*limit/max(1e-12,major));
    }
    float det0 = C.x*C.z - C.y*C.y;
    vec3 sum = C+B;
    float det1 = sum.x*sum.z - sum.y*sum.y;
    if (!(det0 > 0.0 && det1 >= det0 && det1 < 1e35)) return 1.0;
    C = sum;
    return sqrt(det0 / det1);
}
`;

export const development = `
uniform vec4 photoEffects; // sparse development, brushwork, haze, dissolve
float photoOpacity = 1.0;
float photoPaint = 0.0;
// In the pinned CPU-sorted SOG renderer, splat.index comes from splatOrder
// and identifies the original entry. Instance ID and source.order change
// on every re-sort. Hash integer IDs, never projected positions or time.
float photoSeed(uint salt) {
    uint h = splat.index ^ salt;
    h ^= h >> 16u;
    h *= 0x7feb352du;
    h ^= h >> 15u;
    h *= 0x846ca68bu;
    return float((h ^ (h >> 16u)) >> 8u) / 16777216.0;
}
// A narrow transition band avoids popping while sweeping a continuous slider.
float photoKeep(float amount, uint salt) {
    float edge = photoSeed(salt) * 0.94;
    return 1.0 - smoothstep(edge, edge+0.06, amount);
}
bool photoShape(inout vec3 C, float z, float height) {
    if (photoEffects.w>0.0)
        photoOpacity *= photoKeep(photoEffects.w,0x68a929d9u);
    if (photoEffects.x>0.0)
        photoOpacity *= photoKeep(0.84*photoEffects.x,0x34ce75adu);
    if (photoOpacity<=0.0) return false;
    if (photoEffects.y>0.0) {
        // Distant marks become fewer, longer and more opaque. Follow the
        // splat's projected orientation where it has a clear major axis.
        photoPaint = photoEffects.y * smoothstep(0.1,1.8,z/max(photoFocus.x,1e-5));
        photoOpacity *= photoKeep(0.88*photoPaint,0x810b65b5u);
        if (photoOpacity<=0.0) return false;
        float seed = photoSeed(0x54dc356du);
        float angle = 0.48 + 0.7*(seed-0.5);
        vec2 axis = vec2(cos(angle),sin(angle));
        vec2 shape = vec2(C.x-C.z,2.0*C.y) / max(C.x+C.z,1e-6);
        // Project a brush vector along the local covariance. The identity
        // term dominates for round splats, avoiding unstable eigenvectors.
        axis = normalize(axis + 0.88 * mat2(shape.x,shape.y,shape.y,-shape.x) * axis);
        float radius = height * (0.005+0.006*seed) * photoPaint;
        C += radius*radius * (0.033*vec3(1.,0.,1.) + axis.xxy * axis.xyy);
    }
    if (photoEffects.x>0.0) {
        // Ease the *radius* towards a dot before lifting the opacity. If
        // covariance goes linearly to zero the largest faint lobes flash
        // across the frame close to the sparse endpoint.
        float sigma = max(0.61,height*(0.00065+0.0006*photoSeed(0xdd2c63a9u)));
        float extent = (1.0-photoEffects.x)*(1.0-photoEffects.x);
        C = mix(vec3(sigma*sigma,0.0,sigma*sigma),C,extent*extent);
    }
    return true;
}
void photoColor(inout vec4 clr, float z) {
    if (photoEffects.z>0.0) {
        float distanceRatio = z/max(photoFocus.x,1e-5);
        float transmittance = exp(-0.56*photoEffects.z*distanceRatio*distanceRatio);
        vec3 air = vec3(0.77,0.82,0.86);
        vec3 rgb = max(clr.rgb,vec3(0.0));
        clr.rgb = sqrt(mix(air*air,rgb*rgb,transmittance));
    }
    float mark = max(photoEffects.x*photoEffects.x,photoPaint*0.52);
    if (mark>0.0)
        clr.a = mix(clr.a,max(clr.a,0.85*smoothstep(0.0,0.25,clr.a)),mark);
    clr.a *= photoOpacity;
}
`;
function insert(src, anchor, code) {
  if (src.split(anchor).length !== 2) throw Error('Incompatible PlayCanvas shader');
  return src.replace(anchor, () => code);
}
export function override(rig) {
  const center = rig.chunks.get('gsplatCenterVS');
  const corner = rig.chunks.get('gsplatCornerVS');
  const main = rig.chunks.get('gsplatVS');
  // The viewer installs this varying lazily on the first pick. Retain its own
  // patch even when we enabled the lens before that pick.
  const vertex = main.includes('vPickSeed') ? main : rig.patchGsplatVSGlsl(main);
  const ps = rig.chunks.get('gsplatPS');
  const fragment = ps.includes('vPickSeed') ? ps : rig.patchGsplatPickGlsl(ps);
  const common = rig.chunks.get('gsplatCommonVS');
  // Match the native cutoff exactly at focus. For widened lobes lower it
  // in proportion to peak loss, stopping at a quarter of the stock cutoff.
  const cutoff = 'float alphaClipValue = alphaClipForward;';
  const adjustClip = src=>insert(src,cutoff,
    'float alphaClipValue = alphaClipForward * max(0.25, photoEnergy);');
  const varying = 'varying mediump float photoCutScale;\n';
  const mid = 'float mid = 0.5 * (diagonal1 + diagonal2);';
  const color = 'modifySplatColor(modelCenter, clr);';
  const eigen = 'vec2 diagonalVector = normalize(vec2(offDiagonal, lambda1 - diagonal1));';
  const oldCull = corner.match(/if \(gsplatFootprintSmallerThan\([^{}]+\{\s*return false;\s*\}/)?.[0];
  if (!oldCull) throw Error('Incompatible splat culling shader');
  // The renderer stores the transposed Jacobian. Apply the symmetric
  // radial derivative before projecting covariance, low-pass and culling.
  const transform = 'mat3 T = W * J;';
  const projected = insert(corner,transform,`
    if (photoFisheye.y > 0.0) J = J * mat3(photoDerivative);
    ${transform}`);
  const lensCorner = insert(insert(projected,oldCull,''), mid, `
    vec3 growth = vec3(0.0);
  #if !defined(PICK_PASS) && !defined(SHADOW_PASS) && !defined(PREPASS_PASS)
    if (!(-v.z >= camera_params.z)) return false;
    // The engine projects with *full* viewport focal lengths and divides
    // offsets by viewport size in NDC. Its C is four times pixel covariance.
    // Using eye x/y also subtracts any shift of the principal point.
    vec2 p = 0.5 * viewport_size.xy * (photoFisheye.y > 0.0
        ? center.proj.xy / center.proj.w
        : vec2(center.projMat00,center.projMat11) * v.xy / (-v.z));
    vec3 pixelCov = 0.25 * vec3(diagonal1, offDiagonal, diagonal2);
    if (!photoShape(pixelCov,-v.z,viewport_size.y)) return false;
    photoEnergy = exposeLens(pixelCov, p, viewport_size.xy, -v.z);
    growth = 4.0 * pixelCov - vec3(diagonal1,offDiagonal,diagonal2);
    diagonal1 = 4.0 * pixelCov.x;
    offDiagonal = 4.0 * pixelCov.y;
    diagonal2 = 4.0 * pixelCov.z;
  #endif
    // Keep the original cull filter, but consider the *expanded* footprint.
    // A subpixel center can make a visible out-of-focus contribution.
    if (gsplatFootprintSmallerThan(cov[0][0]+GSPLAT_CULL_LOWPASS+growth.x,
        offDiagonal, cov[1][1]+GSPLAT_CULL_LOWPASS+growth.z, minPixelSize)) return false;
  ${mid}`);
  return {
    gsplatCenterVS: fisheyeGLSL + insert(center,'center.proj = centerProj;',`
      #ifndef SHADOW_PASS
        projectFisheye(centerProj, vec2(matrix_projection[0][0], matrix_projection[1][1]));
      #endif
      center.proj = centerProj;`),
    gsplatCornerVS: optics + development + '\nfloat photoEnergy = 1.0;\n' + insert(lensCorner, eigen,
      `vec2 axis = diagonal1 > diagonal2 ? vec2(lambda1 - diagonal2, offDiagonal)
                                       : vec2(offDiagonal, lambda1 - diagonal1);
       vec2 diagonalVector = dot(axis,axis) > 0.0 ? normalize(axis) : vec2(1.0,0.0);`),
    gsplatCommonVS: adjustClip(common),
    gsplatVS: varying + insert(adjustClip(vertex), color,
      color+`
      #if !defined(PICK_PASS) && !defined(SHADOW_PASS) && !defined(PREPASS_PASS)
        photoColor(clr,-center.view.z);
        clr.a *= photoEnergy;
      #endif
      photoCutScale = max(0.25, photoEnergy);`),
    gsplatPS: varying + insert(fragment, 'if (alpha < alphaClipForward)',
      'if (alpha < alphaClipForward * photoCutScale)')
  };
}

export function createLens(rig, warn) {
  const {app} = rig, gs = app.scene.gsplat, material = gs.material;
  const chunks = material.getShaderChunks('glsl');
  const parameters = new Float32Array(4), focus = new Float32Array(2);
  const plane = new Float32Array(3), anchor = new Float32Array(2), effects = new Float32Array(4);
  const fisheye = new Float32Array(2);
  const uniforms = {photoLens:parameters, photoFisheye:fisheye, photoFocus:focus, photoPlane:plane,
    photoAnchor:anchor, photoEffects:effects};
  let patched, enabled = false, failed = false, compiled = false;
  function switchLens(on) {
    if (on === enabled) return;
    if (on) {
      patched ??= override(rig);
      for (const [k,v] of Object.entries(patched)) chunks.set(k,v);
      for (const [k,v] of Object.entries(uniforms)) material.setParameter(k,v);
    } else {
      for (const k of Object.keys(patched)) chunks.delete(k);
    }
    material.update();
    enabled = on;
    app.renderNextFrame = true;
  }
  function fallback(error) {
    failed = true;
    rig.fisheye = null;
    switchLens(false);
    warn('Lens unavailable. Stock splats restored. ' + error.message);
    requestAnimationFrame(()=>app.renderNextFrame = true);
  }
  window.addEventListener('photo-shader', e=>{
    if (e.detail) compiled = true;
    else queueMicrotask(()=>fallback(Error('Shader failed to link.')));
  });
  return {
    get compiled(){return compiled;},
    get enabled(){return enabled;},
    get failed(){return failed;},
    update(look, F, q, point={}) {
      try {
        const aperture = look?.lens ? look.farSigma : 0;
        const {develop=0,strokes=0,fade=0,dissolve=0}=look || {};
        switchLens(!failed && (!!rig.fisheye || aperture>0 || develop>0 || strokes>0 || fade>0 || dissolve>0));
        if (!enabled) return;
        fisheye.set(rig.fisheye ? [rig.fisheye.k,rig.fisheye.scale] : [1,0]);
        parameters.set([aperture,look.swirl,look.curvature,look.falloff]);
        focus.set([F,q]);
        plane.set([look.swing||0,look.tilt||0,look.oval||1]);
        anchor.set([point.x||0, point.y||0]);
        effects.set([develop,strokes,fade,dissolve]);
        // The copied material points to the same arrays. Scope updates mark
        // new uniform values without recompiling or rebuilding splat buffers.
        const scope = app.graphicsDevice.scope;
        for (const [k,v] of Object.entries(uniforms)) scope.resolve(k).setValue(v);
      } catch (e) {fallback(e);}
    }
  };
}
