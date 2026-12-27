import * as THREE from 'three';
import type {Arena,Frame,Robot} from './types';
import {terrainHeight} from './terrain';
import {poseLegs,poseSerialJoints,poseWheel,type wheelRig} from './robotRig';

type Gear=ReturnType<typeof wheelRig>;

// A tyre is too small for the whole-field shadow map. A little ambient contact
// shading closes the gap to the actual surface under loaded wheels. Only the
// rolling direction and the ground normal matter, never the spin of the tread.
export class WheelContacts extends THREE.InstancedMesh<THREE.PlaneGeometry,THREE.ShaderMaterial>{
  private centre=new THREE.Vector3();
  private local=new THREE.Matrix4();
  private patch=new THREE.Matrix4();
  private normal=new THREE.Vector3();
  private across=new THREE.Vector3();
  private along=new THREE.Vector3();
  private strut=new THREE.Vector3();
  private lengths=[0,0];
  private hip=0;
  private travel=0;
  private strokes:number[];
  private steering:number[];

  constructor(private readonly wheels:THREE.Object3D[]){
    super(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
      depthWrite:false,transparent:true,toneMapped:false,
      vertexShader:`varying vec2 xy;
        void main(){
          xy=position.xy;
          gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
        }`,
      fragmentShader:`varying vec2 xy;
        void main(){
          float d=dot(xy,xy);
          float a=.36*exp(-3.6*d)+.29*exp(-14.*d);
          gl_FragColor=vec4(.008,.006,.012,a*(1.-smoothstep(.54,1.,d)));
          #include <colorspace_fragment>
        }`,
    }),wheels.length);
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.frustumCulled=false;
    this.strokes=new Array(wheels.length);
    this.steering=new Array(wheels.length);
    this.name='TyreContact';
    this.raycast=()=>{};
  }

  // Keep the raw simulation snapshot untouched. At tick zero the engine has
  // not cast its first suspension rays yet. Even in a replay the nominal leg
  // extension in that frame describes an unloaded spring, not the axle height.
  update(frame:Frame,r:Robot,old:Robot,u:number,rig:Gear,demo?:{stride:number;height:number;pulse:number}|null,steer=false){
    const spec=frame.robot_models?.[String(r.model_slot??r.slot)];
    const radius=spec?.wheel_radius_m??.08,halfWidth=(spec?.wheel_width_m??.055)*.5;
    const lerp=(a:number,b:number)=>a+(b-a)*u;
    this.travel=spec?.suspension_travel_m??.06;
    this.hip=0;
    if(!demo&&r.wheel_angles&&this.wheels.length===2){
      // A drive can turn by more than half a revolution between snapshots.
      // Absolute phase also restores the tread on a paused seek or a camera cut.
      const was=old.wheel_angles??r.wheel_angles;
      for(let k=0;k<2;k++)this.wheels[1-k].rotation.z=-lerp(was[k],r.wheel_angles[k]);
    }
    if(!demo&&frame.tick>0&&rig.legs?.kind==='serial'&&r.serial_leg_joints&&this.wheels.length===2){
      poseSerialJoints(rig.legs,this.wheels,old.serial_leg_joints??r.serial_leg_joints,r.serial_leg_joints,u);
      // Draw contact patches without adjusting an axle a second time. Its
      // position is already constrained by the solver, including under load.
      this.pose(frame.arena,r,radius,halfWidth);
      return;
    }
    if(rig.legs&&r.legs){
      const was=old.legs??r.legs,turn=(r.hip_angle??0)-(old.hip_angle??0);
      const wrapped=turn-Math.round(turn/(2*Math.PI))*2*Math.PI;
      this.hip=(r.hip_angle??0)-wrapped*(1-u);
      for(let k=0;k<2;k++){
        // Take the weight on the springs before launch. When clear of the
        // floor the leg follows the airborne pose, not a suspension ray.
        this.lengths[k]=demo?rig.legs.geometry.hip_height_m-radius+demo.stride:lerp(was[k],r.legs[k]);
      }
      poseLegs(rig.legs,this.lengths,this.wheels,this.hip);
    }else if(!rig.legs){
      const rest=spec?.suspension_rest_m??.09;
      for(let i=0;i<this.wheels.length;i++){
        const k=i^1,length=r.suspension?.[k]??rest,angle=r.steering_angles?.[k]??0;
        this.strokes[i]=Math.min(this.travel,rest-lerp(old.suspension?.[k]??length,length));
        this.steering[i]=steer&&demo?demo.pulse*Math.PI/2:lerp(old.steering_angles?.[k]??angle,angle);
        poseWheel(rig,i,radius,this.strokes[i],this.steering[i]);
      }
    }
    if(demo&&demo.height>.002){this.visible=false;this.count=0;return;}
    this.pose(frame.arena,r,radius,halfWidth,rig,frame.tick===0);
  }

  pose(arena:Arena,robot:Robot,radius:number,halfWidth:number,rig?:Gear,initial=false){
    this.count=0;
    const upright=robot.upright??1;
    this.visible=(initial||!!robot.grounded)&&upright>.4&&!robot.self_righting;
    if(!this.visible||!this.parent)return;
    this.parent.updateWorldMatrix(true,false);
    const world=this.parent.matrixWorld;
    this.local.copy(world).invert();
    const scale=this.strut.setFromMatrixColumn(world,1).length();
    // Move along the actual slide, including the hip angle of a serial leg.
    this.strut.set(Math.sin(this.hip),Math.cos(this.hip),0).transformDirection(world).multiplyScalar(scale);
    const two=this.wheels.length===2;
    let refit=false;
    for(let i=0;i<this.wheels.length;i++){
      const k=two?1-i:i^1;
      const loaded=initial||(robot.wheel_loads_n?.[k]??10)>=1;
      const wheel=this.wheels[i];
      wheel.getWorldPosition(this.centre);
      const x=this.centre.x+arena.width*.5,y=this.centre.z+arena.height*.5;
      const level=terrainHeight(arena,x,y);
      if(Math.abs(this.centre.y-radius*scale-level)>.075)continue;
      const delta=.024;
      const dx=terrainHeight(arena,x+delta,y)-level,dy=terrainHeight(arena,x,y+delta)-level;
      if(Math.abs(dx)>.019||Math.abs(dy)>.019)continue;
      this.normal.set(-dx/delta,1,-dy/delta).normalize();
      this.across.setFromMatrixColumn(wheel.matrixWorld,2).normalize();
      // Support of the rolling cylinder against the local floor plane. The
      // uphill shoulder can touch before the centreline on a banked surface.
      const tilt=Math.abs(this.normal.dot(this.across));
      const width=halfWidth+(rig?.legs?.kind==='five_bar' ? .016:0);
      const support=scale*(radius*Math.sqrt(Math.max(0,1-tilt*tilt))+width*tilt);
      let gap=(this.centre.y-level)*this.normal.y-support;
      const projection=this.strut.dot(this.normal);
      // Give the tread a millimetre for the paint layer and raised rollers.
      // Never pull a wheel down after liftoff or across the edge of a step.
      const settle=initial||loaded&&upright>.72&&gap<.006;
      if(rig&&projection>.4&&(settle||gap<0)&&Math.abs(gap)<.075){
        // Pitch can be steep after landing. Fade out at the edge of the
        // linkage's usable travel instead of snapping as the machine tips.
        const blend=THREE.MathUtils.smoothstep(Math.min(upright,projection),.4,.51);
        let adjustment=(.0012-gap)*blend/projection;
        if(rig.legs&&robot.legs){
          // Cap compression at the hub radius minus tread deflection,
          // even if a very tall ledge enters the contact sample.
          adjustment=Math.min(adjustment,.085,Math.max(0,this.lengths[k]-radius+.004));
          this.lengths[k]-=adjustment;
          refit=true;
        }else if(!rig.legs){
          adjustment=Math.min(adjustment,this.travel-this.strokes[i]);
          poseWheel(rig,i,radius,this.strokes[i]+adjustment,this.steering[i]);
        }else continue;
        this.centre.addScaledVector(this.strut,adjustment);
        gap+=adjustment*projection;
      }
      if(!loaded||gap>.037||gap<-.043)continue;
      this.along.crossVectors(this.normal,this.across).normalize();
      this.across.crossVectors(this.normal,this.along);
      const size=1-THREE.MathUtils.smoothstep(Math.abs(gap),.007,.043);
      // Project the corrected axle onto the same surface, so the contact
      // shadow follows the rolling patch even when a leg is inclined.
      this.centre.addScaledVector(this.normal,-(support+gap)+.0023);
      this.patch.makeBasis(this.along.multiplyScalar(radius*1.18*size),
        this.across.multiplyScalar((halfWidth+.042)*size),this.normal);
      this.patch.setPosition(this.centre).premultiply(this.local);
      this.setMatrixAt(this.count++,this.patch);
    }
    // Re-solve both links and the reader together, never translate a bare tyre.
    if(refit&&rig?.legs)poseLegs(rig.legs,this.lengths,this.wheels,this.hip);
    this.instanceMatrix.needsUpdate=true;
    this.visible=this.count>0;
  }

  dispose(){
    super.dispose();
    this.geometry.dispose();
    this.material.dispose();
    return this;
  }
}
