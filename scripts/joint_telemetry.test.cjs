const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const designs=Object.values(require('../config/rules.json').robot_designs);

// Exercise the expanded panel without a browser. The live component defers
// rendering its table until the native details disclosure is opened.
const source=fs.readFileSync(path.resolve(__dirname,'../frontend/src/JointTelemetry.tsx'),'utf8');
const context={exports:{},require:name=>name==='react'?{useState:()=>[true,()=>{}]}:name.endsWith('.css')?{}:require(name)};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
}}).outputText,context);
const render=robot=>renderToStaticMarkup(React.createElement(context.exports.JointTelemetry,{robot}));
const rows=html=>(html.match(/scope="row"/g)||[]).length;
const serial={
  serial_leg_joints:[[.3,-1],[.1,-2]],wheel_angles:[4*Math.PI,-2*Math.PI],
  serial_motor_speeds:[[0,1,2],[3,4,5]],serial_motor_torques:[[.5,2,3],[4,5,6]],
};
const arm=prefix=>({
  [prefix+'_joints']:[0,.231,.24,0,.17,0,.4],
  [prefix+'_joint_velocities']:[1,.05,.06,0,0,0,.25],
  [prefix+'_joint_efforts']:[1.5,2,3,4,5,6,7],
  [prefix+'_motor_power_w']:prefix==='arm'?0:2.4,
});

test('joint telemetry follows each installed component independently of model and deployment slot',()=>{
  for(const d of [...designs,{slot:9991,arm:{}},{slot:9992,arm:{},arm2:{}},{slot:9993,leg_type:'serial'}]){
    const robot={slot:8,model_slot:d.slot,team:'blue'};
    if(d.leg_type==='serial')Object.assign(robot,serial);
    if(d.arm)Object.assign(robot,arm('arm'));
    if(d.arm2)Object.assign(robot,arm('arm2'));
    const html=render(robot);
    if(!d.arm&&d.leg_type!=='serial'){assert.equal(html,'');continue;}
    assert.ok(html.includes('蓝方 8 号 · '+d.slot));
    if(d.leg_type==='serial'){
      assert.equal(rows(html),6);
      for(const label of ['右腿','左腿','轮毂','N·m'])assert.ok(html.includes(label));
    }else{
      assert.equal(rows(html),d.arm2?14:7);
      for(const label of ['主臂','0 W','231mm','50mm/s','40%','25%/s','7 N','1.5 N·m'])assert.ok(html.includes(label),label);
      assert.equal(html.includes('副臂'),!!d.arm2);
      assert.equal(html.includes('2.4 W'),!!d.arm2);
    }
  }
});

test('old and partial snapshots never invent readings or hide an available arm',()=>{
  assert.equal(render(undefined),'');
  assert.equal(render({legs:[.2,.2],hip_angle:0,arm_joints:[0,.1,.2,0,0,0,0]}),'');
  assert.equal(render({...serial,serial_motor_torques:undefined}),'');
  assert.equal(render({...arm('arm'),arm_joint_velocities:[]}),'');
  const one=render({slot:2,team:'red',...arm('arm'),...arm('arm2'),arm2_joint_efforts:undefined});
  assert.equal(rows(one),7);
  assert.ok(!one.includes('副臂'));
  const combined=render({slot:9,team:'blue',...serial,...arm('arm')});
  assert.equal(rows(combined),13);
  assert.ok(combined.includes('主臂')&&combined.includes('轮毂'));
});
