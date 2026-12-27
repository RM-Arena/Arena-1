const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/spreadPreview.ts'),'utf8');
const context={exports:{}};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
}}).outputText,context);
const {spreadPreview,spreadForCoverage}=context.exports;

test('inverse tuning selects the largest allowed millidegree that meets the target',()=>{
  for(const distance of [1,10,15,30]) for(const width of [135,230]) for(const goal of [0.1,0.8,0.9,1]){
    const degrees=spreadForCoverage(goal,distance,width,15);
    assert.ok(degrees<=15 && spreadPreview(degrees,distance,width).coverage>=goal);
    assert.ok(degrees===15 || spreadPreview(degrees+0.001,distance,width).coverage<goal);
  }
  assert.equal(spreadForCoverage(1,15,135,15),0.238);
});

test('centred shots fit the plate at zero spread and at the 10 m default',()=>{
  const zero=spreadPreview(0,30,135);
  assert.equal(zero.radiusMm,0);
  assert.equal(zero.coverage,1);
  assert.ok(zero.points.every(p=>p.x===0&&p.y===0));
  const base=spreadPreview(0.3,10,135);
  assert.equal(base.coverage,1);
  assert.ok(Math.abs(base.radiusMm-52.36036)<0.00001);
});

test('solid-angle coverage handles partial clipping and very small distant targets',()=>{
  // Reference values from independent numerical integration over the azimuth.
  for(const [angle,distance,width,expected] of [
    [0.3,15,135,0.8307500464], [0.3,15,230,0.8926649362],
    [5,1,135,0.6993929384], [15,30,135,0.0000875778],
  ]){
    assert.ok(Math.abs(spreadPreview(angle,distance,width).coverage-expected)<1e-9);
  }
});

test('sample directions stay fixed as the target moves and remain inside the cone',()=>{
  const near=spreadPreview(15,5,135),far=spreadPreview(15,10,230);
  assert.equal(near.points.length,72);
  near.points.forEach(({x,y},i)=>{
    assert.ok(Math.hypot(x,y)<=near.radiusMm);
    assert.equal(far.points[i].x,2*x);
    assert.equal(far.points[i].y,2*y);
  });
});
