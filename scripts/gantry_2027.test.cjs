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

test('assembly stripes stay on the plinth and follow both the ridge and the bevel', async () => {
  const scene = await loadField();
  for (const color of ['Red', 'Blue']) {
    const mesh = scene.getObjectByName('ArenaChapter4_' + color + 'FieldPaint');
    const {attributes, index} = mesh.geometry;
    const point = i => new T.Vector3().fromBufferAttribute(attributes.position, index.getX(i))
      .applyMatrix4(mesh.matrixWorld);
    const sign = color === 'Red' ? -1 : 1;
    let area = 0, outer = 0, inner = Infinity;
    for (let i = 0; i < index.count; i += 3) {
      const a = point(i), b = point(i + 1), d = point(i + 2);
      // This material also carries the H pad, upright badges and other field markings.
      if (![a, b, d].every(p => Math.abs(p.x) < 2 && Math.abs(p.z) < 2 && p.y < crown + .005)) continue;
      area += new T.Triangle(a, b, d).getArea();
      // A triangle can have all three endpoints at the correct height and
      // still cut through the surface if it straddles a change in slope.
      for (const p of [a, b, d, a.clone().add(b).add(d).divideScalar(3)]) {
        const x = p.x + arena.width / 2, y = p.z + arena.height / 2;
        assert.ok(terrain.pointInPolygon(x, y, deck.polygon), color + ' stripe outside plinth');
        const gap = p.y - terrain.terrainHeight(arena, x, y);
        assert.ok(gap > .0005 && gap < .0012, color + ' paint gap ' + gap);
        const across = sign * ((x - cx) * c + (y - cy) * s);
        inner = Math.min(inner, across);
        outer = Math.max(outer, across);
      }
    }
    assert.ok(area > .07, color + ' incomplete stripe');
    assert.ok(inner > 0 && inner < gantry.foot_half_depth_m, color + ' gap at footing');
    const edge = Math.max(...deck.polygon.map(([x, y]) => (x - cx) * c + (y - cy) * s));
    near(outer, edge - deck.edge_ramp_m + .015, color + ' 30 mm stripe on crown', .001);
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
