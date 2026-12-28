import {ROLE_NAMES,type Robot} from './types';

// The selected robot in full: what it is, how it is doing, and the hardware behind it.
export function RobotInspector({robot:r}:{robot?:Robot}){
  if(!r)return null;
  const air=r.role==='aerial',heat=r.max_heat>0?r.heat/r.max_heat*100:0,energy=Math.min(100,(r.energy||0)/400);
  const rows:[string,string][]=[
    ['击杀 / 伤害',`${r.kills} / ${Math.floor(r.damage)}`],
    ['高程 / 速度',`${(r.z||0).toFixed(1)} m / ${Math.hypot(r.vx||0,r.vy||0).toFixed(1)} m/s`],
    ...(r.mass_kg?[['整机质量',`${r.mass_kg.toFixed(2)} kg`],['驱动功率',`${Math.round(r.motor_power_w||0)} W`],['电池',`${(r.battery_remaining_wh||0).toFixed(1)} Wh`],
      air?['支援',r.support_active?'飞行':'待命']:['电容',`${Math.round(r.supercap_energy_j||0)} / 1800 J`],
      ['状态',r.charging_power_w?`无线充电 ${Math.round(r.charging_power_w)} W`:r.grounded?'已接地':'腾空']] as [string,string][]:[]),
  ];
  return <section className={`inspector ${r.team}`} aria-label="所选机器人">
    <header><b className="num">{r.slot}</b><div><strong>{r.design_name||ROLE_NAMES[r.role]}</strong><small>{r.team==='red'?'红方':'蓝方'}{ROLE_NAMES[r.role]}，{r.level} 级</small></div></header>
    <div className="inspector-meters">
      <div><span>生命</span><b className="num">{air?'—':Math.ceil(r.hp)}<small>{air?(r.support_active?'空中支援':'停机待命'):`/ ${r.max_hp}`}</small></b><i style={{'--v':air?0:r.max_hp?r.hp/r.max_hp:0,'--c':`var(--${r.team})`} as React.CSSProperties}/></div>
      <div><span>武器热量</span><b className="num">{r.overheated?'冷却中':Math.ceil(heat)}{!r.overheated&&<small>%</small>}</b><i style={{'--v':heat/100,'--c':heat>80?'var(--warn)':'var(--bone)'} as React.CSSProperties}/></div>
      <div><span>底盘能量</span><b className="num">{Math.floor(energy)}<small>%，共 40 kJ</small></b><i style={{'--v':energy/100,'--c':'var(--bone)'} as React.CSSProperties}/></div>
    </div>
    <dl>{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  </section>;
}
