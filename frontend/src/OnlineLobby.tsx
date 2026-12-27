import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Bot,Check,ChevronDown,Copy,Link2,Crown,Eye,Gamepad2,Globe,LoaderCircle,LockKeyhole,LogOut,Network,Play,Plus,RotateCcw,UserRound,Video,WifiOff} from 'lucide-react';
import {ASTRA_STRATEGY,type OnlineLobbyProps,type OnlineRoom,type OnlineSeat,type Tactic,type TeamStrategy} from './onlineTypes';
import {ROLE_NAMES,type Role,type TeamId} from './types';
import {CLOUD_LOBBY,invitationCode,invitationURL} from './onlineConnection';
import './onlineLobby.css';

const teams:TeamId[]=['red','blue'];
const teamName={red:'红方',blue:'蓝方'};
const tactics:Tactic[]=['balanced','assault','guard'];
const astraDuties:Record<number,string>={
  1:'装配 · 机动炮击',3:'夺前哨 · 突袭基地',4:'前压支援 · 回防中区',6:'无人机协同突击',7:'机动增援',
};

function Connect({standalone,initialName,endpoint,onConnect,onResume,onCancel,status,resumable,error}:OnlineLobbyProps){
  const [name,setName]=useState(initialName);
  const [server,setServer]=useState(endpoint);
  const [code,setCode]=useState(()=>standalone?invitationCode(location.hash):'');
  const waiting=status!=='idle';
  const validCode=/^[A-Z0-9]{6}$/.test(code);
  const join=()=>{
    if(!waiting&&name.trim()&&validCode)onConnect(server.trim(),name.trim(),code);
  };
  return <div className="ol-connect">
    <section className="ol-photo">
      <span className="ol-kicker">RMUC 2027 · 5V5</span>
      <h1>在线对战</h1>
      <p>用房间码邀请好友，选择红方或蓝方上场。<br/>空位和断线席位由整队策略或单机卡接管。</p>
      {!standalone&&<a className="ol-cloud" href={CLOUD_LOBBY} target="_blank" rel="noopener noreferrer">
        <Globe size={17}/>打开云端大厅<ArrowRight size={16}/>
      </a>}
    </section>
    <form className="ol-form" onSubmit={event=>{event.preventDefault();join();}}>
      <h2>{standalone?'对战大厅':'本地与自建服务器'}</h2>
      <label>玩家昵称
        <span className="ol-input"><UserRound size={17}/><input autoComplete="nickname" placeholder="输入昵称，最多 16 个字" value={name} maxLength={16} disabled={waiting} onChange={e=>setName(e.target.value)}/></span>
      </label>
      {!standalone&&<><label>服务器地址
        <span className="ol-input"><Globe size={17}/><input type="text" inputMode="url" spellCheck={false} autoCapitalize="none" placeholder={`默认本站 · ${location.host}`} value={server} disabled={waiting} onChange={e=>setServer(e.target.value)}/></span>
      </label>
      <p className="ol-help">留空连接本站。云端房间请从「打开云端大厅」进入。</p></>}
      {standalone&&<p className="ol-help">{validCode?'已填入房间码，输入昵称即可加入。':'和朋友打开同一网址，由一人创建房间。'}</p>}
      {waiting?<div className="ol-resume" role="status"><LoaderCircle className="ol-spin" size={16}/>{status==='reconnecting'?'正在重连房间…':'正在连接…'}<button type="button" onClick={onCancel}>取消</button></div>:<>
        {resumable&&<div className="ol-resume">
          <button type="button" onClick={onResume}><RotateCcw size={15}/>重连上次房间</button>
          <button type="button" onClick={onCancel}>忘记</button>
        </div>}
        <button type="button" className="ol-primary" disabled={!name.trim()} onClick={()=>onConnect(server.trim(),name.trim())}><Plus size={17}/>创建房间</button>
        <div className="ol-divider">或输入房间码</div>
        <div className="ol-join">
          <input aria-label="房间码" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="6 位字母或数字" value={code} onChange={e=>setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6))}/>
          <button type="submit" disabled={!validCode||!name.trim()}>加入房间<ArrowRight size={16}/></button>
        </div>
      </>}
      {error&&<p className="ol-error" role="alert">{error}</p>}
    </form>
  </div>;
}

function RoomCode({code,endpoint}:{code:string;endpoint:string}){
  const [copied,setCopied]=useState<'code'|'link'|null>(null);
  const [manual,setManual]=useState('');
  const output=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!copied)return;
    const timer=window.setTimeout(()=>setCopied(null),1800);
    return ()=>window.clearTimeout(timer);
  },[copied]);
  useEffect(()=>{if(manual)output.current?.select();},[manual]);
  async function copy(kind:'link'|'code'){
    const text=kind==='code'?code:invitationURL(endpoint,code);
    try{await navigator.clipboard.writeText(text);setCopied(kind);setManual('');}
    catch{setManual(text);}
  }
  return <div className="ol-code">房间码<span>{code}</span>
    <button aria-label="复制房间码" title="复制房间码" onClick={()=>copy('code')}>{copied==='code'?<Check size={15}/>:<Copy size={15}/>}<span aria-live="polite">{copied==='code'?'已复制':'复制'}</span></button>
    <button aria-label="复制邀请链接" title="复制邀请链接" onClick={()=>copy('link')}>{copied==='link'?<Check size={15}/>:<Link2 size={15}/>}<span aria-live="polite">{copied==='link'?'已复制':'复制邀请链接'}</span></button>
    {manual&&<input readOnly aria-label="手动复制邀请" ref={output} value={manual} onClick={e=>e.currentTarget.select()}/>}
  </div>;
}

type LobbyProps=OnlineLobbyProps&{recording:{enabled:boolean|null;ask:()=>void}};
type RoomProps=LobbyProps&{room:OnlineRoom};
function Team({team,room,models,me,onCommand,disabled}:{team:TeamId;disabled:boolean}&Pick<RoomProps,'room'|'me'|'models'|'onCommand'>){
  const seats=room.seats.filter(s=>s.team===team);
  const taken=seats.filter(s=>s.owner).length;
  const seated=room.seats.some(s=>s.owner===me);
  const byId=new Map(models.map(m=>[m.id,m]));
  const aircraft=seats.find(s=>byId.get(s.model)?.role==='aerial');
  const host=room.host===me;
  const strategy=room.teamStrategies?.[team];
  const astra=strategy===ASTRA_STRATEGY;
  const automatic=astra?'整队':'策略卡';
  function row(seat:OnlineSeat){
    const {slot,owner,open,tactic}=seat;
    const model=byId.get(seat.model);
    const aerial=model?.role==='aerial';
    const player=room.players.find(p=>p.id===owner);
    const mine=owner===me;
    const hostControls=!owner&&host;
    const editable=!astra&&(mine||hostControls)&&!disabled;
    const label=`${teamName[team]}${slot} 号`;
    const configure=(values:Partial<Pick<OnlineSeat,'model'|'tactic'|'open'>>)=>onCommand({type:'configure',team,slot,...values});
    return <li key={slot} className={`ol-seat${mine?' mine':''}`} aria-label={label}>
      <div className="ol-number"><b>{String(slot).padStart(2,'0')}</b>{model&&ROLE_NAMES[model.role as Role]}</div>
      {astra?<div className="ol-loadout ol-fixed" title="Astra Persistent 使用固定阵容">
        <div className="ol-fixed-model"><LockKeyhole size={12}/><b>{seat.model}</b><span>{model?.name}</span></div>
        <span className="ol-duty">{astraDuties[slot]}</span>
      </div>:<div className="ol-loadout">
        <label title={model?.name}>
          <select aria-label={`${label}型号`} disabled={!editable} value={seat.model} onChange={e=>{
            const model=Number(e.target.value);
            const air=byId.get(model)?.role==='aerial';
            configure({model,...(air!==aerial?{open:!air}:{})});
          }}>
            {models.map(m=><option key={m.id} value={m.id} disabled={m.role==='aerial'&&(!!owner||!!aircraft&&aircraft!==seat)}>{m.name}</option>)}
          </select>
          {editable&&<ChevronDown size={14}/>}
        </label>
        <label className="ol-tactic" title={owner?'断线后使用的策略卡':'无人驾驶时使用的策略卡'}>
          <Bot size={15}/>
          <select aria-label={`${label}预置策略卡`} disabled={!editable} value={tactic} onChange={e=>configure({tactic:e.target.value as Tactic})}>
            {tactics.map(t=><option key={t} value={t}>{model?.tactics[t]}</option>)}
          </select>
          {editable&&<ChevronDown size={14}/>}
        </label>
      </div>}
      {owner?<div className="ol-owner">
        <b title={player?.name}>{owner===room.host&&<Crown size={13}/>}<span>{player?.name}</span>{mine&&<em>我</em>}</b>
        <small className={!player?.connected?'offline':player.ready?'ready':''}>{!player?.connected?'等待重连':player.ready?'已准备':'未准备'}</small>
      </div>:aerial?<div className="ol-lock"><Bot size={15}/>{astra?'整队托管':'空中仅限策略卡'}</div>:hostControls?
        <div className="ol-toggle" role="group" aria-label={`${label}控制方式`}>
          <button disabled={disabled} aria-pressed={open} onClick={()=>{if(!open)configure({open:true});}}>真人</button>
          <button disabled={disabled} aria-pressed={!open} onClick={()=>{if(open)configure({open:false});}}>{automatic}</button>
        </div>:
        <div className="ol-lock">{open?<><Gamepad2 size={15}/>真人空位</>:<><Bot size={15}/>{astra?'整队托管':automatic}</>}</div>}
      <div className="ol-seat-action">
        {mine?<button disabled={disabled} aria-label={`让出${label}`} onClick={()=>onCommand({type:'release'})}>让出</button>:
          !owner&&open&&!aerial&&<button className="ol-claim" disabled={disabled} aria-label={`${seated?'换到':'加入'}${label}`} onClick={()=>onCommand({type:'claim',team,slot})}>{seated?'换位':'加入'}</button>}
      </div>
    </li>;
  }
  return <section className={`ol-team ${team}`}>
    <div className="ol-team-head">
      <h2>{teamName[team]}</h2>
      {strategy?<label className={`ol-strategy${astra?' astra':''}`}
        title={host?'整队使用固定机型，切回单机策略卡可恢复自选阵容':'指挥方式由房主选择'}>
        {astra?<Network size={15}/>:<Bot size={16}/>}
        <select aria-label={`${teamName[team]}指挥方式`} disabled={!host||disabled} value={strategy}
          onChange={e=>onCommand({type:'team_strategy',team,strategy:e.target.value as TeamStrategy})}>
          <option value="cards">单机策略卡</option>
          <option value={ASTRA_STRATEGY}>Astra Persistent · 整队</option>
        </select>
        {host&&<ChevronDown size={15}/>}
      </label>:<span>{team.toUpperCase()} TEAM</span>}
      <small>{taken} 名真人 · {seats.length-taken} {astra?'台托管':'张策略卡'}</small>
    </div>
    <ol>{seats.map(row)}</ol>
  </section>;
}

function Room(props:RoomProps){
  const {room,me,status,error,onCommand,onLeave,onResume}=props;
  const host=room.host===me;
  const self=room.players.find(p=>p.id===me);
  const mine=room.seats.find(s=>s.owner===me);
  const owners=new Set(room.seats.map(s=>s.owner).filter(Boolean));
  const ready=room.players.filter(p=>owners.has(p.id)&&p.ready&&p.connected).length;
  const spectators=room.players.filter(p=>!owners.has(p.id)&&p.connected);
  const available=room.seats.some(s=>s.open&&!s.owner);
  const warming=room.engineLoading||!!room.assetProgress;
  const hasAstra=teams.some(t=>room.teamStrategies?.[t]===ASTRA_STRATEGY);
  const guidance=hasAstra?'Astra 统一指挥本队空位和断线席位，真人可接管地面机器人。'
    :room.teamStrategies?'房主可为红蓝双方分别选择整队策略或单机卡，空位和断线席位自动托管。'
    :'空位和断线席位由各自的策略卡托管。每队最多一台空中机器人。';
  const canStart=(owners.size>0||hasAstra)&&ready===owners.size&&!warming;
  const loading=room.phase==='loading';
  const disabled=status!=='connected'||room.phase!=='lobby';
  return <div className="ol-room">
    <div className="ol-head">
      <RoomCode code={room.code} endpoint={props.endpoint}/>
      <span className="ol-kicker">RMUC 2027 · 5V5</span>
      <div className="ol-host"><Crown size={15}/>房主 <b>{host?'我':room.players.find(p=>p.id===room.host)?.name}</b></div>
      <button onClick={onLeave}><LogOut size={15}/>离开房间</button>
    </div>
    {status!=='connected'&&<div className="ol-alert" role="status"><WifiOff size={16}/>{status==='idle'?<>连接已断开<button onClick={onResume}>重新连接</button></>:'连接已断开，正在重连…'}</div>}
    {error&&<div className="ol-error" role="alert">{error}</div>}
    <div className="ol-rosters">
      {teams.map(team=><Team key={team} team={team} room={room} me={me} models={props.models} onCommand={onCommand} disabled={disabled}/>)}
    </div>
    <div className="ol-notes">
      <p>{guidance}调整阵容后，全员需重新准备。</p>
      <div><Eye size={15}/>观战 {spectators.length}{spectators.map(p=><span key={p.id} title={p.name}>{p.id===me?'我':p.name}</span>)}</div>
    </div>
    <div className="ol-actions">
      <div className="ol-self">
        <b>{self?.name}</b>
        <span>{mine?`${teamName[mine.team]} ${mine.slot} 号 · ${self?.ready?'已准备':'未准备'}`:available?'正在观战，点击「加入」驾驶一台地面机器人':host?'正在观战，可将空位设为「真人」':'正在观战，暂无可加入的席位'}</span>
      </div>
      {loading?<div role="status" className="ol-loading"><LoaderCircle className="ol-spin" size={18}/>正在准备比赛…</div>:<>
        {room.engineLoading?<span className="ol-loading" role="status"><LoaderCircle className="ol-spin" size={16}/>加载仿真和策略中…</span>:
          room.assetProgress?<span className="ol-loading" role="status"><LoaderCircle className="ol-spin" size={16}/>加载场地和机体 {room.assetProgress.done} / {room.assetProgress.total}</span>:
          <span className="ol-count" aria-live="polite">{owners.size?`${ready} / ${owners.size} 已准备`:hasAstra?'全员观战，可直接开赛':'至少一名真人加入后可开赛'}</span>}
        <button className="oa-record-option" aria-label="本局录像" aria-pressed={!!props.recording.enabled} disabled={disabled}
          title="仅录制本机画面，自动下载 WebM，不上传" onClick={props.recording.ask}>
          <Video size={15}/>本局录像 · {props.recording.enabled?'开':props.recording.enabled===null&&(mine||host)?'待选':'关'}
        </button>
        {mine&&<button disabled={disabled||warming} className={self?.ready?'':'ol-primary'} onClick={()=>onCommand({type:'ready'})}>{!self?.ready&&<Check size={16}/>}{self?.ready?'取消准备':'准备'}</button>}
        {host&&<button disabled={!canStart||disabled} className="ol-primary" onClick={()=>onCommand({type:'start'})}><Play size={15} fill="currentColor"/>开始比赛</button>}
      </>}
    </div>
  </div>;
}

export function OnlineLobby(props:LobbyProps){
  return <main className="ol-lobby">
    {props.room?<Room {...props} room={props.room}/>:<Connect {...props}/>}
  </main>;
}
