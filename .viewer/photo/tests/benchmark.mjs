import {chromium} from 'playwright-core';
import {writeFile} from 'node:fs/promises';
import {orbit} from './orbit.mjs';

const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
const experiments=process.argv.includes('--experiments');
try {
  const page=await browser.newPage({viewport:{width:864,height:1080}});
  const report={browser:browser.version(),model:'High',gaussians:1077483,results:[]};
  const origin='http://127.0.0.1:'+(process.env.PHOTO_PORT||8787);
  await page.goto(origin+'/High');
  await page.waitForFunction(()=>window.photography);
  await page.addStyleTag({content:'.sse-ui{display:none!important}'});
  for (const width of experiments?[1920]:[864,1920]) {
    await page.setViewportSize({width,height:1080});
    const cases=experiments?['Original','Forest · Backlight','Garden · Silver','Petzval · Mono','Strokes + mist','Metered flare']:['Original','Forest Swirl','Garden 4×5'];
    for (const effect of cases) {
      await page.evaluate(async name=>{
        const {looks}=await import('/settings.mjs');
        const {actions}=photography;
        actions.mode(name!=='Original');
        if (looks[name]) actions.edit({aspect:'native',look:{...looks[name]}});
        if (name==='Strokes + mist')
          actions.edit({look:{...looks['Helios · Pastel'],strokes:.8,fade:.35}});
        if (name==='Metered flare') {
          const {direction}=await import('/studies.mjs');
          actions.edit({look:{...looks['Forest · Backlight'],...direction(photoRig,.65,.29),flare:.65,sunDepth:2,leak:.15}});
        }
      },effect);
      await page.waitForTimeout(500);
      const data={effect,...await page.evaluate(orbit)};
      report.results.push(data);
      console.log(data);
    }
  }
  const file=experiments?'experiments-benchmark.json':'benchmark.json';
  await writeFile('results/Photography/'+file, JSON.stringify(report,null,2));
} finally { await browser.close(); }
