export interface RuneLightTarget {
  arm:number;
  hit?:boolean;
  lit?:boolean;
  last_hit_at?:number|null;
  last_hit_valid?:boolean;
}
export interface RuneLightState {
  status:string;
  mode?:string;
  rounds?:number;
  pair_deadline?:number;
  active_until?:number;
  activated_arms?:number[];
  lit?:number[];
  targets?:RuneLightTarget[];
}

// Figures 5-18 through 5-22 use different lamps for a pending target, a
// completed small-rune arm, a large-rune round, and the final activation.
// Large mode can select the same arm again, so its history is not a mask.
export function runePanel(state:RuneLightState,arm:number,time:number){
  const active=runeActive(state,time);
  const running=state.status==='activating';
  const target=state.targets?.find(t=>t.arm===arm);
  const lit=running&&!!(target?.lit||state.lit?.includes(arm));
  const confirm=running&&state.mode!=='large'&&!lit&&!!(target?.hit||state.activated_arms?.includes(arm));
  const completed=(state.rounds??0)+((state.pair_deadline??0)>0?1:0);
  const progress=active||confirm||(running&&state.mode==='large'&&arm<completed);
  const last=target?.last_hit_at;
  const elapsed=last==null?Infinity:time-last;
  const flash=elapsed>=0&&elapsed<.16?(1-elapsed/.16)**2:0;
  return {lit,confirm,progress,active,flash,valid:!!target?.last_hit_valid};
}
export type RuneArmLight='off'|'target'|'hit'|'impact'|'active';
export const RUNE_IMPACT_SECONDS=.35;

export function runeActive(state:RuneLightState,time:number){
  return state.status==='active'&&(state.active_until===undefined||time<state.active_until);
}

// Authoritative match time keeps hit feedback correct during pause, speed changes and seeking.
export function runeArmLight(state:RuneLightState,arm:number,time:number):RuneArmLight {
  if(runeActive(state,time))return 'active';
  const target=state.targets?.find(t=>t.arm===arm);
  const at=target?.last_hit_at;
  if(at!==undefined&&at!==null&&time>=at&&time-at<RUNE_IMPACT_SECONDS)
    return target?.last_hit_valid?'hit':'impact';
  if(state.status!=='activating')return 'off';
  if(target?.lit||state.lit?.includes(arm))return 'target';
  if(target?.hit||state.activated_arms?.includes(arm))return 'hit';
  return 'off';
}
