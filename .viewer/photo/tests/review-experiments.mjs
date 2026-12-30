import {chromium} from 'playwright-core';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const dir=resolve(process.argv[2]||'results/Photography/Experiments');
const {stills,frames,errors}=JSON.parse(await readFile(join(dir,'report.json')));
assert.deepEqual(errors,[]);
assert.equal(stills.length,16);
assert.equal(frames.length,192);
const file=join(dir,'proof.mp4');
const {streams}=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries',
  'stream=codec_name,codec_type,width,height,duration,r_frame_rate,nb_frames','-of','json',file]));
assert.deepEqual(streams,[{codec_name:'h264',codec_type:'video',width:960,height:1200,
  r_frame_rate:'24/1',duration:'8.000000',nb_frames:'192'}]);
assert.deepEqual((await readdir(join(dir,'frames'))).sort(),
  frames.map((_,i)=>'frame-'+String(i).padStart(3,'0')+'.png'));
// Decode all frames. Check for extreme luma steps or blank frames.
const size=160*200;
const data=execFileSync('ffmpeg',['-v','error','-xerror','-i',file,'-vf','scale=160:200:flags=area',
  '-pix_fmt','gray','-f','rawvideo','-'],{maxBuffer:10e6});
assert.equal(data.length,size*frames.length);
const luma=frames.map((_,i)=>{
  let sum=0,mad=0;
  for(let j=i*size;j<(i+1)*size;j++) {
    sum+=data[j];
    if (i) mad+=Math.abs(data[j]-data[j-size]);
  }
  return {mean:sum/size,change:mad/size};
});
const maxChange=Math.max(...luma.map(v=>v.change));
assert.ok(maxChange<12 && luma.every(v=>v.mean>10 && v.mean<240));
const review={streams,maxChange,luma};
await writeFile(join(dir,'review.json'),JSON.stringify(review,null,2));
console.log(streams,maxChange);
const thumb=({file,label,options})=>`<figure>
  <a href="${file}.png"><img src="${file}.png" alt="${label}"></a>
  <figcaption>${label} <a download href="${file}.json" title="Save look settings${options?' and select Offline Hexagon separately':''}">JSON ↓</a></figcaption>
</figure>`;
const menu=choice=>stills.map(({file,label})=>'<option value="'+file+'" '+(choice===file?'selected':'')+'>'+label+'</option>').join('');
const pairs=[['forest','backlight','Forest'],['garden','silver','Garden'],['modern','hexagon','Aperture'],['backlight','flare','Flare']];
const html=`<!DOCTYPE html>
<html lang="en"><meta charset="utf-8">
<title>High · Photography experiments</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}
body{margin:0;background:#16191a;color:#f6f5f0;font:15px/1.45 -apple-system,BlinkMacSystemFont,Arial,sans-serif}
main{max-width:1392px;margin:auto;padding:28px 32px 50px}
a{color:inherit;text-underline-offset:4px}
h1,h2,p,figure{margin:0}
h1,h2{font-weight:550;letter-spacing:-.03em;line-height:1.16}
h1{font-size:clamp(28px,3vw,42px)}
h2{font-size:26px;margin:6px 0 12px}
p{max-width:40ch;color:#bdc4c6;margin:0 0 18px}
small{font-size:12px;letter-spacing:.085em;text-transform:uppercase;color:#fac27c}
header,footer,.row,figcaption{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{margin-bottom:20px}
nav a{margin-left:20px}
section{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px 14px}
img,video{display:block;width:100%;height:auto;aspect-ratio:4/5}
figcaption{font-size:15px;font-weight:500;gap:3px;margin-top:8px}
figcaption a{font-size:11px;color:#a6b0b4;text-decoration:none;letter-spacing:.045em}
figcaption a:hover,a:hover{color:#fac27c;text-decoration:underline}
section+div,article{padding:42px 0;border-top:1px solid #434748;margin-top:32px}
article{display:grid;grid-template-columns:1fr minmax(280px, min(61vw,66vh)) 1fr;align-items:center;column-gap:5%;margin-top:0}
aside{padding:14px 0}
#pair{position:relative;--split:50%;isolation:isolate}
#pair img+img,#pair input,#pair span{position:absolute;inset:0}
#pair img+img{clip-path:inset(0 0 0 var(--split))}
#pair input{appearance:none;display:block;width:100%;height:100%;opacity:0;cursor:ew-resize;margin:0}
#pair:focus-within{outline:2px solid #fac27c;outline-offset:3px}
#pair span{top:0;left:var(--split);border-left:1px solid white;pointer-events:none}
#pair span:after{content:"↔";position:absolute;left:0;top:50%;transform:translate(-50%,-50%);background:#fff;color:#16191a;font-size:19px;width:34px;text-align:center;line-height:34px;border-radius:50%}
button,select{font:inherit;background:#262a2b;color:#f6f5f0;border:1px solid #40494d;border-radius:5px;padding:8px;cursor:pointer}
select{display:block;width:100%;margin:7px 0 20px}
button{font-size:13px;margin:0 3px 6px 0}
button:hover{border-color:#fac27c}
footer{padding-top:16px;border-top:1px solid #434748;color:#bac2c5;font-size:13px}
@media(max-width:900px){main{padding:22px 14px}section{grid-template-columns:repeat(2,minmax(0,1fr))}article{display:block;max-width:540px;margin:auto;padding:18px 0}article p{max-width:none}nav a{margin:0 16px 0 0}figcaption{font-size:13px}figcaption a{font-size:10px}}
</style>
<main>
<header><div><small>High &nbsp; / &nbsp; 4 ∶ 5 &nbsp; / &nbsp; 1600 × 2000</small><h1>Photography experiments</h1></div>
<nav><a href="#compare">Compare looks</a><a href="#motion">Watch the move</a></nav></header>
<section>${stills.map(thumb).join('')}</section>
<div style="padding:18px 0;border:none"><p style="max-width:none">Open a photograph at full resolution or import its JSON under Presets. For the hexagon, also choose Offline · Hexagon and 64 rays before saving.</p></div>
<article id="compare">
<aside><small>01 &nbsp; / &nbsp; Stills</small><h2>Compare looks</h2><p>Drag the line across the image. Watch the red hold on the blue volume and the shapes along the right edge.</p>
${pairs.map(([a,b,label])=>'<button data-a="'+a+'" data-b="'+b+'">'+label+'</button>').join('')}</aside>
<div id="pair"><img id="first" alt="Left selection" src="forest.png"><img alt="Right selection" id="second" src="backlight.png"><span></span><input aria-label="Comparison split" type="range" min="0" max="100" value="50"></div>
<aside><label>Left<select id="a">${menu('forest')}</select></label><label>Right<select id="b">${menu('backlight')}</select></label></aside>
</article>
<article id="motion">
<aside><small>02 &nbsp; / &nbsp; Motion</small><h2>Backlight</h2><p>Focus moves from the distant wall to the red hold over two seconds. The camera then follows the hold for six seconds as the exposure falls.</p><a href="proof.mp4">Open movie</a></aside>
<video controls playsinline loop muted src="proof.mp4" preload="metadata" poster="frames/frame-048.png"></video>
<aside><p>960 × 1200 · 24 fps<br>8 seconds · silent</p><p><a href="frames/">192 PNG frames</a></p><p><a href="timeline.png">Timeline controls</a></p></aside>
</article>
<footer><span>Creative lens and film approximations · High scene</span><a href="light.png">Light controls</a><a href="field.png">Focus mesh</a><a href="report.json">Render log</a></footer>
</main>
<script>
const el=id=>document.getElementById(id);
function update(){
  el('first').src=el('a').value+'.png';
  el('second').src=el('b').value+'.png';
}
el('a').onchange=el('b').onchange=update;
document.querySelectorAll('button').forEach(button=>button.onclick=()=>{
  el('a').value=button.dataset.a;
  el('b').value=button.dataset.b;
  update();
});
document.querySelector('#pair input').oninput=e=>el('pair').style.setProperty('--split',e.target.value+'%');
</script></html>`;
const target=join(dir,'index.html');
await writeFile(target,html);
const browser=await chromium.launch({channel:'chrome'});
try {
  const page=await browser.newPage({viewport:{width:1250,height:950},offline:true});
  await page.goto(pathToFileURL(target).href);
  await page.evaluate(()=>Promise.all(Array.from(document.images,img=>img.decode())));
  await page.locator('header nav').evaluate(nav=>nav.hidden=true);
  await page.addStyleTag({content:'article,footer,section+div,figcaption a{display:none!important}main{padding:22px 28px 28px}h1{font-size:30px}'});
  await page.locator('main').screenshot({path:join(dir,'comparison.png')});
  await page.evaluate(async()=>{
    document.querySelector('h1').textContent='Backlight · Focus and exposure';
    document.querySelector('small').textContent='High  /  960 × 1200  /  24 fps';
    document.querySelector('section').innerHTML=[0,24,48,191].map((i,n)=>
      '<figure><img src="frames/frame-'+String(i).padStart(3,'0')+'.png"><figcaption>'+['Far wall','Focus pull','Red hold','End of orbit'][n]+'</figcaption></figure>').join('');
    await Promise.all(Array.from(document.images,img=>img.decode()));
  });
  await page.locator('main').screenshot({path:join(dir,'motion.png')});
  await page.reload();
  await page.click('[data-a=garden]');
  assert.equal(await page.locator('#second').getAttribute('src'),'silver.png');
  await page.locator('#pair input').press('ArrowRight');
  assert.equal(await page.locator('#pair').evaluate(el=>el.style.getPropertyValue('--split')),'51%');
  await page.evaluate(async()=>{const v=document.querySelector('video');await v.play();v.pause();});
  for (const width of [1250,375]) {
    await page.setViewportSize({width,height:840});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
} finally {await browser.close();}
