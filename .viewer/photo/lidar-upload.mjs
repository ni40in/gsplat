// SplatKing folder transport. A four-byte LE length prefixes the UTF-8 file
// list. The payload follows in list order and is never buffered as a whole.
import {mkdir,writeFile} from 'node:fs/promises';
import {join,dirname,parse} from 'node:path';

const maxIndexBytes=4*1024*1024;
const invalid=(message='Invalid LiDAR folder. Select the complete COLMAP_Text_Model folder.')=>{
  throw Object.assign(Error(message),{status:400});
};
export const validComponent=value=>typeof value==='string' && value.trim()!=='' &&
  value.isWellFormed() && !value.startsWith('.') && !/[. ]$/u.test(value) &&
  !/[\\/:\p{Cc}\p{Bidi_Control}]/u.test(value) && Buffer.byteLength(value)<=255;

function validate(index,remaining) {
  let files;
  try {files=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(index));}
  catch {invalid();}
  if (!Array.isArray(files) || files.length>50000) invalid();
  const required=new Set(['sparse/0/cameras.txt','sparse/0/images.txt','sparse/0/points3D.txt']);
  const paths=new Map(), directories=[];
  const stems=new Set(), sensors=new Set();
  let images=0;
  for (const entry of files) {
    const {path,size}=entry??{};
    if (typeof path!=='string' || Buffer.byteLength(path)>768 ||
        !Number.isSafeInteger(size) || size<=0 || size>remaining) invalid();
    const parts=path.split('/');
    if (!parts.every(validComponent) || parts.length>16) invalid();
    const sensor=/^sensor_data\/([a-zA-Z0-9_-]+?)(\.json|_depth\.bin|_confidence\.bin)$/.exec(path);
    if (parts[0]==='images' && parts.length>=2 && /\.(?:jpe?g|png)$/i.test(path)) {
      images++;
      stems.add(parse(path).name);
    } else if (sensor) {
      if (size>(sensor[2]==='.json'?1024*1024:16*1024*1024)) invalid();
      sensors.add(sensor[1]);
    } else if (!required.delete(path) && !['sparse/0/rigs.txt','sparse/0/frames.txt'].includes(path))
      invalid();

    // Reject case/Unicode aliases and file vs. directory collisions before
    // touching disk, even on a case-sensitive filesystem.
    let prefix='';
    for (const part of parts) {
      prefix=prefix?prefix+'/'+part:part;
      const key=prefix.normalize('NFC').toLowerCase();
      if (paths.has(key)) {
        if (paths.get(key)!==prefix || prefix===path) invalid();
      } else if (prefix===path) {
        paths.set(key,null);
      } else {
        paths.set(key,prefix);
        directories.push(prefix);
      }
    }
    remaining-=size;
  }
  if (remaining || required.size || images<3 ||
      paths.has('sparse/0/rigs.txt')!==paths.has('sparse/0/frames.txt')) invalid();
  for (const stem of sensors) {
    if (!stems.has(stem) || !['.json','_depth.bin','_confidence.bin'].every(
      suffix=>paths.get('sensor_data/'+stem.toLowerCase()+suffix)===null)) invalid();
  }
  return {files,directories};
}

export async function receiveLidar(req,model,size,signal) {
  const stream=req.iterator({destroyOnReturn:false});
  const stop=()=>req.destroy();
  signal.addEventListener('abort',stop,{once:true});
  let pending=Buffer.alloc(0);
  async function* take(bytes) {
    while (bytes>0) {
      signal.throwIfAborted();
      if (!pending.length) {
        const {done,value}=await stream.next();
        if (done) invalid('Incomplete LiDAR capture. Choose the folder again.');
        pending=value;
      }
      const n=Math.min(bytes,pending.length);
      yield pending.subarray(0,n);
      pending=pending.subarray(n);
      bytes-=n;
    }
  }
  async function read(bytes) {
    const buf=Buffer.alloc(bytes);
    let offset=0;
    for await (const chunk of take(bytes)) offset+=chunk.copy(buf,offset);
    return buf;
  }

  try {
    const length=(await read(4)).readUInt32LE();
    if (!length || length>maxIndexBytes || length>size-4) invalid();
    const {files,directories}=validate(await read(length),size-4-length);
    // Construct the entire tree exclusively inside the newly created private
    // job. Never reuse a directory or follow an existing destination link.
    await mkdir(model,{mode:0o700});
    const destination=path=>join(path.split('/')[0]==='sensor_data'?dirname(model):model,path);
    for (const path of directories) {
      signal.throwIfAborted();
      await mkdir(destination(path),{mode:0o700});
    }
    for (const {path,size} of files) {
      await writeFile(destination(path),take(size),{flag:'wx',mode:0o600,signal});
    }
    if (pending.length || !(await stream.next()).done) invalid();
  } finally {
    signal.removeEventListener('abort',stop);
    await stream.return();
  }
}
