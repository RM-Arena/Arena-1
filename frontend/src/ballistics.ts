// Ballistics of one stationary robot firing at one armour plate, following fire_2027 and
// fly_projectiles in simulation/src: the same muzzle, spread cone, gravity, drag and 120 Hz steps.
// Metres and seconds. x runs downrange from the shooter's gimbal, y to its right, z up.
import type {Window} from './spreadPreview';
import type {RobotHardware, Season} from './types';

export type Vec = [number, number, number];
export type Caliber = 17 | 42;
// attack multiplies the damage to a base.
export type Gun = {caliber:Caliber; speed:number; attack:number; interval:number; pivot:number; reach:number; maxPitch:number};
export type Plate = {center:Vec; normal:Vec; up:Vec; width:number; height:number};
// speed is the part square to the plate, which is what the plate detects.
export type Impact = {kind:'plate'|'body'|'wall'|'floor'; point:Vec; normal:Vec; speed?:number};
export type Flight = {path:Vec[]; seconds:number; impact:Impact};
// Finds the first solid part of the target between two points. The scene tests its actual mesh.
export type Obstruction = (from:Vec, to:Vec) => {point:Vec; normal:Vec} | null;

// Fields /api/models passes through from robot_designs.
export type RangeModel = RobotHardware & {
  muzzle_reach_m:number; muzzle_speed_mps?:number; trigger_interval_s:number; chassis_size_m:number[];
  armor_width_m:number; armor_height_m:number; armor_center_z_m:number; armor_inset_m:number;
  armor_mount_offset_m:number; armor_hit_face_offset_m:number;
};

export const STEP = 1 / 120;
export const MAX_DISTANCE = 30;
export const WALL_GAP = 1.3;
const BALL = {17:{radius:0.0084, mass:0.0032}, 42:{radius:0.02125, mass:0.0445}};
// specs[role].projectile_speed, for 2026 hardware without its own muzzle speed.
const DEFAULT_SPEED = {17:25, 42:12};
// A deployed 2026 hero fires faster and hits a base harder. It can only deploy in its own half,
// where the enemy base is at least 11 m from its muzzle.
export const DEPLOYED = {speed:16.5, attack:1.5, from:12};
export const BASE_HP: Record<Season, number> = {2026:5000, 2027:10000};
export const DAMAGE = {17:20, 42:200};
// A plate ignores anything slower.
export const DETECTED_ABOVE: Record<Season, Record<Caliber, number>> = {2026:{17:12, 42:10}, 2027:{17:12, 42:8}};
const TILT = 15 * Math.PI / 180;

export const ballRadius = (caliber: Caliber) => BALL[caliber].radius;
const dot = (a: Vec, b: Vec) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t];

export function gunOf(model: RangeModel, caliber: Caliber, deployed = false): Gun {
  return {
    caliber, attack:deployed ? DEPLOYED.attack : 1,
    speed:deployed ? DEPLOYED.speed : model.muzzle_speed_mps ?? DEFAULT_SPEED[caliber], interval:model.trigger_interval_s,
    pivot:model.muzzle_z_m, reach:model.muzzle_reach_m, maxPitch:model.pitch_limits_rad?.[1] ?? Math.PI / 4,
  };
}

// A plate that leans back and faces the shooter.
function facing(x: number, z: number, width: number, height: number, tilt = TILT): Plate {
  const c = Math.cos(tilt), s = Math.sin(tilt);
  return {center:[x, 0, z], normal:[-c, 0, s], up:[s, 0, c], width, height};
}

// The front plate of a target when it stands at x, and how far the target's centre is behind it.
export type Mount = (x: number) => {plate:Plate; setback:number};

export function robotPlate(model: RangeModel, x: number) {
  const skin = model.armor_hit_face_offset_m;
  return {
    plate:facing(x, model.armor_center_z_m + Math.sin(TILT) * skin, model.armor_width_m, model.armor_height_m),
    setback:model.chassis_size_m[0] / 2 - model.armor_inset_m + model.armor_mount_offset_m + Math.cos(TILT) * skin,
  };
}

// structures::plates: the module on top is always exposed, the large one only behind opened shells.
export const BASE_PLATES = {
  top:(x: number) => ({plate:facing(x, 1.043, 0.135, 0.125, 0), setback:0.095}),
  large:(x: number) => ({plate:facing(x, 0.287, 0.23, 0.125), setback:0.34}),
} satisfies Record<string, Mount>;
export type BasePlate = keyof typeof BASE_PLATES;
export const BASE_ASSETS: Record<Season, string> = {2026:'/assets/base-ch4.glb', 2027:'/assets/base-2027.glb'};

// Uniform in solid angle about the barrel, like dispersed_shot_direction.
export function disperse(pitch: number, halfAngleDeg: number, u: number, azimuth: number): Vec {
  const cosine = 1 - u * (1 - Math.cos(halfAngleDeg * Math.PI / 180));
  const sine = Math.sqrt(Math.max(0, 1 - cosine * cosine));
  const right = Math.cos(azimuth) * sine, up = Math.sin(azimuth) * sine;
  const c = Math.cos(pitch), s = Math.sin(pitch);
  return [c * cosine - s * up, right, s * cosine + c * up];
}

function muzzle(gun: Gun, pitch: number): Vec {
  return [Math.cos(pitch) * gun.reach, 0, gun.pivot + Math.sin(pitch) * gun.reach];
}

function advance(p: Vec, v: Vec, caliber: Caliber) {
  const {radius, mass} = BALL[caliber];
  const speed = Math.sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]);
  const drag = 0.5 * 1.225 * 0.47 * Math.PI * radius * radius / mass * speed;
  for (let k = 0; k < 3; k++) {
    const a = -drag * v[k] - (k === 2 ? 9.81 : 0);
    p[k] += v[k] * STEP + 0.5 * a * STEP * STEP;
    v[k] += a * STEP;
  }
}

function crossPlate(plate: Plate, from: Vec, to: Vec) {
  const before = dot(plate.normal, from) - dot(plate.normal, plate.center);
  const after = dot(plate.normal, to) - dot(plate.normal, plate.center);
  if (before < 0 || after > 0 || before === after) return null;
  const point = lerp(from, to, before / (before - after));
  const offset: Vec = [point[0]-plate.center[0], point[1]-plate.center[1], point[2]-plate.center[2]];
  return {point, right:offset[1], up:dot(offset, plate.up), t:before / (before - after)};
}

export function fly(gun: Gun, pitch: number, direction: Vec, plate: Plate, obstruction?: Obstruction): Flight {
  const p = muzzle(gun, pitch), v = direction.map(n => n * gun.speed) as Vec;
  const wall = plate.center[0] + WALL_GAP, path: Vec[] = [[...p]];
  let impact: Impact | null = null, t = 0;
  while (!impact) {
    const from: Vec = [...p], speed = -dot(v, plate.normal);
    advance(p, v, gun.caliber);
    const hit = crossPlate(plate, from, p);
    const onWall = p[0] >= wall ? (wall - from[0]) / (p[0] - from[0]) : 2;
    const onFloor = p[2] <= 0 ? from[2] / (from[2] - p[2]) : 2;
    t = 1;
    if (hit && Math.abs(hit.right) <= plate.width / 2 && Math.abs(hit.up) <= plate.height / 2) {
      t = hit.t;
      impact = {kind:'plate', point:hit.point, normal:plate.normal, speed};
    } else if (Math.min(onWall, onFloor) <= 1) {
      t = Math.min(onWall, onFloor);
      impact = {kind:onWall < onFloor ? 'wall' : 'floor', point:lerp(from, p, t), normal:onWall < onFloor ? [-1,0,0] : [0,0,1]};
    }
    path.push(impact ? impact.point : [...p]);
  }
  let seconds = (path.length - 2 + t) * STEP;
  // A miss can still strike the rest of the target before it reaches the wall. The last couple of
  // metres are straight to within a ball's width, so one ray against the mesh is enough.
  const start = path.findIndex(q => q[0] >= plate.center[0] - 0.6);
  if (obstruction && impact.kind !== 'plate' && start >= 0 && start < path.length - 1) {
    const body = obstruction(path[start], impact.point);
    if (body) {
      let last = path.findIndex((q, i) => i > start && q[0] >= body.point[0]);
      if (last < 0) last = path.length - 1;
      path.length = last + 1;
      path[last] = body.point;
      seconds = last * STEP;
      impact = {kind:'body', ...body};
    }
  }
  return {path, seconds, impact};
}

// Shots at azimuths spread evenly round the edge of the cone, up to the plane of the plate or the
// floor. Where they end is the outline that marks on the plate stay inside.
export function envelope({gun, pitch, plate}: Station, halfAngleDeg: number, rays: number) {
  const gap = (p: Vec) => dot(plate.normal, p) - dot(plate.normal, plate.center);
  return Array.from({length:rays}, (_, i) => {
    const p = muzzle(gun, pitch);
    const v = disperse(pitch, halfAngleDeg, 1, i / rays * Math.PI * 2).map(n => n * gun.speed) as Vec;
    const path: Vec[] = [[...p]];
    while (gap(p) > 0 && p[2] > 0 && path.length < 600) {
      const from: Vec = [...p];
      advance(p, v, gun.caliber);
      const t = Math.min(gap(p) < 0 ? gap(from) / (gap(from) - gap(p)) : 1, p[2] < 0 ? from[2] / (from[2] - p[2]) : 1);
      path.push(lerp(from, p, t));
    }
    return path;
  });
}

function heightAt(gun: Gun, origin: Vec, pitch: number, x: number) {
  const p: Vec = [...origin], v: Vec = [Math.cos(pitch) * gun.speed, 0, Math.sin(pitch) * gun.speed];
  for (let i = 0; i < 600; i++) {
    const px = p[0], pz = p[2];
    advance(p, v, gun.caliber);
    if (p[0] >= x) return pz + (p[2] - pz) * (x - px) / (p[0] - px);
    if (p[2] < -1) break;
  }
  return -Infinity;
}

// The flat arc through (x, z), or null when it is out of reach. Without an origin the barrel
// turns with the shot; with one it stays put, as it does while its shots scatter.
function pitchFor(gun: Gun, x: number, z: number, origin?: Vec) {
  const height = (pitch: number) => heightAt(gun, origin ?? muzzle(gun, pitch), pitch, x);
  let low = -0.6, high = low;
  while (height(high) < z) {
    low = high;
    high += 0.05;
    if (high > gun.maxPitch) return null;
  }
  for (let i = 0; i < 26; i++) {
    const mid = (low + high) / 2;
    if (height(mid) < z) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

// Aim at the plate centre, and measure the plate's edges as angles off the bore line.
export function solve(gun: Gun, plate: Plate): {pitch:number; window:Window} | null {
  const [x, , z] = plate.center;
  const pitch = pitchFor(gun, x, z);
  if (pitch === null) return null;
  const origin = muzzle(gun, pitch);
  const edge = (side: number) => pitchFor(gun, x + side * plate.up[0] * plate.height / 2,
    z + side * plate.up[2] * plate.height / 2, origin);
  const top = edge(1), bottom = edge(-1);
  if (top === null || bottom === null) return null;
  return {pitch, window:{
    side:plate.width / 2 / (x - origin[0]) * Math.cos(pitch),
    above:Math.tan(top - pitch), below:Math.tan(pitch - bottom),
  }};
}

export type RangeTarget = 'infantry' | BasePlate;
export type RangeChoice = {distance:number; target:RangeTarget};
export type Station = ReturnType<typeof station>;

export const deploys = (model: RangeModel, {distance, target}: RangeChoice) =>
  model.deploy_allowed && target !== 'infantry' && distance >= DEPLOYED.from;

// Distance is measured from the muzzle at zero elevation.
export function station(gun: Gun, mount: Mount, distance: number) {
  const attempt = (metres: number) => {
    const {plate, setback} = mount(gun.reach + metres);
    const solution = solve(gun, plate);
    return solution && {gun, plate, targetX:plate.center[0] + setback, distance:metres, ...solution,
      strike:fly(gun, solution.pitch, disperse(solution.pitch, 0, 0, 0), plate).impact.speed ?? 0};
  };
  // Beyond the ballistic reach, stand the target at the farthest whole metre that can be hit.
  let metres = distance;
  while (metres > 1) {
    const found = attempt(metres);
    if (found) return found;
    metres = Math.ceil(metres) - 1;
  }
  return attempt(1)!;
}

// Shots it takes on average to bring down a full, undefended base when this share of them hit.
export function shotsToDestroy(season: Season, {caliber, attack}: Gun, rate: number) {
  return Math.ceil(Math.ceil(BASE_HP[season] / (DAMAGE[caliber] * attack)) / rate - 1e-9);
}
