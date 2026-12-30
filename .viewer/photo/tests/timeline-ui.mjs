// With photography.sh running, exercise the actual timeline controls and
// inspect the PNG stream in memory. The encoder has a separate disk test.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1280,height:940}});
  page.setDefaultTimeout(15000);
  const errors=[], frames=[], specs=[];
  let next=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(origin+'/capture/**',async route=>{
    const req=route.request(), action=req.url().split('/').pop();
    if (action==='start') specs.push(req.postDataJSON());
    else if (action==='finish') await route.fulfill({json:{path:'memory'}});
    else {
      if (+action!==next++) errors.push('Unexpected frame '+action);
      if ([0,24,47].includes(+action)) frames.push(req.postDataBuffer().toString('base64'));
    }
    if (action!=='finish') await route.fulfill({json:{id:'memory'}});
  });
  async function ready(scene) {
    await page.goto(origin+'/'+scene);
    await page.waitForFunction(()=>window.photography);
    await page.click('#photo-on');
    await page.click('#motion');
  }
  async function fill(id,value) {
    const field=page.locator('#timeline-'+id);
    await field.fill(String(value));
    await field.blur();
  }
  const click=id=>page.click('#timeline-'+id);
  await ready('High');
  for (const [i,ev] of [-1,1,-1].entries()) {
    await click('add');
    if (i) await fill('duration',1);
    await fill('ev',ev);
  }
  assert.equal(await page.textContent('#timeline-status'),'48 frames at 24 fps');
  await page.locator('#timeline-scrub').evaluate(input=>{
    input.value=12;
    input.dispatchEvent(new Event('input'));
  });
  assert.equal(await page.evaluate(()=>photography.state.look.exposure),0);
  await page.selectOption('#timeline-key','1');
  await click('recall');
  assert.equal(await page.evaluate(()=>photography.state.look.exposure),1);
  await click('update');
  await click('export');
  await page.waitForFunction(()=>!photography.state.busy && !photoRig.output && !photoRig.shot);
  assert.equal(next,48);
  assert.deepEqual(specs.map(s=>[s.count,s.width,s.height]),[[48,960,1200]]);
  const means=await page.evaluate(async data=>{
    const canvas=document.createElement('canvas');
    canvas.width=96;
    canvas.height=120;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const result=[];
    for (const payload of data) {
      const image=new Image();
      image.src='data:image/png;base64,'+payload;
      await image.decode();
      ctx.drawImage(image,0,0,96,120);
      const rgba=ctx.getImageData(0,0,96,120).data;
      let green=0;
      for(let i=1;i<rgba.length;i+=4) green+=rgba[i];
      result.push(green/96/120);
    }
    return result;
  },frames);
  assert.ok(means[1]>means[0]*1.3 && Math.abs(means[2]-means[0])<2);
  assert.equal(await page.evaluate(()=>photography.state.look.exposure),1);
  await ready('Preview');
  assert.equal(await page.locator('#timeline-key > option').count(),0);
  await ready('High');
  assert.equal(await page.locator('#timeline-key > option').count(),3);
  await click('remove');
  assert.equal(await page.locator('#timeline-key > option').count(),2);
  assert.deepEqual(errors,[]);
  console.log('Timeline editing, scrub, 48 ordered frames, EV ramp and per-scene persistence passed.',means);
} finally { await browser.close(); }
