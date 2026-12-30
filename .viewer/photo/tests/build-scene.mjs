// Explicit opt-in integration test. Runs a real Draft and keeps its output.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';

const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
if (!process.argv[2]) throw Error('Supply a capture directory to process a real Draft.');
const output=process.argv[3];
if (output) await mkdir(output,{recursive:true});
const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
try {
  const page=await browser.newPage({viewport:{width:1360,height:940}});
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('request',req=>{
    if (/^https?:/.test(req.url()) && new URL(req.url()).origin!==origin) errors.push('Remote URL');
  });
  const snap=async name=>{
    if (output) await page.screenshot({path:join(output,name+'.png')});
  };
  page.setDefaultTimeout(15000);
  await page.goto(origin+'/High');
  await page.waitForFunction(()=>window.photography);
  await page.click('#new-scene');
  await snap('start');
  const picker=page.waitForEvent('filechooser');
  await page.click('#browse-footage');
  await (await picker).setFiles(resolve(process.argv[2]));
  await page.waitForSelector('#clip-select');
  console.log('Selected folder',await page.locator('#clip-select option').allTextContents());
  assert.match(await page.textContent('#clip-file'),/wide\.(mov|mp4)/i);
  await page.click('label:has([name="engine"][value="Brush"])');
  await page.click('label:has([name="quality"][value="draft"])');
  await page.fill('#scene-name',process.env.SCENE_TEST_NAME||'Climbing wall');
  await page.waitForTimeout(600);
  await snap('selection');
  const pending=page.waitForResponse(r=>r.request().method()==='POST' && r.url()===origin+'/scenes');
  await page.click('#create-scene');
  // Large videos exceed Chrome's inspector cache. Read the durable job
  // listing instead of depending on CDP retaining the response body.
  const response=await pending;
  assert.equal(response.status(),202);
  const {job:created}=await (await page.request.get(origin+'/scenes')).json();
  const {id}=created;
  console.log(response.status(),id);
  await page.waitForFunction(()=>document.querySelector('#job-stage').textContent!=='Copying clip');
  await snap('processing');
  await page.click('#scene-close');
  await page.reload();
  await page.waitForFunction(()=>window.photography);
  await page.click('#scene-activity');
  let last='';
  for (;;) {
    const {job}=await (await page.request.get(origin+'/scenes')).json();
    assert.equal(job.id,id);
    if (job.message!==last) {
      console.log(new Date().toISOString(),job.stage,job.message);
      await snap(job.stage);
      last=job.message;
    }
    if (job.stage==='done') break;
    if (['error','cancelled'].includes(job.stage)) throw Error(job.message);
    await page.waitForTimeout(2500);
  }
  await page.waitForSelector('#open-scene');
  await snap('ready');
  await page.click('#open-scene');
  await page.waitForURL(origin+'/'+id);
  await page.waitForFunction(()=>window.photography);
  await page.waitForFunction(id=>document.getElementById('scene').value===id,id);
  assert.equal(await page.evaluate(()=>photoRig.scene),id);
  await page.click('#photo-on');
  await page.waitForFunction(()=>photography.lens.compiled && !photography.overlay.hidden);
  await page.click('#pick');
  const box=await page.locator('.sse-viewer > canvas:first-child').boundingBox();
  await page.mouse.click(box.x+.5*box.width,box.y+.5*box.height);
  await page.waitForFunction(()=>photography.state.focus.locked);
  await page.waitForTimeout(500);
  await snap('opened');
  const jobdir=join('splat-local-main','jobs',id);
  const report=JSON.parse(await readFile(join(jobdir,'run.json')));
  assert.ok(report.gaussians>0);
  console.log('Draft loaded and focused',id,report.gaussians,report.elapsed_s);
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
