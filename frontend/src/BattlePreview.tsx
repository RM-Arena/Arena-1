import {useState, type CSSProperties, type ReactNode} from 'react';
import {Activity, Check, X} from 'lucide-react';
import {assemblyCheck, dockCheck, droneCheck, settleSeconds, type Field, type Topic, type Values} from './battleTuning';
import {spreadForCoverage, spreadPreview} from './spreadPreview';
import type {Season} from './types';

type Target = {distance:number; width:number};
type PreviewProps = {
  topic:Topic; season:Season; values:Values; defaults:Values; level:number; invalid:Field[];
  target:Target; onTarget:(target:Target)=>void;
};
const format = (n: number) => Number(n.toFixed(3));
const percent = (fraction: number) => fraction < 0.001 ? '< 0.1%' : (fraction * 100).toFixed(1) + '%';

function Heading({children, action}: {children:ReactNode; action?:ReactNode}) {
  return <div className="bt-heading"><h2><Activity size={17}/>{children}</h2>{action}</div>;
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
    {props.label}<Range {...props}/><b>{props.value} {props.unit}</b>
  </label>;
}

export function SpreadGoal({target, max, onApply, disabled}: {
  target:Target; max:number; onApply:(degrees:number)=>void; disabled:boolean;
}) {
  const [goal, setGoal] = useState(90);
  const angle = spreadForCoverage(goal / 100, target.distance, target.width, max);
  return <div className="bt-goal">
    <Trial label="目标靶内比例" value={goal} onChange={setGoal} unit="%" min={10} max={100}/>
    <div>
      <span>{target.distance} m 处半角上限 <b>{angle}°</b></span>
      <button disabled={disabled} onClick={() => onApply(angle)}>应用到两种口径</button>
    </div>
  </div>;
}

function Spread({values, defaults, target, onTarget}: PreviewProps) {
  const {distance, width} = target;
  const targets = [17, 42].map(caliber => {
    const path = `projectile_spread_half_angle_deg.${caliber}mm`;
    return {caliber, ...spreadPreview(values[path], distance, width),
      defaultRadius:distance * 1000 * Math.tan(defaults[path] * Math.PI / 180)};
  });
  // Keep both plates at the same scale, including when the spread exceeds the target.
  const scale = Math.min(202 / width, 1.15, 82 / Math.max(...targets.map(t => Math.max(t.radiusMm, t.defaultRadius))));
  const w = width * scale, h = 125 * scale;
  return <>
    <Heading action={<div className="bt-toggle" role="group" aria-label="参考装甲板">
      {[135,230].map(n => <button key={n} aria-pressed={width === n} onClick={() => onTarget({distance, width:n})}>{n} × 125 mm</button>)}
    </div>}>落点预览</Heading>
    <div className="bt-diagrams">
      {targets.map(({caliber, points, coverage, radiusMm, defaultRadius}) =>
        <div key={caliber}>
          <strong>{caliber} mm</strong>
          <svg viewBox="-128 -90 256 180" role="img" aria-label={`${caliber} mm 弹丸散布示意`}>
            <path d="M-118 0H118M0-90V90" stroke="#527183" strokeDasharray="3 4" opacity=".7"/>
            <rect x={-w/2} y={-h/2} width={w} height={h} rx="3" fill="#24465d" fillOpacity=".42" stroke="#7cb8d4"/>
            {[-1,1].map(side => <g key={side} transform={`scale(${side} 1)`}>
              <path d={`M${w/2} ${-h*.38}v${h*.76}`} stroke="#95d9f7" strokeWidth="3"/>
              <path d="M12 0H23M0 12V23" stroke="#9cc1d5" transform={`scale(1 ${side})`}/>
            </g>)}
            <circle r={radiusMm * scale} stroke="var(--gold)" strokeOpacity=".84" fill="#e7b97114"/>
            {defaultRadius !== radiusMm && <circle r={defaultRadius * scale} stroke="#c3d5df" fill="none" strokeDasharray="4 4"/>}
            {points.map((p,i) => <circle key={i} cx={p.x * scale} cy={p.y * scale} r="1.75" fill="#ffd28b"/>)}
          </svg>
          <div className="bt-reading"><b>{percent(coverage)}</b> 靶内</div>
          <small>散布直径 {Number((radiusMm*2).toFixed(1))} mm</small>
        </div>)}
    </div>
    <Trial label="预览靶距" value={distance} onChange={n => onTarget({distance:n, width})} min={1} max={30} unit="m"/>
    <p>静止正对靶心，按散布锥估算靶内比例。{targets.some(t => t.defaultRadius !== t.radiusMm) && '虚线为默认范围。'}未计重力、运动与遮挡。</p>
  </>;
}

function sector(angle: number, radius: number) {
  const half = angle * Math.PI / 360;
  const x = radius * Math.sin(half), y = -radius * Math.cos(half);
  return `M0 0 L${-x} ${y} A${radius} ${radius} 0 0 1 ${x} ${y} Z`;
}

function Gauge({value, reference, max, pass}: {value:number; reference:number; max:number; pass?:boolean}) {
  return <div className="bt-gauge" aria-hidden="true">
    <i style={{width:value/max*100+'%', background:pass == null ? 'var(--gold)' : pass ? 'var(--mint)' : 'var(--red)'}}/>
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
            {[30,60,90,116].map(r => <path key={r} d={sector(180, r)} fill="none" stroke="#2b4354"/>)}
            <path d={sector(angle,116)} fill="#61c5ef33" stroke="#77bce2"/>
            {horizontal && <path d={sector(angle,116*ratio)} fill="#ecb66566" stroke="var(--gold)"/>}
            <path d={sector(defaults[path],116)} fill="none" stroke="#c3d5df" strokeDasharray="4 4"/>
            <circle r="4" fill="#e4ebef"/>
          </svg>
        </div>;
      })}
    </div>
    <div className="bt-stats"><span>正常视距 <b>18 m</b></span><span>过热视距 <b>{format(18*ratio)} m</b></span></div>
    <p>虚线为默认视场，金色区域为过热时的水平视野。实际视野还受遮挡影响，水平视场上限为 179°。</p>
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
        <b>{time} s</b>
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
    <table className="bt-levels">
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
      <div>安装静止时间 <b>机型指定 6 s · 缺省 {values['launcher_install.stationary_s']} s</b></div>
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
      <div>法向速度 {speed} m/s · 最低 {minSpeed} m/s <Verdict pass={enoughSpeed} yes="达标" no="速度不足"/>
        <Gauge value={speed} reference={minSpeed} max={Math.max(minSpeed*2,speed)} pass={enoughSpeed}/></div>
      <div>冲量 {format(impulse)} N·s · 最低 {minImpulse} N·s <Verdict pass={enoughImpulse} yes="达标" no="冲量不足"/>
        <Gauge value={impulse} reference={minImpulse} max={Math.max(minImpulse*2,impulse)} pass={enoughImpulse}/></div>
    </div>
    <Trial label="相对法向速度" value={speed} onChange={setSpeed} unit="m/s" max={30} step={0.1}/>
    <div className="bt-stats">
      <span>撞击间隔 <b>{values['drone_impact.plate_interval_s']} s</b></span>
      <span>恢复时间 <b>{values['drone_impact.recovery_s']} s</b></span>
      <span>17 mm 击毁护圈 <b>{shots === null ? '无损耗' : shots + ' 发'}</b></span>
    </div>
    <p>按 145 g 机体估算，速度和冲量须同时达到白线。同一护甲和该无人机均需满足撞击间隔。护圈按满耐久 3 点且仅受 17 mm 命中计算。</p>
  </>;
}

const previews = {spread:Spread, vision:Vision, arm:Arm, assembly:Assembly, launcher:Launcher, drone:Drone};

export function BattlePreview(props: PreviewProps) {
  const Preview = previews[props.topic];
  const values = {...props.values};
  for (const field of props.invalid) values[field.path] = props.defaults[field.path];
  return <section className="bt-preview" aria-label="实时预览">
    <Preview {...props} values={values}/>
    {!!props.invalid.length && <p>本组有无效数值，对应参数暂按默认值预览。</p>}
  </section>;
}
