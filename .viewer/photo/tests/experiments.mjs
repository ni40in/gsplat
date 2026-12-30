// Run after the original local proof. Reuse its saved lock and framing so the
// older and newer looks can be compared on the same photographed scene.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {readFile,writeFile,mkdtemp,rename,rm,rmdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {looks,validPreset,version} from '../settings.mjs';
import {captureOwnerFile} from '../encoder.mjs';

const base=process.argv[2]||'results/Photography/Proof';
const prior=JSON.parse(await readFile(join(base,'proof.json')));
const [a,b]=prior.poses;
const dir=await mkdtemp('results/Photography/experiments-');
console.log(dir);
const meta={scene:'High',stills:[],errors:[]};
const browser=await chromium.launch({channel:'chrome',args:['--disable-background-networking']});
try {
  const page=await browser.newPage({viewport:{width:1280,height:1000}});
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>meta.errors.push(e.message));
  page.on('console',m=>{if (m.type()==='error') meta.errors.push(m.text());});
  await page.goto('http://127.0.0.1:'+(process.env.PHOTO_PORT||8787)+'/High');
  await page.waitForFunction(()=>window.photography);
  await page.click('#photo-on');
  const setPose=async p=>{
    await page.evaluate(p=>{
      const {rig,actions}=photography;
      rig.setPose(p);
      actions.edit({focus:p.focus});
    },p);
    await page.waitForTimeout(460);
  };
  await setPose(a);
  const look=()=>page.evaluate(()=>photography.state.look);
  const edit=fields=>page.evaluate(fields=>{
    const {actions,state}=photography;
    actions.edit({look:{...state.look,...fields}});
  },fields);
  const select=name=>page.selectOption('#looks',name);
  const shot=async file=>{
    await page.waitForTimeout(240);
    await page.evaluate(()=>document.querySelector('#photo-message').hidden=true);
    await page.screenshot({path:join(dir,file+'.png')});
  };
  async function save(file,label,options=null) {
    const start=performance.now();
    const settings=await look();
    const {path}=await page.evaluate(([file,options])=>photography.actions.output(false,file,null,options),[file,options]);
    const ms=Math.round(performance.now()-start);
    const target=join(dir,file+'.png');
    await rename(path,target);
    await rm(join(dirname(path),captureOwnerFile),{force:true});
    await rmdir(dirname(path));
    const data=await readFile(target);
    assert.deepEqual([data.readUInt32BE(16),data.readUInt32BE(20)],[1600,2000]);
    const preset=validPreset({name:label,version,look:settings});
    await writeFile(join(dir,file+'.json'),JSON.stringify(preset,null,2));
    meta.stills.push({file,label,options,ms,look:settings});
    await page.waitForFunction(()=>!photoRig.output && !photoRig.aperture && !photography.state.busy &&
      photography.canvas.width===800 && photography.canvas.height===1000);
    console.log(file,ms+' ms');
    return data;
  }
  for (const [file,label] of [['forest','Forest Swirl'],['backlight','Forest · Backlight'],
      ['garden','Garden 4×5'],['silver','Garden · Silver'],['helios','Helios · Pastel'],
      ['petzval','Petzval · Mono'],['tilt','Tilt · Wet plate'],['oval','Oval · Tungsten'],
      ['modern','Modern · Neutral']]) {
    await select(label);
    assert.deepEqual(await look(),looks[label]);
    const data=await save(file,label);
    if (['forest','garden'].includes(file)) {
      meta[file+'MatchesOriginal']=data.equals(await readFile(join(base,file+'.png')));
      console.log('Matches previous proof',meta[file+'MatchesOriginal']);
    }
  }
  await page.selectOption('#pupil','hexagon');
  assert.equal(await page.inputValue('#samples'),'64');
  await save('hexagon','Modern · 64-ray hexagon',{shape:'hexagon',samples:64});
  await page.selectOption('#pupil','live');
  await page.selectOption('#lens-type','Petzval');
  await page.selectOption('#film-type','Tungsten');
  assert.equal((await look()).swirl,2.7);
  assert.equal((await look()).halation,.39);
  await select('Forest · Backlight');
  await page.click('#light-tab');
  await page.click('#aim');
  const box=await page.locator('.sse-viewer > canvas:first-child').boundingBox();
  await page.mouse.click(box.x+.65*box.width,box.y+.29*box.height);
  const meter=async finite=>{
    await page.waitForFunction(finite=>!photoRig.lightPending && document.querySelector('#sun-state').textContent
      .includes(finite?'finite range':'distant sun'),finite);
    return parseInt(await page.textContent('#sun-state'),10);
  };
  meta.foreground=await meter(true);
  const light=await look();
  await shot('light');
  await save('flare','Placed flare');
  await edit({sunDepth:0});
  meta.behindWall=await meter(false);
  assert.ok(meta.foreground>80 && meta.behindWall<10);
  console.log('Visibility %',meta.foreground,meta.behindWall);
  await edit({flare:0,leak:.6,leakAngle:167});
  await save('leak','Edge leak');
  await page.click('#splats-tab');
  await select('Petzval · Mono');
  await shot('field');
  const mesh=page.locator('#field');
  const before=await mesh.evaluate(c=>c.toDataURL());
  const m=await mesh.boundingBox();
  await page.mouse.move(m.x+104,m.y+80);
  await page.mouse.down();
  await page.mouse.move(m.x+66,m.y+65,{steps:5});
  await page.mouse.up();
  assert.notEqual(await mesh.evaluate(c=>c.toDataURL()),before);
  await page.click('#mesh');
  assert.ok(await mesh.isHidden());
  await page.click('#mesh');
  for (const [key,label,value] of [['develop','Sparse development',.84],['strokes','Brush strokes',1],
      ['fade','Atmospheric mist',.62],['dissolve','Partial dissolve',.65]]) {
    await select('Modern · Neutral');
    await edit({[key]:value,lens:false});
    await page.click('#toggle-'+key);
    assert.equal((await look())[key],0);
    await page.click('#toggle-'+key);
    assert.equal((await look())[key],value);
    const data=await save(key,label);
    if (key==='dissolve') {
      await page.click('#toggle-dissolve');
      await page.waitForTimeout(180);
      await page.click('#toggle-dissolve');
      const repeat=await page.evaluate(()=>photography.actions.output(false,'repeat-dissolve'));
      meta.reversible=data.equals(await readFile(repeat.path));
      await rename(dirname(repeat.path),join(dir,'repeat'));
      await rm(join(dir,'repeat',captureOwnerFile),{force:true});
      assert.ok(meta.reversible);
    }
  }
  // Start on a deep green hold, pull onto the red hold in two seconds,
  // then track that one lock through the six-second move of the original proof.
  await edit({...light,flare:.47,leak:.16,leakAngle:25,sunDepth:3.75});
  await page.click('#light-tab');
  await page.click('#motion');
  const far=await page.evaluate(async()=>{
    const {pick}=await import('/focus.mjs');
    return pick(photoRig,.82,.6);
  });
  assert.ok(far.F>1.8*a.focus.F);
  for (const [p,ev,duration] of [[{...a,focus:far},-1.15,0],[a,-.25,2],[b,-.7,6]]) {
    await setPose(p);
    await edit({exposure:ev});
    await page.click('#timeline-add');
    if (duration) {
      const field=page.locator('#timeline-duration');
      await field.fill(String(duration));
      await field.blur();
    }
  }
  meta.timeline=await page.evaluate(()=>JSON.parse(localStorage.getItem('photo.v1.timeline.High')));
  assert.equal(await page.textContent('#timeline-status'),'192 frames at 24 fps');
  await page.locator('#timeline-export').scrollIntoViewIfNeeded();
  await shot('timeline');
  const start=performance.now();
  const result=await page.evaluate(async keys=>{
    const {actions,rig}=photography,frames=[];
    const log=()=>{
      const f=rig.shot;
      if (f && !rig.lightPending)
        frames[f.index]={F:f.focus.F,q:f.focus.q,locked:f.focus.locked,exposure:f.exposure};
    };
    rig.app.on('postrender',log);
    const result=await actions.output(true,'Backlight timeline',keys);
    rig.app.off('postrender',log);
    return {...result,frames};
  },meta.timeline);
  meta.movieMs=Math.round(performance.now()-start);
  assert.ok(!result.warning,result.warning);
  await rename(result.path,join(dir,'proof.mp4'));
  await rename(dirname(result.path),join(dir,'frames'));
  await rm(join(dir,'frames',captureOwnerFile),{force:true});
  meta.frames=result.frames;
  assert.equal(meta.frames.length,192);
  assert.ok(meta.frames.slice(48).every(f=>f.locked));
  await page.waitForFunction(()=>!photoRig.shot && !photoRig.output && photography.canvas.width===800);
  meta.restored=await page.evaluate(()=>photography.snapshot());
  assert.ok(Math.abs(meta.restored.focus.F-b.focus.F)<1e-4);
  assert.deepEqual(meta.errors,[]);
  console.log('Movie',meta.movieMs,'ms',dir);
} finally {
  await writeFile(join(dir,'report.json'),JSON.stringify(meta,null,2));
  await browser.close();
}
