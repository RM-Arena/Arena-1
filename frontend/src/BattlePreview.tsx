import {useMemo, useState, type CSSProperties, type ReactNode} from 'react';
import {Check, X} from 'lucide-react';
import {assemblyCheck, dockCheck, droneCheck, settleSeconds, type Field, type Topic, type Values} from './battleTuning';
import {FiringRange} from './FiringRange';
import {BASE_PLATES, DEPLOYED, DETECTED_ABOVE, MAX_DISTANCE, deploys, gunOf, robotPlate, station, type Caliber, type RangeChoice, type RangeModel, type RangeTarget} from './ballistics';
import {spreadForCoverage} from './spreadPreview';
import {DEFAULT_LINEUPS} from './TeamLineup';
import type {RobotHardware, Season} from './types';

type Models = Record<string, RobotHardware>;
type PreviewProps = {
  topic:Topic; season:Season; values:Values; defaults:Values; level:number; invalid:Field[];
  models:Models; ranges:Record<Caliber, RangeChoice>; onRange:(caliber:Caliber, range:RangeChoice)=>void;
};
const format = (n: number) => Number(n.toFixed(3));

function Heading({children}: {children:ReactNode}) {
  return <h2 className="bt-heading">{children}</h2>;
}

type RangeProps = {
  label:string; value:number; onChange:(n:number)=>void; unit:string; max:number; min?:number; step?:number; disabled?:boolean;
};

export function Range({label, value, onChange, unit, max, min=0, step=1, disabled}: RangeProps) {
  const style = {'--filled':(value-min) / (max-min) * 100 + '%'} as CSSProperties;
  return <input type="range" aria-label={label} value={value} min={min} max={max} step={step}
    style={style} disabled={disabled} aria-valuetext={value + unit} onChange={e => onChange(e.currentTarget.valueAsNumber)}/>;
}

function Trial(props: RangeProps) {
  return <label className="bt-trial">
    <span>{props.label}</span><Range {...props}/><b>{props.value}<small>{props.unit}</small></b>
  </label>;
}

// The default lineup supplies both ends: slot 1 carries the 42 mm gun, slot 4 a 17 mm one,
// and slot 3 stands in as the infantry target.
function useRange(models: Models, season: Season, caliber: Caliber, range: RangeChoice) {
  return useMemo(() => {
    const at = (slot: number) => models[DEFAULT_LINEUPS[season][slot]] as RangeModel | undefined;
    const shooter = at(caliber === 42 ? 1 : 4), infantry = at(3);
    if (!shooter || !infantry) return null;
    const {distance, target} = range, deployed = deploys(shooter, range);
    const mount = target === 'infantry' ? (x: number) => robotPlate(infantry, x) : BASE_PLATES[target];
    return {shooter, deployed, target:target === 'infantry' ? infantry : target,
      station:station(gunOf(shooter, caliber, deployed), mount, distance)};
  }, [models, season, caliber, range]);
}

export function SpreadGoal({models, season, caliber, range, max, onApply, disabled}: {
  models:Models; season:Season; caliber:Caliber; range:RangeChoice; max:number; onApply:(degrees:number)=>void; disabled:boolean;
}) {
  const [goal, setGoal] = useState(90);
  const end = useRange(models, season, caliber, range);
  if (!end) return null;
  const {distance, window} = end.station, angle = spreadForCoverage(goal / 100, window, max);
  return <div className="bt-goal">
    <Trial label="目标上靶率" value={goal} onChange={setGoal} unit="%" min={10} max={100}/>
    <div>
      <span>{distance} m 处半角上限 <b>{angle}°</b></span>
      <button disabled={disabled} onClick={() => onApply(angle)}>应用这个半角</button>
    </div>
  </div>;
}

const TARGETS: Record<Caliber, [RangeTarget, string][]> = {
  17:[['infantry', '步兵 135 mm'], ['large', '基地 230 mm']],
  42:[['top', '基地顶部 135 mm'], ['large', '基地展开后 230 mm'], ['infantry', '步兵 135 mm']],
};

function Spread({caliber, season, values, defaults, models, ranges, onRange}: PreviewProps & {caliber:Caliber}) {
  const range = ranges[caliber], end = useRange(models, season, caliber, range);
  const path = `projectile_spread_half_angle_deg.${caliber}mm`;
  const slowest = DETECTED_ABOVE[season][caliber];
  function note() {
    if (!end) return null;
    const {shooter, deployed, station:{distance, strike}} = end;
    if (distance < range.distance) return <strong>{shooter.name}的 {caliber} mm 弹丸最远打到 {distance} m。</strong>;
    if (strike <= slowest) return <strong>垂直命中速度 {strike.toFixed(1)} m/s，要超过 {slowest} m/s 才算伤害。</strong>;
    return <span>{range.target === 'infantry' ? '弹道与比赛一致，计入重力和空气阻力。机器人静止，不计热量和弹量。'
      : <>{deployed && `部署模式，初速 ${DEPLOYED.speed} m/s。`}弹道与比赛一致，不计热量和弹量。击毁发数按基地满血、无防御计算。</>}</span>;
  }
  return <>
    <h2 className="sr">实弹靶场</h2>
    {end ? <FiringRange {...end} season={season} spread={values[path]} baseline={defaults[path]}/>
      : <div className="fr-stage fr-waiting">正在载入机器人…</div>}
    <div className="fr-setup">
      <div className="seg" role="group" aria-label="射击目标">
        {TARGETS[caliber].map(([target, label]) => <button key={target} className="bars" aria-pressed={range.target === target}
          onClick={() => onRange(caliber, {...range, target})}>{label}</button>)}
      </div>
      <Trial label="靶距" value={end?.station.distance ?? range.distance} onChange={distance => onRange(caliber, {...range, distance})} min={1} max={MAX_DISTANCE} unit="m"/>
    </div>
    <p className="fr-legend"><i className="hit"/>上靶 <i className="miss"/>脱靶 <i className="ring"/>当前散布边界{values[path] !== defaults[path] && <> <i className="ring usual"/>默认边界</>}
      {note()}</p>
  </>;
}
const SmallSpread = (props: PreviewProps) => <Spread {...props} caliber={17}/>;
const LargeSpread = (props: PreviewProps) => <Spread {...props} caliber={42}/>;

function sector(angle: number, radius: number) {
  const half = angle * Math.PI / 360;
  const x = radius * Math.sin(half), y = -radius * Math.cos(half);
  return `M0 0 L${-x} ${y} A${radius} ${radius} 0 0 1 ${x} ${y} Z`;
}

function Gauge({value, reference, max, pass}: {value:number; reference:number; max:number; pass?:boolean}) {
  return <div className="bt-gauge" aria-hidden="true">
    <i style={{width:value/max*100+'%', background:pass == null ? 'var(--bone)' : pass ? 'var(--ok)' : 'var(--red)'}}/>
    <em style={{left:reference/max*100+'%'}}/>
  </div>;
}

function Vision({values, defaults}: PreviewProps) {
  const ratio = values.overheat_vision_range_multiplier;
  return <>
    <Heading>步兵视野</Heading>
    <div className="bt-diagrams">
      {(['horizontal','vertical'] as const).map(axis => {
        const path = 'ground_camera_fov_deg.' + axis;
        const angle = Math.min(179, values[path]), horizontal = axis === 'horizontal';
        return <div key={axis}>
          <strong>{horizontal ? '水平' : '垂直'} {angle}°</strong>
          <svg viewBox="-126 -124 252 144" aria-hidden="true">
            {[30,60,90,116].map(r => <path key={r} d={sector(180, r)} fill="none" stroke="var(--rule)"/>)}
            <path d={sector(angle,116)} fill="rgba(244,242,237,.13)" stroke="var(--text-2)"/>
            {horizontal && <path d={sector(angle,116*ratio)} fill="rgba(246,161,60,.42)" stroke="var(--warn)"/>}
            {defaults[path] !== values[path] && <path d={sector(defaults[path],116)} fill="none" stroke="var(--bone)" strokeDasharray="4 4"/>}
            <circle r="4" fill="var(--bone)"/>
          </svg>
        </div>;
      })}
    </div>
    <div className="bt-stats"><span>正常视距 <b>18<small>m</small></b></span><span>过热视距 <b>{format(18*ratio)}<small>m</small></b></span></div>
    <p>虚线为默认视场，橙色区域为过热时的水平视野。实际视野还受遮挡影响，水平视场上限为 179°。</p>
  </>;
}

function Arm({season, values, defaults}: PreviewProps) {
  const [angle, setAngle] = useState(60);
  const phases = (v: Values) => [
    {name:'核心移动延迟', time:v.core_move_delay_s},
    {name:'插入 100 mm', time:settleSeconds(0.1 / v.arm_insert_speed_mps)},
    ...(season === '2026' ? [{name:'平移 100 mm', time:settleSeconds(0.1 / v.arm_translate_speed_mps)}] : []),
    {name:`旋转 ${angle}°`, time:settleSeconds(angle / v.arm_rotate_speed_deg_s)},
  ];
  const current = phases(values), base = phases(defaults);
  const max = Math.max(...[...current,...base].map(p => p.time));
  return <>
    <Heading>单段耗时估算</Heading>
    <div className="bt-bars">
      {current.map(({name,time}, i) => <div key={i}><span>{name}</span>
        <Gauge value={time} reference={base[i].time} max={max}/>
        <b>{time}<small>s</small></b>
      </div>)}
    </div>
    <Trial label="测试转角" value={angle} onChange={setAngle} unit="°" max={90}/>
    <p>白线为默认耗时。动作按每 0.1 秒连续执行估算，忽略角度容差与对位时间。
      {season === '2027' ? '本赛季用抬升代替平移，平移速度不影响抬升。' : '2 级起需要平移，3 级起需要旋转。'}</p>
  </>;
}

function Verdict({pass, yes, no}: {pass:boolean; yes:string; no:string}) {
  return <span className={pass ? 'bt-pass' : 'bt-fail'}>{pass ? <Check size={14}/> : <X size={14}/>}{pass ? yes : no}</span>;
}

function Assembly({values, level, season}: PreviewProps) {
  const [offset, setOffset] = useState(10);
  return <>
    <Heading>末端对位测试</Heading>
    <table className="table bt-levels">
      <thead><tr><th>等级</th><th>末端容差</th><th>确认保持</th><th>对位结果</th></tr></thead>
      <tbody>{[0,1,2,3].map(i => {
        const {tolerance, hold, aligned} = assemblyCheck(values, season, i, offset);
        return <tr key={i} className={i === level ? 'selected' : ''}>
          <th>{i+1} 级</th><td>{format(tolerance)} mm</td><td>{hold ? hold + ' s' : '无需保持'}</td>
          <td><Verdict pass={aligned} yes="达标" no="超差"/></td>
        </tr>;
      })}</tbody>
    </table>
    <Trial label="末端偏差" value={offset} onChange={setOffset} unit="mm" max={200}/>
    <p>仅检验末端距离，实际装配还需满足姿态、速度等要求。确认按 0.1 秒计时。{season === '2027' && '本赛季 1、2 级无需保持确认。'}</p>
  </>;
}

function Launcher({values}: PreviewProps) {
  const [offset, setOffset] = useState(0.4);
  const [speed, setSpeed] = useState(0.05);
  const {radius, speedLimit, inRange, slowEnough} = dockCheck(values, offset, speed);
  return <>
    <Heading>工作台停靠测试</Heading>
    <div className="bt-tests">
      <div>距己方工作台中心 ≤ {radius} m <Verdict pass={inRange} yes="在范围内" no="超出范围"/>
        <Gauge value={offset} reference={radius} max={1.2} pass={inRange}/></div>
      <div>底盘速度 ≤ {speedLimit} m/s <Verdict pass={slowEnough} yes="速度合格" no="底盘超速"/>
        <Gauge value={speed} reference={speedLimit} max={0.6} pass={slowEnough}/></div>
      <div>安装静止时间 <b>机型指定 6 s，缺省 {values['launcher_install.stationary_s']} s</b></div>
    </div>
    <Trial label="距中心" value={offset} onChange={setOffset} unit="m" max={1.2} step={0.01}/>
    <Trial label="底盘速度" value={speed} onChange={setSpeed} unit="m/s" max={0.6} step={0.01}/>
    <p>白线为上限，超出任一项会中断安装。停靠半径至少为工作台半径 0.45 m。现有重型机均指定 6 秒，缺省时间仅用于未指定时长的机型。</p>
  </>;
}

function Drone({values}: PreviewProps) {
  const [speed, setSpeed] = useState(2);
  const {impulse, minSpeed, minImpulse, enoughSpeed, enoughImpulse, shots} = droneCheck(values, speed);
  return <>
    <Heading>2761 型无人机撞击测试</Heading>
    <div className="bt-tests">
      <div>法向速度 {speed} m/s，最低 {minSpeed} m/s <Verdict pass={enoughSpeed} yes="达标" no="速度不足"/>
        <Gauge value={speed} reference={minSpeed} max={Math.max(minSpeed*2,speed)} pass={enoughSpeed}/></div>
      <div>冲量 {format(impulse)} N·s，最低 {minImpulse} N·s <Verdict pass={enoughImpulse} yes="达标" no="冲量不足"/>
        <Gauge value={impulse} reference={minImpulse} max={Math.max(minImpulse*2,impulse)} pass={enoughImpulse}/></div>
    </div>
    <Trial label="相对法向速度" value={speed} onChange={setSpeed} unit="m/s" max={30} step={0.1}/>
    <div className="bt-stats">
      <span>撞击间隔 <b>{values['drone_impact.plate_interval_s']}<small>s</small></b></span>
      <span>恢复时间 <b>{values['drone_impact.recovery_s']}<small>s</small></b></span>
      <span>17 mm 击毁护圈 <b>{shots === null ? '无损耗' : <>{shots}<small>发</small></>}</b></span>
    </div>
    <p>按 145 g 机体估算，速度和冲量须同时达到白线。同一护甲和该无人机均需满足撞击间隔。护圈按满耐久 3 点且仅受 17 mm 命中计算。</p>
  </>;
}

const previews = {spread17:SmallSpread, spread42:LargeSpread, vision:Vision, arm:Arm, assembly:Assembly, launcher:Launcher, drone:Drone};

export function BattlePreview(props: PreviewProps) {
  const Preview = previews[props.topic];
  const values = {...props.values};
  for (const field of props.invalid) values[field.path] = props.defaults[field.path];
  return <section className="bt-preview" aria-label="实时预览">
    <Preview {...props} values={values}/>
    {!!props.invalid.length && <p className="note warn">本组有无效数值，对应参数暂按默认值预览。</p>}
  </section>;
}
