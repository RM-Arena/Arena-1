import type {Season} from './types';

export type Field = {path:string; label:string; group:string; min:number; max:number; step:number; unit:string};
export type Values = Record<string, number>;
export type Settings = {season:Season; fields:Field[]; defaults:Values; values:Values; overrides:Values};
export type Topic = 'spread17' | 'spread42' | 'vision' | 'arm' | 'assembly' | 'launcher' | 'drone';

export function topicFor(path: string): Topic | 'all' {
  if (path.startsWith('projectile_spread_')) return path.endsWith('.42mm') ? 'spread42' : 'spread17';
  if (path.startsWith('ground_camera_') || path === 'overheat_vision_range_multiplier') return 'vision';
  if (path.startsWith('arm_') || path === 'core_move_delay_s') return 'arm';
  if (path.startsWith('assembly_difficulties.')) return 'assembly';
  if (path.startsWith('launcher_install.')) return 'launcher';
  if (path.startsWith('drone_')) return 'drone';
  return 'all';
}

export function isValid(field: Field, value: number) {
  return Number.isFinite(value) && value >= field.min && value <= field.max;
}

// The API accepts in-range numbers between slider ticks, including the shipped 0.075 m/s.
export function sliderStep(field: Field, value: number, baseline: number) {
  const aligned = (n: number) => {
    const ticks = (n - field.min) / field.step;
    return Math.abs(ticks - Math.round(ticks)) < 1e-8;
  };
  if (aligned(value) && aligned(baseline)) return field.step;
  const decimals = (n: number) => {
    const [digits, exponent = '0'] = String(n).split('e');
    return (digits.split('.')[1]?.length ?? 0) - Number(exponent);
  };
  return Math.min(field.step, Number('1e-' + Math.max(0, decimals(value), decimals(baseline))));
}

export function overrides(data: Settings, values: Values) {
  return Object.fromEntries(data.fields.filter(f => values[f.path] !== data.defaults[f.path])
    .map(f => [f.path, values[f.path]]));
}

// Assembly commands settle at 10 Hz. These are individual phase estimates, without IK or travel.
export function settleSeconds(seconds: number) {
  return Math.ceil(seconds * 10 - 1e-8) / 10;
}

export function assemblyCheck(values: Values, season: Season, index: number, offsetMm: number) {
  const path = `assembly_difficulties.${index}`;
  const tolerance = values[path + '.tip_tolerance_m'] * 1000;
  const hold = season === '2027' && index < 2 ? 0 : settleSeconds(values[path + '.confirm_hold_s']);
  return {tolerance, hold, aligned: offsetMm <= tolerance};
}

// 2027 workbench_docked uses the larger of the zone radius and the configured distance.
export function dockCheck(values: Values, offset: number, speed: number) {
  const radius = Math.max(0.45, values['launcher_install.dock_radius_m']);
  const speedLimit = values['launcher_install.max_speed_mps'];
  return {radius, speedLimit, inRange: offset <= radius, slowEnough: speed <= speedLimit + 1e-9};
}

// Example airframe 2761 from rules.json. Impact uses relative speed along the plate normal.
export function droneCheck(values: Values, speed: number) {
  const mass = 0.145, restitution = 0.35, integrity = 3;
  const impulse = speed * mass * (1 + restitution);
  const minSpeed = values['drone_impact.min_normal_speed_mps'];
  const minImpulse = values['drone_impact.min_impulse_n_s'];
  const wear = values['drone_projectile_hits.17mm_integrity_wear'];
  return {
    impulse, minSpeed, minImpulse, enoughSpeed: speed >= minSpeed, enoughImpulse: impulse >= minImpulse,
    shots: wear > 0 ? Math.ceil((integrity - 1e-9) / wear) : null,
  };
}
