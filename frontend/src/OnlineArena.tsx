import {QualitySelect} from './renderQuality';
import {Component,Suspense,useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {ArrowLeft,Gamepad2,LogOut,Maximize2,Minimize2,Radio,Volume2,VolumeX,WifiOff,X} from 'lucide-react';
import {useGLTF} from '@react-three/drei';
import {OnlineLobby} from './OnlineLobby';
import {UsageGuide} from './UsageGuide';
import {useOnlineConnection,type OpenConnection} from './onlineConnection';
import {useOnlineRecording} from './onlineRecording';
import {ASTRA_STRATEGY} from './onlineTypes';
import {ArenaScene} from './ArenaScene';
import {JointTelemetry} from './JointTelemetry';
import {DefaultViewButton,useSpectatorCamera} from './DefaultView';
import {PlayerCockpit} from './pilot';
import {MiniMap} from './broadcast';
import {ArenaAudio,clock} from './media';
import {audibleEvents} from './audioPlaylist';
import type {Frame,PilotView,TeamId} from './types';
import './onlineArena.css';

const none=()=>{};
const names={red:'红方',blue:'蓝方'};

// Use the same loader/cache as the field. Limit parallel downloads so the
// browser has connections left for joining, room updates and live inputs.
function WarmAsset({url,onLoad}:{url:string;onLoad:(url:string)=>void}){
  useGLTF(url);
  useEffect(()=>onLoad(url),[url,onLoad]);
  return null;
}
class AssetBoundary extends Component<{url:string;children:ReactNode},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){
    if(!this.state.failed)return this.props.children;
    return <button className="oa-warning" onClick={()=>{
      useGLTF.clear(this.props.url);
      this.setState({failed:false});
    }}>场地资源加载失败，点击重试</button>;
  }
}

function Score({frame,team}:{frame:Frame;team:TeamId}){
  const base=frame.bases[team];
  return <div className={'oa-score '+team}>
    <b>{names[team]}</b><span>基地 <strong>{Math.ceil(base.hp)}</strong></span>
    <span>控制度 <strong>{Math.floor(frame.teams[team].control??0)}</strong></span>
    <i style={{width:(100*Math.max(0,base.hp)/base.max_hp)+'%'}}/>
  </div>;
}

export function OnlineArena({onBack,sharedAudio,muted=false,openConnection}:{openConnection?:OpenConnection;onBack?:()=>void;sharedAudio?:ArenaAudio;muted?:boolean}){
  const audio=useMemo(()=>sharedAudio??new ArenaAudio({fieldOnly:true}),[sharedAudio]);
  const [sound,setSound]=useState(!muted);
  const c=useOnlineConnection(f=>{
    if(sound){for(const event of audibleEvents(f.events))audio.play(event);}
  },!onBack,openConnection);
  const {status,me,room,frame,opening,feed,onLeave,onCommand,sendInput}=c;
  const [panel,setPanel]=useState(false),[handedOff,setHandedOff]=useState(false);
  const {camera,setCamera,home,homeRevision,onOrbitStart,away}=useSpectatorCamera();
  const [selected,setSelected]=useState('red-1'),[fullscreen,setFullscreen]=useState(false);
  const watchRobot=useCallback((robot:string)=>{setSelected(robot);setCamera('follow');},[setCamera]);
  const [confirmLeave,setConfirmLeave]=useState(false);
  const container=useRef<HTMLDivElement|null>(null),view=useRef<PilotView|null>(null);
  const seat=room?.seats.find(s=>s.owner===me);
  const id=seat?`${seat.team}-${seat.slot}`:null;
  const astra=seat&&room?.teamStrategies?.[seat.team]===ASTRA_STRATEGY;
  const backup=astra?'Astra':'策略卡';
  const pilotLabel=handedOff?(astra?'Astra 托管':'策略托管'):seat?.manual?'驾驶中':'已入席';
  const connected=status==='connected',playing=room?.phase==='playing',finished=room?.phase==='finished';
  // The room clock is authoritative. Many snapshots, including a reconnect,
  // may contain the same second. Never play catch-up pips for a late viewer.
  const lastCount=useRef({round:'',second:Infinity});
  useEffect(()=>{
    if(!room||!connected||!(room.phase==='countdown'||room.phase==='playing'))return;
    const round=room.code+'/'+room.round;
    const old=lastCount.current;
    const second=room.phase==='playing'?0:Math.ceil(room.countdown);
    if(round===old.round&&second>=old.second)return;
    lastCount.current={round,second};
    if(sound&&(second>0||(round===old.round&&old.second===1)))audio.countdown(second);
  },[audio,connected,room?.code,room?.round,room?.phase,room?.countdown,sound]);
  const inGame=room&&opening&&frame&&(playing||finished||room.phase==='countdown');
  const recording=useOnlineRecording({room,me,connected,audio,sound,feed,inGame:!!inGame,
    finished:frame?.status==='finished',onCommand});
  const driving=id&&playing&&frame?.status==='running'&&connected&&!handedOff&&!confirmLeave;
  const focus=id??selected;
  useEffect(()=>{home();setSelected('red-1');},[room?.code,room?.round,home]);
  // Load only the current roster, while players are still choosing seats.
  const lineup=room?.seats.map(s=>s.model).join(',');
  const required=useMemo(()=>{
    if(!lineup)return [];
    const wanted=new Set(lineup.split(',').map(Number));
    const urls=new Set(['map-rmuc2027','base-2027','outpost-2027','rune-2027','tech-core-ch4v2','energy-unit-ch4']
      .map(name=>'/assets/'+name+'.glb'));
    for(const model of c.models)if(wanted.has(model.id)&&/^\/assets\/robot-[a-z0-9-]+\.glb$/i.test(model.asset)){
      urls.add(model.asset);
      if(model.role==='aerial')urls.add(model.asset.replace('/robot-','/drone-'));
    }
    return [...urls];
  },[lineup,c.models]);
  const [loaded,setLoaded]=useState(()=>new Set<string>());
  const assetLoaded=useCallback((url:string)=>{
    setLoaded(old=>old.has(url)?old:new Set(old).add(url));
  },[]);
  const pending=room?.phase==='lobby'?required.filter(url=>!loaded.has(url)):[];
  const lobby=room&&pending.length?{...room,assetProgress:{done:required.length-pending.length,total:required.length}}:room;

  useEffect(()=>{
    if(sharedAudio)return;
    const unlock=()=>{if(sound&&(!audio.enabled||audio.context?.state==='suspended'))void audio.enable().catch(()=>setSound(false));};
    window.addEventListener('pointerdown',unlock);
    return()=>window.removeEventListener('pointerdown',unlock);
  },[audio,sharedAudio,sound]);
  useEffect(()=>{
    if(!sound)audio.disable();
    else if(!audio.enabled)void audio.enable().catch(()=>setSound(false));
  },[audio,sharedAudio,sound]);
  useEffect(()=>()=>{
    audio.field(null);
    if(!sharedAudio)audio.dispose();
    else if(muted)audio.disable();
    else if(!audio.enabled)void audio.enable().catch(none);
  },[audio,sharedAudio,muted]);
  useEffect(()=>{
    if(!playing||!connected)audio.field(null);
    if(!playing){setPanel(false);setHandedOff(false);setConfirmLeave(false);}
  },[playing,connected,audio]);
  useEffect(()=>{
    const changed=()=>setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange',changed);
    return()=>document.removeEventListener('fullscreenchange',changed);
  },[]);
  const toggleFullscreen=useCallback(()=>{
    if(document.fullscreenElement)void document.exitFullscreen();
    else void container.current?.requestFullscreen?.().catch(()=>c.setError('请允许浏览器进入全屏'));
  },[c.setError]);
  const [guide,setGuide]=useState(false);
  useEffect(()=>{if(inGame)setGuide(false);},[inGame]);
  useEffect(()=>{
    if(driving||confirmLeave||(!inGame&&!guide))return;
    const onKey=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.repeat||e.metaKey||e.ctrlKey||e.altKey)return;
      if(guide&&e.key==='Escape'){setGuide(false);return;}
      const target=e.target as HTMLElement|null;
      if(!inGame||target?.closest('input,textarea,select,[contenteditable="true"],dialog,[role="dialog"]'))return;
      if(!id&&e.key==='1'){e.preventDefault();home();return;}
      if(e.key.toLowerCase()!=='f')return;
      e.preventDefault();toggleFullscreen();
    };
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[inGame,driving,confirmLeave,guide,toggleFullscreen,id,home]);
  const leave=()=>{
    if(document.fullscreenElement)void document.exitFullscreen();
    document.exitPointerLock?.();setConfirmLeave(false);onLeave();
  };
  return <div className="oa-shell" ref={container}>
    {pending.slice(0,room?.engineLoading?1:2).map(url=>
      <AssetBoundary key={url} url={url}><Suspense fallback={null}>
        <WarmAsset url={url} onLoad={assetLoaded}/>
      </Suspense></AssetBoundary>)}
    <header className="oa-bar">
      {!room&&onBack&&<button onClick={()=>{onLeave();onBack();}}><ArrowLeft size={16}/>主页</button>}
      <div className="oa-brand"><img src="/brand/arena-1.png" alt=""/>ARENA-1 <span>在线对战</span></div>
      {inGame&&<div className="oa-identity">
        <span>{room.code}</span>
        {seat?<strong className={seat.team}>{names[seat.team]} {seat.slot} 号 · {pilotLabel}</strong>:<strong>观战</strong>}
        {room.seats.filter(s=>s.owner&&!s.manual&&s.owner!==me&&playing).map(s=>
          <small key={s.owner}>{names[s.team]} {s.slot} 号托管</small>)}
      </div>}
      {recording.status}
      <QualitySelect compact/>
      {!inGame&&<button type="button" className="oa-guide-link" onClick={()=>setGuide(true)}>使用说明</button>}
      <span className={'oa-status '+status}>{connected?<Radio size={15}/>:status==='reconnecting'?<WifiOff size={15}/>:null}
        {connected?'已连接':status==='reconnecting'?'正在重连':status==='connecting'?'正在连接':'RMUC 2027'}</span>
      <button title={sound?'关闭声音':'开启声音'} onClick={()=>setSound(v=>!v)}>{sound?<Volume2 size={16}/>:<VolumeX size={16}/>}</button>
      {inGame&&<>
        {driving&&<button onClick={()=>setPanel(p=>!p)}><Gamepad2 size={16}/>驾驶菜单 P</button>}
        <button title={fullscreen?'退出全屏':'全屏'} aria-label={fullscreen?'退出全屏':'全屏'} onClick={toggleFullscreen}>{fullscreen?<Minimize2 size={16}/>:<Maximize2 size={16}/>}{!fullscreen&&!driving&&<span>按 F 全屏</span>}</button>
        <button onClick={()=>{if(finished)leave();else{setPanel(false);setConfirmLeave(true);}}}><LogOut size={15}/>离开房间</button>
      </>}
    </header>
    {inGame?<div id="viewport" className={`viewport oa-field ${driving?'pilot-active':''} ${panel?'pilot-panel-open':''} ${seat?'pilot-team-'+seat.team:''}`}
      data-phase={room.phase} data-tick={frame.tick} data-seat={id??'spectator'} onContextMenu={e=>e.preventDefault()}>
      <ArenaScene key={room.round} frame={opening} feed={feed} mode={id?'fpv':camera} selected={focus} homeRevision={homeRevision} onOrbitStart={onOrbitStart}
        lockFpv={!!id} pilot={id} onCanvas={recording.onCanvas} onRender={recording.onRender} onSelect={id?none:watchRobot} audio={audio}/>
      {!id&&playing&&connected&&away&&!confirmLeave&&<DefaultViewButton onReset={home}/>}
      {!id&&playing&&connected&&camera==='follow'&&!confirmLeave&&
        <JointTelemetry robot={frame.robots.find(r=>r.id===focus)}/>}
      <div className="oa-scores"><Score team="red" frame={frame}/><time>{clock(frame.remaining)}</time><Score team="blue" frame={frame}/></div>
      <div className="oa-map"><MiniMap frame={frame} selected={focus}/></div>
      {driving&&<PlayerCockpit frame={frame} liveFeed={feed} active={id} view={view} paused={false} open={panel}
        onOpen={setPanel} onEngage={none} onRelease={()=>{setPanel(false);setHandedOff(true);}}
        sendInput={sendInput} onError={c.setError} camera="fpv" fullscreen={fullscreen} onFullscreen={toggleFullscreen}/>}
      {room.phase==='countdown'&&<div className="oa-over">
        <span>{seat?`${names[seat.team]} ${seat.slot} 号 · 点击画面锁定鼠标`:'观战席'}</span>
        <strong>{room.countdown}</strong>
        <span>{seat?'WASD 移动 · 鼠标瞄准 · 左键开火 · P 驾驶菜单':'比赛即将开始'}</span>
        {room.teamStrategies&&<span>
          红方 · {room.teamStrategies.red===ASTRA_STRATEGY?'Astra Persistent':'单机策略卡'}
          {'　/　'}蓝方 · {room.teamStrategies.blue===ASTRA_STRATEGY?'Astra Persistent':'单机策略卡'}
        </span>}
      </div>}
      {handedOff&&connected&&playing&&<button className="oa-retake" onClick={()=>setHandedOff(false)}><Gamepad2 size={18}/>回到驾驶席</button>}
      {finished&&frame.status==='finished'&&<div className="oa-over oa-final">
        <span>第 {room.round} 局 · 比赛结束</span>
        <strong>{frame.winner?names[frame.winner]+'胜利':'平局'}</strong>
        <p>控制度　{Math.floor(frame.teams.red.control??0)}　/　{Math.floor(frame.teams.blue.control??0)}</p>
        {room.host===me?<button onClick={()=>onCommand({type:'reset'})}>返回房间</button>:<span>等待房主返回房间</span>}
      </div>}
      {!connected&&<div className="oa-over"><WifiOff size={30}/>连接中断，正在重连{seat?` · ${backup} 将自动接管`:''}
        <button onClick={leave}>退出重连</button></div>}
      {confirmLeave&&<div className="oa-over" role="dialog" aria-label="确认离开">
        <h2>离开房间？</h2><span>{seat?`离开后由 ${backup} 接管，本局无法再次加入。`:'本局开始后无法再次加入。'}</span>
        <div><button onClick={()=>setConfirmLeave(false)}>取消</button> <button onClick={leave}>确认离开</button></div>
      </div>}
      {c.error&&<button className="oa-warning" role="alert" onClick={()=>c.setError('')}>{c.error}<X size={14}/></button>}
    </div>:<OnlineLobby {...c} onCommand={recording.command} recording={recording} room={lobby} standalone={!onBack} onBack={onBack??none}/>}
    {recording.modal}
    {guide&&!inGame&&<UsageGuide online backLabel="返回大厅" onHome={()=>setGuide(false)}/>}
  </div>;
}
