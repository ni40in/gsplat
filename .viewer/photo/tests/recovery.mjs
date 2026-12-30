import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:864,height:1080}});
  page.setDefaultTimeout(7500);
  // Corrupt only the in-memory shader seen by this test tab.
  await page.route('**/lens.mjs',async route=>{
    const response=await route.fetch();
    const body=(await response.text()).replace('float photoEnergy = 1.0;','float photoEnergy = broken_token;');
    await route.fulfill({response,body});
  });
  await page.goto(origin+'/High');
  await page.waitForFunction(()=>window.photography);
  await page.click('#photo-on');
  await page.waitForFunction(()=>photography.lens.failed);
  assert.match(await page.locator('#photo-error').textContent(),/Stock splats restored/);
  await page.click('#original');
  await page.addStyleTag({content:'.sse-ui,#photo,#photo-error{display:none!important}'});
  await page.waitForTimeout(500);
  assert.ok((await readFile('results/Photography/stock/initial.png')).equals(await page.screenshot()));
  console.log('Intentional shader compile error restored byte-identical stock view');
  await page.unroute('**/lens.mjs');
  await page.reload();
  await page.waitForFunction(()=>window.photography);
  await page.click('#photo-on');
  await page.waitForFunction(()=>photography.lens.compiled);
  const result=await page.evaluate(async()=>{
    const {actions,rig}=photography;
    actions.savePose(0);
    actions.savePose(1);
    const task=actions.output(true,'cancel-test');
    await new Promise(resolve=>{
      function check(){
        if (!rig.shot || rig.shot.index<2) return;
        rig.app.off('frameend',check);
        resolve();
      }
      rig.app.on('frameend',check);
    });
    actions.cancel();
    return task.catch(e=>e.message);
  });
  assert.equal(result,'Export cancelled.');
  await page.waitForFunction(()=>!photography.state.busy && !photoRig.output && !photoRig.shot &&
    photography.canvas.width===864 && photography.canvas.height===1080 && !photography.overlay.hidden);
  console.log('Cancelled movie cleared the session and restored the preview');
  await page.selectOption('#looks','Garden · Silver');
  await page.selectOption('#pupil','oval');
  await page.selectOption('#samples','128');
  await page.click('#still');
  await page.waitForFunction(()=>!!photoRig.aperture);
  await page.click('#cancel');
  await page.waitForFunction(()=>!photography.state.busy && !photoRig.aperture && !photoRig.output &&
    !photoRig.shot && !photography.overlay.hidden && photography.canvas.width===864);
  assert.match(await page.textContent('#photo-error'),/cancelled/);
  assert.deepEqual(await page.evaluate(()=>photoRig.camera.camera.camera.projectionOffset.toArray()),[0,0]);
  console.log('Cancelled sampling restored the camera, film and preview');
  const response=await fetch(origin+'/capture/start',{method:'POST',headers:{Origin:'https://example.invalid'}});
  assert.equal(response.status,403);
  assert.equal((await fetch(origin+'/scene.ply')).status,404);
  console.log('Cross-origin writes and access to master denied');
} finally { await browser.close(); }
