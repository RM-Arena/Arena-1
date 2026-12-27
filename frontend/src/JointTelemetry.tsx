import {useState} from 'react';
import type {Robot} from './types';
import './jointTelemetry.css';

const degrees=180/Math.PI;
const armAxes=['回转','升降','伸缩','腕偏航','腕俯仰','腕滚转','夹爪'];
const legAxes=['髋','膝','轮毂'];
const value=(n:number,places:number)=>Number.isFinite(n)?Number(n.toFixed(places)).toString():'—';

function armReadings(position?:number[],speed?:number[],effort?:number[],power?:number){
  if(position?.length===armAxes.length&&speed?.length===armAxes.length&&effort?.length===armAxes.length)
    return {position,speed,effort,power};
}

function Rows({title,names,position,speed,effort,power}:{
  title:string;names:string[];position:number[];speed:number[];effort:number[];power?:number;
}){
  return <tbody>
    <tr><th colSpan={4}>{title}{power!=null&&<span>{value(power,1)} W</span>}</th></tr>
    {names.map((name,i)=>{
      const linear=names===armAxes&&(i===1||i===2),grip=names===armAxes&&i===6;
      const factor=linear?1000:grip?100:degrees;
      const unit=linear?'mm':grip?'%':'°';
      // The wheel angle is unwrapped in the replay. Keep only the current revolution here.
      const pos=names===legAxes&&i===2?position[i]%(2*Math.PI):position[i];
      return <tr key={name}>
        <th scope="row">{name}</th>
        <td>{value(pos*factor,1)}{unit}</td>
        <td>{value(speed[i]*factor,0)}{unit}/s</td>
        <td>{value(effort[i],2)} {linear||grip?'N':'N·m'}</td>
      </tr>;
    })}
  </tbody>;
}

// Spectators may inspect either team's actual actuators. Older replays and
// machines without joint telemetry keep the existing data panel unchanged.
export function JointTelemetry({robot:r}:{robot?:Robot}){
  const [open,setOpen]=useState(false);
  if(!r)return null;
  const {serial_leg_joints:legs,wheel_angles:wheels,serial_motor_speeds:speeds,serial_motor_torques:torques}=r;
  const serial=legs?.length===2&&wheels?.length===2&&speeds?.length===2&&torques?.length===2&&
    legs.every((pair,i)=>pair?.length===2&&speeds[i]?.length===3&&torques[i]?.length===3);
  const main=armReadings(r.arm_joints,r.arm_joint_velocities,r.arm_joint_efforts,r.arm_motor_power_w);
  const aux=armReadings(r.arm2_joints,r.arm2_joint_velocities,r.arm2_joint_efforts,r.arm2_motor_power_w);
  if(!serial&&!main&&!aux)return null;
  return <details className="joint-telemetry" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>关节遥测 <span className={r.team}>{r.team==='red'?'红':'蓝'}方 {r.slot} 号 · {r.model_slot??r.slot}</span></summary>
    {open&&<table aria-label="关节实测数据">
      <thead><tr><th>关节</th><th>位置</th><th>速度</th><th>力矩 / 力</th></tr></thead>
      {serial&&legs.map(([hip,knee],i)=>
        <Rows key={i} title={i?'左腿':'右腿'} names={legAxes}
          position={[hip,knee,wheels[i]]} speed={speeds[i]} effort={torques[i]}/>)}
      {main&&<Rows title="主臂" names={armAxes} {...main}/>}
      {aux&&<Rows title="副臂" names={armAxes} {...aux}/>}
    </table>}
  </details>;
}
