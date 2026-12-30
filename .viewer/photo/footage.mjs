// Folder selection stays local. Keep File objects intact without buffering
// images or video, and never treat an original path as an output destination.
const excludedFolders=new Set(['reference_clips','references','__macosx']);
// Reference downloads use compact UUIDv4 names, even when copied out of their folder.
const referenceStem=/^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/i;
const order=new Intl.Collator('en',{numeric:true,sensitivity:'base'});
const compare=(a,b)=>order.compare(a,b) || (a<b?-1:a>b?1:0);

function suggestion(folder,stem,stream) {
  const lens=stream!=='Video';
  const base=(lens?folder:stem).trim().replace(/\s+/gu,' ');
  if (lens && (!base || /^raw$/i.test(base))) return stream;
  const suffix=lens?' · '+stream:'';
  // Keep the lens suffix visible even for long session names. Avoid slicing
  // a surrogate pair at the input's 64 UTF-16 code unit limit.
  return base.slice(0,64-suffix.length).replace(/[\uD800-\uDBFF]$/,'').trimEnd()+suffix;
}

const model='COLMAP_Text_Model';
const photo=path=>path.startsWith('images/') && /\.(jpe?g|png)$/i.test(path);
const sparse=/^sparse\/0\/(cameras|images|points3D|frames|rigs)\.txt$/;

const sidecar=/^[a-zA-Z0-9_-]+(?:\.json|_(?:depth|confidence)\.bin)$/;
function lidarCapture(dir,files,sensors=new Map()) {
  const folder=dir.split('/').at(-1);
  const names=new Set(files.map(({path})=>path));
  const images=files.filter(({path})=>photo(path)).length;
  const size=files.reduce((sum,{file})=>sum+file.size,0);
  const auxiliary=[];
  // Match complete sets within the same capture. Never include a sibling
  // scan's maps, the fused cloud, or unrelated capture metadata.
  const stems=new Set(files.filter(f=>photo(f.path)).map(f=>f.file.name.replace(/\.[^.]+$/,'')));
  for (const stem of stems) {
    const names=['.json','_depth.bin','_confidence.bin'].map(suffix=>stem+suffix);
    if (names.every(name=>sensors.get(name)))
      for (const name of names) auxiliary.push({path:'sensor_data/'+name,file:sensors.get(name)});
  }
  const depthBytes=auxiliary.reduce((sum,{file})=>sum+file.size,0);
  let problem='';
  if (!['cameras','images','points3D'].every(base=>names.has('sparse/0/'+base+'.txt')) ||
      images<3 || names.has('sparse/0/rigs.txt')!==names.has('sparse/0/frames.txt'))
    problem='Incomplete LiDAR capture. Choose the full COLMAP_Text_Model folder with images and sparse/0, or check the export in SplatKing.';
  else if (names.size!==files.length || files.length>50000)
    problem='Choose a single LiDAR model with unique paths and at most 50,000 files.';
  return {kind:'lidar',folder,relativePath:dir+' · LiDAR',name:suggestion(folder,'','LiDAR'),images,size,problem,
    depthViews:auxiliary.length/3,depthBytes,
    // Prefix a compact, length-delimited manifest. Blob references the original
    // File slices so even a multi-GB capture can be sent in a single request.
    upload({depth=false}={}) {
      if (problem) throw Error(problem);
      const selected=depth?[...files,...auxiliary]:files;
      if (selected.length>50000) throw Error('Too many files. Disable depth or choose a smaller capture.');
      const manifest=selected.map(({path,file})=>({path,size:file.size}));
      const bytes=new TextEncoder().encode(JSON.stringify(manifest));
      if (bytes.length>4*1024*1024) throw Error('The LiDAR file list exceeds 4 MB. Choose a smaller capture.');
      const prefix=new DataView(new ArrayBuffer(4));
      prefix.setUint32(0,bytes.length,true);
      return new Blob([prefix,bytes,...selected.map(({file})=>file)],{type:'application/octet-stream'});
    }};
}

export function findFootage(files,{includeLidar=false,includeDepth=false}={}) {
  const matches=[],models=new Map(),sensors=new Map();
  for (const file of Array.from(files??[])) {
    if (!Number.isSafeInteger(file?.size) || file.size<=0 || typeof file.name!=='string') continue;
    const relativePath=file.webkitRelativePath || file.name;
    // webkitRelativePath uses forward slashes even on Windows. Reject
    // absolute paths, traversal, control characters and mismatched basenames.
    if (typeof relativePath!=='string' || /[\\:\p{Cc}\p{Bidi_Control}]/u.test(relativePath)) continue;
    const parts=relativePath.split('/');
    if (parts.at(-1)!==file.name || parts.some(p=>!p.trim() || p.trimStart().startsWith('.') ||
        excludedFolders.has(p.trim().toLowerCase()))) continue;
    if (includeLidar) {
      if (includeDepth && parts.at(-2)==='sensor_data' && sidecar.test(file.name)) {
        const dir=parts.slice(0,-2).join('/');
        if (!sensors.has(dir)) sensors.set(dir,new Map());
        const entries=sensors.get(dir);
        entries.set(file.name,entries.has(file.name)?null:file);
        continue;
      }
      // Chrome includes the chosen directory as the first component, even
      // when the user chose COLMAP_Text_Model itself.
      const root=parts.indexOf(model);
      if (root!==-1) {
        const dir=parts.slice(0,root||1).join('/');
        const path=parts.slice(root+1).join('/');
        if (!models.has(dir)) models.set(dir,[]);
        if (sparse.test(path) || photo(path)) models.get(dir).push({path,file});
        continue;
      }
      if (file.name==='splatpack.json' && /^LidarSeries_/i.test(parts.at(-2))) {
        const dir=parts.slice(0,-1).join('/');
        if (!models.has(dir)) models.set(dir,[]);
      }
    }
    const match=/^(.+)\.(mov|mp4)$/i.exec(file.name);
    if (!match || !match[1].trim() || referenceStem.test(match[1].trim())) continue;
    const folder=parts.at(-2)??'';
    const stem=match[1].toLowerCase();
    const stream=stem==='wide'?'1× Wide':stem==='ultra'?'0.5× Ultra':'Video';
    const entry={file,folder,relativePath,stream,name:suggestion(folder,match[1],stream)};
    const rank=stream==='Video'?4:(stem==='wide'?0:2)+(match[2].toLowerCase()==='mov'?0:1);
    matches.push({entry,rank,dir:parts.slice(0,-1).join('/')});
  }
  for (const [dir,files] of models) matches.push({entry:lidarCapture(dir,files,sensors.get(dir)),rank:-1,dir});
  matches.sort((a,b)=>Number(!!a.entry.problem)-Number(!!b.entry.problem) ||
    compare(a.dir,b.dir) || a.rank-b.rank || compare(a.entry.relativePath,b.entry.relativePath));
  return matches.map(m=>m.entry);
}
