// Load the shipped binary assets through precisely the same Three constructor
// as GLTFLoader. No DOM or GPU is required for these motion and dimension tests.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const root=path.join(__dirname,'..');
const assets=process.env.RMUC_VERIFY_ASSETS||path.join(root,'frontend/public/assets');
const designs=JSON.parse(fs.readFileSync(path.join(root,'config/rules.json'))).robot_designs;
function moduleFor(name,imports={}){
  const source=fs.readFileSync(path.join(root,'frontend/src',name+'.ts'),'utf8');
  const context={exports:{},require:key=>key==='three'?T:imports[key]??require(key)};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,context);
  return context.exports;
}
const rig=moduleFor('robotRig');
const team=moduleFor('teamMaterials');
const {batchRigidMeshes,batchFlyingBody}=moduleFor('rigidMeshes',{'./teamMaterials':team});
async function load(name){
  const raw=fs.readFileSync(path.join(assets,path.basename(name)));
  return (await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength),'')).scene;
}
const close=(v,w,message,tolerance=2e-6)=>assert.ok(Math.abs(v-w)<tolerance,message+' ('+v+' vs '+w+')');
const get=(model,name)=>{
  const part=model.getObjectByName(name);
  assert.ok(part,'missing '+name);
  return part;
};
const point=node=>node.getWorldPosition(new T.Vector3());
const dims=node=>new T.Box3().setFromObject(node,true).getSize(new T.Vector3());
const active=Object.values(designs).filter(d=>d.seasons['2027'].legal);

test('every legal 2027 chassis has actual sensor bodies, cardinal armour and protected edges',async()=>{
  for(const d of active.filter(d=>!d.drone)){
    const scene=await load(d.asset);
    const envelope=JSON.parse(fs.readFileSync(path.join(assets,'robot-'+d.slot+'-envelope.json')));
    for(const field of ['stowed','extended']){
      const actual=field==='stowed'?envelope.stowed_mesh_m:envelope.articulated_mesh_max_m;
      actual.forEach((v,i)=>assert.ok(v<=envelope[field+'_limit_m'][i]+1e-6&&v>0,d.slot+' '+field+' axis '+i));
    }
    for(const key of ['JudgeMainControl','PowerManagement','LightBar','VideoTransmitter','PositioningModule',
                      'SuperCapManager','FieldInteractionModule','MuzzleSpeedModule']){
      assert.ok(dims(get(scene,key)).length()>.012,d.slot+' '+key+' has an empty housing');
    }
    if(d.role==='heavy'){
      assert.equal(get(scene,'GunPitch').parent.name,'LauncherModule');
      assert.ok(envelope.launcher_module_excluded&&envelope.launcher_module_mesh_m.every(x=>x<=.4+1e-6));
    }else get(scene,'UVCharger');
    close(dims(get(scene,'LightBar')).z,.285,d.slot+' light bar');
    for(let i=0;i<4;i++){
      const mount=get(scene,'ArmorMount_'+i);
      assert.equal(mount.parent.name,'Chassis');
      const plate=mount.children.find(o=>o.userData.hit_face_offset_m!==undefined);
      assert.ok(plate);
      const axis=new T.Vector3(Math.cos(i*Math.PI/2),0,-Math.sin(i*Math.PI/2));
      const radius=d.chassis_size_m[i%2]/2-d.armor_inset_m+
        (i%2?d.armor_side_mount_offset_m:d.armor_mount_offset_m);
      close(point(mount).dot(axis),radius,d.slot+' armour offset');
      const centreHeight=i%2?d.armor_side_center_z_m??d.armor_center_z_m:d.armor_center_z_m;
      close(point(mount).y,centreHeight,d.slot+' armour height');
      const normal=new T.Vector3(1,0,0).transformDirection(plate.matrixWorld);
      close(normal.y,Math.cos(75*Math.PI/180),'panel normal');
      close(axis.dot(normal),Math.sin(75*Math.PI/180),'outward panel');
      const display=plate.children.find(n=>n.name.startsWith('ArmorNumber'));
      assert.equal(display?.userData.display,'matrix');
      // A wall approaching from this side contacts the bumper before any
      // physical part of the tilted plate (S127), even with the LED housings.
      const furthest=obj=>new T.Box3().setFromObject(obj,true);
      const front=obj=>{const box=furthest(obj);return Math.max(box.min.dot(axis),box.max.dot(axis));};
      assert.ok(front(mount)>front(plate)+.003,d.slot+' exposed armour '+i);
    }
  }
});

test('live aiming and folding leave the sensor, barrel and preload at a fixed separation',async()=>{
  for(const d of active.filter(d=>!d.drone)){
    const robot=batchRigidMeshes(await load(d.asset)),gun=rig.gunRig(robot);
    const eye=get(robot,'OpticalExit'),loadPoint=get(robot,'PreloadDatum'),module=get(robot,'MuzzleSpeedModule');
    assert.equal(module.parent,gun.pitch);
    assert.equal(loadPoint.parent,gun.pitch);
    const length=point(eye).distanceTo(point(loadPoint));
    close(module.userData.bore_m,d.role==='heavy'?.0485:.0211,'optical aperture');
    assert.equal(robot.getObjectByName('MuzzleSlide'),undefined);
    const folding=d.transform_allowed||d.slot===7;
    const locator=get(robot,'PositioningModule'),vtm=get(robot,'VideoTransmitter');
    // The distance between outer axis-aligned boxes is a lower bound on
    // distance between the two actual housings.
    const a=new T.Box3(),b=new T.Box3(),gap=new T.Vector3();
    for(const progress of folding?[0,.35,.7,1]:[0]){
      const drop=progress*(d.muzzle_z_m-(d.folded_muzzle_z_m??d.crouched_muzzle_z_m??d.muzzle_z_m));
      for(let i=0;i<24;i++){
        const yaw=i*Math.PI/12,pitch=(-15+(i%3)*.5*(60-37*progress))*Math.PI/180;
        rig.poseGun(gun,yaw,pitch,drop,progress);
        close(point(eye).distanceTo(point(loadPoint)),length,'S141 relative motion');
        const reach=d.muzzle_reach_m,c=reach*Math.cos(pitch);
        const expected=new T.Vector3(c*Math.cos(yaw),d.muzzle_z_m-drop+reach*Math.sin(pitch),c*Math.sin(yaw));
        close(point(eye).distanceTo(expected),0,d.slot+' actual optical exit');
        a.setFromObject(locator,true);b.setFromObject(vtm,true);
        gap.subVectors(a.min,b.max).max(new T.Vector3().subVectors(b.min,a.max)).max(new T.Vector3());
        assert.ok(gap.length()>=.15,d.slot+' positioning sensor too close to video sender');
        if(progress===1){
          assert.ok(new T.Box3().setFromObject(robot,true).max.y<=.235001,d.slot+' tunnel height');
        }
      }
    }
  }
});

test('the moving suction lip follows the engine tip on both sides, including the stored pose',async()=>{
  for(const d of Object.values(designs).filter(d=>d.arm)){
    const scene=batchRigidMeshes(await load(d.asset));
    for(const [spec,prefix] of [[d.arm,''],[d.arm2,'Aux_']]){
      const arm=rig.armRig(scene,prefix);
      if(!spec){assert.equal(arm,null,d.slot+' has no auxiliary arm');continue;}
      assert.ok(arm,d.slot+' missing '+prefix+' arm rig');
      const datum=get(scene,prefix+'GraspDatum');
      const [x,y]=spec.base_m;
      for(const q of [spec.stowed,[.3,.28,.25,-.42,.51,.78,.5],[-.27,.36,.28,.42,-.35,2.6,1],spec.stowed]){
        rig.poseArm(arm,spec,q);
        const a=q[0]+q[3],l=spec.tool_length_m*Math.cos(q[4]);
        const tip=new T.Vector3(x+q[2]*Math.cos(q[0])+l*Math.cos(a),
          spec.shoulder_rest_z_m+q[1]-spec.tool_length_m*Math.sin(q[4]),
          y+q[2]*Math.sin(q[0])+l*Math.sin(a));
        close(point(datum).distanceTo(tip),0,d.slot+' '+prefix+' tool position');
        close(arm.jaws[0].position.z-arm.jaws[1].position.z,2*(.028+q[6]*spec.jaw_travel_m),'jaw gap');
      }
    }
  }
});

test('leg travel keeps the armour locked and the reader vertical on both kinematic layouts',async()=>{
  for(const d of Object.values(designs).filter(d=>d.chassis_type==='wheel_legged')){
    const scene=batchRigidMeshes(await load(d.asset)),w=rig.wheelRig(scene);
    const mount=get(scene,'ArmorMount_1'),base=point(mount);
    const reader=get(scene,'FieldInteractionModule'),centre=point(reader);
    for(const length of [d.leg_min_m,d.leg_nominal_m,d.leg_max_m]){
      rig.poseLegs(w.legs,[length,length],w.wheels);
      const p=point(reader);
      close(p.x,centre.x,'fixed field reader X');
      close(p.z,centre.z,'fixed field reader Y');
      close(p.y-point(w.wheels[0]).y+d.wheel_radius_m,.079,'field reader clearance');
      close(point(mount).distanceTo(base),0,'S122 rigid armour');
    }
    if(w.legs.kind==='serial'){
      for(let i=0;i<=32;i++){
        const a=i*Math.PI/16;
        rig.poseLegs(w.legs,[.12,.14],w.wheels,a);
        close(point(w.wheels[0]).x,-.14*Math.sin(a),'righting axle');
        close(point(mount).distanceTo(base),0,'S122 rigid armour during recovery');
      }
    }
  }
});

test('drone guards, bay sizes and seven steady S80 navigation lights match the physical assets',async()=>{
  for(const d of active.filter(d=>d.drone)){
    const scene=await load(d.asset),raw=await load(d.asset.replace('/robot-','/drone-'));
    const n=d.drone;
    const box=new T.Box3().setFromObject(raw,true);
    const limit=n.mass_kg<.15?.141:Math.round((.3225-n.mass_kg)/.001225)/1000;
    const size=box.getSize(new T.Vector3());
    assert.ok(Math.max(size.x,size.y,size.z)<=limit+1e-6);
    close(size.y,n.height_m,'drone height');
    for(const name of ['VideoTransmitter','PowerManagement','JudgeMainControl'])get(scene,name);
    const board=get(raw,'NavigationBoard');
    const lights=board.children.filter(o=>/^NavLight_\d+$/.test(o.name));
    assert.equal(lights.length,7);
    const centres=lights.map(o=>point(o));
    assert.equal(centres.filter(p=>Math.hypot(p.x,p.z)<1e-6).length,1);
    const outer=centres.filter(p=>Math.hypot(p.x,p.z)>1e-6).map(p=>Math.atan2(p.z,p.x)).sort((a,b)=>a-b);
    for(let i=1;i<6;i++)close(outer[i]-outer[i-1],Math.PI/3,'even navigation light spacing');
    for(const led of lights){
      const b=new T.Box3().setFromObject(led,true);
      close(b.max.y,box.max.y,'S80 highest surface');
      assert.ok(Math.hypot(Math.max(-b.min.x,b.max.x),Math.max(-b.min.z,b.max.z))<=.012);
    }
    const template=batchFlyingBody(raw);
    for(const colour of ['red','blue']){
      const drone=team.cloneForTeam(template,colour);
      const emitters=[];
      drone.traverse(o=>{
        if(o.material?.name==='TeamNavigation'){
          emitters.push(o);
          assert.equal(o.material.emissive.getHex(),colour==='blue'?0x0000ff:0xff0000);
          assert.equal(o.material.toneMapped,false);
          assert.equal(o.material.emissiveIntensity,1);
        }
      });
      assert.equal(emitters.length,1,'all seven steady lights share one draw');
      const indices=lights.reduce((sum,led)=>sum+led.children[0].geometry.index.count,0);
      assert.equal(emitters[0].geometry.index.count,indices);
      const fleet=rig.dockedCraft(scene,drone);
      assert.equal(fleet.length,d.drone_count);
      for(const {craft,rotors} of fleet){
        assert.equal(rotors.length,4);
        const p=craft.position;
        close(p.y+box.min.y,d.dock_pad_m,'airframe on pad');
        assert.ok(Math.abs(p.x)+size.x/2<.147&&Math.abs(p.z)+size.z/2<.147);
        assert.ok(p.y+box.max.y<=.2);
      }
    }
  }
});

// Independent numerical check on actual exported geometry. Sample the shaded
// region in fig. 3-24 from all four sides, with the working arms parked. The
// moving-arm check belongs to the substep interlocks in the physics engine.
function checkView(model,d){
  const ca=Math.cos(Math.PI/12),sa=Math.sin(Math.PI/12);
  const {armor_width_m:w,armor_height_m:h,armor_hit_face_offset_m:offset}=d;
  const cone=Math.tan(55*Math.PI/180),rise=Math.tan(17.5*Math.PI/180);
  const sides=Array.from({length:4},(_,i)=>{
    const mount=get(model,'ArmorMount_'+i);
    const centre=point(mount);
    const sign=i===0||i===3?1:-1;
    return {mount,i,sign,height:centre.y,distance:sign*(i%2?centre.z:centre.x)};
  });
  const receiver=get(model,'PositioningModule');
  const mask=[];
  model.traverse(o=>{
    if(!o.isMesh)return;
    let m=o,owner=-1;
    while(m){
      if(m===receiver)return;
      if(/^ArmorMount_\d$/.test(m.name))owner=Number(m.name.at(-1));
      m=m.parent;
    }
    mask.push({o,owner});
  });
  return ()=>{
    model.updateMatrixWorld(true);
    const top=new T.Box3().setFromObject(receiver,true);
    const bounds=new T.Box3();
    for(const {o,owner} of mask){
      if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();
      bounds.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      const above=bounds.max.y>top.max.y+.0001;
      const candidates=sides.filter(({i,sign,height,distance})=>{
        if(i===owner)return false;
        const b=sign===1?bounds.max:bounds.min;
        const x=sign*(i%2?b.z:b.x)-distance;
        return x*ca+(bounds.max.y-height)*sa>offset&&bounds.max.y-height>offset*sa-h/2*ca
          && bounds.min.y-height < h/2*(ca+sa)+offset*(sa-ca)+x;
      });
      if(!above&&!candidates.length)continue;
      const p=o.geometry.getAttribute('position'),e=o.matrixWorld.elements;
      for(let j=0;j<p.count;j++){
        const u=p.getX(j),v=p.getY(j),t=p.getZ(j);
        const x=e[0]*u+e[4]*v+e[8]*t+e[12];
        const z=e[1]*u+e[5]*v+e[9]*t+e[13];
        const y=e[2]*u+e[6]*v+e[10]*t+e[14];
        if(above&&z>top.max.y+.0001){
          const radial=Math.hypot(Math.max(top.min.x-x,x-top.max.x,0),Math.max(top.min.z-y,y-top.max.z,0));
          if(z-top.max.y>rise*radial+.0001)assert.fail(d.slot+' S151 sensor shadow from '+o.name);
        }
        for(const {i,sign,height,distance} of candidates){
          const along=sign*(i%2?y:x)-distance,across=i%2?x:y;
          const dz=z-height,ahead=along*ca+dz*sa-offset;
          if(ahead>.0001&&dz>offset*sa-h/2*ca&&dz<h/2*(ca+sa)+offset*(sa-ca)+along
              &&Math.abs(across)<w/2+ahead*cone){
            assert.fail(d.slot+' fig. 3-24 plate '+i+' masked by '+o.name+' at '+[x,y,z].map(v=>v.toFixed(4)));
          }
        }
      }
    }
  };
}

for(const role of ['infantry','heavy','sentry']){
  test(role+' real vertices clear the armour sight lines and positioning receiver',async()=>{
    for(const d of active.filter(d=>d.role===role)){
      const scene=await load(d.asset),g=rig.gunRig(scene),w=rig.wheelRig(scene);
      const inspect=checkView(scene,d);
      for(const fold of d.transform_allowed||d.slot===7?[0,.5,1]:[0]){
        const drop=(d.muzzle_z_m-(d.folded_muzzle_z_m??d.crouched_muzzle_z_m??d.muzzle_z_m))*fold;
        for(let i=0;i<12;i++){
          const yaw=i*Math.PI/6;
          for(const pitch of [d.pitch_limits_rad[0],d.pitch_limits_rad[1]*(1-fold)+fold*.139626]){
            rig.poseGun(g,yaw,pitch,drop,fold);
            if(w.legs){
              const l=i%2===0?d.leg_min_m:d.leg_max_m;
              rig.poseLegs(w.legs,[l,l],w.wheels,0);
            }else{
              w.wheels.forEach((node,k)=>rig.poseWheel(w,k,d.wheel_radius_m,i%2?d.suspension_travel_m:0,yaw));
            }
            inspect();
          }
        }
      }
    }
  });
}

test('only supported wheels shade the floor, independent of spin',()=>{
  const terrain=moduleFor('terrain'),{WheelContacts}=moduleFor('wheelContacts',{'./terrain':terrain,'./robotRig':rig});
  const body=new T.Group(),wheels=[new T.Group(),new T.Group()];
  wheels[0].position.set(0,.1,.22);wheels[1].position.set(0,.1,-.22);
  const patch=new WheelContacts(wheels);
  body.add(...wheels,patch);
  const arena={width:28,height:15,terrain:[]};
  const bot={grounded:true,upright:1,wheel_loads_n:[12,0]};
  patch.pose(arena,bot,.1,.025);
  assert.equal(patch.tyres,1);
  const a=new T.Matrix4(),b=new T.Matrix4();
  patch.getMatrixAt(0,a);
  close(a.elements[14],-.22,'loaded side');
  wheels[1].rotation.z=1.2;
  patch.pose(arena,bot,.1,.025);patch.getMatrixAt(0,b);
  a.elements.forEach((v,i)=>close(v,b.elements[i],'tread spin'));
  body.position.y+=.09;
  patch.pose(arena,bot,.1,.025);
  assert.equal(patch.visible,false);
  body.position.y=0;
  patch.pose(arena,{...bot,grounded:false},.1,.025);
  assert.equal(patch.visible,false);
  patch.dispose();
});

test('the hull shades flat floor under it and fades across a kerb',()=>{
  const terrain=moduleFor('terrain'),{WheelContacts}=moduleFor('wheelContacts',{'./terrain':terrain,'./robotRig':rig});
  const pose=(arena,bot,x=0)=>{
    const body=new T.Group(),wheels=[new T.Group(),new T.Group()];
    wheels[0].position.set(0,.1,.22);wheels[1].position.set(0,.1,-.22);
    const patch=new WheelContacts(wheels);
    body.add(...wheels,patch);body.position.x=x;
    patch.pose(arena,{grounded:true,upright:1,wheel_loads_n:[12,12],radius:.3,...bot},.1,.025);
    return patch;
  };
  const flat={width:28,height:15,terrain:[]},shaded=pose(flat);
  assert.equal(shaded.tyres,2);
  assert.equal(shaded.count,3);
  assert.equal(shaded.material.uniforms.hull.value.x,2);
  close(shaded.material.uniforms.hull.value.y,1,'full strength');
  const m=new T.Matrix4(),x=new T.Vector3(),y=new T.Vector3(),z=new T.Vector3();
  shaded.getMatrixAt(2,m);m.extractBasis(x,y,z);
  assert.ok(m.elements[13]>0&&m.elements[13]<.01,'just above the floor');
  assert.ok(x.cross(y).dot(z)>0&&z.y>.99,'faces up');
  // The wheels stand on the floor, the hull reaches over a 200 mm step.
  const kerb=pose({...flat,terrain:[{x:14.15,y:0,w:5,h:15,kind:'platform',elevation:.2}]});
  assert.equal(kerb.tyres,2);
  assert.equal(kerb.count,2);
  assert.equal(kerb.material.uniforms.hull.value.x,-1);
  const airborne=pose(flat,{grounded:false});
  assert.equal(airborne.count,0);
  for(const p of [shaded,kerb,airborne])p.dispose();
});

test('inspection view matches each ground envelope without mutating the live pose',async()=>{
  for(const d of Object.values(designs).filter(d=>d.role!=='aerial')){
    const original=await load(d.asset);
    const before=dims(original);
    const packed=rig.transportPose(original);
    const got=dims(packed);
    const report=JSON.parse(fs.readFileSync(path.join(assets,'robot-'+d.slot+'-envelope.json')));
    [got.x,got.z,got.y].forEach((value,i)=>close(value,report.stowed_mesh_m[i],d.slot+' transport dimension '+i,.00005));
    close(dims(original).distanceTo(before),0,d.slot+' live asset was mutated');
    if(d.role==='heavy'){
      assert.ok(original.getObjectByName('LauncherModule'));
      assert.equal(packed.getObjectByName('LauncherModule'),undefined);
    }
  }
});

const terrainModel=moduleFor('terrain');
const {WheelContacts:ContactRig}=moduleFor('wheelContacts',{'./terrain':terrainModel,'./robotRig':rig});

async function mountedChassis(d){
  const chassis=new T.Group(),asset=batchRigidMeshes(await load(d.asset));
  const gear=rig.wheelRig(asset),contacts=new ContactRig(gear.wheels);
  chassis.add(asset,contacts);
  return {chassis,gear,contacts};
}

for(const d of Object.values(designs).filter(design=>design.leg_type==='serial')){
test(d.slot+' measured hip, relative knee and continuous wheel phases drive the loaded GLB',async()=>{
  const {chassis,gear,contacts}=await mountedChassis(d);
  const frame={tick:42,arena:{width:28,height:15,terrain:[]},robot_models:designs};
  // The -Y wheel is loaded, the +Y leg is tucked. A second floor fit would
  // move the first axle and overwrite both measured knee angles.
  const old={serial_leg_joints:[[.95,-2.095],[1.24,-2.15]],wheel_angles:[20,-7.9]};
  const r={slot:8,model_slot:d.slot,grounded:true,upright:1,legs:[.12,.12],hip_angle:0,
    wheel_loads_n:[95,0],serial_leg_joints:[[1.15,-1.895],[1.38,-2.21]],wheel_angles:[25,-11.5]};
  const raw=JSON.stringify([r,old]);
  contacts.update(frame,r,old,.5,gear);
  const {thigh,shank}=gear.legs;
  for(const [side,hip,knee,spin] of [[1,1.05,-1.995,22.5],[0,1.31,-2.18,-9.7]]){
    close(thigh[side].rotation.z,-hip,'thigh');
    close(shank[side].rotation.z,-knee,'relative knee');
    const axle=shank[side].localToWorld(new T.Vector3(0,-d.leg_lower_m,0));
    const wheel=gear.wheels[side],centre=point(wheel);
    close(centre.x,axle.x,'wheel follows shank X');
    close(centre.y,axle.y,'wheel follows shank height');
    close(centre.z,(side?-.5:.5)*d.track_m,'track and side');
    close(wheel.rotation.z,-spin,'unwrapped wheel angle');
  }
  const averageHeight=(point(gear.wheels[0]).y+point(gear.wheels[1]).y)/2;
  close(point(get(chassis,'FieldInteractionModule')).y,averageHeight-d.wheel_radius_m+.079,'reader height');
  assert.equal(contacts.tyres,1);
  const patch=new T.Matrix4();contacts.getMatrixAt(0,patch);
  close(patch.elements[12],point(gear.wheels[1]).x,'contact follows measured axle');
  close(patch.elements[13],.0023,'contact lies on court');
  close(patch.elements[14],-d.track_m/2,'shadow on loaded side only');
  // A seek applies the stored absolute angle even if previous frames were not rendered.
  gear.wheels[1].rotation.z=100;
  contacts.update(frame,r,old,1,gear);
  close(gear.wheels[1].rotation.z,-25,'paused seek');
  contacts.update(frame,r,old,.5,gear);
  close(gear.wheels[1].rotation.z,-22.5,'same instant after seek');
  assert.equal(JSON.stringify([r,old]),raw);
  contacts.dispose();
});

test(d.slot+' hip wrap, walk-on pose and legacy leg lengths stay independent',async()=>{
  const {gear,contacts}=await mountedChassis(d);
  const frame={tick:7,arena:{width:28,height:15,terrain:[]},robot_models:designs};
  const legacy={slot:8,model_slot:d.slot,grounded:false,legs:[.12,.18],hip_angle:0};
  const before={...legacy,serial_leg_joints:[[Math.PI-.05,-2],[1,-2]]};
  const now={...legacy,serial_leg_joints:[[-Math.PI+.05,-2],[1,-2]],wheel_angles:[6,7]};
  contacts.update(frame,now,before,.5,gear);
  close(Math.cos(gear.legs.thigh[1].rotation.z),-1,'no full turn across pi');
  assert.equal(contacts.count,0);
  gear.wheels[1].rotation.z=.8;
  contacts.update(frame,now,before,.5,gear,{height:.26,stride:-.035,pulse:0});
  close(gear.wheels[1].position.y,.135,'jump demonstration');
  close(gear.wheels[1].rotation.z,.8,'walk-on roll preserved');
  contacts.update(frame,legacy,legacy,1,gear);
  close(gear.wheels[1].position.y,.18,'legacy -Y length');
  close(gear.wheels[0].position.y,.12,'legacy +Y length');
  contacts.update({...frame,tick:0},{...now,legs:[.2,.2]},now,1,gear);
  close(gear.wheels[1].position.y,.1012,'pre-match tyre clearance');
  assert.equal(contacts.tyres,2);
  contacts.dispose();
});
}

// Measure actual transformed tread vertices, not the reported axle or wheel
// radius. This also catches a reversed leg index, or a disconnected carrier.
function treadGap(wheel,arena){
  wheel.updateWorldMatrix(true,true);
  const p=new T.Vector3();
  let min=Infinity;
  wheel.traverse(n=>{
    if(!n.isMesh)return;
    const pos=n.geometry.getAttribute('position');
    for(let i=0;i<pos.count;i++){
      p.fromBufferAttribute(pos,i).applyMatrix4(n.matrixWorld);
      const y=p.z+arena.height/2;
      min=Math.min(min,p.y-Math.min(y,arena.height-y)*Math.tan(Math.PI/120));
    }
  });
  return min;
}

test('unloaded walk-on and replay wheels meet the sloped floor on both sides, including blue 2772',async()=>{
  const arena={name:'rmuc2027',width:28,height:15,floor_slope_deg:1.5,terrain:[]};
  for(const d of active.filter(d=>d.role!=='aerial')){
    const {chassis,gear,contacts}=await mountedChassis(d);
    const frame={tick:0,arena,robot_models:designs};
    const r={model_slot:d.slot,grounded:true,upright:1,wheel_loads_n:[0,0,0,0],
      suspension:[.09,.09,.09,.09],legs:gear.legs?[d.leg_nominal_m,d.leg_nominal_m]:undefined};
    const raw=JSON.stringify(r);
    assert.ok(gear.wheels.length>=2);
    for(const sign of [1,-1]){
      const y=d.role==='heavy'?7.5:7.5+sign*1.35;
      chassis.position.set(sign*12.45,terrainModel.terrainHeight(arena,14,y),y-7.5);
      chassis.rotation.y=sign===1?-Math.PI:0;
      for(const roll of [0,.08,.17,0]){
        chassis.position.x=sign*(12.45-roll);
        for(const wheel of gear.wheels)wheel.rotation.z=-roll/d.wheel_radius_m;
        contacts.update(frame,r,r,1,gear);
        assert.equal(contacts.tyres,gear.wheels.length);
        for(const wheel of gear.wheels){
          const gap=treadGap(wheel,arena);
          assert.ok(gap>=.00059&&gap<.004,d.slot+' '+wheel.name+' clearance '+gap);
        }
      }
    }
    assert.equal(JSON.stringify(r),raw);
    contacts.dispose();
  }
});

test('supported acceleration corrects each wheel, but does not pin jumps, lifted legs or self-righting to the court',async()=>{
  const d=designs[2772],{chassis,gear,contacts}=await mountedChassis(d);
  const arena={name:'rmuc2027',width:28,height:15,floor_slope_deg:1.5,terrain:[]};
  const frame={tick:10,arena,robot_models:designs};
  const r={slot:7,model_slot:d.slot,grounded:true,upright:1,wheel_loads_n:[90,90],legs:[.207,.207]};
  chassis.position.set(8,terrainModel.terrainHeight(arena,22,8.85),1.35);
  contacts.update(frame,r,r,1,gear);
  for(const wheel of gear.wheels)assert.ok(treadGap(wheel,arena)>.00059);
  // A nose-down landing can briefly exceed 50 degrees. With a bad
  // upright cut-off the front portion of both tyres disappears here.
  const landing={...r,legs:[.24,.24],upright:.62};
  chassis.rotation.z=Math.acos(landing.upright);
  chassis.position.y+=.065;
  contacts.update(frame,landing,r,1,gear);
  for(const wheel of gear.wheels)assert.ok(treadGap(wheel,arena)>.00059);
  chassis.rotation.z=0;
  chassis.position.y-=.065;
  const free={...r,legs:[.12,.12],wheel_loads_n:[0,0]};
  contacts.update(frame,free,r,1,gear);
  assert.equal(contacts.count,0);
  for(const wheel of gear.wheels)close(wheel.position.y,.18,'unloaded wheel stays raised');
  for(const pose of [{...r,grounded:false},{...r,self_righting:true},{...r,upright:.4}]){
    contacts.update(frame,pose,r,1,gear);
    assert.equal(contacts.count,0);
    for(const wheel of gear.wheels)close(wheel.position.y,.093,'raw pose preserved');
  }
  contacts.dispose();
});

test('the suspension stays attached at full stroke and throughout steering', async()=>{
  for(const id of [1,4,302,2771]){
    const d=designs[id];
    const scene=batchRigidMeshes(await load(d.asset));
    const w=rig.wheelRig(scene);
    assert.equal(w.modules.length,4);
    for(const [i,{pin,carrier}] of w.modules.entries()){
      assert.ok(pin?.userData.hub_z_m>0, id+' damper '+i);
      for(let step=0;step<=60;step++){
        const stroke=d.suspension_travel_m*step/60;
        rig.poseWheel(w,i,d.wheel_radius_m,stroke,step*Math.PI/30);
        const p=point(pin),c=point(carrier);
        const top=pin.userData.seat_z_m,bottom=c.y+pin.userData.hub_z_m;
        const length=pin.scale.y*(top-pin.userData.hub_z_m-d.wheel_radius_m);
        assert.ok(length>0);
        close(p.x,c.x,'coaxial fore/aft');
        close(p.z,c.z,'coaxial lateral');
        close(p.y+length/2,top,'fixed suspension bridge');
        close(p.y-length/2,bottom,'moving wheel seat');
      }
    }
  }
});
