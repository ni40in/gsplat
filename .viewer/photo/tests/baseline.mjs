import {chromium} from 'playwright-core';
import {writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {orbit} from './orbit.mjs';
const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
try {
  const page=await browser.newPage({viewport:{width:864,height:1080},offline:true});
  await page.goto(pathToFileURL('results/High/scene.html').href+'?webgl');
  await page.waitForFunction(()=>window.app?.scene.gsplat);
  await page.waitForTimeout(1000);
  const data=await page.evaluate(orbit);
  console.log(data);
  writeFileSync('results/Photography/stock/timing.json', JSON.stringify(data,null,2));
} finally { await browser.close(); }
