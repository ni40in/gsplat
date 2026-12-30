import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sizeProfile,readSizes} from '../oversized.mjs';

const matrix=[-1,0,0,0,0,-1,0,0,0,0,1,0,0,0,0,1];
const camera={position:[2,0,-5],target:[2,0,0]};
const book=[.02,.1,.4,1.25,2,4,8].map(Math.log);
function fixture(n=200) {
  const centers=new Float32Array(3*n);
  for (let i=0;i<n;i++) centers[3*i]=-2;
  const bytes=new Uint8Array(4*n);
  return {centers,bytes,profile:()=>sizeProfile(centers,matrix,camera,bytes,book)};
}

test('all three major axes are eligible and neither color nor padding affects the filter',()=>{
  const {bytes,profile}=fixture();
  bytes.set([4,0,0,255,0,3,0,255,0,0,3,0,0,0,0,6]);
  const p=profile();
  assert.equal(p.limit(50),1);
  assert.deepEqual([...p.select(0)],[]);
  assert.deepEqual([...p.select(50)],[0,1,2]);
  assert.ok(p.limit(1)>p.limit(50) && p.limit(50)>p.limit(100));
});

test('same-sized splats get more protection near the fixed target, with bounded edge weight',()=>{
  const {bytes,centers,profile}=fixture();
  bytes[0]=bytes[4]=2;
  bytes[8]=1;
  centers[3]=8; // World x=-8, twice the opening distance from the target.
  centers[6]=1000;
  assert.deepEqual([...profile().select(50)],[1]);
});

test('Auto does not force cuts in a uniform model and caps its preview at two percent',()=>{
  const {bytes,profile}=fixture(1000);
  assert.equal(profile().canSuggest,false);
  for(let i=0;i<100;i++) bytes[i*4]=3;
  for(let i=0;i<20;i++) bytes[i*4]=4;
  assert.equal(profile().select(50).length,20);
});

test('a missing scale texture reports an unavailable size filter',async()=>{
  await assert.rejects(readSizes({resource:{}},camera),/scale data/);
});
