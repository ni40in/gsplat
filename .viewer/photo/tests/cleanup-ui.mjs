// Run with the Photography server. Supplying a scene ID explicitly opts
// into generating and retaining a new, independently verified clean copy.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';

const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
const source=process.argv[2]||'High', output=process.argv[3];
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1250,height:840}});
  if (output) await mkdir(output,{recursive:true});
  const snap=async label=>{
    if (output) await page.screenshot({path:join(output,label+'.png')});
  };
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.setDefaultTimeout(15000);
  await page.goto(origin+'/'+source+'#cleanup');
  await page.waitForFunction(()=>window.photography && document.querySelector('#cut-name')?.value);
  const scene=()=>page.evaluate(()=>photoRig.scene);
  assert.equal(await scene(),source);
  const disabled=id=>page.isDisabled('#cut-'+id);
  const click=id=>page.click('#cut-'+id);
  const slide=value=>page.locator('#cut-slider').evaluate((input,v)=>{
    input.value=v;
    input.dispatchEvent(new Event('input'));
  },value);
  const frame=async()=>{
    await page.waitForTimeout(300);
    // Keep the entire control panel and its drop shadow outside the sample.
    return page.screenshot({clip:{x:0,y:0,width:900,height:840}});
  };
  const renders=()=>page.evaluate(()=>photoRig.viewer.picker.renderView().renders);
  const original=await frame();
  assert.ok(await disabled('save'));
  await snap('original');
  const r0=await renders();
  await click('suggest');
  const cleaned=await frame();
  assert.ok((await renders())>r0,'picker must update on a still camera');
  assert.ok(!original.equals(cleaned));
  assert.ok(!await disabled('save'));
  await snap('cut');
  await page.check('#cut-mark');
  const red=await frame();
  assert.ok(!red.equals(cleaned) && !red.equals(original));
  await snap('mark');
  await page.uncheck('#cut-mark');
  assert.ok(cleaned.equals(await frame()),'unchecking must restore the preview');
  const hold=page.locator('#cut-compare');
  await hold.hover();
  await page.mouse.down();
  assert.ok(original.equals(await frame()),'holding must show every original splat');
  await page.mouse.up();
  assert.ok(cleaned.equals(await frame()),'releasing must restore the preview');
  await slide(780);
  assert.ok(!cleaned.equals(await frame()),'slider must update the shader live');
  await click('reset');
  assert.ok(original.equals(await frame()),'reset must restore all splats');
  assert.ok(await disabled('save'));
  await page.click('#photo-on');
  await page.waitForFunction(()=>photography.lens.compiled && !photography.overlay.hidden);
  await page.click('#cleanup');
  await click('suggest');
  assert.ok(cleaned.equals(await frame()),'switching modes must restore the same view');
  const depth=await page.textContent('#cut-depth');
  const plane=()=>page.evaluate(()=>Array.from(photoRig.app.scene.gsplat.material.getParameter('cleanupPlane').data));
  const fixed=await plane();
  await page.mouse.move(340,380);
  await page.mouse.down();
  await page.mouse.move(505,400,{steps:10});
  await page.mouse.up();
  assert.ok(!cleaned.equals(await frame()),'the camera must move');
  assert.deepEqual(await plane(),fixed);
  console.log('Preview, picker, red overlay, compare, reset, lens and orbit passed',depth,await page.textContent('#cut-count'));
  if (process.argv[2]) {
    const list=async()=>await (await page.request.get(origin+'/scenes')).json();
    const before=await list();
    const pending=page.waitForResponse(r=>r.url()===origin+'/scenes/'+source+'/cleanup');
    await click('save');
    const response=await pending;
    assert.equal(response.status(),202);
    const {id}=await response.json();
    console.log('Saving',id);
    await page.waitForSelector('#open-scene',{timeout:120000});
    const {scenes,job}=await list();
    assert.equal(job.id,id);
    assert.equal(job.source,source);
    assert.equal(job.stage,'done');
    assert.deepEqual(scenes.slice(1),before.scenes);
    const info=JSON.parse(await readFile(join('splat-local-main/jobs',id,'run.json')));
    assert.equal(info.depth_limit,job.depth);
    assert.ok(info.removed>0 && info.gaussians+info.removed===info.source_gaussians);
    console.log(job.message);
    await snap('saved');
    await page.click('#open-scene');
    await page.waitForURL(origin+'/'+id);
    await page.waitForFunction(()=>window.photography && photoRig.scene===document.querySelector('#scene').value);
    assert.equal(await scene(),id);
    await page.click('#photo-on');
    await page.waitForFunction(()=>photography.lens.compiled && !photography.overlay.hidden);
    assert.ok(await page.evaluate(()=>photography.actions.pickAt(.5,.5)));
    await frame();
    await snap('opened');
    console.log('Clean copy opened with focus locked');
  }
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
