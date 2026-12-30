import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groups,looks,ranges,sunDefaults,validPreset,version,treatments,treatment} from '../settings.mjs';

test('v1 Forest import fills new defaults and drops the validated frame',()=>{
  const look={lens:true,film:true,frame:true,monochrome:false,farSigma:.007,swirl:1.35,
    curvature:.12,falloff:1.6,saturation:.9,warmth:.035,shoulder:.32,halation:.07,
    veil:.025,cornerLoss:.26,grain:.007,grainSize:1,border:.1,cornerRadius:.12};
  const data={look,version:1,name:' Legacy '};
  assert.deepEqual(validPreset(data),{version:4,name:'Legacy',look:looks['Forest Swirl']});
  assert.throws(()=>validPreset({...data,look:{...look,fisheye:0}}));
  assert.throws(()=>validPreset({...data,version:2}));
  assert.throws(()=>validPreset({...data,look:{...look,frame:1}}));
  assert.throws(()=>validPreset({...data,look:{...look,border:.101}}));
  assert.throws(()=>validPreset({...data,look:{...look,cornerRadius:-.001}}));
  assert.throws(()=>validPreset({...data,look:{...look,flare:.7}}));
  assert.throws(()=>validPreset({...data,path:'other'}));
});

test('v2 migration preserves customized lens, stock, light and splats',()=>{
  const expected={...looks['Garden · Silver'],lens:false,tilt:.5,swing:-.4,oval:2.1,split:.32,
    exposure:-.45,flare:.7,azimuth:91,elevation:-23,sunDepth:2.5,leak:.6,leakAngle:144,
    develop:.8,strokes:.2,fade:.35,dissolve:.44};
  const {fisheye,...previous}=expected;
  const look=Object.freeze({...previous,frame:false,border:.038,cornerRadius:.042,gate:1});
  const data={name:'Silver copy',look,version:2};
  const migrated=validPreset(data);
  assert.deepEqual(migrated,{name:data.name,version:4,look:expected});
  assert.throws(()=>validPreset({...data,look:{...look,fisheye}}));
  assert.deepEqual(validPreset(migrated),migrated);
  for (const k of ['frame','border','cornerRadius','gate','dissolve']) {
    const incomplete={...look};
    delete incomplete[k];
    assert.throws(()=>validPreset({...data,look:incomplete}));
  }
  for (const invalid of [{frame:null},{gate:1.01},{border:'0'},{cornerRadius:.13},{sunDepth:13}])
    assert.throws(()=>validPreset({...data,look:{...look,...invalid}}));
});

test('v3 fills only the neutral fisheye field and still requires the exact old schema',()=>{
  const {fisheye,...previous}=looks['Tilt · Wet plate'];
  const look=Object.freeze({...previous,farSigma:.015,swirl:.5,monochrome:false});
  const data={version:3,name:'Tilted',look};
  assert.deepEqual(validPreset(data),{version:4,name:data.name,look:{...look,fisheye:0}});
  assert.throws(()=>validPreset({...data,look:{...look,fisheye}}));
  assert.throws(()=>validPreset({...data,look:{...look,frame:true}}));
  assert.throws(()=>validPreset({...data,look:{...look,oval:.9}}));
  const {swirl,...partial}=look;
  assert.throws(()=>validPreset({...data,look:{...partial,fisheye:swirl}}));
});

test('v4 exposes no frame controls and rejects retired or unrecognized fields',()=>{
  assert.equal(version,4);
  assert.deepEqual(Object.keys(groups),['lens','film']);
  assert.deepEqual(Object.keys(treatments),['lens','film']);
  const data={name:'Test',version,look:looks['Garden · Silver']};
  for (const k of ['frame','border','cornerRadius','gate']) {
    assert.ok(!Object.hasOwn(ranges,k));
    assert.ok(!Object.values(groups).flat().includes(k));
    for (const look of Object.values(looks)) assert.ok(!Object.hasOwn(look,k));
    assert.throws(()=>validPreset({...data,look:{...data.look,[k]:0}}));
  }
  for (const invalid of ['4',5,null]) assert.throws(()=>validPreset({...data,version:invalid}));
  const {grain,...partial}=data.look;
  assert.throws(()=>validPreset({...data,look:{...partial,gate:grain}}));
});

test('Fisheye is a lens treatment with a bounded strength and no other optical effects',()=>{
  assert.deepEqual(ranges.fisheye,['Fisheye',0,1,.01]);
  assert.deepEqual(treatment('lens','Fisheye'),{
    farSigma:.002,swirl:0,curvature:0,falloff:2,tilt:0,swing:0,oval:1,fisheye:1
  });
  for (const look of Object.values(looks)) assert.equal(look.fisheye,0);
  for (const lens of Object.keys(treatments.lens))
    assert.equal(treatment('lens',lens).fisheye,lens==='Fisheye'?1:0);
  const data={name:'Partial',version,look:{...looks['Modern · Neutral'],fisheye:.38}};
  assert.deepEqual(validPreset(data),data);
  const {fisheye,...missing}=data.look;
  assert.throws(()=>validPreset({...data,look:missing}));
  for (const value of [-.01,1.01,NaN,Infinity,null,String(fisheye)])
    assert.throws(()=>validPreset({...data,look:{...missing,fisheye:value}}),/Fisheye/);
});

test('clearing the sun leaves exposure and light leak alone',()=>{
  assert.deepEqual(sunDefaults,{flare:0,azimuth:-22,elevation:20,sunDepth:0});
  const base={...looks['Forest · Backlight'],leak:.45,leakAngle:90};
  const placed={...base,flare:.8,azimuth:100,elevation:42,sunDepth:3};
  assert.deepEqual({...placed,...sunDefaults},base);
});

test('every built-in and mixed treatment round-trips independently of camera data',()=>{
  for (const [name,look] of Object.entries(looks)) {
    const data={name,look,version};
    assert.deepEqual(validPreset(JSON.parse(JSON.stringify(data))),data);
  }
  for(const lens of Object.keys(treatments.lens)) for(const film of Object.keys(treatments.film)) {
    const look={...looks['Modern · Neutral'],...treatment('lens',lens),...treatment('film',film),
      flare:.3,fade:.5,exposure:-.25};
    const data={name:'Blend',version,look};
    assert.deepEqual(validPreset(data),data);
    assert.throws(()=>validPreset({...data,look:{...look,tilt:1}}));
  }
});
