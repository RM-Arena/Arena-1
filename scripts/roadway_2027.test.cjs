const test = require('node:test');
const assert = require('node:assert/strict');
const {loadField, arena, terrain, T} = require('./field_probe.cjs');

let field;
async function probeField() {
  const scene = await (field ??= loadField());
  const ray = new T.Raycaster();
  return (x, y, z, direction = 'down') => {
    ray.ray.origin.set(x - arena.width / 2, z, y - arena.height / 2);
    if (direction === 'left' || direction === 'right') {
      ray.ray.direction.set(0, 0, direction === 'left' ? -1 : 1);
    } else {
      ray.ray.direction.set(0, direction === 'up' ? 1 : -1, 0);
    }
    const [hit] = ray.intersectObject(scene, true);
    assert.ok(hit, `no surface ${direction} from (${x}, ${y}, ${z})`);
    return hit;
  };
}

function near(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance} m, got ${actual} m`);
}

test('2027 near and far passages keep the 800 mm opening and collider soffits', async () => {
  const hit = await probeField();
  for (const team of ['red', 'blue']) {
    const raised = arena.terrain.find(t => t.id === team + '_far_tunnel_floor');
    for (const lane of ['near', 'far']) {
      const roof = arena.obstacles.find(w => w.id === `${team}_${lane}_tunnel_roof`);
      // The near roof's collider includes one rail. Locate the travel lane
      // from the raised road edge, not the centre of that asymmetric box.
      const y = lane === 'far' ? raised.y + raised.h / 2
        : team === 'red' ? raised.y - .4 : raised.y + raised.h + .4;
      for (const dx of [-.16, 0, .16]) {
        const x = roof.x + roof.w / 2 + dx;
        const floor = terrain.terrainHeight(arena, x, y);
        const mid = (floor + roof.bottom) / 2;
        const label = `${roof.id} x=${x.toFixed(3)}`;
        // Check the full thickness away from the chamfers, allowing the raised grip.
        if (dx === 0) near(hit(x, y, 1).point.y, roof.bottom + roof.height, .004, label + ' top');
        // 0.1 mm covers float32 rounding but catches a protruding 0.5 mm seam.
        for (const z of [floor + .05, mid, roof.bottom - .012]) {
          for (const side of ['left', 'right']) {
            near(hit(x, y, z, side).distance, .4, .0001, `${label} ${side} z=${z.toFixed(3)}`);
          }
        }
        for (const track of [y - .39, y, y + .39]) {
          near(hit(x, track, mid, 'up').point.y, roof.bottom, .0001, label + ' soffit');
          near(hit(x, track, mid).point.y, terrain.terrainHeight(arena, x, track),
            .001, label + ' road');
        }
      }
    }
  }
});

test('2027 tunnel approaches follow the tilted floor and 11 degree ramps', async () => {
  const hit = await probeField();
  for (const team of ['red', 'blue']) {
    const ramp = arena.terrain.find(t => t.id === team + '_near_tunnel_access');
    const [start, y] = ramp.ramp_start;
    for (const amount of [-.05, .01, .25, .50, .75, .99, 1.05]) {
      const x = start + amount * (ramp.ramp_end[0] - start);
      // A 1 mm metal threshold follows each change of grade.
      near(hit(x, y, 1).point.y, terrain.terrainHeight(arena, x, y), .0011,
        `${ramp.id} at ${amount}`);
    }
  }
});

test('2027 highland and road joins do not expose the floor 200 mm below', async () => {
  const hit = await probeField();
  // Midpoints of the 4, 14 and 1 mm drafting gaps. The terrain lookup
  // returns bare floor in these gaps, so use the adjacent road elevation.
  const road = arena.terrain.find(t => t.id === 'red_road');
  for (const [a, b] of [[12.91, 12.908], [13.92, 12.913], [15.4705, 14.339]]) {
    for (const [x, y] of [[a, b], [arena.width - a, arena.height - b]]) {
      const floor = terrain.terrainHeight(arena, x, y, []);
      near(hit(x, y, 1).point.y, floor + road.elevation, .0025, `road join (${x}, ${y})`);
    }
  }
});
