import {useEffect,useState,type CSSProperties} from 'react';
import type {Frame,Metadata,Robot,RobotHardware,Standing,TeamId} from './types';
import {MODE_LABELS,frameSeason} from './types';
import {TEAM_LABEL,TEAMS,nickname,other,robotName,verdict,type MatchStats,type Mvp} from './matchStats';
import {ROLE_NAMES} from './types';
import {CLIP_SECONDS,clipClock,clipRole,clipStar,type HighlightClip} from './highlights';
import {Stage,TeamCrest,teamName} from './broadcast';
import {LineupIntro} from './LineupIntro';
import type {IntroCut} from './intro';

const fmt=(n:number)=>Math.round(n).toLocaleString('en-US');
// One beat of the highlight reel: five seconds is long enough for the overlay to land and the
// camera to show both sides of the exchange, and short enough for three beats to stay tight.
const HIGHLIGHT_SECONDS=5;

// ---------------------------------------------------------------- pre-match
// Rule 6.4 self-check, shown as the lineup intro, followed by the 6.5 five-second countdown.
export function Prematch({stage,remaining,duration,offset=0,frame,metadata,standings,images,models,free,paused,replay,onCut,onSkip}:{stage:'self_check'|'countdown';remaining:number;duration:number;offset?:number;frame:Frame;metadata:Metadata|null;standings:Standing[];images:Record<string,string>;models?:Record<string,RobotHardware>;free:boolean;paused:boolean;replay?:boolean;onCut:(cut:IntroCut)=>void;onSkip:()=>void}){
  const n=Math.max(1,Math.ceil(remaining-1e-6));
  // The countdown is the last five seconds of the walk-on and it is never skipped: the match clock,
  // the starting BGM and the "比赛开始" flash are all cued off it.
  if(stage==='countdown')return <Stage className="cer-countdown"><div className="cd-shade"/>
    <div key={n} className="cd-plate"><i className="tube red"/><b>{n}</b><i className="tube blue"/></div>
    <p className="cd-caption">比赛即将开始</p></Stage>;
  return <LineupIntro frame={frame} metadata={metadata} standings={standings} images={images} models={models} duration={duration} remaining={remaining} offset={offset} free={free} paused={paused} replay={replay} onCut={onCut} onSkip={onSkip}/>;
}

// The countdown's plate opens: its two bars leave for the edges of the picture and the word stands between them.
export function StartFlash(){return <Stage className="cer-start"><div className="start-shade"/><i className="tube red"/><i className="tube blue"/><div className="start-text">比赛开始</div></Stage>;}

// ---------------------------------------------------------------- victory
// The winner's two bars strike like cold tubes in the middle of the field, then part and leave the word between them.
export function Victory({frame}:{frame:Frame}){
  const w=frame.winner,title=w?`${TEAM_LABEL[w]}胜利`:'双方平局',{headline}=verdict(frame);
  return <Stage className={`cer-victory ${w||'draw'}`}>
    <div className="vic-shade"/>
    <i className={`tube left ${w||'red'}`}/><i className={`tube right ${w||'blue'}`}/>
    <div className="vic-title">{title}</div>
    {headline!==title&&<div className="vic-reason">{headline}</div>}
  </Stage>;
}

// ---------------------------------------------------------------- results
// One line of the comparison: both figures sit beside the label and their bars grow outwards. The trailing figure
// is dimmed, so the column of bright numbers is the answer.
function Duel({label,values,text,max,lead=false}:{label:string;values:Record<TeamId,number>;text?:(t:TeamId)=>string;max?:Record<TeamId,number>;lead?:boolean}){
  const top=Math.max(1e-6,values.red,values.blue),fill=(t:TeamId)=>({'--v':Math.max(0,Math.min(1,values[t]/(max?.[t]||top)))} as CSSProperties);
  const figure=(t:TeamId)=><td className={values[t]<values[other(t)]?'less':''}>{text?text(t):fmt(values[t])}</td>;
  return <tr className={lead?'lead':''}><td className="res-bar red" style={fill('red')}/>{figure('red')}<th scope="row">{label}</th>{figure('blue')}<td className="res-bar blue" style={fill('blue')}/></tr>;
}

export function Results({frame,metadata,stats,onNext,onClose,auto,paused=false}:{paused?:boolean;frame:Frame;metadata:Metadata|null;stats:MatchStats;images:Record<string,string>;onNext:()=>void;onClose:()=>void;auto:boolean}){
  const v=verdict(frame),w=frame.winner,title=w?`${TEAM_LABEL[w]}胜利`:frame.reason==='stopped'?v.headline:'双方平局';
  const [left,setLeft]=useState(auto?10:0);
  useEffect(()=>{if(!auto||paused)return;const id=window.setInterval(()=>setLeft(n=>Math.max(0,n-1)),1000);return()=>window.clearInterval(id);},[auto,paused]);
  useEffect(()=>{if(auto&&left===0)onNext();},[auto,left,onNext]);
  const each=(f:(t:TeamId)=>number)=>({red:f('red'),blue:f('blue')}),tally=stats.teams;
  const dmg=(t:TeamId)=>(frame.teams[t] as {attack_damage?:number}).attack_damage??frame.teams[t].score,maxAssembly=(t:TeamId)=>{const a=tally[t].assemblies.map((n,i)=>n?i+1:0);return Math.max(0,...a);};
  return <Stage className={`cer-results ${w||'draw'}`}>
    {TEAMS.map(t=><i key={t} className={`tube ${t} ${w===t?'won':w?'lost':''}`}/>)}
    <header className="res-head">
      {TEAMS.map(t=><div key={t} className={`res-team ${t}`}><TeamCrest metadata={metadata} team={t} size={96}/><div><h3>{teamName(metadata,t)}</h3><small>{metadata?MODE_LABELS[metadata.teams[t].mode]:TEAM_LABEL[t]}</small></div></div>)}
      <div className="res-verdict"><div><b className={w==='red'?'':'less'}>{w==='red'?1:0}</b><h2>{title}</h2><b className={w==='blue'?'':'less'}>{w==='blue'?1:0}</b></div>
        {v.headline!==title&&<strong>{v.headline}</strong>}<p>{v.detail}</p></div>
    </header>
    <table className="res-table"><tbody>
      <Duel lead label="基地血量" values={each(t=>Math.ceil(Math.max(0,frame.bases[t].hp)))} max={each(t=>frame.bases[t].max_hp)}/>
      {frameSeason(frame)==='2027'&&<Duel lead label="累计控制度" values={each(t=>Math.floor(frame.teams[t].control??0))}/>}
      <Duel lead label="总伤害" values={each(t=>Math.round(dmg(t)))}/>
      <Duel lead label="击毁机器人" values={each(t=>frame.teams[t].kills)}/>
      <Duel label="前哨站血量" values={each(t=>Math.ceil(Math.max(0,frame.outposts?.[t]?.hp??0)))} text={t=>frame.outposts?.[t]?fmt(Math.ceil(Math.max(0,frame.outposts[t].hp))):'–'} max={each(t=>frame.outposts?.[t]?.max_hp??1)}/>
      <Duel label="击毁前哨站" values={each(t=>tally[other(t)].outpostsLost)}/>
      <Duel label="经济总量" values={each(t=>Math.round(tally[t].economy))}/>
      <Duel label="大 / 小弹丸" values={each(t=>tally[t].shots42*10+tally[t].shots17)} text={t=>`${tally[t].shots42} / ${tally[t].shots17}`}/>
      <Duel label="大 / 小能量机关" values={each(t=>tally[t].runes.large*2+tally[t].runes.small)} text={t=>`${tally[t].runes.large} / ${tally[t].runes.small}`}/>
      <Duel label="最高装配难度" values={each(maxAssembly)} max={{red:4,blue:4}} text={t=>maxAssembly(t)?String(maxAssembly(t)):'–'}/>
      <Duel label="最高等级" values={each(t=>tally[t].levelMax)} max={{red:10,blue:10}}/>
    </tbody></table>
    <footer className="res-actions"><button className="solid" onClick={onNext}>查看对局高光{left>0&&<span>{left}</span>}</button><button onClick={onClose}>回到战场</button></footer>
  </Stage>;
}

// ---------------------------------------------------------------- highlights
// The reel is played back from the match's own replay file, so what a viewer sees is the real
// engagement — the same frame stream the broadcast used — with a broadcast-style lower third on top.
const damageLabel=(clip:HighlightClip)=>clip.kind==='siege'||clip.kind==='air'?'建筑伤害':clip.kind==='output'?'峰值伤害':'本段伤害';
export function HighlightHud({clips,index,frame,side,onDone}:{clips:HighlightClip[];index:number;frame:Frame|null;side:'output'|'input';onDone:()=>void}){
  const clip=clips[Math.min(index,clips.length-1)];
  if(!clip)return null;
  const star=frame?clipStar(clip,frame.robots):null;
  const rival=frame&&clip.rival?frame.robots.find(r=>r.id===clip.rival)??null:null;
  const victims=frame?clip.victims.map(id=>frame.robots.find(r=>r.id===id)).filter(Boolean) as Robot[]:[];
  const receiving=clip.rival
    ?rival?`${TEAM_LABEL[rival.team]} ${rival.slot} 号${ROLE_NAMES[rival.role]}`:`${clip.rival.startsWith('red')?'红方':'蓝方'} ${clip.rival.split('-')[1]??''} 号`
    :clip.rivalTeam?`${TEAM_LABEL[clip.rivalTeam]}建筑`:'';
  const team=star?.team??frame?.winner??'red';
  return <div className={`hl-hud ${team}`} aria-live="polite">
    <div key={clip.key} className="hl-card">
      <p className="hl-reel">对局高光<b>{index+1} / {clips.length}</b><span>{clipClock(clip.time)}</span><span className={`hl-side ${side}`}>{side==='input'?'承受视角':'输出视角'}</span></p>
      <div className="hl-main">{star&&<b className="hl-slot">{star.slot}</b>}<div><h2>{clip.title}</h2><p>{clip.caption}</p></div></div>
      <dl className="hl-facts">
        {star&&<div><dt>输出</dt><dd>{TEAM_LABEL[star.team]} {star.slot} 号{clipRole(clip,frame!.robots)}</dd></div>}
        {receiving&&<div><dt>承受</dt><dd>{receiving}</dd></div>}
        <div><dt>{damageLabel(clip)}</dt><dd className="num">{Math.round(clip.damage)}</dd></div>
        <div><dt>击毁</dt><dd className="num">{victims.length}{victims.length>0&&<small>{victims.map(v=>`${v.slot} 号`).join('、')}</small>}</dd></div>
      </dl>
      <div className="hl-track" aria-hidden>{clips.map((c,i)=><i key={c.key} className={i<index?'done':''}>{i===index&&<u style={{animationDuration:`${CLIP_SECONDS}s`}}/>}</i>)}</div>
    </div>
    <button className="hl-hud-skip" onClick={onDone}>跳过高光</button>
  </div>;
}

// A robot in front of its own armour plate at room size: two light bars and its number between them. The MVP card
// and the still highlight cards share the picture.
function RobotPlate({slot,image}:{slot?:number;image?:string}){
  return <div className="plate-scene"><i className="tube left"/><i className="tube right"/>{slot!==undefined&&<b>{slot}</b>}{image&&<img src={image} alt=""/>}</div>;
}

// Fallback when the server kept no replay file for the match: the same beats as full-frame cards.
export function Highlights({clips,frame,images,onDone}:{clips:HighlightClip[];frame:Frame;metadata:Metadata|null;images:Record<string,string>;onDone:()=>void}){
  const [index,setIndex]=useState(0),[elapsed,setElapsed]=useState(0);
  const clip=clips[Math.min(index,clips.length-1)];
  const star=clip?clipStar(clip,frame.robots):null;
  const image=star?images[`${star.model_asset}|${star.team}|showcase`]:undefined;
  // One beat per clip, then hand the field back. The last clip ends the reel on its own.
  useEffect(()=>{
    if(!clip)return;
    setElapsed(0);
    const started=performance.now();let frameId=0;
    const tick=()=>{
      const u=Math.min(1,(performance.now()-started)/(HIGHLIGHT_SECONDS*1000));
      setElapsed(u);
      if(u<1){frameId=requestAnimationFrame(tick);}
      else if(index+1<clips.length)setIndex(index+1);
      else onDone();
    };
    frameId=requestAnimationFrame(tick);
    return()=>cancelAnimationFrame(frameId);
  },[clip?.key,index,clips.length,onDone]);
  if(!clip)return <Stage className="cer-highlight empty">
    <div className="hl-empty">
      <h2>本局没有留下可用的高光素材</h2>
      <p>对局太短，或没有发生交火。高光只从裁判事件里剪，不会凭空补镜头。</p>
      <button className="solid" onClick={onDone}>回到战场</button>
    </div>
  </Stage>;
  const team=star?.team??(frame.winner??'red');
  const victims=clip.victims.map(id=>frame.robots.find(r=>r.id===id)).filter(Boolean) as Robot[];
  const rival=clip.rival?frame.robots.find(r=>r.id===clip.rival)??null:null;
  // Show the unit that took the damage even when it survived; destroyed receivers are already in
  // `victims`, so the same robot is not carded twice.
  const receivers=rival&&!clip.victims.includes(rival.id)?[...victims,rival]:victims;
  const receiver=rival?`${rival.slot} 号`:clip.rival?`${clip.rival.split('-')[1]??''} 号`:clip.rivalTeam?`${TEAM_LABEL[clip.rivalTeam]}建筑`:'';
  return <Stage className={`cer-highlight ${team} ${clip.kind}`}>
    <div key={clip.key} className="hl-cut">
      <RobotPlate slot={star?.slot} image={image}/>
      <section className="plate-side">
        <p className="hl-reel">对局高光<b>{index+1} / {clips.length}</b><span>{clipClock(clip.time)}</span></p>
        <h2>{clip.title}</h2><p className="hl-caption">{clip.caption}</p>
        {star&&<p className="hl-who">{TEAM_LABEL[star.team]} {star.slot} 号{clipRole(clip,frame.robots)}<small>{star.design_name||robotName(star)}</small></p>}
        <dl className="plate-lines">
          <div><dt>{damageLabel(clip)}</dt><dd>{Math.round(clip.damage)}</dd></div>
          <div><dt>击毁</dt><dd>{clip.victims.length}</dd></div>
          {receiver&&<div><dt>承受方</dt><dd className="text">{receiver}</dd></div>}
        </dl>
        {receivers.length>0&&<div className="hl-victims">{receivers.map(v=><span key={v.id} className={v.team} title={`${TEAM_LABEL[v.team]} ${v.slot} 号${ROLE_NAMES[v.role]}，承受方`}>
          {images[`${v.model_asset}|${v.team}`]&&<img src={images[`${v.model_asset}|${v.team}`]} alt=""/>}<b>{v.slot}</b><small>{ROLE_NAMES[v.role]}</small></span>)}</div>}
      </section>
    </div>
    <div className="hl-track" aria-hidden>{clips.map((c,i)=><i key={c.key} className={i<index?'done':''}>{i===index&&<u style={{transform:`scaleX(${elapsed})`}}/>}</i>)}</div>
    <button className="cer-skip" onClick={onDone}>跳过高光</button>
  </Stage>;
}

// ---------------------------------------------------------------- MVP
export function MvpCard({mvp,metadata,image,onBack,onClose}:{mvp:Mvp;metadata:Metadata|null;image?:string;onBack:()=>void;onClose:()=>void}){
  const r:Robot=mvp.robot,team=r.team,{code,name}=nickname(r);
  return <Stage className={`cer-mvp ${team}`}>
    <RobotPlate slot={r.slot} image={image}/>
    <section className="plate-side">
      <div className="mvp-team"><TeamCrest metadata={metadata} team={team} size={64}/><div><h3>{teamName(metadata,team)}</h3>{metadata&&<small>{MODE_LABELS[metadata.teams[team].mode]}，版本 {metadata.teams[team].version.slice(0,10)}</small>}</div></div>
      <b className="mvp-word">MVP</b>
      <h2>{name}</h2><p className="hl-who">{TEAM_LABEL[team]} {r.slot} 号{robotName(r)}{code&&<b>{code}</b>}</p>
      <dl className="plate-lines">{mvp.lines.map(l=>{const level=/^Lv\.(\d+)$/.exec(l.value),unit=level?'级':l.unit;return <div key={l.label}><dt>{l.label}</dt><dd>{level?level[1]:l.value}{unit&&<small>{unit}</small>}</dd></div>;})}</dl>
      {mvp.note&&<p className="plate-note">{mvp.note.replace(/^\*/,'')}</p>}
    </section>
    <footer className="res-actions"><button className="solid" onClick={onBack}>返回数据面板</button><button onClick={onClose}>回到战场</button></footer>
  </Stage>;
}
