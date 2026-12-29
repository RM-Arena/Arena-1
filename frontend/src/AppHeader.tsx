import {useEffect,useState} from 'react';
import {BookOpen,Menu,SlidersHorizontal,X} from 'lucide-react';
import {LanguageSwitch} from './LanguageSwitch';
import {AudioControls} from './AudioControls';
import './shell.css';

export type AppPage='home'|'training'|'arena'|'gallery'|'history'|'leaderboard'|'settings'|'guide'|'online';

// Places are words in reading order of use; tools (settings, guide, sound) are icons on the right.
export function AppHeader({page,battle,connected,version,sound,volume,onNavigate,onToggle,onVolume}:{page:AppPage;battle:string;connected:boolean;version:string;sound:boolean;volume:number;onNavigate:(page:AppPage)=>void;onToggle:()=>void;onVolume:(value:number)=>void}){
  const [open,setOpen]=useState(false);
  useEffect(()=>setOpen(false),[page]);
  useEffect(()=>{if(!open)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false);};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close);},[open]);
  const places:[AppPage,string][]=[['home','主页'],['arena',battle],['training','训练'],['gallery','策略库'],['history','比赛与回放'],['leaderboard','排行榜']];
  const tools=[['settings','战场设置',SlidersHorizontal],['guide','使用说明',BookOpen]] as const;
  return <header className={`app-header ${page==='home'?'over':''}`}>
    <a className="brand bars on" href="/" aria-label="Arena-1 主页" onClick={e=>{e.preventDefault();onNavigate('home');}}>ARENA<em>-1</em></a>
    <nav className={`app-nav ${open?'open':''}`} aria-label="主导航" id="app-nav">
      {places.map(([id,label])=><button key={id} className={`bars ${page===id?'active':''}`} aria-current={page===id?'page':undefined} onClick={()=>onNavigate(id)}>{label}</button>)}
    </nav>
    <div className="app-tools">
      <LanguageSwitch/>
      {tools.map(([id,label,Icon])=><button key={id} className={`icon-button ${page===id?'active':''}`} aria-label={label} title={label} aria-current={page===id?'page':undefined} onClick={()=>onNavigate(id)}><Icon size={18}/></button>)}
      <AudioControls sound={sound} volume={volume} onToggle={onToggle} onVolume={onVolume}/>
      <div className={`connection ${connected?'online':''}`} title={`${connected?'仿真服务已连接':'正在连接仿真服务'} · v${version}`}><i/><span>{connected?'WebSocket 已连接':'正在连接'}</span><b>{version}</b></div>
    </div>
    <button className="icon-button nav-toggle" aria-label={open?'收起菜单':'展开菜单'} aria-expanded={open} aria-controls="app-nav" onClick={()=>setOpen(v=>!v)}>{open?<X size={20}/>:<Menu size={20}/>}</button>
  </header>;
}
