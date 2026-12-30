import {test} from 'node:test';
import assert from 'node:assert/strict';
import {brushHistory,brushProjection,screenGrid} from '../eraser.mjs';

const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const viewport=[200,100];
const projection=[1,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-1,0];
const matrix=brushProjection(identity,projection,viewport);
const brush={range:[1.5,2.5],radius:5,points:[[100,50]]};

test('projection uses CSS pixels and the camera and model transforms',()=>{
  assert.deepEqual(matrix.map(v=>v||0),[100,0,-100,0,0,-100,-50,0,0,0,-1,0]);
  const view=identity.slice(),world=identity.slice();
  view[12]=-2;
  world[13]=.5;
  const grid=screenGrid([2,0,-2, 0,0,-2],world,brushProjection(view,projection,viewport),viewport);
  const hits=[];
  grid([100,25],[100,25],brush,new Uint8Array(2),hits);
  assert.deepEqual(hits,[0]);
});

test('a fast stroke has round ends, protects background depth and excludes hidden or offscreen centers',()=>{
  const centers=[-.68,0,-2,0,0,-2,.68,0,-2,.72,0,-2,0,.12,-2,0,0,-5,0,0,2,-2.01,0,-2];
  const grid=screenGrid(centers,identity,matrix,viewport);
  const mask=new Uint8Array(8),hits=[];
  grid([70,50],[130,50],brush,mask,hits);
  assert.deepEqual([...mask],[255,255,255,0,0,0,0,0]);
  grid([100,50],[100,50],{...brush,range:[.01,20]},mask,hits);
  assert.deepEqual([...mask],[255,255,255,0,0,255,0,0]);
  grid([0,50],[4,50],brush,mask,hits);
  assert.equal(hits.length,4);
});

test('overlapping strokes undo separately, redo, branch and combine with a far plane without double counting',()=>{
  const grid=screenGrid([0,0,-2,.08,0,-2,.16,0,-2],identity,matrix,viewport);
  const mask=new Uint8Array(3),history=brushHistory(mask);
  function paint(x) {
    const point=[x,50],ids=[];
    grid(point,point,brush,mask,ids);
    history.commit({...brush,points:[point]},ids);
  }
  paint(100);
  paint(108);
  paint(108);
  assert.equal(history.pointCount,2);
  assert.equal(history.extra([2,8,1],4),2);
  history.undo();
  assert.deepEqual([...mask],[255,255,0]);
  history.redo();
  assert.deepEqual([...mask],[255,255,255]);
  history.undo();
  paint(106);
  assert.equal(history.canRedo,false);
  assert.deepEqual(history.strokes.map(s=>s.points[0][0]),[100,106]);
  history.clear();
  assert.equal(history.count,0);
  assert.deepEqual([...mask],[0,0,0]);
});
