import {useEffect,useState} from 'react';
import type {RobotHardware} from './types';

// Baked alongside each stock robot. Never substitute a catalogue measurement
// for an uploaded skin or for a missing report on an older installation.
export type RobotEnvelope={
  slot:number;stowed_mesh_m:number[];articulated_mesh_max_m:number[];
  stowed_limit_m:number[];extended_limit_m:number[];
  launcher_module_excluded?:boolean;mast_excluded?:boolean;folded_top_m?:number;
};
const reports=new Map<string,Promise<RobotEnvelope>>();
export function useRobotEnvelope(model:RobotHardware){
  const [report,setReport]=useState<RobotEnvelope|null>(null);
  const key=/^\/assets\/robot-\d+-spec\w+\.glb$/.test(model.asset)?model.asset:'';
  useEffect(()=>{
    if(!key)return;
    let active=true;
    let request=reports.get(key);
    if(!request){
      request=fetch('/assets/robot-'+model.slot+'-envelope.json').then(async r=>{
        if(!r.ok)throw Error('no report');
        const value=await r.json();
        if(value.slot!==model.slot||!['stowed_mesh_m','stowed_limit_m','articulated_mesh_max_m','extended_limit_m'].every(field=>
          Array.isArray(value[field])&&value[field].length===3&&value[field].every((x:unknown)=>typeof x==='number'&&Number.isFinite(x)&&x>0)))throw Error('invalid report');
        return value;
      });
      reports.set(key,request);
    }
    request.then(value=>{if(active)setReport(value);}).catch(()=>{reports.delete(key);if(active)setReport(null);});
    return ()=>{active=false;};
  },[key,model.slot]);
  return key&&report?.slot===model.slot?report:null;
}
export const millimetres=(size:number[])=>size.map(x=>Math.round(x*1000)).join(' × ');
