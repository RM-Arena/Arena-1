const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../config/rules.json');
const geometry = rules.simulation_assumptions.structure_geometry;
const asset = rules.maps.rmuc2027.structure_assets.base;

async function loadBase() {
  const THREE = await import('three');
  const {GLTFLoader} = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const bytes = fs.readFileSync(path.join(__dirname, '../frontend/public', asset));
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const {scene} = await new GLTFLoader().parseAsync(data, '');
  scene.updateMatrixWorld(true);
  return {THREE, scene};
}

function near(actual, target, label, tolerance = 1e-5) {
  assert.ok(Math.abs(actual - target) < tolerance, `${label}: expected ${target}, got ${actual}`);
}

test('the 2027 field loads its own base at the manual dimensions and engine armour centres', async () => {
  assert.equal(asset, '/assets/base-2027.glb');
  assert.notEqual(asset, rules.maps.rmuc2026.structure_assets.base);
  assert.ok(require('../frontend/public/assets/manifest.json').assets.includes(path.basename(asset)));
  const {THREE, scene} = await loadBase();
  const bounds = node => new THREE.Box3().setFromObject(node, true);
  const size = node => bounds(node).getSize(new THREE.Vector3());
  // Figures 4-11 and 4-13. The map supplies the separate 200 mm pedestal.
  near(bounds(scene).min.y, 0, 'pedestal contact');
  near(bounds(scene).max.y, 1.181, 'closed height', .0001);
  const beam = new THREE.Box3(), point = new THREE.Vector3();
  scene.traverse(node => {
    if (!node.isMesh) return;
    const vertices = node.geometry.attributes.position;
    for (let i = 0; i < vertices.count; ++i) {
      point.fromBufferAttribute(vertices, i).applyMatrix4(node.matrixWorld);
      if (point.y > .97) beam.expandByPoint(point);
    }
  });
  near(beam.max.z - beam.min.z, .98, 'crossbeam span');
  const sensor = scene.getObjectByName('DartModule');
  near(size(sensor).z, .242, 'dart module width');
  near(size(scene.getObjectByName('DartLens')).z, .055, 'green guide diameter');
  const up = new THREE.Vector3(0, 1, 0);
  near(up.clone().transformDirection(sensor.matrixWorld).angleTo(up), 27.5 * Math.PI / 180, 'sensor inclination');
  for (let k = 0; k < 3; ++k) {
    for (const lower of [true, false]) {
      const mount = scene.getObjectByName((lower ? 'LowerArmor_' : 'TopArmor_') + k);
      const radius = lower ? geometry.base_lower_radius_m : .095;
      const height = lower ? geometry.base_lower_center_above_pedestal_m : geometry.base_top_center_above_pedestal_m;
      const yaw = k * 2 * Math.PI / 3, pitch = lower ? Math.PI / 12 : 0;
      const centre = new THREE.Vector3(radius, height, 0).applyAxisAngle(up, yaw);
      const normal = new THREE.Vector3(Math.cos(pitch), Math.sin(pitch), 0).applyAxisAngle(up, yaw);
      near(mount.getWorldPosition(point).distanceTo(centre), 0, mount.name);
      near(point.set(1, 0, 0).transformDirection(mount.matrixWorld).distanceTo(normal), 0, mount.name + ' normal');
      near(mount.userData.active_width_m, lower ? geometry.base_lower_width_m : .135, 'active width');
      near(mount.userData.active_height_m, geometry.armor_height_m, 'active height');
    }
  }
});

test('all six 2027 shutters expose the lower targets and cover them again without pose drift', async () => {
  const {THREE, scene} = await loadBase();
  const up = new THREE.Vector3(0, 1, 0);
  const hinges = [];
  scene.traverse(node => {
    if (!node.name.startsWith('BaseShell_')) return;
    assert.match(node.name, /^BaseShell_[0-2]_[01]$/);
    assert.equal(node.userData.swing, node.name.endsWith('_0') ? -1 : 1);
    hinges.push({node, original: node.quaternion.clone()});
  });
  assert.equal(new Set(hinges.map(h => h.node.name)).size, 6);
  const initial = new THREE.Box3().setFromObject(scene, true);
  const counts = [];
  for (const progress of [0, .25, .5, .75, 1, .75, .5, .25, 0]) {
    // BaseModel post-multiplies the bind pose, rotating about each canted local axis.
    for (const {node, original} of hinges) {
      const angle = node.userData.swing * progress * 1.15;
      node.quaternion.copy(original).multiply(new THREE.Quaternion().setFromAxisAngle(up, angle));
    }
    scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(scene, true);
    near(bounds.max.y, 1.181, 'swept height', .0001);
    if (progress === 0) assert.ok(bounds.equals(initial));
    if (progress === 1) assert.ok(bounds.max.z > initial.max.z);
    let exposed = 0;
    // Cast a 3x3 grid on each plate, including the centre seam and both half-shells.
    for (let k = 0; k < 3; ++k) {
      const yaw = k * 2 * Math.PI / 3;
      const direction = new THREE.Vector3(-1, 0, 0).applyAxisAngle(up, yaw);
      for (const lateral of [-.093, 0, .093]) for (const dz of [-.043, 0, .043]) {
        const origin = new THREE.Vector3(2, geometry.base_lower_center_above_pedestal_m + dz, lateral);
        const ray = new THREE.Raycaster(origin.applyAxisAngle(up, yaw), direction);
        const [first] = ray.intersectObject(scene, true);
        assert.ok(first, `no front hit at face ${k}, progress ${progress}`);
        if (first.object.name.startsWith('LowerArmor_' + k + '_')) exposed++;
        else assert.ok(first.object.name.startsWith('ShieldLeaf_' + k + '_'), first.object.name);
      }
    }
    counts.push(exposed);
  }
  assert.equal(counts[0], 0);
  assert.equal(counts[4], 27);
  assert.deepEqual(counts.slice(0, 4), counts.slice(5).reverse());
  assert.ok(counts.slice(1, 5).every((n, i) => n >= counts[i]));
});

test('both plinth footprints and mounting planes match the 2027 arena in engine coordinates',()=>{
  const arena=rules.maps.rmuc2027;
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',arena.asset));
  const length=bytes.readUInt32LE(12),gltf=JSON.parse(bytes.subarray(20,20+length).toString());
  const nodes=new Map(gltf.nodes.map(node=>[node.name,node]));
  assert.equal(nodes.get('ArenaChapter4').extras.layout_revision,arena.layout_revision);
  const platform=nodes.get('ArenaChapter4_ProtectiveMetal');
  const part=gltf.meshes[platform.mesh].primitives[0];
  const accessor=gltf.accessors[part.attributes.POSITION],view=gltf.bufferViews[accessor.bufferView];
  const start=28+length+(view.byteOffset??0)+(accessor.byteOffset??0);
  const vertices=Array.from({length:accessor.count},(_,i)=>{
    const p=start+i*(view.byteStride??12);
    return [bytes.readFloatLE(p)+arena.width/2,bytes.readFloatLE(p+8)+arena.height/2,bytes.readFloatLE(p+4)];
  });
  for(const team of ['red','blue']){
    assert.ok(nodes.get('AvailableUnit_'+team).children.length);
    const [cx,cy]=arena.bases[team],sign=team==='red'?1:-1;
    const deck=arena.terrain.find(x=>x.id===team+'_base_pedestal');
    near(deck.w,1.609,'downfield length');
    near(deck.h,1.873,'width across lane');
    near(deck.elevation,.2,'pedestal elevation');
    const front=deck.polygon.filter(([x])=>(x-cx)*sign>.8);
    assert.equal(front.length,2);
    near(Math.abs(front[0][1]-front[1][1]),.772,'front edge');
    for(const [x,y] of deck.polygon){
      assert.ok(vertices.some(([u,v])=>Math.hypot(x-u,y-v)<.00001),team+' plinth corner');
    }
    const top=cy*Math.tan(arena.floor_slope_deg*Math.PI/180)+deck.elevation;
    // Adjacent faces duplicate positions for flat normals and separate UV islands.
    const cap=vertices.filter(([x,y,z])=>Math.abs(x-cx)<.83&&Math.abs(y-cy)<.94&&Math.abs(z-top)<.00001);
    assert.equal(new Set(cap.map(([x,y])=>[x.toFixed(5),y.toFixed(5)].join(','))).size,6);
  }
});
