import {strategyDisplayName} from './strategyIdentity';
import {useCallback,useEffect,useMemo,useRef,useState,type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {ArrowRight} from 'lucide-react';
import {ROLE_NAMES,SEASON_LABELS,SEASON_SLOTS,type CatalogEntry,type RobotHardware,type Season,type Standing} from './types';
import {HeroStage} from './HeroStage';
import './home.css';
export type ArenaMode='standard'|'deck';

type Mode={id:string;title:string;brief:string;cta:string;run:()=>void};
const ROLE_ORDER=['heavy','hero','engineer','infantry','sentry','aerial'];
const CHASSIS:Record<string,string>={mecanum:'麦克纳姆轮',swerve:'舵轮',omni:'全向轮',wheel_legged:'双轮足',quadrotor:'多旋翼',hangar:'固定机库'};

// The home page has one job: pick a mode and go. Everything else lives in the header.
export function Home({models,cards,season,standings=[],live,onBattle,onOnline,onRankings,onWatch,busy}:{models:Record<string,RobotHardware>;cards:Record<string,CatalogEntry>;season:Season;standings?:Standing[];live?:{red:string;blue:string}|null;onBattle:(mode:ArenaMode)=>void;onOnline:()=>void;onRankings:()=>void;onWatch:()=>void;busy:boolean}){
  const champion=standings[0],size=SEASON_SLOTS[season].length;
  const modes=useMemo<Mode[]>(()=>[
    {id:'rm',title:'RM 对战',brief:`标准赛制，${SEASON_LABELS[season]} ${size}V${size}，七分钟决出胜负。红蓝双方各带一套策略上场。`,cta:'准备对战',run:()=>onBattle('standard')},
    {id:'free',title:'自由对战',brief:`任意型号，任意数量，两边可以不对等。${Object.keys(cards).length?`现有 ${Object.keys(cards).length} 份单机策略可用。`:''}`,cta:'组建阵容',run:()=>onBattle('deck')},
    {id:'online',title:'在线对战',brief:'开一个房间，把房间码发给朋友。空位和掉线的席位由策略接管。',cta:'进入大厅',run:onOnline},
  ],[cards,season,size,onBattle,onOnline]);
  const [active,setActive]=useState(0),buttons=useRef<(HTMLButtonElement|null)[]>([]);
  const units=useMemo(()=>Object.values(models).sort((a,b)=>ROLE_ORDER.indexOf(a.role)-ROLE_ORDER.indexOf(b.role)||a.slot-b.slot),[models]);
  const [unitIndex,setUnitIndex]=useState<number|null>(null);
  const initial=Math.max(0,units.findIndex(u=>u.slot===2731)),shown=unitIndex??initial,unit=units[shown];
  const cycle=useCallback((step:number)=>{if(units.length)setUnitIndex(i=>((i??initial)+step+units.length)%units.length);},[initial,units]);
  // Arrow keys drive the menu and the robots like a console main menu; Enter starts the highlighted mode.
  const focusItem=(index:number)=>{const next=(index+modes.length)%modes.length;setActive(next);buttons.current[next]?.focus();};
  useEffect(()=>{const onKey=(e:KeyboardEvent)=>{const t=e.target as HTMLElement|null;if(e.metaKey||e.ctrlKey||e.altKey||t?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]'))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();cycle(e.key==='ArrowLeft'?-1:1);}
    else if((e.key==='ArrowDown'||e.key==='ArrowUp')&&!t?.closest('.home-menu')){e.preventDefault();buttons.current[active]?.focus();}
    else if(e.key==='Enter'&&(t===document.body||!t)){e.preventDefault();modes[active].run();}};
    window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[active,cycle,modes]);
  function onMenuKey(e:ReactKeyboardEvent){if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();e.stopPropagation();focusItem(active+(e.key==='ArrowDown'?1:-1));}else if(e.key==='Home'||e.key==='End'){e.preventDefault();focusItem(e.key==='Home'?0:modes.length-1);}}
  const mode=modes[active];
  const facts=unit?[
    {label:'生命值',value:unit.initial_stats?.hp||'—'},
    {label:unit.drone?'单机速度':'速度',value:(unit.speed_reference_mps||0).toFixed(1),unit:'m/s'},
    {label:'热量上限',value:unit.initial_stats?.max_heat||'—'},
    {label:unit.drone?'机库电池':'电池',value:Math.round(unit.battery_wh||0),unit:'Wh'},
    {label:'整机',value:unit.mass_kg.toFixed(1),unit:'kg'},
  ]:[];
  const [code,...rest]=unit?unit.name.split(/\s+/):[''],named=rest.length>0;
  return <main className="home-page">
    {unit?<HeroStage model={unit} count={units.length} index={shown} onCycle={cycle}/>:<div className="hero-stage empty"/>}
    <div className="home-command">
      <h1 className="sr">Arena-1</h1>
      <nav className="home-menu" aria-label="对战模式" onKeyDown={onMenuKey}>
        {modes.map((m,i)=><button key={m.id} ref={el=>{buttons.current[i]=el;}} className={`home-menu-item bars ${i===active?'active':''}`} aria-describedby={i===active?'home-brief':undefined} onMouseEnter={()=>setActive(i)} onFocus={()=>setActive(i)} onClick={m.run}>{m.title}</button>)}
      </nav>
      <p className="home-brief" id="home-brief" aria-live="polite">{mode.brief}</p>
      <div className="home-go">
        <button className="go" onClick={mode.run}>{mode.cta}<kbd aria-hidden="true">ENTER</kbd></button>
        {busy&&<button className="home-live line" onClick={onWatch}><i/>观战进行中的比赛<ArrowRight size={16}/>{live&&<span className="sr">{live.red} 对 {live.blue}</span>}</button>}
      </div>
    </div>
    {unit&&<div className="home-unit" key={unit.slot} aria-live="polite">
      <div className="home-unit-name"><h2>{named?<><b className="num">{code}</b>{rest.join(' ')}</>:unit.name}</h2><p>{ROLE_NAMES[unit.role]}，{CHASSIS[unit.chassis_type]||unit.chassis_type}。{unit.focus}</p></div>
      <dl>{facts.map(f=><div key={f.label}><dt>{f.label}</dt><dd className="num">{f.value}{f.unit&&<small>{f.unit}</small>}</dd></div>)}</dl>
    </div>}
    {champion&&<button className="home-champion ghost" onClick={onRankings}>榜首 <b>{strategyDisplayName(champion)}</b><span className="num">{Math.round(champion.rating)}</span></button>}
  </main>;
}
