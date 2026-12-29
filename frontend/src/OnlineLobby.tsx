import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight,Check,Copy,Crown,Link2,LoaderCircle,LockKeyhole,LogOut,Video,WifiOff} from 'lucide-react';
import {TEAM_STRATEGIES,wholeTeam,type OnlineLobbyProps,type OnlineRoom,type OnlineSeat,type Tactic,type TeamStrategy} from './onlineTypes';
import {ROLE_NAMES,type Role,type TeamId} from './types';
import {CLOUD_LOBBY,invitationCode,invitationURL} from './onlineConnection';
import {RobotThumb} from './RobotThumb';
import {useRenderQuality} from './renderQuality';
import './onlineLobby.css';

const teams:TeamId[]=['red','blue'];
const teamName={red:'红方',blue:'蓝方'};
const tactics:Tactic[]=['balanced','assault','guard'];

function Connect({standalone,initialName,endpoint,onConnect,onResume,onCancel,status,resumable,error}:OnlineLobbyProps){
  const [name,setName]=useState(initialName);
  const [server,setServer]=useState(endpoint);
  const [code,setCode]=useState(()=>standalone?invitationCode(location.hash):'');
  // Somebody who followed an invitation came to join, so that comes first.
  const [invited]=useState(()=>!!code);
  const waiting=status!=='idle';
  const validCode=/^[A-Z0-9]{6}$/.test(code);
  const join=()=>{
    if(!waiting&&name.trim()&&validCode)onConnect(server.trim(),name.trim(),code);
  };
  const createButton=<button type="button" className={`ol-create ${validCode?'':'solid'}`} disabled={!name.trim()} onClick={()=>onConnect(server.trim(),name.trim())}>创建房间</button>;
  const joinRow=<div className="ol-join">
    <input className="num" aria-label="房间码" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="6 位房间码" value={code} onChange={e=>setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6))}/>
    <button type="submit" className={validCode?'solid':''} disabled={!validCode||!name.trim()}>加入房间</button>
  </div>;
  return <div className="ol-connect">
    <form className="ol-form" onSubmit={event=>{event.preventDefault();join();}}>
      <h1>在线对战</h1>
      <p>{standalone&&validCode?'房间码已经填好，写上昵称就能加入。':'开一个房间，把房间码发给朋友。空位和掉线的席位由策略接管。'}</p>
      <label className="field">玩家昵称
        <input autoComplete="nickname" placeholder="输入昵称，最多 16 个字" value={name} maxLength={16} disabled={waiting} onChange={e=>setName(e.target.value)}/>
      </label>
      {!standalone&&<label className="field">服务器地址
        <input type="text" inputMode="url" spellCheck={false} autoCapitalize="none" placeholder={`默认本站，${location.host}`} title="留空就连接本站。也可以填朋友自建的服务器" value={server} disabled={waiting} onChange={e=>setServer(e.target.value)}/>
      </label>}
      {waiting?<div className="ol-wait" role="status"><LoaderCircle className="ol-spin" size={18}/>{status==='reconnecting'?'正在重连房间…':'正在连接…'}<button type="button" onClick={onCancel}>取消</button></div>:<>
        {resumable&&<div className="ol-resume"><button type="button" onClick={onResume}>重连上次房间</button><button type="button" className="ghost" onClick={onCancel}>忘记</button></div>}
        {invited?<>{joinRow}{createButton}</>:<>{createButton}{joinRow}</>}
      </>}
      {error&&<p className="note bad" role="alert">{error}</p>}
      {!standalone&&<a className="ol-cloud" href={CLOUD_LOBBY} target="_blank" rel="noopener noreferrer"><span>打开云端大厅<small>朋友不在同一个网络时用，会在浏览器里打开</small></span><ArrowUpRight size={18}/></a>}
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
  return <div className="ol-code"><small>房间码</small><span className="num">{code}</span>
    <button className="icon-button" aria-label="复制房间码" title={copied==='code'?'已复制':'复制房间码'} onClick={()=>copy('code')}>{copied==='code'?<Check size={17}/>:<Copy size={17}/>}<span className="sr" aria-live="polite">{copied==='code'?'房间码已复制':''}</span></button>
    <button aria-label="复制邀请链接" onClick={()=>copy('link')}>{copied==='link'?<Check size={16}/>:<Link2 size={16}/>}<span aria-live="polite">{copied==='link'?'链接已复制':'复制邀请链接'}</span></button>
    {manual&&<input readOnly aria-label="手动复制邀请" ref={output} value={manual} onClick={e=>e.currentTarget.select()}/>}
  </div>;
}

type LobbyProps=OnlineLobbyProps&{recording:{enabled:boolean|null;ask:()=>void}};
type RoomProps=LobbyProps&{room:OnlineRoom};
function Team({team,room,models,me,onCommand,disabled,portraits}:{team:TeamId;disabled:boolean;portraits:boolean}&Pick<RoomProps,'room'|'me'|'models'|'onCommand'>){
  const seats=room.seats.filter(s=>s.team===team);
  const taken=seats.filter(s=>s.owner).length;
  const seated=room.seats.some(s=>s.owner===me);
  const byId=new Map(models.map(m=>[m.id,m]));
  const aircraft=seats.find(s=>byId.get(s.model)?.role==='aerial');
  const host=room.host===me;
  const strategy=room.teamStrategies?.[team];
  const whole=wholeTeam(strategy);
  const automatic=whole?'整队':'策略卡';
  function row(seat:OnlineSeat){
    const {slot,owner,open,tactic}=seat;
    const model=byId.get(seat.model);
    const aerial=model?.role==='aerial';
    const player=room.players.find(p=>p.id===owner);
    const mine=owner===me;
    const hostControls=!owner&&host;
    const editable=!whole&&(mine||hostControls)&&!disabled;
    const label=`${teamName[team]}${slot} 号`;
    const configure=(values:Partial<Pick<OnlineSeat,'model'|'tactic'|'open'>>)=>onCommand({type:'configure',team,slot,...values});
    return <li key={slot} className={`ol-seat${mine?' mine':''}`} aria-label={label}>
      <div className={mine?`ol-number bars on ${team}`:'ol-number'}><b className="num">{slot}</b><small>{model&&ROLE_NAMES[model.role as Role]}</small></div>
      <RobotThumb asset={portraits?model?.asset:undefined} team={team}/>
      {whole?<div className="ol-loadout ol-fixed" title={`${whole.name} 使用固定阵容`}>
        <div className="ol-fixed-model"><LockKeyhole size={12}/><b className="num">{seat.model}</b><span>{model?.name}</span></div>
        <span className="ol-duty">{whole.duties[slot]}</span>
      </div>:<div className="ol-loadout">
        <select aria-label={`${label}型号`} title={model?.name} disabled={!editable} value={seat.model} onChange={e=>{
          const model=Number(e.target.value);
          const air=byId.get(model)?.role==='aerial';
          configure({model,...(air!==aerial?{open:!air}:{})});
        }}>
          {models.map(m=><option key={m.id} value={m.id} disabled={m.role==='aerial'&&(!!owner||!!aircraft&&aircraft!==seat)}>{m.name}</option>)}
        </select>
        <label className="ol-tactic" title={owner?'断线后使用的策略卡':'无人驾驶时使用的策略卡'}>
          <select aria-label={`${label}预置策略卡`} disabled={!editable} value={tactic} onChange={e=>configure({tactic:e.target.value as Tactic})}>
            {tactics.map(t=><option key={t} value={t}>{model?.tactics[t]}</option>)}
          </select>
        </label>
      </div>}
      {owner?<div className="ol-owner">
        <b translate="no" title={player?.name}>{owner===room.host&&<Crown size={13} aria-label="房主"/>}<span translate="no">{player?.name}</span>{mine&&<em>我</em>}</b>
        <small className={!player?.connected?'offline':player.ready?'ready':''}>{!player?.connected?'等待重连':player.ready?'已准备':'未准备'}</small>
      </div>:aerial?<div className="ol-lock">{whole?'整队托管':'仅限策略卡'}</div>:hostControls?
        <div className="ol-toggle seg" role="group" aria-label={`${label}控制方式`}>
          <button disabled={disabled} aria-pressed={open} onClick={()=>{if(!open)configure({open:true});}}>真人</button>
          <button disabled={disabled} aria-pressed={!open} onClick={()=>{if(open)configure({open:false});}}>{automatic}</button>
        </div>:
        <div className="ol-lock">{open?'真人空位':whole?'整队托管':automatic}</div>}
      <div className="ol-seat-action">
        {mine?<button className="ghost" disabled={disabled} aria-label={`让出${label}`} onClick={()=>onCommand({type:'release'})}>让出</button>:
          !owner&&open&&!aerial&&<button className={`ol-claim ${seated?'ghost':''}`} disabled={disabled} aria-label={`${seated?'换到':'加入'}${label}`} onClick={()=>onCommand({type:'claim',team,slot})}>{seated?'换位':'加入'}</button>}
      </div>
    </li>;
  }
  return <section className={`ol-team ${team}`}>
    <div className="ol-team-head">
      <h2>{teamName[team]}</h2>
      {strategy&&<label className={`ol-strategy${whole?' whole':''}`}
        title={host?'整队使用固定机型，切回单机策略卡可恢复自选阵容':'指挥方式由房主选择'}>
        <select aria-label={`${teamName[team]}指挥方式`} disabled={!host||disabled} value={strategy}
          onChange={e=>onCommand({type:'team_strategy',team,strategy:e.target.value as TeamStrategy})}>
          <option value="cards">单机策略卡</option>
          {Object.entries(TEAM_STRATEGIES).map(([key,item])=><option key={key} value={key}>{item.name}，整队</option>)}
        </select>
      </label>}
      <small>{taken} 名真人，{seats.length-taken} {whole?'台托管':'张策略卡'}</small>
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
  const commanded=teams.some(t=>wholeTeam(room.teamStrategies?.[t]));
  const guidance=commanded?'整队策略统一指挥本队空位和断线席位，真人可接管地面机器人。'
    :room.teamStrategies?'房主可为红蓝双方分别选择整队策略或单机卡，空位和断线席位自动托管。'
    :'空位和断线席位由各自的策略卡托管。每队最多一台空中机器人。';
  const canStart=(owners.size>0||commanded)&&ready===owners.size&&!warming;
  const loading=room.phase==='loading';
  const disabled=status!=='connected'||room.phase!=='lobby';
  // Portraits reuse the downloads of the field warm-up, so they wait until it has finished.
  const [portraits,setPortraits]=useState(false),quality=useRenderQuality();
  useEffect(()=>{if(!room.assetProgress&&quality!=='performance')setPortraits(true);},[room.assetProgress,quality]);
  return <div className="ol-room">
    <div className="ol-head">
      <RoomCode code={room.code} endpoint={props.endpoint}/>
      <div className="ol-host">房主 <b translate={host?"yes":"no"}>{host?'我':room.players.find(p=>p.id===room.host)?.name}</b></div>
      <button className="ghost" onClick={onLeave}><LogOut size={16}/>离开房间</button>
    </div>
    {status!=='connected'&&<div className="ol-alert note warn" role="status"><WifiOff size={17}/>{status==='idle'?<>连接已断开<button onClick={onResume}>重新连接</button></>:'连接已断开，正在重连…'}</div>}
    {error&&<div className="ol-error note bad" role="alert">{error}</div>}
    <div className="ol-rosters">
      {teams.map(team=><Team key={team} team={team} room={room} me={me} models={props.models} onCommand={onCommand} disabled={disabled} portraits={portraits}/>)}
    </div>
    <div className="ol-notes">
      <p>{guidance}调整阵容后，全员需重新准备。</p>
      <div>观战 <b className="num">{spectators.length}</b>{spectators.map(p=><span translate={p.id===me?"yes":"no"} key={p.id} title={p.name}>{p.id===me?'我':p.name}</span>)}</div>
    </div>
    <div className="ol-actions">
      <div className="ol-self">
        <b>{mine?`${teamName[mine.team]} ${mine.slot} 号`:'正在观战'}</b>
        <span>{mine?(self?.ready?'已准备，等待开赛':`${self?.name}，准备好就点「准备」`):available?'点「加入」驾驶一台地面机器人':host?'想自己上场，把一个空位设为「真人」':'暂时没有可加入的席位'}</span>
      </div>
      {loading?<div role="status" className="ol-loading"><LoaderCircle className="ol-spin" size={18}/>正在准备比赛…</div>:<>
        {room.engineLoading?<span className="ol-loading" role="status"><LoaderCircle className="ol-spin" size={16}/>加载仿真和策略中…</span>:
          room.assetProgress?<span className="ol-loading" role="status"><LoaderCircle className="ol-spin" size={16}/>加载场地和机体 <b className="num">{room.assetProgress.done} / {room.assetProgress.total}</b></span>:
          <span className="ol-count" aria-live="polite">{owners.size?<><b className="num">{ready} / {owners.size}</b> 已准备</>:commanded?'全员观战，可直接开赛':'至少一名真人加入后可开赛'}</span>}
        <button className="oa-record-option ghost" aria-label="本局录像" aria-pressed={!!props.recording.enabled} disabled={disabled}
          title="仅录制本机画面，自动下载 WebM，不上传" onClick={props.recording.ask}>
          <Video size={16}/>录像{props.recording.enabled?'：开':props.recording.enabled===null&&(mine||host)?'：待选':'：关'}
        </button>
        {mine&&<button disabled={disabled||warming} className={self?.ready?'':'solid'} onClick={()=>onCommand({type:'ready'})}>{self?.ready?'取消准备':'准备'}</button>}
        {host&&<button disabled={!canStart||disabled} className="go" onClick={()=>onCommand({type:'start'})}>开始比赛</button>}
      </>}
    </div>
  </div>;
}

export function OnlineLobby(props:LobbyProps){
  return <main className="ol-lobby">
    {props.room?<Room {...props} room={props.room}/>:<Connect {...props}/>}
  </main>;
}
