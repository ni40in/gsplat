import {randomBytes} from 'node:crypto';
import {lstat,mkdir,open,readFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const defaultProject='climbing-wall';
const validName=name=>typeof name==='string' && name.trim() && name.length<=64 &&
  !/[\p{Cc}\p{Bidi_Control}]/u.test(name);
const nameKey=name=>name.normalize().trim().replace(/\s+/gu,' ').toLowerCase();
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};

// Each import records its original project. Moves only affect this index,
// so reorganizing a scene never edits its processing record or exports.
export function createProjectStore(jobs,isSceneId) {
  const file=join(jobs,'projects.json'),pending=file+'.new';

  function valid(data) {
    const {projects,moves}=data??{};
    if (!Array.isArray(projects) || !moves || typeof moves!=='object' || Array.isArray(moves)) return false;
    const ids=new Set(),names=new Set();
    for (const project of projects) {
      const {id,name}=project??{};
      if (typeof id!=='string' || (id!==defaultProject && !/^project-[a-f0-9]{16}$/.test(id)) ||
          !validName(name) || ids.has(id) || names.has(nameKey(name))) return false;
      ids.add(id);
      names.add(nameKey(name));
    }
    // An explicitly empty library is different from a first launch.
    return Object.entries(moves).every(([id,to])=>isSceneId(id) && ids.has(to));
  }

  async function read() {
    const info=await lstat(file).catch(e=>{if (e.code!=='ENOENT') throw e;});
    if (!info) return {projects:[{id:defaultProject,name:'Climbing wall'}],moves:{}};
    const data=info.isFile() && await readFile(file,'utf8').then(JSON.parse).catch(()=>null);
    if (!valid(data)) fail(500,'Could not read jobs/projects.json. Check the project list before making changes.');
    return data;
  }

  // Acquire the temporary file before reading. This serializes changes
  // even when two local viewers run on different ports.
  async function update(change,rollback) {
    await mkdir(jobs,{recursive:true});
    let handle;
    for (let attempt=0; !handle; attempt++) {
      try {handle=await open(pending,'wx',0o600);}
      catch (e) {
        if (e.code!=='EEXIST') throw e;
        if (attempt===50) fail(409,'Project list is busy. If this continues, check jobs/projects.json.new.');
        await delay(20);
      }
    }
    try {
      const data=await read();
      const result=await change(data);
      await handle.writeFile(JSON.stringify(data,null,2)+'\n');
      await handle.sync();
      await rename(pending,file);
      return result;
    } catch (e) {
      try {await rollback?.();}
      finally {await unlink(pending).catch(()=>{});}
      throw e;
    } finally {await handle.close();}
  }

  return {
    read,update,
    save(name,id) {
      if (!validName(name)) fail(400,'Choose a project name between 1 and 64 characters.');
      return update(({projects})=>{
        const project=id ? projects.find(p=>p.id===id) : {id:'project-'+randomBytes(8).toString('hex')};
        if (!project) fail(404,'Unknown project.');
        if (projects.some(p=>p!==project && nameKey(p.name)===nameKey(name)))
          fail(409,'A project with this name already exists.');
        project.name=name.trim();
        if (!id) projects.push(project);
        return project;
      });
    },
    move(id,project,ready) {
      return update(async ({projects,moves})=>{
        if (!await ready(id)) fail(404,'Choose a completed scene.');
        if (!projects.some(p=>p.id===project)) fail(400,'Choose an existing project.');
        moves[id]=project;
        return {id,project};
      });
    }
  };
}
