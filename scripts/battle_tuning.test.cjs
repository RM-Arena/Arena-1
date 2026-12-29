const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const schema=require('../config/battle_settings.json'),rules=require('../config/rules.json');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/battleTuning.ts'),'utf8');
const context={exports:{}};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
}}).outputText,context);
const {topicFor,isValid,sliderStep,overrides,assemblyCheck,dockCheck,droneCheck}=context.exports;

function settings(season){
  const sim={...rules.simulation_assumptions,...rules.seasons[season].simulation_overrides};
  const fields=schema.filter(f=>!f.seasons||f.seasons.includes(season));
  const defaults=Object.fromEntries(fields.map(f=>[f.path,f.path.split('.').reduce((v,k)=>v[k],sim)]));
  return {fields,defaults};
}

test('both seasons cover every setting and export only in-season changes',()=>{
  for(const season of ['2026','2027']){
    const data=settings(season),counts={};
    for(const f of data.fields){
      const topic=topicFor(f.path);
      counts[topic]=(counts[topic]??0)+1;
      for(const v of [f.min,f.max,data.defaults[f.path]]) assert.ok(isValid(f,v),f.path);
      for(const v of [NaN,Infinity,f.min-f.step,f.max+f.step]) assert.ok(!isValid(f,v),f.path);
    }
    assert.deepEqual(counts,{spread17:1,spread42:1,vision:3,arm:4,assembly:8,...(season==='2027'?{launcher:3,drone:5}:{})});
    const changes={'projectile_spread_half_angle_deg.17mm':0};
    const next={...data.defaults,...changes,'drone_impact.recovery_s':1};
    if(season==='2027') changes['drone_impact.recovery_s']=1;
    assert.deepEqual({...overrides(data,next)},changes);
    assert.deepEqual({...overrides(data,data.defaults)},{});
  }
});

test('slider ticks represent the shipped 0.075 m/s and fine manual adjustments',()=>{
  const {fields,defaults}=settings('2027');
  const f=fields.find(f=>f.path==='arm_translate_speed_mps'),base=defaults[f.path];
  assert.equal(base,0.075);
  for(const v of [base,0.0825]){
    const step=sliderStep(f,v,base);
    for(const n of [base,v]){
      const ticks=(n-f.min)/step;
      assert.ok(Math.abs(ticks-Math.round(ticks))<1e-8);
    }
  }
  assert.equal(sliderStep(fields[0],1e-7,defaults[fields[0].path]),1e-7);
});

test('2027 skips the first two confirmation holds, and later levels settle at 10 Hz',()=>{
  for(const season of ['2026','2027']){
    const v=settings(season).defaults;
    assert.deepEqual([0,1,2,3].map(i=>assemblyCheck(v,season,i,0).hold),
      season==='2027'?[0,0,0.4,0.4]:[0.4,0.6,0.8,1.2]);
    v['assembly_difficulties.3.confirm_hold_s']=0.45;
    assert.equal(assemblyCheck(v,season,3,4).hold,0.5);
    assert.ok(assemblyCheck(v,season,3,4).aligned);
    assert.ok(!assemblyCheck(v,season,3,4.1).aligned);
  }
});

test('workbench bounds use the zone as a floor and check chassis speed separately',()=>{
  const v=settings('2027').defaults;
  v['launcher_install.dock_radius_m']=0.1;
  const dock=dockCheck(v,0.45,0.05);
  assert.deepEqual(rules.maps.rmuc2027.zones.filter(z=>z.kind==='workbench').map(z=>z.radius),[dock.radius,dock.radius]);
  assert.ok(dock.inRange&&dock.slowEnough);
  assert.ok(!dockCheck(v,0.46,0).inRange);
  v['launcher_install.dock_radius_m']=0.6;
  const fast=dockCheck(v,0.6,0.06);
  assert.ok(fast.inRange&&!fast.slowEnough);
});

test('2761 requires both impact thresholds and handles zero projectile wear',()=>{
  const v=settings('2027').defaults,drone=rules.robot_designs['2761'].drone;
  const speed=v['drone_impact.min_normal_speed_mps'],hit=droneCheck(v,speed);
  assert.ok(hit.enoughSpeed&&hit.enoughImpulse);
  assert.equal(hit.impulse,speed*drone.mass_kg*(1+rules.seasons['2027'].simulation_overrides.drone_impact.restitution));
  const wear='drone_projectile_hits.17mm_integrity_wear';
  assert.equal(hit.shots,Math.ceil(drone.impact_integrity/v[wear]));
  assert.ok(!droneCheck(v,speed-0.1).enoughSpeed);
  assert.ok(!droneCheck({...v,'drone_impact.min_impulse_n_s':hit.impulse+0.01},speed).enoughImpulse);
  assert.equal(droneCheck({...v,[wear]:0},speed).shots,null);
});
