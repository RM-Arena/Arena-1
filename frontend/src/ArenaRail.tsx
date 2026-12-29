import type {ReactNode} from 'react';
import {Activity,Radio,Maximize2,SlidersHorizontal,Video,Disc,X} from 'lucide-react';

export type ArenaPanel='command'|'setup'|'data'|'camera'|'capture';
const TOOLS=[['setup','本局','本局设置',SlidersHorizontal],['command','指挥','战术指挥',Radio],['data','数据','比赛数据',Activity],['camera','镜头','镜头与画质',Video],['capture','录制','录制与回放文件',Disc]] as const;

// The command tool is available only in a match with a commander. One panel is open at a time and
// it takes its own column, so it never covers the field or the scoreboard.
export function ArenaRail({panel,onPanel,onFullscreen,children,command=false}:{command?:boolean;panel:ArenaPanel|null;onPanel:(panel:ArenaPanel|null)=>void;onFullscreen:()=>void;children:ReactNode}){
  const tools=TOOLS.filter(([id])=>id!=='command'||command);
  const open=tools.find(([id])=>id===panel);
  return <>
    {open&&<aside className={`arena-panel panel-${panel}`} id="arena-panel" aria-label={open[2]} onKeyDown={e=>{if(e.key==='Escape'){onPanel(null);document.querySelector<HTMLElement>(`[data-panel=${panel}]`)?.focus();}}}><header><h2>{open[2]}</h2><button className="icon-button" aria-label="收起面板" onClick={()=>onPanel(null)}><X size={18}/></button></header><div className="arena-panel-body">{children}</div></aside>}
    <div className="arena-rail" role="toolbar" aria-label="对战工具" aria-orientation="vertical">
      {tools.map(([id,label,title,Icon])=><button key={id} data-panel={id} className={`bars ${panel===id?'on':''}`} aria-label={title} title={title} aria-expanded={panel===id} aria-controls="arena-panel" onClick={()=>onPanel(panel===id?null:id)}><Icon size={19}/><span>{label}</span></button>)}
      <button className="rail-full" aria-label="全屏观战" title="全屏观战 (F)" onClick={onFullscreen}><Maximize2 size={18}/><span>全屏</span></button>
    </div>
  </>;
}
