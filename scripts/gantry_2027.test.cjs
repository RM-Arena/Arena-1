const test = require('node:test');
const assert = require('node:assert/strict');
const {loadField, arena, terrain, T} = require('./field_probe.cjs');
const fixtures = arena.field_geometry.fixtures;
const gantry = fixtures.find(f => f.kind === 'rune_gantry');
const deck = arena.terrain.find(t => t.id === 'assembly_plinth');
const [cx, cy] = gantry.point;
const crown = terrain.terrainHeight(arena, cx, cy);
const c = Math.cos(gantry.yaw), s = Math.sin(gantry.yaw);
const floor = y => Math.min(y, arena.height - y) * Math.tan(arena.floor_slope_deg * Math.PI / 180);

function near(value, expected, label, tolerance = 1e-5) {
  assert.ok(Math.abs(value - expected) < tolerance, `${label} expected ${expected}, got ${value}`);
}

test('the eight assembly ramps meet the crown and apron at the surveyed heights', async () => {
  const scene = await loadField();
  const panels = scene.getObjectByName('ArenaChapter4_ProtectiveMetal');
  const highland = scene.getObjectByName('ArenaChapter4_HighlandAsphalt');
  const ramps = arena.terrain.filter(t => t.id.startsWith('assembly_ramp_'));
  assert.equal(ramps.length, 8);
  const mid = (a, b, f = .5) => a.map((v, i) => v + (b[i] - v) * f);
  const probe = ([x, y], h) => {
    const z = floor(y) + h;
    near(terrain.terrainHeight(arena, x, y), z, 'simulation height');
    const from = new T.Vector3(x - cx, z + .02, y - cy);
    const ray = new T.Raycaster(from, new T.Vector3(0, -1, 0));
    const [hit] = ray.intersectObject(panels);
    assert.ok(hit, `missing upward face at ${x}, ${y}`);
    near(hit.point.y, z, 'visible height', .0007);
    if (h === .3) {
      const [under] = ray.intersectObject(highland);
      assert.ok(!under || under.point.y < z-.001, 'coplanar deck beneath assembly apron');
    }
  };
  for (const [i, ramp] of ramps.entries()) {
    const next = (i + 1) % ramps.length;
    const [a, b, end, start] = ramp.polygon;
    assert.deepEqual([a, b], [deck.polygon[i], deck.polygon[next]]);
    assert.deepEqual(end, ramps[next].polygon[3], 'shared toe');
    const run = Math.hypot(...ramp.ramp_end.map((v, k) => v - ramp.ramp_start[k]));
    near(Math.atan2(.1, run) * 180 / Math.PI, [14, 12, 46, 12][i % 4], 'ramp inclination');
    for (const f of [.1, .5, .9]) {
      const toe = mid(start, end, f);
      for (const rise of [.05, .5, .95]) probe(mid(toe, mid(a, b, f), rise), .3 + .1 * rise);
      probe(mid(toe, mid(gantry.apron[i], gantry.apron[next], f)), .3);
    }
  }
});

test('assembly stripes trace the asymmetric crown in figure 4-29', async () => {
  const scene = await loadField();
  for (const color of ['Red', 'Blue']) {
    const mesh = scene.getObjectByName('ArenaChapter4_' + color + 'FieldPaint');
    const {attributes, index} = mesh.geometry;
    const point = i => new T.Vector3().fromBufferAttribute(attributes.position, index.getX(i))
      .applyMatrix4(mesh.matrixWorld);
    const sign = color === 'Red' ? -1 : 1;
    let area = 0;
    const stripe = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = point(i), b = point(i + 1), d = point(i + 2);
      // This material also carries the H pad, upright badges and other field markings.
      if (![a, b, d].every(p => Math.abs(p.x) < 2 && Math.abs(p.z) < 2 && p.y < crown + .005)) continue;
      area += new T.Triangle(a, b, d).getArea();
      // A triangle spanning the centre ridge could be underground at its centroid.
      for (const p of [a, b, d, a.clone().add(b).add(d).divideScalar(3)]) {
        const x = p.x + arena.width / 2, y = p.z + arena.height / 2;
        near(terrain.terrainHeight(arena, x, y) - floor(y), .4, color + ' stripe off crown', .0001);
        const gap = p.y - terrain.terrainHeight(arena, x, y);
        assert.ok(gap > .0005 && gap < .0012, color + ' paint gap ' + gap);
        stripe.push(new T.Vector2(-sign * p.x, -sign * p.z));
      }
    }
    near(area, .03 * (1.230 + 1.411 + .383 + .927), color + ' stripe area', .005);
    const corners = [[.354, -1.132], [-.831, -1.462], [-1.912, -.555], [-1.912, -.172], [-1.201, .423]]
      .map(([x, y]) => new T.Vector2(x, y));
    const actual = corners.map(q => stripe.reduce((p, v) => v.distanceTo(q) < p.distanceTo(q) ? v : p));
    near(actual[0].distanceTo(actual[4]), 2.199, color + ' span at gantry', .001);
    for (const [i, p] of actual.entries()) {
      near(p.distanceTo(corners[i]), 0, color + ' survey corner', .001);
      if (i) near(p.distanceTo(actual[i-1]), [1.230, 1.411, .383, .927][i-1], color + ' edge', .001);
    }
  }
});

test('the two rune shafts, core bearings, rails and hangar trays align with the field', async () => {
  const scene = await loadField();
  function top(x, y, height) {
    const origin = new T.Vector3(cx + c*x + s*y - arena.width/2, crown + height, cy + s*x - c*y - arena.height/2);
    const [hit] = new T.Raycaster(origin, new T.Vector3(0, -1, 0)).intersectObject(scene, true);
    assert.ok(hit, 'missing hardware');
    return hit.point.y;
  }
  for (const team of ['red', 'blue']) {
    const sign = team === 'red' ? -1 : 1;
    const frame = arena.assembly_frames[team];
    // The independent rune-2027 face has a 200 mm rear sleeve. Probe inward
    // from the rotor centre at the engine height, up to the fixed flange.
    const axis = new T.Vector3(sign*c, 0, sign*s);
    const hub = new T.Vector3(arena.rune.x - arena.width/2, arena.rune.z, arena.rune.y - arena.height/2);
    const face = hub.addScaledVector(axis, arena.rune.face_offset_m);
    const [flange] = new T.Raycaster(face, axis.negate()).intersectObject(scene, true);
    near(flange.distance, .20, team + ' shaft sleeve contact');
    near(top(sign*.090, -sign*.77, .5), crown + .270 + .046, team + ' ball pivot');
    near(top(sign*.124, .24, .5), floor(frame.origin[1]) + frame.z0_m + .30 - .011, team + ' slide');
    const pad = fixtures.find(f => f.kind === 'hangar_platform' && f.team === team);
    const level = floor(pad.point[1]) + pad.top_m;
    const y = sign * gantry.hangar_platform_center_m;
    near(top(0, y, 1.5), level, team + ' H marking', .001);
    for (const side of [-1, 1]) {
      near(top(side*.154, y, 1.5), level, team + ' 320 mm landing pad');
      near(top(side*.195, y, 1.5), level - .003, team + ' 400 mm tray');
      assert.ok(top(side*.205, y, 1.5) < level - .04, team + ' overwide tray');
    }
  }
});
