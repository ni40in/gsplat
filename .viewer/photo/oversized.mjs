// The scale codebook stores the log of each Gaussian's standard deviations.
// Read the source texture only in Cleanup. Screen size depends on the lens,
// zoom and view direction, so it is unsuitable for a permanent selection.
export async function readSizes(splat,opening) {
  const {centers,gsplatData:data}=splat.resource;
  const scales=data?.scales,codebook=data?.meta?.scales?.codebook;
  if (!scales || codebook?.length!==256) throw Error('No scale data for this model.');
  const bytes=await scales.read(0,0,scales.width,scales.height,{immediate:true});
  if (!(bytes instanceof Uint8Array) || bytes.length<centers.length/3*4)
    throw Error('Cannot read the splat sizes.');
  return sizeProfile(centers,splat.entity.getWorldTransform().data,opening,bytes,codebook);
}

export function sizeProfile(centers,m,{position,target},bytes,codebook) {
  const count=centers.length/3;
  const distance=Math.hypot(...target.map((v,i)=>v-position[i]));
  if (!count || !(distance>0 && Number.isFinite(distance))) throw Error('Missing opening camera.');
  const sigma=Float32Array.from(codebook,Math.exp);
  const sizes=new Float32Array(count),scores=new Float32Array(count);
  const [tx,ty,tz]=target;
  for (let i=0;i<count;i++) {
    const j=i*4;
    const largest=Math.max(sigma[bytes[j]],sigma[bytes[j+1]],sigma[bytes[j+2]]);
    const a=centers[i*3],b=centers[i*3+1],c=centers[i*3+2];
    const x=m[0]*a+m[4]*b+m[8]*c+m[12]-tx;
    const y=m[1]*a+m[5]*b+m[9]*c+m[13]-ty;
    const z=m[2]*a+m[6]*b+m[10]*c+m[14]-tz;
    // Keep this score in sync with tools/cleanup_scene.py. Inside the
    // opening distance use the native size. Weight distant streaks more,
    // with an upper bound so isolated small details still survive.
    const r2=(x*x+y*y+z*z)/(distance*distance);
    sizes[i]=largest;
    scores[i]=largest*Math.min(8,Math.max(1,r2));
    if (!(scores[i]>0 && Number.isFinite(scores[i]))) throw Error('Invalid splat sizes.');
  }
  const median=sizes.sort()[Math.floor(count/2)];
  const sorted=scores.slice().sort(),maximum=sorted[count-1];
  // Auto protects at least 98% of the scene. The size floors keep it from
  // removing an arbitrary fraction when there are no extreme outliers.
  const auto=Math.max(12*median,distance*.2,sorted[Math.ceil(.98*count)-1]);
  const canSuggest=maximum>auto;
  function limit(strength) {
    if (!strength) return Infinity;
    if (!canSuggest) return maximum*4**(-strength/100);
    // Log spacing places Auto at the midpoint and leaves room either side.
    return strength<50 ? auto*(maximum/auto)**(1-strength/50) : auto*4**(1-strength/50);
  }
  // Update only the short list of selected indices during depth or brush
  // edits. A separate brush mask keeps undo independent of automatic removal.
  const ids=new Uint32Array(count);
  return {
    median,canSuggest,limit,
    select(strength) {
      const threshold=limit(strength);
      let n=0;
      if (strength) for (let i=0;i<count;i++) if (scores[i]>threshold) ids[n++]=i;
      return ids.subarray(0,n);
    }
  };
}
