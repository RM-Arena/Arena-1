const test = require('node:test');
const assert = require('node:assert/strict');
const {loadField, arena, terrain, T} = require('./field_probe.cjs');

let field;
async function probeField(meshName) {
  const scene = await (field ??= loadField());
  const target = meshName ? scene.getObjectByName(meshName) : scene;
  const ray = new T.Raycaster();
  return (x, y, z, direction = 'down') => {
    ray.ray.origin.set(x - arena.width / 2, z, y - arena.height / 2);
    if (direction === 'left' || direction === 'right') {
      ray.ray.direction.set(0, 0, direction === 'left' ? -1 : 1);
    } else {
      ray.ray.direction.set(0, direction === 'up' ? 1 : -1, 0);
    }
    const [hit] = ray.intersectObject(target, true);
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

test('2027 continuous 150 mm kerb meets the outpost pad and both tunnel ends', async () => {
  const hit = await probeField('ArenaChapter4_ProtectiveMetal');
  for (const team of ['red', 'blue']) {
    const sign = team === 'red' ? 1 : -1;
    const at = (u, v) => [14 + sign*(u-14), 7.5 + sign*(v-7.5)];
    const level = (u, v) => {
      const [x, y] = at(u, v);
      const top = terrain.terrainHeight(arena, x, y, []) + .4;
      const label = team + ' kerb at ' + [u, v];
      near(terrain.terrainHeight(arena, x, y), top, .0001, label + ' terrain');
      near(hit(x, y, top+.05).point.y, top, .0002, label + ' metal');
    };
    // Follow the cap over each mitre, past the centre ridge and down to
    // the road portal. Check both shoulders as well as the centreline.
    const run = [[12.5, 2.005], [10.055, 5.51], [10.055, 9.89], [10.53, 11.016],
                 [10.53, 11.78], [9.915, 12.89]];
    for (let i = 1; i < run.length; i++) {
      const [x, y] = run[i-1], dx = run[i][0]-x, dy = run[i][1]-y;
      const n = Math.ceil(Math.hypot(dx, dy)/.04);
      for (let j = 0; j <= n; j++) level(x+dx*j/n, y+dy*j/n);
    }
    for (const y of [5.55, 5.99, 7.5, 8.978, 9.85]) {
      for (const x of [9.998, 10.115]) level(x, y);
    }
    const pad = arena.terrain.find(t => t.id === team + '_outpost_pedestal');
    near(pad.w, .65, .0001, team + ' plinth depth');
    assert.equal(pad.polygon.length, 6);
    for (const y of [11.02, 11.4, 11.78]) {
      for (const x of [10.55, 10.604, 10.606, 10.97]) level(x, y);
    }
    const roof = arena.obstacles.find(w => w.id === team + '_road_tunnel_roof');
    // The diagonal shoulder descends from the roof to the kerb. Check the
    // entire transition from above the roof, including the slanted join.
    for (const y of [12.57, 12.73, 12.90]) {
      const cap = terrain.terrainHeight(arena, 9.9, y, []) + .4;
      let prev = roof.bottom + roof.height;
      for (let u = 9.765; u < 9.82 + (12.91-y)*.553 + .08; u += .01) {
        const [x, v] = at(u, y);
        const height = hit(x, v, 1).point.y;
        assert.ok(height >= cap-.0002 && height <= prev+.0002,
          `${team} broken shoulder at ${x}, ${v}: ${height}`);
        prev = height;
      }
      near(prev, cap, .0002, team + ' shoulder meets kerb');
    }
    // The infill alongside the highland post must leave the full opening.
    for (const y of [12.57, 12.735, 12.90]) {
      const [x, worldY] = at(9.32, y);
      const ray = new T.Raycaster(new T.Vector3(x-14, roof.bottom-.08, worldY-7.5));
      for (const side of [-1, 1]) {
        ray.ray.direction.set(side, 0, 0);
        const [wall] = ray.intersectObject(await field, true);
        near(wall.distance, .4, .0001, team + ' portal side');
      }
      near(hit(x, worldY, roof.bottom-.08, 'up').point.y, roof.bottom, .0001, team + ' soffit');
    }
  }
});
