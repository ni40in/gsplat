// The default exercises preview only. Supply a scene ID to save a real copy
// and optionally an output directory for matched views of the result.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {join} from 'node:path';
import {mkdir,readFile} from 'node:fs/promises';

const source=process.argv[2]||'High', output=process.argv[3];
const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
const browser=await chromium.launch({channel:'chrome'});
try {
  if (output) await mkdir(output,{recursive:true});
  const page=await browser.newPage({viewport:{width:1280,height:1198}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  const ready=()=>page.waitForFunction(()=>window.photography && !document.querySelector('#cut-size').disabled);
  const click=id=>page.click('#cut-'+id);
  const count=()=>page.textContent('#cut-count');
  const frame=async (name,controls=false)=>{
    if (!controls) await page.evaluate(()=>document.querySelector('#photo').style.visibility='hidden');
    await page.waitForTimeout(300);
    const bytes=await page.screenshot(output && name?{path:join(output,name+'.png')}:{});
    if (!controls) await page.evaluate(()=>document.querySelector('#photo').style.visibility='');
    return bytes;
  };
  const pullBack=async()=>{
    await page.evaluate(()=>{
      const pos=photoRig.readPose(),camera=photoRig.camera;
      const v=camera.forward.toArray(),u=camera.up.toArray(),right=camera.right.toArray();
      photoRig.setPose({...pos,mode:'orbit',distance:pos.distance+17,
        position:pos.position.map((x,i)=>x-17*v[i]+1.3*u[i]-2.1*right[i])});
    });
    await page.waitForTimeout(700);
  };
  await page.goto(origin+'/'+source+'#cleanup');
  await ready();
  assert.ok(await page.isDisabled('#cut-save'));
  assert.equal(await page.inputValue('#cut-size'),'0');
  if (output) await frame('near-before');
  await click('auto');
  const autoCount=await count();
  assert.equal(await page.inputValue('#cut-size'),'50');
  assert.match(autoCount,/splats cut/);
  console.log('Auto selection',autoCount);
  if (output) await frame('near-preview');
  await click('auto');
  assert.ok(await page.isDisabled('#cut-save'));
  await pullBack();
  const original=await frame('before');
  await click('auto');
  assert.equal(await count(),autoCount);
  const cleaned=await frame('preview');
  assert.ok(!original.equals(cleaned));
  await frame('controls',true);
  await page.check('#cut-mark');
  const marked=await frame('mark');
  assert.ok(!marked.equals(cleaned) && !marked.equals(original));
  await page.uncheck('#cut-mark');
  assert.ok(cleaned.equals(await frame()));
  await page.locator('#cut-size').press('End');
  assert.notEqual(await count(),autoCount);
  await click('auto');
  await click('suggest');
  const both=await count();
  assert.notEqual(autoCount,both);
  await page.check('#brush-through');
  await page.keyboard.down('e');
  await page.mouse.click(737,605);
  await page.keyboard.up('e');
  await page.waitForFunction(()=>document.querySelector('#brush-count').textContent==='1 stroke');
  assert.notEqual(await count(),both);
  await page.click('#brush-undo');
  assert.equal(await count(),both);
  assert.ok(await page.isHidden('#eraser-layer'));
  await page.locator('#cut-slider').press('Home');
  assert.equal(await count(),autoCount);
  await click('reset');
  assert.ok(await page.isDisabled('#cut-save'));
  assert.ok(original.equals(await frame()));
  console.log('Camera, mask, red overlay, eraser undo, far plane and reset passed');
  if(process.argv[2]) {
    await click('auto');
    if (process.env.SCENE_TEST_NAME) await page.fill('#cut-name',process.env.SCENE_TEST_NAME);
    const pending=page.waitForResponse(r=>r.url()===origin+'/scenes/'+source+'/cleanup');
    await click('save');
    const response=await pending;
    assert.equal(response.status(),202);
    const {id}=await response.json();
    console.log('Saved job',id);
    await page.waitForSelector('#open-scene',{timeout:120000});
    const {job}=await (await page.request.get(origin+'/scenes')).json();
    assert.equal(job.source,source);
    assert.equal(job.id,id);
    assert.equal(job.depth,null);
    assert.ok(job.sizeLimit>0);
    const info=JSON.parse(await readFile(join('splat-local-main/jobs',id,'run.json')));
    assert.equal(info.size_limit,job.sizeLimit);
    assert.ok(info.removed>0 && info.gaussians+info.removed===info.source_gaussians);
    console.log(job.message);
    await page.click('#open-scene');
    await page.waitForURL(origin+'/'+id);
    await page.waitForFunction(()=>window.photography && photoRig.scene===document.querySelector('#scene').value);
    await page.click('#cleanup');
    await ready();
    assert.equal(await page.evaluate(()=>photoRig.app.root.findComponent('gsplat').resource.centers.length/3),info.gaussians);
    await frame('near-after');
    await pullBack();
    await frame('after');
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
