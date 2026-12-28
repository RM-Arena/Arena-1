import type {Metadata,Role,Showcase,TeamId} from './types';

// The whole-team plan shown in the lineup intro. The server copies it out of the strategy's
// showcase.json (docs/STRATEGY_SHOWCASE.md) into the match metadata, so replays carry their own.
export type TacticPlan=Pick<Showcase,'title'|'tagline'|'phases'|'units'>;
export type PlanUnit=TacticPlan['units'][number];
// Shared by the gallery's tactics card and the intro, so a unit or a phase keeps its colour in both.
export type Focus=Showcase['phases'][number]['focus'];
// Red and blue stay with the two sides. Phase colours keep apart from each other and from the team colours for
// full-colour and red-green-blind readers.
export const FOCUS:Record<Focus,{label:string;color:string}>={attack:{label:'进攻',color:'#e5a159'},defense:{label:'防守',color:'#6fc5a1'},economy:{label:'经济',color:'#eee7b1'},objective:{label:'目标',color:'#d1b7ee'},support:{label:'支援',color:'#83868d'}};
export const UNIT_COLORS=['#f4f2ed','#6fb892','#a076b8','#e2c56e','#f0a8d4','#b07a42','#9fd3c7','#c9c2ff','#d9a58c','#8fa58a','#d8d0a8','#b892a0'];
export const clock=(s:number)=>`${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;
type Deployed={id:string;slot:number;model_slot?:number;role:Role;team:TeamId};

// Only a strategy that commands the whole team has one plan to present.
export function teamPlan(metadata:Metadata|null|undefined,team:TeamId):TacticPlan|null{
  const entry=metadata?.teams?.[team],plan=entry?.plan;
  return entry?.mode==='team'&&plan&&Array.isArray(plan.phases)&&Array.isArray(plan.units)?plan:null;
}
export const plannedTeams=(metadata:Metadata|null|undefined)=>(['red','blue'] as const).filter(t=>teamPlan(metadata,t));

// Replays recorded before plans were stored can borrow the installed strategy's, but only when it
// is the very version that played.
export async function restorePlans(metadata:Metadata,load:(name:string)=>Promise<{version:string;showcase:Showcase|null}|null>){
  await Promise.all((['red','blue'] as const).map(async team=>{
    const entry=metadata?.teams?.[team];
    if(!entry||entry.mode!=='team'||entry.plan)return;
    const found=await load(entry.name).catch(()=>null);
    if(found?.showcase&&found.version===entry.version){const {title,tagline,phases,units}=found.showcase;entry.plan={title,tagline,phases,units};}
  }));
}

const ROLE_WORDS:[RegExp,Role][]=[[/重型/,'heavy'],[/英雄/,'hero'],[/工程/,'engineer'],[/步兵/,'infantry'],[/哨兵/,'sentry'],[/空中|机库|无人机/,'aerial']];
export type FieldUnit=PlanUnit&{badge:string;robots:string[]};
export type FieldPlan=Omit<TacticPlan,'units'>&{units:FieldUnit[]};
// Tie each entry ("7 号哨兵", "3/4 号步兵", "1 号 · 2712") to the robots on this field. A standard match has
// fixed slots, so a slot in the name settles it. In a free deck the slot is only the card's position: there
// the model or the role decides, robots are handed out one by one, and entries nobody plays are dropped.
export function fieldPlan(plan:TacticPlan,team:Deployed[],free=false):FieldPlan{
  const robots=[...team].sort((a,b)=>a.slot-b.slot),taken=new Set<string>(),units:FieldUnit[]=[];
  for(const unit of plan.units){
    const numbers=[...new Set((unit.name.match(/\d+/g)||[]).map(Number))],slots=numbers.filter(n=>n<100),models=numbers.filter(n=>n>=100);
    const roles=ROLE_WORDS.filter(([word])=>word.test(unit.name)).map(([,role])=>role),named=models.length+roles.length>0;
    const kind=named?robots.filter(r=>(!models.length||models.includes(r.model_slot??r.slot))&&(!roles.length||roles.includes(r.role))):[];
    let matched=slots.length?robots.filter(r=>slots.includes(r.slot)):kind;
    if(free){
      matched=(kind.length||!roles.length?kind:robots.filter(r=>roles.includes(r.role))).filter(r=>!taken.has(r.id)).slice(0,slots.length||undefined);
      if(!matched.length&&numbers.length+roles.length)continue;
    }
    for(const r of matched)taken.add(r.id);
    // An entry that names no robot at all speaks for the whole team.
    units.push({...unit,robots:matched.map(r=>r.id),badge:matched.length?matched.map(r=>r.slot).slice(0,3).join('·'):slots.length?slots.slice(0,3).join('·'):'全'});
  }
  return {...plan,units};
}
export const robotUnit=(plan:FieldPlan|null,id:string)=>plan?.units.find(u=>u.robots.includes(id))??null;

const clamp01=(v:number)=>Math.max(0,Math.min(1,v));
// One tactics cut: the camera climbs, each unit's route is drawn in turn, then the phases are read out.
// The 3D routes and the captions both derive from this, so they cannot drift apart.
export const TACTIC_APPROACH=.13;
export function tacticBeat(progress:number,units:number,phases:number){
  const p=clamp01(progress),split=!units?TACTIC_APPROACH:phases ? .64:1;
  const at=(p-TACTIC_APPROACH)/Math.max(1e-6,split-TACTIC_APPROACH)*units;
  const phaseAt=phases&&p>=split?Math.min(phases-1e-6,(p-split)/(1-split)*phases):-1;
  return {
    approach:clamp01(p/TACTIC_APPROACH),
    unit:units&&p>=TACTIC_APPROACH&&p<split?Math.min(units-1,Math.floor(at)):-1,
    phase:phaseAt<0?-1:Math.floor(phaseAt),phaseLocal:phaseAt<0?0:phaseAt%1,
    // How much of unit i's route is on the field; it settles before the next unit starts.
    drawn:(i:number)=>{const t=clamp01((at-i)/.82);return t*t*(3-2*t);},
  };
}

// Plans are written from the red side; the field is symmetric under a half turn.
export const toSide=(p:number[],team:TeamId,width=28,height=15):[number,number]=>team==='red'?[p[0],p[1]]:[width-p[0],height-p[1]];
// Evenly spaced points along a route with its corners rounded by at most `round` metres, so the line
// still passes where the author put it.
export function routePath(route:number[][],round=.55,step=.16):{points:[number,number][];length:number}{
  const knots=route.filter((p,i)=>!i||Math.hypot(p[0]-route[i-1][0],p[1]-route[i-1][1])>1e-3);
  if(knots.length<2)return {points:knots.map(p=>[p[0],p[1]]),length:0};
  const dense:[number,number][]=[[knots[0][0],knots[0][1]]];
  for(let i=1;i<knots.length-1;i++){
    const a=knots[i-1],b=knots[i],c=knots[i+1],la=Math.hypot(a[0]-b[0],a[1]-b[1]),lc=Math.hypot(c[0]-b[0],c[1]-b[1]);
    const ra=Math.min(round,la*.45)/la,rc=Math.min(round,lc*.45)/lc;
    const s=[b[0]+(a[0]-b[0])*ra,b[1]+(a[1]-b[1])*ra],e=[b[0]+(c[0]-b[0])*rc,b[1]+(c[1]-b[1])*rc];
    for(let k=0;k<=6;k++){const t=k/6,u=1-t;dense.push([u*u*s[0]+2*u*t*b[0]+t*t*e[0],u*u*s[1]+2*u*t*b[1]+t*t*e[1]]);}
  }
  const tail=knots[knots.length-1];dense.push([tail[0],tail[1]]);
  const sums=[0];for(let i=1;i<dense.length;i++)sums.push(sums[i-1]+Math.hypot(dense[i][0]-dense[i-1][0],dense[i][1]-dense[i-1][1]));
  const length=sums[sums.length-1],count=Math.max(2,Math.ceil(length/step)+1),points:[number,number][]=[];
  for(let k=0,i=1;k<count;k++){
    const s=length*k/(count-1);while(i<dense.length-1&&sums[i]<s)i++;
    const t=clamp01((s-sums[i-1])/Math.max(1e-9,sums[i]-sums[i-1]));
    points.push([dense[i-1][0]+(dense[i][0]-dense[i-1][0])*t,dense[i-1][1]+(dense[i][1]-dense[i-1][1])*t]);
  }
  return {points,length};
}
// Units often share a road. Where a route runs along earlier ones it moves over by a lane, so every
// colour stays visible; elsewhere it keeps its own line.
export function separateLanes(paths:[number,number][][],lane:number):[number,number][][]{
  return paths.map((path,i)=>{
    const wanted=path.map(p=>{let k=0;for(let j=0;j<i;j++)if(paths[j].length>1&&paths[j].some(q=>Math.hypot(p[0]-q[0],p[1]-q[1])<lane*1.1))k++;return k;});
    if(!wanted.some(Boolean))return path;
    const offset=wanted.map(k=>k?Math.ceil(k/2)*(k%2?lane:-lane):0),reach=5;
    return path.map((p,n)=>{
      const near=offset.slice(Math.max(0,n-reach),n+reach+1),shift=near.reduce((a,b)=>a+b,0)/near.length;
      const a=path[Math.max(0,n-1)],b=path[Math.min(path.length-1,n+1)],l=Math.hypot(b[0]-a[0],b[1]-a[1])||1;
      return [p[0]-(b[1]-a[1])/l*shift,p[1]+(b[0]-a[0])/l*shift] as [number,number];
    });
  });
}
// Two units often hold the same card. Push their number plates apart; the ring stays on the real spot.
export function spreadBadges(spots:number[][],gap:number):[number,number][]{
  const out=spots.map(p=>[p[0],p[1]] as [number,number]);
  for(let pass=0;pass<40;pass++){
    let moved=false;
    for(let i=0;i<out.length;i++)for(let j=i+1;j<out.length;j++){
      let dx=out[j][0]-out[i][0],dy=out[j][1]-out[i][1],d=Math.hypot(dx,dy);
      if(d>=gap-1e-4)continue;
      if(d<1e-4){dx=Math.cos(j*2.4);dy=Math.sin(j*2.4);d=1;out[j][0]+=dx*1e-3;out[j][1]+=dy*1e-3;moved=true;continue;}
      const push=(gap-d)/2/d;out[i][0]-=dx*push;out[i][1]-=dy*push;out[j][0]+=dx*push;out[j][1]+=dy*push;moved=true;
    }
    if(!moved)break;
  }
  return out;
}
