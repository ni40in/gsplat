// The same radial projection drives splat positions, footprints and picking.
// In camera slopes r = tan(theta). Blend perspective toward equidistant
// projection via tan(k * theta) / k, with its finite limit at k = 0.
const radius=(theta,k)=>k ? Math.tan(k*theta)/k : theta;

export function projection(strength,m) {
  if (!strength) return null;
  const k=1-strength;
  const corner=Math.hypot(1/m[0],1/m[5]);
  // Open the diagonal toward a five-times shorter rectilinear focal length.
  // This preserves zoom and keeps corner rays in the forward hemisphere.
  const halfAngle=k*Math.atan(corner)+strength*Math.atan(5*corner);
  const scale=corner/radius(halfAngle,k);
  function forward(x,y) {
    const r=Math.hypot(x,y);
    const s=r ? scale*radius(Math.atan(r),k)/r : scale;
    return [s*x,s*y];
  }
  function inverse(x,y) {
    const r=Math.hypot(x,y);
    const angle=k ? Math.atan(k*r/scale)/k : r/scale;
    const s=r ? Math.tan(angle)/r : 1/scale;
    return [s*x,s*y];
  }
  // Recover the undistorted NDC before the picker's inverse view-projection.
  function unproject(clip,matrix) {
    const [x,y]=inverse(clip.x/matrix[0],clip.y/matrix[5]);
    clip.x=x*matrix[0];
    clip.y=y*matrix[5];
  }
  return {k,scale,forward,inverse,unproject};
}

export const fisheyeGLSL = `
uniform vec2 photoFisheye; // k, scale (zero bypasses projection)
mat2 photoDerivative = mat2(1.0);
void projectFisheye(inout vec4 clip, vec2 focal) {
    float k = photoFisheye.x;
    float scale = photoFisheye.y;
    if (scale <= 0.0 || clip.w <= 0.0) return;
    // Include the off-axis shift here so offline pupil rays still intersect
    // at the focus plane. Keep clip.zw unchanged for linear depth picking.
    vec2 slope = clip.xy / (clip.w * focal);
    float r = length(slope);
    if (r < 1e-5) {
        photoDerivative = mat2(scale);
        clip.xy *= scale;
        return;
    }
    float theta = atan(r);
    float t = tan(k * theta);
    float tangential = scale * (k > 0.0 ? t / k : theta) / r;
    float radial = scale * (1.0 + t*t) / (1.0 + r*r);
    vec2 axis = slope / r;
    photoDerivative = mat2(tangential) + (radial - tangential) * outerProduct(axis, axis);
    clip.xy *= tangential;
}
`;
