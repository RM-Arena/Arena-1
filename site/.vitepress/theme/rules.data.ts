import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// The pages quote the simulator's own configuration, so a rule or robot change reaches the docs on the next build.
const at=(path:string)=>fileURLToPath(new URL('../../../'+path,import.meta.url));
export type Robot={slot:number;role:string;code:string;name:string;focus:string;chassis:string;mass:number;speed:number;battery:number;seasons:string[]};
export type Data={version:string;robots:Robot[];lineup:Record<string,Record<string,number>>;control:{capture:number;release:number;outposts:number;bases:number}};
declare const data:Data;
export {data};

const CHASSIS:Record<string,string>={mecanum:'麦克纳姆轮',swerve:'舵轮',omni:'全向轮',wheel_legged:'双轮足',quadrotor:'多旋翼',hangar:'固定机库'};
export default {
  watch:[at('config/rules.json'),at('package.json')],
  load():Data{
    const rules=JSON.parse(readFileSync(at('config/rules.json'),'utf8')),control=rules.rulebook_2027.control;
    const robots=Object.values<any>(rules.robot_designs).map((r):Robot=>{
      const [code,...rest]=r.name.split(/\s+/);
      return {slot:r.slot,role:r.role,code,name:rest.join(' '),focus:r.focus,chassis:CHASSIS[r.chassis_type]||r.chassis_type,mass:r.mass_kg,speed:r.speed_reference_mps,battery:r.battery_wh,
        seasons:Object.entries<any>(r.seasons||{}).filter(([,s])=>s.legal).map(([year])=>year)};
    });
    return {version:JSON.parse(readFileSync(at('package.json'),'utf8')).version,robots,
      lineup:Object.fromEntries(Object.entries<any>(rules.seasons).map(([year,s])=>[year,s.default_lineup])),
      control:{capture:control.capture_s,release:control.release_s,outposts:control.outpost_pair_rate_per_s,bases:control.base_pair_rate_per_s}};
  },
};
