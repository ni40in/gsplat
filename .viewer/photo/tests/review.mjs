import {chromium} from 'playwright-core';
import {writeFile,readFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';

import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const dir=resolve(process.argv[2]);
const metadata=JSON.parse(await readFile(join(dir,'proof.json')));
const images = [['original','Original'],['lens-only','Lens only'],['forest','Forest Swirl'],['garden','Garden 4×5'],['garden-mono','Garden · Monochrome']];
const frames = ['000','048','095','143'].map(i=>['frames/frame-'+i,'Frame '+(+i+1)]);
const encoded=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type,codec_name,r_frame_rate,duration,nb_frames,width,height','-of','json',join(dir,'proof.mp4')]));
assert.deepEqual(encoded.streams,[{codec_name:'h264',codec_type:'video',width:960,height:1200,r_frame_rate:'24/1',duration:'6.000000',nb_frames:'144'}]);
const names=await readdir(join(dir,'frames'));
assert.equal(names.length,144);
assert.ok(metadata.identicalStills);
assert.equal(metadata.depthAndRadius.length,144);
const html=`<!doctype html><meta charset="utf-8"><title>High · Photography</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{background:#171a1d;color:#eef1f3;font:15px -apple-system,sans-serif;margin:0;}
main{padding:24px;}h1{font-size:20px;margin:0 0 16px}a{color:inherit;text-decoration:none}
section{display:flex;gap:12px}a,img{display:block;width:100%}img{margin-bottom:10px}
video{display:block;max-height:80vh;max-width:100%;margin:auto}aside{padding:0 24px 24px}
@media(max-width:850px){section{display:grid;grid-template-columns:repeat(2,1fr)}}
</style>
<main><h1>High · 4 ∶ 5</h1><section>${images.map(([file,title])=>'<a href="'+file+'.png"><img alt="" src="'+file+'.png">'+title+'</a>').join('')}</section></main>
<aside><h1>Locked focus · 6 seconds</h1><video src="proof.mp4" controls loop muted playsinline></video></aside>`;
await writeFile(join(dir,'index.html'),html);
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({offline:true,viewport:{width:1696,height:800}});
  // A file:// page gives each image an opaque origin. Serve our captures
  // from one in-memory Playwright origin so we can sample the decoded RGB.
  await page.route('http://127.0.0.1/**',r=>{
    const file=new URL(r.request().url()).pathname.slice(1);
    if (!/^(index\.html|[a-z-]+\.png|frames\/frame-\d{3}\.png)$/.test(file))
      return r.fulfill({status:204});
    return r.fulfill({path:join(dir,file)});
  });
  await page.goto('http://127.0.0.1/index.html');
  await page.locator('main').screenshot({path:join(dir,'comparison.png')});
  await page.evaluate(frames=>{
    document.querySelector('h1').textContent='Forest Swirl · Locked focus';
    document.querySelector('section').innerHTML=frames.map(([file,title])=>'<a><img src="'+file+'.png">'+title+'</a>').join('');
    return Promise.all([...document.images].map(im=>im.decode()));
  },frames);
  await page.locator('main').screenshot({path:join(dir,'motion.png')});
  const stats=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d',{willReadFrequently:true});
    canvas.width=320;canvas.height=400;
    async function read(file) {
      const im=new Image();im.src=file+'.png'; await im.decode();
      ctx.drawImage(im,0,0,320,400);
      const data=ctx.getImageData(0,0,320,400).data;
      const luma=new Float32Array(data.length/4);
      let black=0,sum=0;
      for(let i=0;i<luma.length;i++){
        const a=i*4;
        if(file==='garden-mono' && (data[a]!==data[a+1] || data[a]!==data[a+2])) throw Error('Non-neutral monochrome');
        const y=.2126*data[a]+.7152*data[a+1]+.0722*data[a+2];luma[i]=y;sum+=y;
        if (y<3) black++;
      }
      return {black,mean:sum/luma.length,luma};
    }
    const f=await read('forest'), g=await read('garden-mono');
    let peakDelta=0,maxBlack=0,maxTemporal=0,minTemporal=Infinity,maxMeanDrift=0,previous;
    for(let i=0;i<144;i++) {
      const sample=await read('frames/frame-'+String(i).padStart(3,'0'));
      maxBlack=Math.max(maxBlack,sample.black);
      const reference=previous||f;
      let error=0;
      for(let j=0;j<f.luma.length;j++) error+=Math.abs(sample.luma[j]-reference.luma[j]);
      error/=f.luma.length;
      if (!previous) peakDelta=error;
      else {
        maxTemporal=Math.max(maxTemporal,error);
        minTemporal=Math.min(minTemporal,error);
        maxMeanDrift=Math.max(maxMeanDrift,Math.abs(sample.mean-previous.mean));
      }
      previous=sample;
    }
    return {firstFrameVsStillMAE:peakDelta,maxBlack,maxTemporal,minTemporal,maxMeanDrift,forestMean:f.mean,gardenMonoMean:g.mean};
  });
  assert.ok(stats.firstFrameVsStillMAE<10);
  console.log(stats);
  await writeFile(join(dir,'review.json'),JSON.stringify({encoded,stats},null,2));
} finally { await browser.close(); }
