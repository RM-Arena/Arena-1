import {Check,Coins,Power} from 'lucide-react';
import type {CSSProperties} from 'react';
import type {Robot} from './types';
import './pilot.css';

/**
 * The pilot's respawn card, laid out like the referee client's: a title with the countdown, the
 * free-revive bar, and the two ways back side by side — buy the revive now, or take the free one
 * when the bar fills. A red-carded chassis never returns, so it gets its own wording instead of a
 * countdown that would never finish.
 */
export function RespawnPanel({robot,respawnLeft,respawnShare,gold,reviveCost,freePicked=false,onBuy,onFree}:{
  robot:Robot;respawnLeft:number;respawnShare:number;gold:number;reviveCost:number;freePicked?:boolean;
  onBuy:()=>void;onFree:()=>void;
}){
  const penalised=!!robot.red_card;
  const seconds=Math.max(0,respawnLeft);
  const share=Math.min(1,Math.max(0,respawnShare));
  return <div className={`pilot-respawn team-${robot.team}${penalised?' penalised':''}`} role="status"
    data-respawn-panel={robot.team} aria-label={penalised?'已判罚离场':'等待复活'}>
    <div className="respawn-head">
      {/* The dot doubles as a second progress readout, so the card reads at a glance from either end. */}
      <i className="respawn-ring" aria-hidden="true" style={{'--respawn-progress':`${Math.round(share*360)}deg`} as CSSProperties}/>
      <strong>{penalised?'判罚离场':'复活中'}</strong>
      <em className="num">{penalised?'红牌':seconds>0?`${seconds}s`:'返场中'}</em>
    </div>
    {penalised
      ? <div className="respawn-tips">
          <p>这台机器人被红牌罚下，本局不能再上场。</p>
          <p>按 P 打开驾驶面板，退出后可以换一台仍在场的机器人。</p>
        </div>
      : <>
        <div className={`respawn-bar${freePicked?' chosen':''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(share*100)} title={`免费复活进度 ${Math.round(share*100)}%`}>
          <i style={{width:`${share*100}%`}}/>
        </div>
        <div className="respawn-choice">
          <button className={`bars respawn-free${freePicked?' picked':''}`} aria-pressed={freePicked} aria-keyshortcuts="Y" onClick={onFree}>
            <span>{freePicked?<Check size={15}/>:<Power size={15}/>}<b>免费复活</b><kbd>Y</kbd></span>
            <small>读条结束后返场，血量 10%</small>
          </button>
          <button className="respawn-buy" disabled={gold<reviveCost} onClick={onBuy}
            aria-label={gold<reviveCost?`金币不足：立即复活需 ${reviveCost} 金币`:`花费 ${reviveCost} 金币立即复活`}>
            <span><Coins size={15}/><b>{gold<reviveCost?`${reviveCost} 金币不足`:`${reviveCost} 金币`}</b></span>
            <small>立即返场，血量 100%</small>
          </button>
        </div>
        <details className="respawn-tips"><summary>复活规则</summary>
          <p>两种方式都保留等级与经验，次数不限。</p>
          <p>免费复活后 30 秒无敌并处于虚弱，回己方补给区、基地或完全控制的前哨站增益卡解除，无敌至少保留到复活后 10 秒。</p>
          <p>金币复活后虚弱且无敌 3 秒，4 秒内功率上限翻倍，不超过 200 W。费用 = ROUNDUP(已进行分钟数)×80 + 等级×20。</p>
        </details>
      </>}
  </div>;
}
