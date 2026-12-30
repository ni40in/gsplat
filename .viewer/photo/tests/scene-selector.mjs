// Read-only check against the local Photography server and its saved scenes.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1180,height:840}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(15000);
  const menu=page.getByRole('combobox',{name:'Saved scenes'});
  const {scenes}=await (await page.request.get(origin+'/scenes')).json();
  const projectOf=id=>scenes.find(s=>s.id===id).project;
  async function ready(id) {
    const ids=scenes.filter(s=>s.project===projectOf(id)).map(s=>s.id);
    await page.waitForURL(origin+'/'+id);
    await page.waitForFunction(id=>window.photography && photoRig.scene===id &&
      document.getElementById('scene-count').textContent.startsWith('('),id);
    assert.equal(await menu.inputValue(),id);
    assert.equal(await page.textContent('#scene-count'),'('+ids.length+')');
    assert.deepEqual(await menu.evaluate(s=>Array.from(s.options,o=>o.value)),ids);
  }
  const start=scenes.find(s=>scenes.some(other=>other.id!==s.id && other.project===s.project))||scenes[0];
  const group=scenes.filter(s=>s.project===start.project);
  const last=group.at(-1);
  await page.goto(origin+'/'+start.id);
  await ready(start.id);
  await page.click('#photo-on');
  await menu.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await ready(last.id);
  if (last!==start) {
    await page.goBack();
    await ready(start.id);
  }
  await page.click('#cleanup');
  const other=group.find(s=>s!==start && !s.original);
  if (other) {
    const {id,name}=other;
    await menu.click();
    await menu.locator('option[value="'+id+'"]').click();
    await ready(id);
    assert.ok((await menu.getAttribute('title')).includes(name));
    assert.ok(await page.isVisible('#scene-folder'));
    await page.reload();
    await ready(id);
  }
  await page.setViewportSize({width:320,height:650});
  await page.click('#photo-on');
  assert.ok(await page.locator('#photo').evaluate(p=>p.scrollWidth<=p.clientWidth));
  await menu.selectOption(last.id);
  await ready(last.id);
  assert.deepEqual(errors,[]);
  console.log('Saved scenes, keyboard selection, history and narrow layout passed for',group.length,'scenes');
} finally {await browser.close();}
