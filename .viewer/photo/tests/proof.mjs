// Local proof for the two wide jobs. Run from the workspace with photography.sh running.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {readFile, writeFile, mkdtemp, rename, rm, rmdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {looks} from '../settings.mjs';
import {captureOwnerFile} from '../encoder.mjs';

const dir = await mkdtemp('results/Photography/proof-');
const view = JSON.parse(await readFile('splat-local-main/jobs/wide-high/views.json')).midright.state;
view.position[2]+=.46;
view.angles[0]+=6;
view.mode='orbit';
view.distance=2.9;
const errors=[];
const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
try {
  const page=await browser.newPage({viewport:{width:1280,height:1000}});
  page.on('pageerror', e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error') errors.push(m.text());});
  await page.goto('http://127.0.0.1:'+(process.env.PHOTO_PORT||8787)+'/High');
  await page.waitForFunction(()=>window.photography);
  await page.click('#photo-on');
  await page.evaluate(view=>photoRig.setPose(view),view);
  await page.waitForTimeout(650);
  await page.click('#pick');
  const box=await page.locator('.sse-viewer > canvas:first-child').boundingBox();
  await page.mouse.click(box.x+.33*box.width,box.y+.32*box.height);
  await page.waitForFunction(()=>photography.state.focus.locked);
  await page.click('#motion');
  await page.click('#setA');
  // Move around the orbit pivot, going a little closer and higher.
  await page.evaluate(()=>{
    const {rig}=photography, start=rig.readPose();
    const pivot=rig.camera.forward.clone().mulScalar(start.distance).add(rig.camera.getPosition());
    const angles=start.angles.slice();
    angles[0]-=4;
    angles[1]-=9;
    const distance=start.distance-.23;
    const offset=new rig.Quat().setFromEulerAngles(...angles).transformVector(new rig.Vec3(0,0,distance));
    rig.setPose({...start,position:pivot.add(offset).toArray(),angles,distance});
  });
  await page.waitForTimeout(550);
  await page.click('#setB');
  await page.click('#goA');
  await page.waitForTimeout(550);

  const metadata=await page.evaluate(()=>({poses:photography.state.poses,scene:photoRig.scene,pixelRatio:devicePixelRatio}));
  const views={
    original:{...looks['Forest Swirl'],lens:false,film:false},
    'lens-only':{...looks['Forest Swirl'],film:false},
    garden:looks['Garden 4×5'],
    'garden-mono':{...looks['Garden 4×5'],monochrome:true},
    forest:looks['Forest Swirl'],
    repeat:looks['Forest Swirl']
  };
  for (const [name,look] of Object.entries(views)) {
    const {path}=await page.evaluate(async({name,look})=>{
      const {actions}=photography;
      actions.edit({look});
      return await actions.output(false,name);
    },{name,look});
    await rename(path,join(dir,name+'.png'));
    await rm(join(dirname(path),captureOwnerFile),{force:true});
    await rmdir(dirname(path));
    console.log(dir,name);
  }
  const image=k=>readFile(join(dir,k+'.png'));
  const [first,again]=await Promise.all([image('forest'),image('repeat')]);
  metadata.identicalStills=first.equals(again);
  metadata.looks=views;
  await page.waitForTimeout(400);
  await page.evaluate(()=>{document.querySelector('#photo-message').hidden=true;});
  await page.screenshot({path:join(dir,'controls.png')});
  const result=await page.evaluate(async()=>{
    const {rig,actions}=photography;
    const samples=[];
    let previous=-1;
    rig.app.on('postrender',()=>{
      if (!rig.shot || rig.shot.index===previous) return;
      previous=rig.shot.index;
      samples.push([previous,rig.shot.focus.F,rig.shot.focus.q]);
    });
    const output=await actions.output(true,'locked');
    return {...output,samples};
  });
  console.log(result.path, result.warning??'');
  metadata.depthAndRadius=result.samples;
  metadata.warning=result.warning;
  if (!result.warning) {
    await rename(result.path,join(dir,'proof.mp4'));
    await rename(dirname(result.path),join(dir,'frames'));
  } else await rename(result.path,join(dir,'frames'));
  await rm(join(dir,'frames',captureOwnerFile),{force:true});
  await page.waitForTimeout(350);
  metadata.restored=await page.evaluate(()=>[photography.canvas.width,photography.canvas.height,photography.snapshot()]);
  metadata.errors=errors;
  await writeFile(join(dir,'proof.json'),JSON.stringify(metadata,null,2));
  assert.equal(metadata.identicalStills,true);
  assert.deepEqual(errors,[]);
  assert.equal(result.samples.length,144);
  assert.deepEqual(metadata.restored.slice(0,2),[800,1000]);
  console.log('Verified',dir);
} finally {await browser.close();}
