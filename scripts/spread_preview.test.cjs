const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/spreadPreview.ts'),'utf8');
const context={exports:{}};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
}}).outputText,context);
const {coneCoverage,spreadForCoverage}=context.exports;
// A 125 mm tall plate square to the bore line.
const square=(distance,width)=>({side:width/2000/distance,above:0.0625/distance,below:0.0625/distance});

test('inverse tuning selects the largest allowed millidegree that meets the target',()=>{
  const low={side:0.0045,above:0.003,below:0.0052};
  for(const window of [low,...[1,10,15,30].flatMap(d=>[135,230].map(w=>square(d,w)))]) for(const goal of [0.1,0.8,0.9,1]){
    const degrees=spreadForCoverage(goal,window,15);
    assert.ok(degrees<=15 && coneCoverage(degrees,window)>=goal);
    assert.ok(degrees===15 || coneCoverage(degrees+0.001,window)<goal);
  }
  assert.equal(spreadForCoverage(1,square(15,135),15),0.238);
});

test('centred shots fit the plate at zero spread and at the 10 m default',()=>{
  assert.equal(coneCoverage(0,square(30,135)),1);
  assert.equal(coneCoverage(0.3,square(10,135)),1);
});

test('solid-angle coverage handles partial clipping and very small distant targets',()=>{
  // Reference values from independent numerical integration over the azimuth.
  for(const [angle,distance,width,expected] of [
    [0.3,15,135,0.8307500464], [0.3,15,230,0.8926649362],
    [5,1,135,0.6993929384], [15,30,135,0.0000875778],
  ]){
    assert.ok(Math.abs(coneCoverage(angle,square(distance,width))-expected)<1e-9);
  }
});

test('unequal edges average the two halves of the cone',()=>{
  const halves=[0.003,0.0052].map(edge=>coneCoverage(0.3,{side:0.0045,above:edge,below:edge}));
  const both=coneCoverage(0.3,{side:0.0045,above:0.003,below:0.0052});
  assert.ok(Math.abs(both-(halves[0]+halves[1])/2)<1e-12);
  assert.ok(halves[0]<halves[1]);
});
