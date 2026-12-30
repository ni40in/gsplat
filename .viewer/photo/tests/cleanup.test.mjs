import {test} from 'node:test';
import assert from 'node:assert/strict';
import {depthProfile} from '../cleanup.mjs';

const matrix=[-1,0,0,0, 0,-1,0,0, 0,0,1,0, 0,0,0,1];
const view={position:[0,0,0],target:[0,0,4]};
const profile=depths=>depthProfile(Float32Array.from(depths.flatMap(z=>[0,0,z])),matrix,view);

test('the cleanup plane measures axial depth from the leveled opening camera',()=>{
  const centers=new Float32Array([3,5,0, 1,900,-8, -1,0,0, -3,0,120, -3,0,1]);
  const before=centers.slice();
  const p=depthProfile(centers,matrix,{position:[-2,0,0],target:[3,0,0]});
  assert.equal(p.total,5);
  assert.equal(p.offset,-2);
  assert.deepEqual(p.axis,[1,0,0]);
  assert.equal(p.removed(3),2);
  assert.equal(p.removed(5),0);
  assert.equal(p.removed(1),3);
  assert.deepEqual(centers,before);
});

test('the slider starts off and can only remove more as the cut moves closer',()=>{
  const p=profile([1,1.3,1.5,2,2.1,2.3,2.7,3,7,10,40]);
  assert.equal(p.limit(0),Infinity);
  let removed=0;
  for (let i=1;i<=1000;i++) {
    const next=p.removed(p.limit(i/1000));
    assert.ok(next>=removed && next<p.total);
    removed=next;
  }
  assert.ok(removed>0);
});

test('suggestion isolates distant outliers and leaves uniform scenes alone',()=>{
  const p=profile([...Array.from({length:99},(_,i)=>1+i/100),47]);
  assert.equal(p.removed(p.limit(p.suggested)),1);
  assert.equal(profile([1,2,3,4,5]).suggested,0);
  // A uniform view has no background slider range, but can still be painted.
  for (const data of [[3,3,3],[-1,-2,0]]) {
    const flat=profile(data);
    assert.ok(flat.flat);
    assert.equal(flat.limit(1),Infinity);
    assert.deepEqual([...flat.depths],data);
  }
});
