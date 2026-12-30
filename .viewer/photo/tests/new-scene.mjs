// Exercise the picker against a delayed local acknowledgement. No live jobs,
// training files or user videos are needed for this browser check.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const folder=await mkdtemp(join(tmpdir(),'new-scene-'));
const id='scene-0011223344556677';
const accepted=Promise.withResolvers();
const preview=Promise.withResolvers(),saved=Promise.withResolvers();
const actions=[];
let progressive=false,rejectFinish=false,posesEnabled=false;
let job=null,bytes=0,cancels=0,lidarEnabled=false,packet=null;
const scenes=['High','Preview'].map(id=>({id,name:id,project:'climbing-wall',original:true}));
const projects=[{id:'climbing-wall',name:'Climbing wall'}];
const server=createServer(async(req,res)=>{
  const reply=(status,type,body)=>{res.writeHead(status,{'Content-Type':type});res.end(body);};
  const json=(body,status=200)=>reply(status,'application/json',JSON.stringify(body));
  if (req.url==='/') return reply(200,'text/html',`<!doctype html>
    <link rel="stylesheet" href="/panel.css">
    <button id="projects"><span id="current-project"></span></button>
    <span id="scene-count"></span><select id="scene"></select><button id="new-scene">New scene</button>
    <button id="scene-activity" hidden></button><button id="scene-folder"></button>
    <script type="module">
      import {sceneLibrary} from './new-scene.mjs';
      sceneLibrary({scene:'High'},{},console.warn);
    </script>`);
  if (['/footage.mjs','/new-scene.mjs','/training.mjs','/projects.mjs'].includes(req.url))
    return reply(200,'text/javascript',await readFile(join(import.meta.dirname,'..',req.url)));
  if (req.url==='/panel.css') return reply(200,'text/css',await readFile(join(import.meta.dirname,'..','panel.css')));
  if (req.url==='/scenes/projects' && req.method==='POST') {
    let data='';
    for await (const chunk of req) data+=chunk;
    projects.push({id:'project-0000000000000001',name:JSON.parse(data).name});
    return json(projects.at(-1));
  }
  if (req.url==='/scenes') {
    if (req.method==='GET') {
      if (lidarEnabled) res.setHeader('X-Photography-Lidar','1');
      if (posesEnabled) res.setHeader('X-Photography-Lidar-Poses','1');
      if (progressive) res.setHeader('X-Photography-Progressive','1');
      return json({projects,scenes,job});
    }
    const chunks=[];
    for await (const chunk of req) {bytes+=chunk.length;chunks.push(chunk);}
    packet=Buffer.concat(chunks);
    const info=JSON.parse(decodeURIComponent(req.headers['x-footage']));
    await accepted.promise;
    job={id,...info,stage:info.kind==='lidar'?'lidar':'frames',progress:0};
    return json({id},202);
  }
  if (req.method==='POST' && req.url==='/scenes/'+id+'/cancel') {
    cancels++;
    job.stage='cancelled';
    return json({id});
  }
  const action=req.url.match(/^\/scenes\/scene-0011223344556677\/(checkpoint|finish)$/)?.[1];
  if (req.method==='POST' && action) {
    let data='';
    for await (const chunk of req) data+=chunk;
    const body=JSON.parse(data);
    actions.push([action,body]);
    if (action==='checkpoint') {
      await preview.promise;
      return json({url:req.url+'/'+body.step});
    }
    if (rejectFinish) return json({error:'This step is no longer available.'},409);
    await saved.promise;
    return json(body);
  }
  if (req.method==='GET' && req.url.startsWith('/scenes/'+id+'/checkpoint/'))
    return reply(200,'text/html','<p>Preview</p>');
  reply(404,'text/plain','Unknown path');
});
const browser=await chromium.launch({channel:'chrome',args:['--disable-gpu']});
try {
  const capture=join(folder,'Video_01');
  await mkdir(capture);
  await writeFile(join(capture,'metadata.json'),'{}');
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.click('#new-scene');
  const selected=field=>page.inputValue('[name="'+field+'"]:checked');
  assert.equal(await selected('engine'),'msplat');
  assert.equal(await selected('quality'),'msplat');
  assert.match(await page.textContent('#quality-info'),/10,000/);
  await page.check('[name=engine][value="Brush"]');
  assert.equal(await selected('quality'),'detail');
  assert.match(await page.textContent('#quality-info'),/3,072/);
  assert.deepEqual(await page.locator('[name=quality]:enabled').evaluateAll(nodes=>nodes.map(n=>n.value)),
    ['draft','preview','high','detail']);
  await page.check('[name=quality][value="preview"]');
  await page.check('[name=engine][value="msplat"]');
  await page.check('[name=quality][value="msplat-fast"]');
  assert.match(await page.textContent('#quality-info'),/7,000/);
  await page.check('[name=engine][value="Brush"]');
  assert.equal(await selected('quality'),'preview');
  await page.check('[name=engine][value="msplat"]');
  assert.equal(await selected('quality'),'msplat-fast');
  await page.check('[name=quality][value="msplat"]');
  await page.setInputFiles('#footage',folder);
  await page.waitForSelector('#scene-error');
  assert.match(await page.textContent('#scene-error'),/No usable video/);
  assert.ok(await page.isDisabled('#create-scene'));
  await writeFile(join(capture,'wide.mov'),'wide');
  await writeFile(join(capture,'ultra.mov'),'ultra');
  await page.setInputFiles('#footage',folder);
  await page.waitForSelector('#clip-select');
  assert.match(await page.textContent('#clip-file'),/1× Wide/);
  await page.selectOption('#clip-select','1');
  assert.match(await page.textContent('#clip-file'),/0.5× Ultra/);
  await page.fill('#scene-name','  ');
  assert.ok(await page.isDisabled('#create-scene'));
  await page.fill('#scene-name','New capture');
  await page.click('#import-project');
  await page.fill('#project-name','Garden');
  await page.click('#project-save');
  await page.waitForSelector('#project-editor',{state:'hidden'});
  assert.equal(await page.textContent('#scene-project option:checked'),'Garden');
  assert.equal(await page.inputValue('#scene-name'),'New capture');
  await page.click('#create-scene');
  await page.waitForFunction(()=>document.querySelector('#stage-progress').value===1);
  assert.ok(await page.isDisabled('#scene'));
  assert.ok(await page.isDisabled('#projects'));
  await page.click('#cancel-scene');
  assert.equal(await page.textContent('#job-stage'),'Stopping');
  accepted.resolve();
  await page.waitForFunction(()=>document.querySelector('#scene-heading').textContent==='Processing stopped');
  assert.ok(await page.isEnabled('#scene'));
  assert.equal(await page.textContent('#scene-count'),'(2)');
  assert.equal(job.file,'ultra.mov');
  assert.equal(bytes,5);
  assert.equal(job.name,'New capture');
  assert.equal(job.project,projects[1].id);
  assert.equal(job.preset,'msplat');
  assert.equal(cancels,1);
  await page.click('#another-scene');
  assert.ok(await page.isDisabled('#create-scene'));
  await page.click('#scene-close');
  // A second tab finishes two jobs with identical names and quality.
  const name='<b>Rock wall</b>';
  for (const suffix of ['aaaaa','bbbbb']) {
    scenes.unshift({id:'scene-00000000000'+suffix,name,preset:'draft',project:'climbing-wall'});
  }
  await page.focus('#scene');
  await page.waitForFunction(()=>document.querySelector('#scene').length===4);
  assert.equal(await page.inputValue('#scene'),'High');
  assert.equal(await page.textContent('#scene-count'),'(4)');
  assert.equal(await page.locator('#scene b').count(),0);
  const labels=await page.locator('#scene option').allTextContents();
  assert.equal(new Set(labels).size,4);
  assert.ok(labels.slice(0,2).every(text=>text.includes(name) && text.includes('Draft')));

  const lidar=join(folder,'LidarSeries_01'),model=join(lidar,'COLMAP_Text_Model');
  await mkdir(join(model,'images','nested'),{recursive:true});
  await mkdir(join(model,'sparse','0'),{recursive:true});
  const files=['sparse/0/cameras.txt','sparse/0/images.txt','sparse/0/points3D.txt',
    'images/01.jpg','images/nested/02.png','images/Кадр.jpeg'];
  for (const path of files) await writeFile(join(model,path),path);
  const depthFiles=['01.json','01_depth.bin','01_confidence.bin'].map(name=>'sensor_data/'+name);
  await mkdir(join(lidar,'sensor_data'));
  for (const path of [...depthFiles,'sensor_data/02_depth.bin','sensor_data/private.json'])
    await writeFile(join(lidar,path),path);
  await writeFile(join(lidar,'splatpack.json'),'{}');
  await writeFile(join(lidar,'private.jpg'),'skip');
  await page.click('#new-scene');
  await page.setInputFiles('#footage',lidar);
  assert.match(await page.textContent('#capture-note'),/reopen Photography.command/);
  assert.ok(await page.isDisabled('#create-scene'));
  await page.locator('#scene-form').evaluate(form=>form.requestSubmit());
  assert.equal(bytes,5);
  lidarEnabled=true;
  await page.reload();
  await page.click('#new-scene');
  await page.setInputFiles('#footage',folder);
  assert.equal(await page.locator('#clip-select option').count(),3);
  assert.match(await page.textContent('#clip-info'),/3 photos/);
  assert.ok(await page.isHidden('#depth-option'));
  assert.match(await page.textContent('#quality-info'),/All tracked photos/);
  await page.selectOption('#clip-select','1');
  assert.match(await page.textContent('#clip-file'),/1× Wide/);
  await page.selectOption('#clip-select','0');
  assert.ok(await page.isEnabled('#create-scene'));
  await page.click('#create-scene');
  await page.waitForFunction(()=>document.querySelector('#job-stage').textContent==='Preparing LiDAR model');
  assert.equal(job.kind,'lidar');
  assert.equal(job.file,'LidarSeries_01');
  assert.equal(job.preset,'msplat');
  assert.ok(!('refinePoses' in job || 'depthFilter' in job));
  const offset=packet.readUInt32LE(0)+4;
  const entries=JSON.parse(packet.subarray(4,offset).toString('utf8'));
  assert.deepEqual(entries.map(row=>row.path).sort(),files.toSorted());
  assert.equal(entries.reduce((n,row)=>n+row.size,offset),packet.length);
  assert.equal(packet.subarray(offset).toString('utf8'),entries.map(row=>row.path).join(''));
  const refresh=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const checkpoint=step=>({step,total:5000,gaussians:step*2});
  Object.assign(job,{stage:'train',checkpoint:checkpoint(250),preset:'preview'});
  await refresh();
  await page.waitForFunction(()=>document.querySelector('#job-stage').textContent==='Training splats');
  assert.ok(await page.isHidden('#job-checkpoint'));

  job=null;
  progressive=true;
  await page.reload();
  await page.setViewportSize({width:390,height:844});
  await page.click('#new-scene');
  assert.equal(await selected('engine'),'Brush');
  assert.equal(await selected('quality'),'preview');
  assert.deepEqual(await page.locator('[name=quality]:enabled').evaluateAll(nodes=>nodes.map(n=>n.value)),
    ['instant','draft','quick','enhanced','preview','high','detail']);
  for (const [id,info] of [['instant',/48 frames · 960 px · 1,000/],['quick',/100 frames · 1,280 px · 2,000/],
    ['enhanced',/100 frames · 1,536 px · 5,000/]]) {
    await page.check('[name=quality][value="'+id+'"]');
    assert.match(await page.textContent('#quality-info'),info);
  }
  await page.setInputFiles('#footage',folder);
  assert.ok(await page.isChecked('#use-depth'));
  assert.ok(await page.locator('#scene-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth));
  assert.match(await page.textContent('#quality-info'),/All tracked photos/);
  assert.match(await page.textContent('#capture-note'),/depth, confidence/);
  await page.selectOption('#clip-select','1');
  assert.ok(await page.isHidden('#depth-option'));
  await page.selectOption('#clip-select','0');
  await page.uncheck('#use-depth');
  await page.selectOption('#clip-select','1');
  await page.selectOption('#clip-select','0');
  assert.ok(!await page.isChecked('#use-depth'));
  assert.match(await page.textContent('#capture-note'),/Only the model and photos/);
  const uploaded=()=>JSON.parse(packet.subarray(4,4+packet.readUInt32LE(0))).map(entry=>entry.path).sort();
  const waitForModel=()=>page.waitForFunction(()=>document.querySelector('#job-stage').textContent==='Preparing LiDAR model');
  await page.click('#create-scene');
  await waitForModel();
  assert.equal(job.preset,'enhanced');
  assert.deepEqual(uploaded(),files.toSorted());
  await page.click('#cancel-scene');
  await page.click('#another-scene');
  await page.setInputFiles('#footage',lidar);
  await page.click('#create-scene');
  await waitForModel();
  assert.deepEqual(uploaded(),[...files,...depthFiles].sort());
  assert.ok(!('refinePoses' in job || 'depthFilter' in job));
  Object.assign(job,{stage:'train',checkpoint:checkpoint(250)});
  await refresh();
  await page.waitForSelector('#job-checkpoint');
  const popup=page.waitForEvent('popup');
  await page.click('#view-checkpoint');
  const tab=await popup;
  job.checkpoint=checkpoint(500);
  await refresh();
  assert.ok(await page.isDisabled('#finish-scene'));
  assert.ok(await page.isDisabled('#cancel-scene'));
  preview.resolve();
  await tab.waitForURL('**/scenes/'+id+'/checkpoint/250');
  assert.ok(await tab.evaluate(()=>window.opener===null));
  await tab.close();
  await page.waitForFunction(()=>document.querySelector('#checkpoint-step').options.length===2);
  assert.equal(await page.inputValue('#checkpoint-step'),'250');
  await page.evaluate(()=>{window.open=()=>null;});
  await page.selectOption('#checkpoint-step','500');
  await page.click('#view-checkpoint');
  await page.waitForSelector('#open-checkpoint');
  assert.equal(await page.getAttribute('#open-checkpoint','href'),'/scenes/'+id+'/checkpoint/500');
  assert.equal(new URL(page.url()).pathname,'/');
  await page.selectOption('#checkpoint-step','250');
  assert.ok(await page.isHidden('#open-checkpoint'));
  page.once('dialog',dialog=>dialog.dismiss());
  await page.click('#finish-scene');
  assert.deepEqual(actions,[['checkpoint',{step:250}],['checkpoint',{step:500}]]);
  rejectFinish=true;
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#finish-scene');
  await page.waitForSelector('#scene-error');
  assert.match(await page.textContent('#scene-error'),/no longer available/);
  assert.ok(await page.isEnabled('#view-checkpoint'));
  rejectFinish=false;
  let prompt='';
  page.once('dialog',dialog=>{prompt=dialog.message();return dialog.accept();});
  await page.click('#finish-scene');
  assert.match(prompt,/step 250 and stop training/);
  await refresh();
  assert.ok(await page.isDisabled('#view-checkpoint'));
  assert.ok(await page.isDisabled('#cancel-scene'));
  saved.resolve();
  await page.waitForFunction(()=>document.querySelector('#job-stage').textContent==='Preparing viewer');
  assert.ok(await page.isHidden('#job-checkpoint'));
  assert.ok(await page.isDisabled('#cancel-scene'));
  assert.deepEqual(actions.at(-1),['finish',{step:250}]);
  assert.equal(cancels,2);
  Object.assign(job,{stage:'done',savedStep:250,message:'Saved step 250.'});
  scenes.push(job);
  await refresh();
  await page.waitForSelector('#open-scene');
  assert.equal(await page.textContent('#job-message'),'Saved step 250.');
  assert.match(await page.textContent('#job-source'),/Step 250/);
  assert.equal(new URL(page.url()).pathname,'/');

  // An older depth-capable processor never receives pose settings, even when
  // the capture has three complete sets of depth, confidence and calibration.
  scenes.pop();
  job=null;
  files.push('images/03.jpg');
  await writeFile(join(model,'images/03.jpg'),'03');
  for (const stem of ['02','03']) {
    for (const suffix of ['.json','_depth.bin','_confidence.bin']) {
      const path='sensor_data/'+stem+suffix;
      depthFiles.push(path);
      await writeFile(join(lidar,path),path);
    }
  }
  await page.reload();
  await page.click('#new-scene');
  await page.setInputFiles('#footage',lidar);
  assert.match(await page.textContent('#clip-info'),/3 depth maps/);
  assert.ok(await page.isHidden('#poses-option'));
  await page.click('#create-scene');
  await waitForModel();
  assert.ok(!('refinePoses' in job || 'depthFilter' in job));
  assert.deepEqual(uploaded(),[...files,...depthFiles].sort());

  job=null;
  posesEnabled=true;
  await page.reload();
  await page.click('#new-scene');
  await page.setInputFiles('#footage',folder);
  assert.ok(await page.locator('#scene-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth));
  assert.ok(await page.isChecked('#use-depth'));
  assert.ok(await page.isChecked('#refine-poses'));
  assert.match(await page.textContent('#poses-option'),/photos.*depth.*extra time/);
  for (const preset of ['instant','quick','draft','high','detail','enhanced','preview']) {
    await page.check('[name=quality][value="'+preset+'"]');
    assert.equal(await page.isChecked('#refine-poses'),!['instant','quick','draft'].includes(preset));
  }
  await page.check('[name=engine][value="msplat"]');
  assert.ok(await page.isChecked('#refine-poses'));
  await page.check('[name=quality][value="msplat-fast"]');
  assert.ok(await page.isChecked('#refine-poses'));
  await page.uncheck('#refine-poses');
  await page.selectOption('#clip-select','1');
  assert.ok(await page.isHidden('#poses-option'));
  await page.selectOption('#clip-select','0');
  await page.check('[name=engine][value="Brush"]');
  await page.check('[name=quality][value="high"]');
  assert.ok(!await page.isChecked('#refine-poses'));
  const checkUpload=async(depthFilter,refinePoses)=>{
    await page.click('#create-scene');
    await waitForModel();
    assert.equal(job.depthFilter,depthFilter);
    assert.equal(job.refinePoses,refinePoses);
    assert.deepEqual(uploaded(),depthFilter || refinePoses?[...files,...depthFiles].sort():files.toSorted());
    if (refinePoses) {
      job.stage='align';
      await refresh();
      await page.waitForFunction(()=>document.querySelector('#job-stage').textContent==='Aligning LiDAR cameras');
    }
    await page.click('#cancel-scene');
    await page.click('#another-scene');
  };
  await checkUpload(true,false);
  await page.setInputFiles('#footage',lidar);
  await checkUpload(true,true);
  await page.setInputFiles('#footage',folder);
  await page.check('[name=quality][value="quick"]');
  await page.uncheck('#use-depth');
  assert.match(await page.textContent('#capture-note'),/Only the model and photos/);
  await page.check('#refine-poses');
  await page.selectOption('#clip-select','1');
  await page.selectOption('#clip-select','0');
  assert.ok(await page.isChecked('#refine-poses'));
  assert.match(await page.textContent('#capture-note'),/depth, confidence/);
  await checkUpload(false,true);
  await page.check('[name=quality][value="high"]');
  await writeFile(join(lidar,'sensor_data/03_confidence.bin'),'');
  await page.setInputFiles('#footage',lidar);
  assert.match(await page.textContent('#clip-info'),/2 depth maps/);
  assert.ok(await page.isHidden('#poses-option'));
  await page.setInputFiles('#footage',model);
  assert.ok(await page.isHidden('#depth-option'));
  assert.ok(await page.isHidden('#poses-option'));
  await checkUpload(false,false);
  assert.deepEqual(errors,[]);
  console.log('Video, LiDAR depth and camera refinement, uploads, old server compatibility, Brush previews, early save and cancellation passed');
} finally {
  accepted.resolve();
  preview.resolve();
  saved.resolve();
  await browser.close();
  server.close();
  await rm(folder,{recursive:true});
}
