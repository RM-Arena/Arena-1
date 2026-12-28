const test = require('node:test');
const assert = require('node:assert/strict');
const {loadField, arena, terrain, T} = require('./field_probe.cjs');

test('2027 high points have two 1200 mm stairways and a common 400 mm landing (fig. 4-17)', async () => {
  const scene = await loadField();
  const ray = new T.Raycaster();
  ray.ray.direction.set(0, -1, 0);
  for (const team of ['red', 'blue']) {
    const zone = arena.zones.find(z => z.id === team + '_high_point');
    const sign = team === 'red' ? 1 : -1;
    function check(dx, dy, height, wall = false) {
      const x = zone.x + sign*dx, y = zone.y + sign*dy;
      const floor = terrain.terrainHeight(arena, x, y, []);
      const label = `${team} at (${x}, ${y}), expected ${height} m above floor`;
      if (!wall) {
        const ground = terrain.terrainHeight(arena, x, y) - floor;
        assert.ok(Math.abs(ground - height) < 1e-6, `${label}, terrain ${ground}`);
      }
      ray.ray.origin.set(x-arena.width/2, 2, y-arena.height/2);
      const [first] = ray.intersectObject(scene, true);
      assert.ok(first && Math.abs(first.point.y - floor - height) < .001,
        `${label}, mesh ${first?.point.y - floor}`);
    }
    // Probe within 5 mm of both sides of each riser, across the full clear width.
    for (const side of [-.595, 0, .595]) {
      for (const [edge, below] of [[1.1, .6], [1.4, .4], [1.7, .2], [2, 0]]) {
        check(side, edge-.005, below+.2);
        check(side, edge+.005, below);
        if (edge < 2) {
          const east = edge === 1.7 ? 1.71 : edge;
          check(east-.005, side, below+.2);
          check(east+.005, side, below);
        }
      }
    }
    for (const side of [-.85, .85]) {
      check(side, 1.50, .4);
      check(side, 1.95, .4);
    }
    check(1.25, -.65, .9, true);
    check(-.65, 1.25, .9, true);
    check(1.01, 1.01, .9, true);
    check(0, -1.25, 1.1, true);
    check(-1.25, 0, 1.1, true);
  }
});
