import * as THREE from 'three';
import type {TeamId} from './types';

// Broadcast palette: saturated referee-light colours for LEDs and HUD fills; TEAM_COLORS is the interface's own red and blue.
export const LED_COLORS:Record<TeamId,string>={red:'#ff3b30',blue:'#2f8cff'};
export const SHELL:Record<TeamId,string>={red:'#1c1517',blue:'#131922'};
// Smallest geometry radius that still casts a shadow: below this a part only costs a draw in every
// shadow refresh, and the field never shows its shadow anyway.
const SHADOW_CASTER_RADIUS=.22;

// Factory colours are glTF linear factors. Use sRGB swatches here so the carbon decks, black
// anodised frame, bare fasteners and white polymer rollers stay distinct in the same light.
type Finish=readonly [color:string,metalness:number,roughness:number];
const FINISH:Record<string,Finish>={
  RobotMatteGraphite:['#1d2026',.27,.57],
  ArmorFacePolymer:['#13141c',.1,.66],
  DotMatrixMask:['#0a0b10',.06,.74],
  GlassFilledNylon:['#41454c',.04,.76],
  BraidedSleeve:['#121418',.03,.8],
  PassivatedBrass:['#c69754',.57,.49],
  RobotMatteAluminum:['#505560',.59,.52],
  GraphiteArmor:['#181a22',.36,.41],
  CarbonPlate:['#23252a',.19,.54],
  TeamPrimaryShell:['#17191f',.3,.56],
  RefereeModuleGray:['#292c36',.34,.45],
  CeramicPanels:['#17181f',.06,.72],
  MotorHousing:['#21232d',.55,.31],
  MotorCapSilver:['#afb5be',.71,.44],
  MachinedAlloy:['#8a93a1',.72,.46],
  BrushedTitanium:['#888e98',.77,.34],
  ProtectiveMetal:['#303440',.68,.36],
  TireRubber:['#131419',.01,.84],
  PolyurethaneRoller:['#26262c',.01,.75],
  WarningOrange:['#ed8934',.22,.51],
  SpringSteelOrange:['#b35b28',.47,.36],
  CameraLens:['#0d1626',.64,.12],
  SensorGlass:['#162438',.54,.13],
};
const OMNI_ROLLER:Finish=['#bababb',.01,.60];
const PLATE_FACE:Finish=['#13141c',.1,.66];
const WHEEL_HUB:Finish=['#373943',.54,.36];

// Run on the robot template before batching. A wheel roller and a launcher roller can share the
// original GLB material even though only the wheel uses the pale sleeve seen on the field.
export function finishRobot(scene:THREE.Object3D){
  const prepared=new Map<string,THREE.MeshStandardMaterial>();
  scene.traverse(node=>{
    if(!(node instanceof THREE.Mesh)||!(node.material instanceof THREE.MeshStandardMaterial))return;
    const source=node.material;
    const wheel=/^Wheel_\d+_/.test(node.name)||/^Wheel_\d+$/.test(node.parent?.name??'');
    let finish=FINISH[source.name];
    if(wheel&&source.name==='PolyurethaneRoller'&&!node.name.startsWith('TyreTread'))finish=OMNI_ROLLER;
    if(wheel&&source.name==='MachinedAlloy')finish=WHEEL_HUB;
    if(/^Armor(?:HitFace|Sticker)/.test(node.name))finish=PLATE_FACE;
    const led=source.name==='TeamGlow';
    if(!finish&&!led)return;
    const key=source.uuid+':'+(finish?.[0]??'glow');
    let material=prepared.get(key);
    if(!material){
      material=source.clone();
      if(finish){
        material.color.set(finish[0]);
        material.metalness=finish[1];
        material.roughness=finish[2];
      }
      if(led)material.userData.robotLed=true;
      if(finish===WHEEL_HUB)material.userData.hub=true;
      prepared.set(key,material);
    }
    node.material=material;
  });
}

// Real robots, bases and outposts are black machines whose team identity is carried by light strips and armour lights.
export function teamMaterial(source:THREE.Material,team?:TeamId){
  const material=source.clone() as THREE.MeshStandardMaterial;
  // Material.clone drops onBeforeCompile. Preserve the batch's per-vertex metalness and roughness
  // through the team copy, or every part of a joint gets the first part's surface response.
  if(source.customProgramCacheKey()==='colour-batch-surface'||source.customProgramCacheKey()==='robot-batch-surface'){
    material.onBeforeCompile=source.onBeforeCompile;
    material.customProgramCacheKey=source.customProgramCacheKey;
  }
  if(!team||!material.name.startsWith('Team'))return material;
  if(material.name==='TeamNavigation'){
    // S80–S82. The seven packages use steady primary colours, independent
    // of armour hit flashes and the power-loss animation on ground LEDs.
    material.color.setHex(0);material.toneMapped=false;
    material.emissive.setHex(team==='red'?0xff0000:0x0000ff);
    material.emissiveIntensity=1;
  }
  else if(material.userData.robotLed){
    // ACES maps overbright strips to pale orange/white. Keep the saturated diffuser independent
    // of exposure and leave emissiveIntensity available for hit flashes and power loss.
    material.toneMapped=false;
    material.color.set('#09090d');
    material.metalness=0;
    material.roughness=.6;
    material.emissive.set(team==='red'?'#ff0815':'#1258ff');
    material.emissiveIntensity=1.5;
  }
  else if(material.name.startsWith('TeamPrimary')){material.color.set(SHELL[team]);material.metalness=Math.max(material.metalness,.35);material.roughness=Math.min(material.roughness,.55);material.emissive?.set('#000000');}
  else{
    material.color.set(LED_COLORS[team]);material.emissive?.set(LED_COLORS[team]);
    // The light bars are the only team colour on a black machine, so they are driven well past
    // the shell's response: at 30 m a pale tint reads as grey, a saturated bar reads as the team.
    material.emissiveIntensity=Math.max(material.emissiveIntensity||1,3.4);
  }
  return material;
}

export function cloneForTeam(scene:THREE.Object3D,team?:TeamId){
  const clone=scene.clone(true);
  // One tinted clone per source material, shared by every mesh that used it: a team swap used to
  // hand each mesh its own material, which multiplied state changes, defeated batching and made the
  // renderer sort the whole field one draw at a time.
  const tinted=new Map<string,THREE.Material>();
  const tint=(m:THREE.Material)=>{const key=m.uuid;let made=tinted.get(key);if(!made){made=teamMaterial(m,team);tinted.set(key,made);}return made;};
  clone.traverse(o=>{
    if(!(o instanceof THREE.Mesh))return;
    // Only parts big enough to read on the floor throw a shadow: forcing every bolt and light bar to
    // cast one doubled the shadow pass for shadows nobody can see from a broadcast camera.
    if(!o.geometry.boundingSphere)o.geometry.computeBoundingSphere();
    const radius=o.geometry.boundingSphere?.radius??0;
    o.castShadow=radius===0||radius>=SHADOW_CASTER_RADIUS;
    o.receiveShadow=true;
    const list=Array.isArray(o.material)?o.material as THREE.Material[]:[o.material as THREE.Material];
    const shared=list.map(tint);
    o.material=Array.isArray(o.material)?shared:shared[0];
  });
  return clone;
}
