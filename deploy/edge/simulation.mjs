import {openMatch,seedMatch} from './match.mjs';

// Loading starts while the players choose their seats. No model, script or
// movement is accepted from another browser. Only validated controls arrive.
async function resource(name){
  const response=await fetch(new URL(name,import.meta.url));
  if(!response.ok)throw new Error(name+' missing');
  return response;
}
const cards=new Worker('./cards.mjs',{type:'module'});
let job=0,pending=null,teamPlay=false;
const replies=new Map();
cards.onmessage=({data})=>{
  if(data.error){fail(new Error(data.error));return;}
  if(data.type==='loaded'){
    // The first physics tick should never wait for a cold Python download.
    ready.then(module=>{if(module)postMessage({type:'loaded'});});
    return;
  }
  const callback=replies.get(data.job);
  if(callback){replies.delete(data.job);callback(JSON.parse(data.solved));}
};
cards.onerror=e=>fail(new Error(e.message));
const ready=resource('arena.wasm').then(r=>r.arrayBuffer()).then(bytes=>WebAssembly.compile(bytes)).catch(fail);
let game='',team,call,initial,previous,queue=[],manual=new Map(),cursor=0,goal=0,running=false;
const slotOrders=['buy_ammo','revive','remote_heal','assembly_extract','assembly_cancel'];
const emit=(type,frame)=>postMessage({type,game,frame,manual:[...manual.keys()].sort().join(',')});
function start(cmd,bytes){
  if(cmd.game===game&&initial){
    // Resuming a live tab needs no local replay. A page reload starts at tick zero.
    emit('init',initial);
    if(latest)emit('frame',latest);
    return;
  }
  game=cmd.game;team=cmd.team;manual.clear();queue=[];cursor=0;goal=0;latest=null;
  call=openMatch(bytes);
  initial=JSON.parse(call(0,seedMatch(cmd.seats,cmd.seed)));
  if(initial.error)throw Error(initial.error);
  previous=initial;
  replies.clear();pending=null;running=false;
  teamPlay=Object.values(cmd.teamStrategies??{}).some(value=>value!=='cards');
  cards.postMessage({type:'start',seats:cmd.seats,teamStrategies:cmd.teamStrategies});
  emit('init',initial);
}
function commandForTick(tick){
  while(queue.length&&queue[0].tick<=tick){
    const m=queue.shift(),value=JSON.parse(m.payload);
    if(!value.action){manual.delete(m.seat);continue;}
    const old=manual.get(m.seat),orders=old?.orders??{};
    for(const key of slotOrders){
      if(value.action[key]!=null)orders[key]=value.action[key];
      delete value.action[key];
    }
    // Buffer a short jump across transient loss of tyre contact, not the
    // entire held command. The engine still checks power and jump cooldown.
    const jump=value.action.jump?{strength:value.action.jump,until:m.tick+6}:old?.jump;
    delete value.action.jump;
    manual.set(m.seat,{seat:m.seat,action:value.action,assist:value.assist,sent:m.tick,orders,jump,tap:value.tap});
  }
  const pilots=[];
  for(const [seat,hold] of manual){
    if(tick-hold.sent>=50){manual.delete(seat);continue;}
    const {action:a,assist}=hold;
    const coast=tick-hold.sent>7;
    const action=coast?{move:[0,0],fire:false,brake:true,aim:a.aim,pitch:a.pitch}:{...a};
    if(hold.tap){action.fire=true;hold.tap=false;}
    if(hold.jump){
      if(tick>=hold.jump.until||previous.events.some(e=>e.type==='jump'&&e.robot===seat))hold.jump=null;
      else action.jump=hold.jump.strength;
    }
    if(tick%2===0){Object.assign(action,hold.orders);hold.orders={};}
    pilots.push({seat,action,assist:coast?null:assist});
  }
  return pilots;
}
function view(frame,obs){
  if(!team||frame.status==='finished')return frame;
  const ids=new Set(obs.enemies.map(e=>e.id)),air=new Set((obs.enemy_drones||[]).map(e=>e.id));
  const hidden=new Set(),robots=[];
  for(const r of frame.robots){
    if(r.team===team)robots.push(r);
    else if(r.role==='aerial'){
      const drones=(r.drones??[]).filter(d=>air.has(d.id));
      for(const d of r.drones??[])if(!air.has(d.id))hidden.add(d.id);
      robots.push({...r,drones});
    }else if(ids.has(r.id))robots.push(r);
    else hidden.add(r.id);
  }
  const events=frame.events.filter(e=>!Object.values(e).some(v=>hidden.has(v)));
  return {...frame,robots,events,teams:obs.teams,runes:obs.runes,projectiles:obs.projectiles};
}
function decide(tick,red,blue,players){
  const aimed=players.filter(p=>p.assist||p.action.aim_point);
  const id=++job;
  const frame=aimed.length?JSON.stringify({robots:previous.robots,bases:previous.bases,outposts:previous.outposts}):'';
  const solution=new Promise(done=>replies.set(id,done));
  // A human without aim assist still owns the seat. Keep them out of the
  // team's controlled_ids even during the brief coast after a dropped input.
  const pilots=teamPlay?players:aimed;
  cards.postMessage({type:'step',job:id,red,blue,tick,manual:pilots.length?JSON.stringify(pilots):'',frame});
  return solution.then(result=>({...result,aimed}));
}

function controls(plan,players){
  const commands={red:{...plan.auto.red},blue:{...plan.auto.blue}};
  for(const {seat,action,assist} of players){
    const [team,slot]=seat.split('-');
    const live=previous.robots.find(r=>r.id===seat);
    const heavy=live.role==='heavy';
    // Manual infantry are excluded from the AI's purchases. On the opening
    // income tick, use a normal local order while still on the home pad.
    // All clients derive it from the same tick, including spectators/replays.
    if(previous.tick===20&&live.role==='infantry'&&live.alive&&!live.ammo&&!live.weak&&
        !action.buy_ammo&&!live.pending_ammo?.length&&previous.tick-manual.get(seat).sent<=7&&
        live.last_raw_zones?.some(z=>z===team+'_base'||z===team+'_supply')){
      action.buy_ammo={amount:50,remote:false};
    }
    const last=plan.aimed.find(p=>p.seat===seat);
    if((assist&&last?.assist===assist)||(action.aim_point&&last?.action.aim_point)){
      const aim=plan.pilots[seat];
      if(aim){
        if(aim.aim!==undefined)action.aim=aim.aim;
        if(aim.pitch!==undefined)action.pitch=aim.pitch;
        if(action.aim_point&&!aim.fire)action.fire=false;
      }
    }else if(action.aim_point)action.fire=false;
    delete action.aim_point;
    if(action.fire&&!(live.posture==='attack'&&live.posture_enhanced)&&live.launcher!=='fitted'
        &&live.heat+(heavy?100:10)>live.max_heat+1e-8)action.fire=false;
    commands[team][slot]=action;
  }
  return commands;
}
let observed,plan,latest;
async function advance(){
  if(running||!game||previous?.status==='finished')return;
  const episode=game;
  running=true;
  try{
    while(game===episode&&previous.tick<goal&&previous.status!=='finished'){
      const tick=previous.tick;
      const players=commandForTick(tick);
      if(tick%2===0){
        const red=call(4),blue=call(5);
        if(team)observed=JSON.parse(team==='red'?red:blue);
        const next=decide(tick,red,blue,players);
        // Team decisions include shared purchases and revivals. Consume them
        // exactly once for the current pilot set. Card-only rooms retain their
        // existing one-decision pipeline.
        const commands=await (pending||next);
        if(game!==episode)return;
        plan=commands;
        pending=teamPlay?null:next;
      }
      const cmd=controls(plan,players);
      previous=JSON.parse(call(1,cmd));
      if(previous.error)throw Error(previous.error);
      if(previous.tick>=goal||goal-previous.tick<4||previous.status==='finished'||previous.tick%5===0){
        latest=view(previous,observed);
        emit('frame',latest);
      }
    }
  }catch(err){fail(err);}
  finally{if(game===episode)running=false;}
}
function fail(e){
  console.error('Arena simulation:',e.message);
  postMessage({type:'failure',message:'仿真中断，请刷新页面恢复本局'});
}
self.onmessage=async({data})=>{
  const bytes=await ready;
  if(!bytes)return;
  try{
    if(data.type==='start'){start(data,bytes);return;}
    if(data.type==='stop'){game='';return;}
    if(data.game!==game)return;
    for(const e of data.entries){
      if(e.id<=cursor)continue;
      queue.push(e);cursor=e.id;
    }
    goal=Math.max(goal,data.target);
    advance();
  }catch(e){fail(e);}
};
