// With photography.sh running, exercise preview and history. Passing an
// explicit scene ID opts into saving a real copy in the scene library.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';

const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
const source=process.argv[2]||'High', output=process.argv[3];
const combined=!!process.env.COMBINED;
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1250,height:840},deviceScaleFactor:combined?2:1});
  if (output) await mkdir(output,{recursive:true});
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.setDefaultTimeout(10500);
  const snap=async label=>{
    await page.waitForTimeout(210);
    if (output) await page.screenshot({path:join(output,label+'.png')});
  };
  const frame=async()=>{
    await page.mouse.move(1100,130);
    await page.waitForTimeout(250);
    return page.screenshot({clip:{x:0,y:0,width:890,height:840}});
  };
  const waitStrokes=n=>page.waitForFunction(n=>parseInt(document.querySelector('#brush-count').textContent)===n,n);
  const pose=()=>page.evaluate(()=>photoRig.readPose());
  const drag=async(x,y,u,v)=>{
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(u,v,{steps:10});
    await page.mouse.up();
  };
  await page.goto(origin+'/'+source+'#cleanup');
  await page.waitForFunction(()=>window.photography && document.querySelector('#cut-name')?.value);
  const name=page.locator('#cut-name'), suggested=await name.inputValue();
  await name.fill('');
  await page.keyboard.down('e');
  assert.equal(await name.inputValue(),'e');
  assert.ok(await page.isHidden('#eraser-layer'));
  await page.keyboard.up('e');
  await name.fill(suggested);
  await name.blur();
  if (combined || !process.argv[2]) {
    const opening=await pose();
    await drag(420,420,505,435);
    await page.waitForTimeout(1500);
    assert.notDeepEqual((await pose()).angles,opening.angles,'plain drag navigates before erasing');
    assert.ok(await page.isDisabled('#cut-save'));
    if (!combined) await page.evaluate(p=>photoRig.setPose({...p,mode:'orbit'}),opening);
  }
  const original=await frame();
  const start=await pose();
  await page.mouse.move(415,280);
  await page.keyboard.down('e');
  assert.deepEqual(await page.locator('#eraser-layer div').boundingBox(),
    {x:385,y:250,width:60,height:60},'E shows the brush without needing to move');
  await page.keyboard.press(']');
  assert.equal(await page.inputValue('#brush-size'),'68');
  await page.keyboard.press('[');
  await drag(415,280,459,316);
  await page.keyboard.up('e');
  assert.ok(await page.isHidden('#eraser-layer'));
  await waitStrokes(1);
  await snap('erase');
  const one=await frame();
  assert.ok(!original.equals(one));
  assert.deepEqual(await pose(),start);
  assert.ok(await page.isEnabled('#cut-save'));
  await page.check('#cut-mark');
  const red=await frame();
  assert.ok(!red.equals(one) && !red.equals(original));
  await snap('mark');
  await page.uncheck('#cut-mark');
  await page.check('#brush-through');
  // Releasing E ends the stroke even if the pointer is still down.
  await page.keyboard.down('e');
  await page.mouse.move(455,312);
  await page.mouse.down();
  await page.mouse.move(556,342,{steps:10});
  await page.keyboard.up('e');
  await waitStrokes(2);
  assert.ok(await page.isHidden('#eraser-layer'));
  const finished=await page.textContent('#cut-count');
  await page.mouse.move(755,430,{steps:8});
  await page.mouse.up();
  const two=await frame();
  assert.equal(await page.textContent('#cut-count'),finished);
  assert.deepEqual(await pose(),start);
  assert.ok(!one.equals(two));
  await page.click('#brush-undo');
  assert.ok(one.equals(await frame()),'first stroke survives overlapping undo');
  await page.keyboard.press('Meta+z');
  assert.ok(original.equals(await frame()),'undo all');
  assert.ok(await page.isDisabled('#cut-save'));
  await page.keyboard.press('Meta+Shift+z');
  await page.click('#brush-redo');
  assert.ok(two.equals(await frame()),'redo both strokes');
  await page.click('#cut-suggest');
  assert.ok(!two.equals(await frame()),'combination with depth cut');
  await snap('combined');
  await page.locator('#cut-slider').press('Home');
  assert.ok(two.equals(await frame()),'turn off the plane only');
  await page.keyboard.down('e');
  assert.ok(await page.isVisible('#eraser-layer'));
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  assert.ok(await page.isHidden('#eraser-layer'));
  await page.keyboard.up('e');
  assert.ok(two.equals(await frame()),'edits stay visible during navigation');
  await page.click('#original');
  assert.ok(await page.isHidden('#eraser-layer'));
  await page.click('#cleanup');
  assert.ok(two.equals(await frame()),'same preview on return');
  console.log('Stroke, red overlay, depth cut, undo, redo, navigation passed',await page.textContent('#cut-count'));
  if (process.argv[2]) {
    if (process.env.SCENE_TEST_NAME) await page.fill('#cut-name',process.env.SCENE_TEST_NAME);
    if (combined) await page.click('#cut-suggest');
    const pending=page.waitForResponse(r=>r.url()===origin+'/scenes/'+source+'/cleanup');
    await page.click('#cut-save');
    const response=await pending;
    assert.equal(response.status(),202);
    const {id}=await response.json();
    console.log('Saving',id);
    await page.waitForSelector('#open-scene',{timeout:120000});
    const {job}=await (await page.request.get(origin+'/scenes')).json();
    assert.equal(job.id,id);
    assert.equal(job.strokes,2);
    assert.equal(job.source,source);
    assert.equal(job.stage,'done');
    assert.equal(job.depth===null,!combined);
    const folder=join('splat-local-main/jobs',id);
    const strokes=JSON.parse(await readFile(join(folder,'strokes.json')));
    assert.equal(strokes.length,2);
    assert.ok(strokes[0].range[1]<strokes[1].range[1]);
    const info=JSON.parse(await readFile(join(folder,'run.json')));
    assert.ok(info.removed>0 && info.gaussians+info.removed===info.source_gaussians);
    console.log(job.message);
    await snap('saved');
    await page.click('#open-scene');
    await page.waitForURL(origin+'/'+id);
    await page.waitForFunction(()=>window.photography && photoRig.scene===document.querySelector('#scene').value);
    await page.click('#cleanup');
    await frame();
    await snap('reopened');
    assert.equal(await page.evaluate(()=>photoRig.app.root.findComponent('gsplat').resource.centers.length/3),info.gaussians);
  } else {
    await page.click('#cut-reset');
    assert.ok(original.equals(await frame()));
    await page.keyboard.down('e');
    await page.mouse.move(450,310);
    await page.mouse.down();
    await page.mouse.move(560,320,{steps:6});
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('e');
    assert.ok(original.equals(await frame()),'Escape cancels an active stroke');
    assert.ok(await page.isDisabled('#cut-save'));
    await page.uncheck('#brush-through');
    // Force a miss first, then hold the next pick until after E-up.
    await page.evaluate(()=>{
      const picker=photoRig.viewer.picker, pick=picker.pick.bind(picker);
      const gate=new Promise(resolve=>{window.finishPick=resolve;});
      let miss=true;
      picker.pick=async(...args)=>{
        if (miss) {miss=false; return null;}
        const hit=await pick(...args);
        await gate;
        return hit;
      };
    });
    await page.keyboard.down('e');
    await page.mouse.click(590,310);
    await page.keyboard.up('e');
    await page.waitForSelector('#brush-notice');
    assert.ok(await page.isDisabled('#cut-save'));
    assert.ok(original.equals(await frame()));
    console.log('Reset and missed surface preserve original');

    // A quick click must survive E-up even if GPU picking is still pending.
    await page.keyboard.down('e');
    await page.mouse.click(415,280);
    await page.keyboard.up('e');
    assert.ok(await page.isHidden('#eraser-layer'));
    assert.ok(await page.isDisabled('#cut-save'));
    await page.evaluate(()=>window.finishPick());
    await waitStrokes(1);
    assert.deepEqual(await pose(),start);
    assert.ok(await page.isEnabled('#cut-save'));
    await drag(420,420,505,435);
    await page.waitForTimeout(300);
    assert.notDeepEqual((await pose()).angles,start.angles,'plain drag navigates after erasing');
    assert.equal(await page.textContent('#brush-count'),'1 stroke');
    console.log('Quick click, E release, blur, scene name and plain drags passed');
  }
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
