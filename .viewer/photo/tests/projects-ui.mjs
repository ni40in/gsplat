// Exercise the real project API and viewer with synthetic, disposable jobs.
// Never link to the user's files or issue deletes against a running viewer.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFile,lstat,mkdir,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join,relative,resolve} from 'node:path';
import {chromium} from 'playwright-core';

const root=resolve(import.meta.dirname,'../../..');
const temp=await mkdtemp(join(tmpdir(),'photo-projects-'));
const id='scene-0123456789abcdef';
const jobs=join(temp,'splat-local-main/jobs'),job=join(jobs,id);
const raw=join(temp,'raw'),results=join(temp,'results');

// A small cube of splats works even on a Mac with no processed scenes left.
function testModel() {
  const fields='x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3'.split(' ');
  const header=['ply','format binary_little_endian 1.0','element vertex 512',
    ...fields.map(f=>'property float '+f),'end_header',''].join('\n');
  const points=new Float32Array(512*fields.length);
  for (let i=0;i<512;i++) {
    const x=i%8,y=(i>>3)%8,z=i>>6;
    points.set([x,y,z,x/8,y/8,z/8,2,-1,-1,-1,1,0,0,0],i*fields.length);
  }
  return Buffer.concat([Buffer.from(header),Buffer.from(points.buffer)]);
}

let server,browser;
try {
  const source=join(root,'.viewer/photo'),viewer=join(temp,'.viewer/photo');
  await mkdir(viewer,{recursive:true});
  for (const file of await readdir(source)) {
    if (/\.(mjs|css)$/.test(file)) await copyFile(join(source,file),join(viewer,file));
  }
  await mkdir(results);
  await mkdir(raw);
  await writeFile(join(raw,'wide.mov'),'original footage');
  await writeFile(join(raw,'first.mov'),'imported footage');
  await mkdir(join(job,'exports'),{recursive:true});
  const model=join(job,'exports/scene.ply');
  await writeFile(model,testModel());
  execFileSync(join(root,'tools/export-viewer.sh'),[model],{cwd:temp,timeout:30000});
  await mkdir(join(job,'source'));
  await copyFile(join(raw,'first.mov'),join(job,'source/clip.mov'));
  await writeFile(join(job,'import.json'),JSON.stringify({id,name:'First take',file:'first.mov',preset:'draft',created:1}));
  await writeFile(join(job,'status.json'),JSON.stringify({stage:'done',progress:1}));
  for (const name of ['High','Preview']) {
    const preset=name.toLowerCase(),dir=join(jobs,'wide-'+preset);
    const video=join(raw,'wide.mov');
    await mkdir(join(dir,'exports'),{recursive:true});
    for (const file of ['exports/scene.html','exports/scene.ply','status.json'])
      await copyFile(join(job,file),join(dir,file));
    await writeFile(join(dir,'run.json'),JSON.stringify({video,preset,start:1}));
    await symlink(video,join(dir,'input.mov'));
    await symlink(relative(results,join(dir,'exports')),join(results,name));
  }
  const folder='2026-12-01T10-00-00-test-123abc',capture=join(results,'Photography',folder);
  await mkdir(capture,{recursive:true});
  await writeFile(join(capture,'.scene-owner.json'),JSON.stringify({scene:id,folder,count:1}));
  await writeFile(join(capture,'still.png'),'test capture');

  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address();
  socket.close();
  await once(socket,'close');
  const origin='http://127.0.0.1:'+port;
  server=spawn(process.execPath,[join(viewer,'server.mjs')],{
    cwd:temp,env:{...process.env,PHOTO_PORT:String(port)},stdio:['ignore','pipe','inherit']
  });
  const [ready]=await Promise.race([
    once(server.stdout,'data',{signal:AbortSignal.timeout(5000)}),
    once(server,'exit').then(()=>{throw Error('Temporary server failed to start.');})
  ]);
  assert.ok(ready.toString().includes(origin));
  browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
  const page=await browser.newPage({viewport:{width:1180,height:840}});
  await page.route(/^https?:/,route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(15000);
  const project=name=>page.locator('#project-list button').filter({hasText:name});
  const checkScene=async (name,ids)=>{
    await page.waitForFunction(name=>window.photography &&
      document.querySelector('#current-project')?.textContent.trim()===name,name);
    assert.equal(await page.textContent('#scene-count'),'('+ids.length+')');
    assert.deepEqual(await page.locator('#scene').evaluate(s=>Array.from(s.options,o=>o.value)),ids);
  };
  const save=async()=>{
    await page.click('#project-save');
    await page.locator('#project-editor').waitFor({state:'hidden'});
  };
  const review=async(button,name,count)=>{
    await page.click(button);
    await page.waitForSelector('#delete-confirm:enabled, #delete-error:visible');
    assert.ok(!await page.isVisible('#delete-error'),await page.textContent('#delete-error'));
    assert.equal(await page.evaluate(()=>document.activeElement.id),'delete-cancel');
    assert.ok((await page.textContent('#delete-target')).includes(name));
    assert.ok((await page.textContent('#delete-counts')).startsWith(count+' scene'));
    assert.match(await page.textContent('#delete-keep'),/raw inputs/i);
  };
  const confirm=async()=>{
    await page.click('#delete-confirm');
    await page.waitForFunction(()=>!document.querySelector('#delete-dialog')?.open ||
      document.querySelector('#delete-error:not([hidden])'));
    if (await page.isVisible('#delete-error')) assert.fail(await page.textContent('#delete-error'));
  };
  const gone=path=>assert.rejects(lstat(path),{code:'ENOENT'});
  // The Finder launcher opens the library without loading a 3D scene.
  await page.goto(origin+'/projects');
  await page.waitForSelector('#projects-dialog');
  assert.equal(await page.locator('canvas').count(),0);
  assert.equal(await page.textContent('#project-title'),'Climbing wall');
  assert.equal(await page.locator('#projects-dialog [data-open]').count(),3);
  await page.click('#new-project');
  await page.fill('#project-name','  climbing wall   ');
  await page.click('#project-save');
  await page.waitForSelector('#project-error');
  assert.match(await page.textContent('#project-error'),/already exists/);
  await page.fill('#project-name','Harbor');
  await save();
  await project('Harbor').waitFor();
  assert.equal(await page.locator('#projects-dialog [data-open]:visible').count(),0);
  await page.click('#project-new-scene');
  await page.waitForSelector('#scene-dialog');
  assert.equal(await page.textContent('#scene-project option:checked'),'Harbor');
  const target=await page.inputValue('#scene-project');
  await page.click('#scene-close');
  await page.click('#rename-project');
  await page.fill('#project-name','North pier');
  await save();
  await project('North pier').waitFor();
  await project('Climbing wall').click();
  await page.click('[data-move="'+id+'"]');
  await page.selectOption('#move-project',target);
  await save();
  await project('North pier').click();
  await page.click('[data-open="'+id+'"]');
  await page.waitForURL(origin+'/'+id);
  await checkScene('North pier',[id]);
  await page.reload();
  await checkScene('North pier',[id]);
  await page.click('#new-scene');
  assert.equal(await page.inputValue('#scene-project'),target);
  assert.equal(await page.textContent('#scene-project option:checked'),'North pier');
  await page.click('#scene-close');
  await page.goto(origin+'/High');
  await checkScene('Climbing wall',['High','Preview']);
  await page.setViewportSize({width:320,height:640});
  await page.click('#projects');
  await page.click('[data-move="High"]');
  await page.selectOption('#move-project',target);
  await save();
  await checkScene('North pier',[id,'High']);
  assert.equal(page.url(),origin+'/High');
  assert.equal(await page.inputValue('#scene'),'High');
  await page.selectOption('#project-switch','climbing-wall');
  assert.equal(await page.locator('#project-scenes [data-open]').count(),1);
  await page.click('#new-project');
  await page.fill('#project-name','W'.repeat(64));
  await save();
  assert.ok(await page.isVisible('#project-empty'));
  assert.ok(await page.locator('#projects-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
  await review('#delete-project','W'.repeat(64),0);
  assert.ok(await page.locator('#delete-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
  await confirm();
  assert.equal(await page.locator('#project-switch option').count(),2);
  await page.keyboard.press('Escape');
  await page.reload();
  await checkScene('North pier',[id,'High']);

  // Cancelling leaves the model and capture intact. Only confirmation
  // removes this scene, without reloading the one currently being viewed.
  await page.setViewportSize({width:1180,height:840});
  await page.click('#projects');
  const removeScene='[data-delete="'+id+'"]';
  await review(removeScene,'First take',1);
  assert.match(await page.textContent('#delete-counts'),/1 linked capture/);
  await page.click('#delete-cancel');
  assert.deepEqual(await readFile(model),testModel());
  assert.equal(await readFile(join(capture,'still.png'),'utf8'),'test capture');
  await page.evaluate(id=>{
    localStorage.setItem('photo.v1.'+id,'test settings');
    localStorage.setItem('photo.v1.timeline.'+id,'test timeline');
  },id);
  await review(removeScene,'First take',1);
  await confirm();
  await checkScene('North pier',['High']);
  assert.equal(page.url(),origin+'/High');
  assert.ok(await page.isVisible('#projects-dialog'));
  assert.equal(await page.locator(removeScene).count(),0);
  assert.deepEqual(await page.evaluate(id=>[localStorage.getItem('photo.v1.'+id),
    localStorage.getItem('photo.v1.timeline.'+id)],id),[null,null]);
  await gone(job);
  await gone(capture);
  assert.equal(await readFile(join(raw,'first.mov'),'utf8'),'imported footage');

  // Deleting just the open scene should pick a sibling in its project.
  const extra='scene-0000000000000002',dir=join(jobs,extra);
  await mkdir(join(dir,'exports'),{recursive:true});
  for (const file of ['scene.html','scene.ply'])
    await copyFile(join(jobs,'wide-high/exports',file),join(dir,'exports',file));
  await writeFile(join(dir,'import.json'),JSON.stringify({
    id:extra,name:'Second take',project:target,preset:'draft',created:2
  }));
  await writeFile(join(dir,'status.json'),JSON.stringify({stage:'done'}));
  await page.goto(origin+'/'+extra);
  await checkScene('North pier',[extra,'High']);
  await page.click('#projects');
  await review('[data-delete="'+extra+'"]','Second take',1);
  await confirm();
  await page.waitForURL(origin+'/High');
  await checkScene('North pier',['High']);
  await gone(dir);
  await page.click('#projects');

  // Removing the current project opens the surviving scene, then deleting
  // the last project must leave a usable library after a fresh page load.
  await review('#delete-project','North pier',1);
  await confirm();
  await checkScene('Climbing wall',['Preview']);
  assert.equal(await page.inputValue('#scene'),'Preview');
  await gone(join(jobs,'wide-high'));
  await gone(join(results,'High'));
  await page.click('#projects');
  await review('#delete-project','Climbing wall',1);
  await confirm();
  await page.waitForSelector('#new-scene:enabled');
  assert.equal(await page.textContent('#scene-count'),'(0)');
  assert.ok(await page.isDisabled('#scene'));
  await gone(join(jobs,'wide-preview'));
  await gone(join(results,'Preview'));
  assert.equal(await readFile(join(raw,'wide.mov'),'utf8'),'original footage');
  await page.reload();
  await page.click('#projects');
  assert.equal(await page.locator('#project-list button').count(),0);
  assert.ok(await page.isVisible('#project-empty'));
  assert.ok(await page.isEnabled('#new-project'));
  await page.click('#projects-close');
  await page.click('#new-scene');
  assert.ok(await page.isDisabled('#create-scene'));
  assert.equal(await page.inputValue('#scene-project'),'');
  await page.click('#import-project');
  await page.fill('#project-name','Fresh start');
  await save();
  assert.equal(await page.textContent('#scene-project option:checked'),'Fresh start');
  await page.click('#scene-close');
  await page.reload();
  await page.click('#projects');
  await project('Fresh start').waitFor();
  assert.equal(await page.locator('#project-list button').count(),1);
  assert.deepEqual(errors,[]);
  console.log('Project management, scene moves, deletion, raw input preservation and empty library passed');
} finally {
  await browser?.close();
  if (server?.pid && server.exitCode===null && !server.signalCode) {
    server.kill();
    await once(server,'exit');
  }
  await rm(temp,{recursive:true,force:true});
}
