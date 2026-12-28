import {RotateCw,Trophy} from 'lucide-react';
import {strategyDisplayName} from './strategyIdentity';
import {MODE_LABELS,type Standing} from './types';
import './leaderboard.css';

export function Leaderboard({standings,onRefresh,onBattle}:{standings:Standing[];onRefresh:()=>void;onBattle:()=>void}){
  const top=standings[0]?.rating??0,floor=Math.min(...standings.map(s=>s.rating));
  return <main className="page ranks-page">
    <div className="page-head"><div><h1>排行榜</h1><p>每个策略版本单独累计 Elo。手动结束的比赛和运行出错的比赛不计分。</p></div>
      <div className="page-actions"><button onClick={onRefresh}><RotateCw size={16}/>刷新</button></div></div>
    {standings.length?<ol className="ranks">{standings.map((s,i)=><li key={s.identity} className={i<3?'podium':''}>
      <b className="rank-place num">{i+1}</b>
      <div className="rank-name"><strong>{strategyDisplayName(s)}</strong><small>{MODE_LABELS[s.mode]}，版本 {s.version.slice(0,8)}</small></div>
      <div className="rank-record"><span><b className="num">{s.wins}</b>胜</span><span><b className="num">{s.losses}</b>负</span><span><b className="num">{s.draws}</b>平</span></div>
      <div className="rank-rate"><b className="num">{Math.round(s.wins/Math.max(1,s.games)*100)}<small>%</small></b><span>胜率，{s.games} 场</span></div>
      <div className="rank-elo"><b className="num">{Math.round(s.rating)}</b><i className="meter" style={{'--v':top>floor?(s.rating-floor)/(top-floor)*.9+.1:1} as React.CSSProperties}/></div>
    </li>)}</ol>:<div className="empty"><Trophy size={34}/><p>还没有排名。两份不同的策略打完一场有效比赛后，这里开始累计。</p><button className="solid" onClick={onBattle}>去打一场</button></div>}
  </main>;
}
