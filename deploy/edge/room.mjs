// One ordered log per round. Room changes are compare-and-swap transactions,
// never per-isolate globals. Tokens are returned to their owner only.
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const frameMs=50, ticks=8400;
const dbTime="CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
const grace=60000;
const lifetime=45*60*1000;
const cards='cards';
// Whole teams shipped with this build; anything else a client names is refused.
const wholeTeam=(registry,key)=>registry.teams?.find(t=>t.key===key);
const commanded=(s,team)=>(s.teamStrategies?.[team]??cards)!==cards;
const random=()=>crypto.randomUUID().replaceAll('-','');
function makeCode(){
  return Array.from(crypto.getRandomValues(new Uint8Array(6)),b=>alphabet[b%32]).join('');
}
class Invalid extends Error{
  constructor(message,fatal=false){super(message);this.fatal=fatal;}
}
function ensure(value,message,fatal=false){if(!value)throw new Invalid(message,fatal);}
function unready(s){for(const p of s.players)p.ready=false;}
const seated=(s,id)=>s.seats.find(p=>p.owner===id);
function remove(s,id){
  const own=seated(s,id);
  if(own){own.owner=null;unready(s);}
  s.players=s.players.filter(p=>p.id!==id);
}
function refresh(s,now){
  if(s.phase==='countdown'&&now>=s.start)s.phase='playing';
  if(s.phase==='playing'&&now>=s.start+frameMs*ticks)s.phase='finished';
  for(const p of [...s.players]){
    if(now-p.seen>9500){p.connected=false;p.ready=false;}
    if(now-p.seen>=grace && !['playing','countdown'].includes(s.phase))remove(s,p.id);
  }
  elect(s);
}
function elect(s){
  if(!s.players.some(p=>p.id===s.host&&p.connected))s.host=s.players.find(p=>p.connected)?.id??null;
}
function enter(s,request,now){
  const name=typeof request.name==='string'?request.name.trim():'';
  ensure(name&&name.length<=16&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name),'请输入 1 至 16 个字符的昵称',true);
  ensure(s.phase==='lobby','比赛已经开始，请等待房主返回房间',true);
  ensure(s.players.length<12,'房间已满',true);
  ensure(!s.players.some(p=>p.name===name),'房间内已有同名玩家，请换一个昵称',true);
  const p={name,id:random().slice(0,12),token:random()+random(),conn:random(),epoch:0,seen:now,connected:true,ready:false};
  s.players.push(p);elect(s);return p;
}
function publicRoom(s,now){
  return {code:s.code,round:s.round,phase:s.phase,host:s.host,seats:s.seats,teamStrategies:s.teamStrategies,
    countdown:Math.max(0,Math.ceil(((s.start||0)-now)/1000)),
    players:s.players.map(({id,name,connected,ready})=>({id,name,connected,ready}))};
}
function seatFor(s,cmd){
  if(cmd.layout!==undefined)ensure(cmd.layout===s.teamStrategies?.[cmd.team],'阵容已更新，请重新选座');
  const slot=s.seats.find(p=>p.team===cmd.team&&p.slot===cmd.slot);
  ensure(slot,'无效席位');return slot;
}
function switchStrategy(s,{team,strategy},registry){
  ensure(team==='red'||team==='blue','无效阵营');
  const chosen=wholeTeam(registry,strategy);
  ensure(s.teamStrategies&&registry.teams?.length&&(strategy===cards||chosen),'整队策略不可用');
  if(s.teamStrategies[team]===strategy)return;
  const seats=s.seats.filter(p=>p.team===team);
  // Preserve pilots by position, not number: rows 2–5 have different
  // competition IDs in a registered lineup. Never save a driver's identity
  // with the old deck, since the seat may change hands before switching back.
  const layout=chosen
    ?Object.entries(chosen.lineup).map(([id,model])=>({slot:Number(id),model,tactic:'balanced',open:true}))
    :s.cardLoadouts[team];
  ensure(layout?.length===seats.length,'阵容不完整');
  const next=layout.map((card,i)=>{
    const spec=registry.models.find(m=>m.id===card.model);
    ensure(spec,'型号不可用');
    const owner=seats[i].owner;
    ensure(!owner||spec.role!=='aerial',`请先让出${seats[i].slot} 号席位，切换后该位置为空中系统`);
    return {...card,open:spec.role!=='aerial'&&(!!owner||card.open)};
  });
  // Switching between two whole teams keeps the deck saved the first time.
  if(!chosen)delete s.cardLoadouts[team];
  else if(!commanded(s,team))s.cardLoadouts[team]=seats.map(({slot,model,tactic,open})=>({slot,model,tactic,open}));
  seats.forEach((seat,i)=>Object.assign(seat,next[i]));
  s.teamStrategies[team]=strategy;
  unready(s);
}
// Apply the same roster changes as the host's selectors, including saving
// the original cards for a later switch back. Only called for new web rooms.
export function newRoom(code,registry){
  const s={code,build:registry.build,phase:'lobby',players:[],seats:structuredClone(registry.initial),
    host:null,game:'',round:0,seed:0,start:0};
  if(registry.teams?.length){
    s.teamStrategies={red:cards,blue:cards};
    s.cardLoadouts={};
    const defaults={red:'gpt63_astra_persistent',blue:'claude_opus56_blitz'};
    for(const [team,strategy] of Object.entries(defaults)){
      if(wholeTeam(registry,strategy))switchStrategy(s,{team,strategy},registry);
    }
  }
  return s;
}
function resultReady(s){
  const pilots=s.players.filter(q=>q.connected&&seated(s,q.id));
  return pilots.length?pilots.every(q=>q.finished===s.game):s.players.some(q=>q.id===s.host&&q.finished===s.game);
}
function control(s,p,cmd,registry,now){
  const {models}=registry;
  const mine=seated(s,p.id);
  const host=s.host===p.id;
  if(cmd.type==='leave'){remove(s,p.id);elect(s);return;}
  if(cmd.type==='reset'){
    ensure(host,'仅房主可返回房间');
    ensure(s.phase==='finished'||(s.phase==='playing'&&resultReady(s)),'比赛还未结束');
    s.start=0;s.phase='lobby';s.game='';unready(s);return;
  }
  if(cmd.type==='ended'){
    if(s.game&&s.game===cmd.game)p.finished=s.game;
    if(s.phase==='playing'&&resultReady(s))s.phase='finished';
    return;
  }
  ensure(s.phase==='lobby','本局阵容已锁定');
  switch(cmd.type){
    case 'team_strategy':
      ensure(host,'仅房主可以切换整队策略');
      return switchStrategy(s,cmd,registry);
    case 'configure':{
      const slot=seatFor(s,cmd);
      ensure(slot.owner===p.id||(!slot.owner&&host),'只能修改自己的席位，房主还可以配置空位');
      if(commanded(s,slot.team)){
        ensure(cmd.model===undefined&&cmd.tactic===undefined,'整队指挥时型号和策略已锁定');
      }
      const model=models.find(m=>m.id===(cmd.model??slot.model));
      const tactic=cmd.tactic??slot.tactic;
      ensure(model&&typeof tactic==='string'&&Object.hasOwn(model.tactics,tactic),'型号或策略卡不可用');
      let open=cmd.open??slot.open;
      ensure(typeof open==='boolean'&&(!slot.owner||open),'请先释放真人席位');
      if(model.role==='aerial'){
        ensure(!slot.owner&&!cmd.open,'空中机器人只支持自动控制');
        ensure(!s.seats.some(q=>q!==slot&&q.team===slot.team&&models.find(m=>m.id===q.model)?.role==='aerial'),'每队最多一套空中机器人系统');
        open=false;
      }
      Object.assign(slot,{model:model.id,tactic,open});unready(s);return;
    }
    case 'claim':{
      const target=seatFor(s,cmd);
      ensure(target.open&&!target.owner,'该席位已有人或指定了策略卡');
      if(mine)mine.owner=null;
      target.owner=p.id;unready(s);return;
    }
    case 'release':
      ensure(mine,'请先选择席位');mine.owner=null;unready(s);return;
    case 'ready':
      ensure(mine,'请先选择席位');p.ready=!p.ready;return;
    case 'start':{
      const pilots=s.players.filter(q=>seated(s,q.id));
      ensure(host,'仅房主可以开始比赛');
      const exhibition=['red','blue'].some(team=>commanded(s,team));
      ensure((pilots.length||exhibition)&&pilots.every(q=>q.ready&&q.connected),'请先入席或选择整队策略，所有驾驶员准备后即可开始');
      s.round++;s.phase='countdown';s.start=now+5000;
      s.game=random();s.seed=crypto.getRandomValues(new Uint32Array(1))[0];return;
    }
    default:throw new Invalid('未知房间操作');
  }
}

const ranges={aim:6.284,pitch:1.571,heading:6.284,yaw_rate:12,power:200,leg_height:1,jump:1,
  climb:1,yaw_boost:1,assembly_rotate:90,assembly:4};
const flags=new Set(['fire','brake','remote_heal','revive','install_launcher','pick_unit',
  'assembly_insert','assembly_lift','assembly_flip','assembly_confirm','assembly_extract',
  'assembly_cancel','posture_enhanced']);
function validateInput(m,seats){
  ensure(Number.isSafeInteger(m.seq)&&m.seq>0&&m.seq<=0xffffffff,'操作序号无效');
  const action=m.action;
  if(action===null)return;
  ensure(action&&typeof action==='object'&&!Array.isArray(action),'无效操作');
  for(const [k,v] of Object.entries(action)){
    let ok=false;
    if(flags.has(k))ok=typeof v==='boolean';
    else if(Object.hasOwn(ranges,k)){
      const low=['aim','pitch','heading','yaw_rate','assembly_rotate'].includes(k)?-ranges[k]:0;
      ok=Number.isFinite(v)&&v>=low&&v<=ranges[k]&&(k!=='assembly'||(Number.isInteger(v)&&v>=1));
    }else if(k==='move'||k==='aim_point'){
      ok=Array.isArray(v)&&v.length===(k==='move'?2:3)&&v.every(n=>Number.isFinite(n)&&Math.abs(n)<=(k==='move'?1:64));
    }else if(k==='posture')ok=['attack','defense','move'].includes(v);
    else if(k==='buy_ammo')ok=v&&typeof v.remote==='boolean'&&Object.keys(v).every(x=>x==='remote'||x==='amount')
      &&(v.amount===undefined||Number.isInteger(v.amount)&&v.amount>=1&&v.amount<=1000);
    ensure(ok,'无效驾驶指令');
  }
  if(m.assist!=null)ensure(typeof m.assist==='string'&&(/^(red|blue)_(base|outpost)$/.test(m.assist)||
    seats.some(s=>m.assist===s.team+'-'+s.slot))&&
    Number.isFinite(action.aim)&&Number.isFinite(action.pitch),'无效瞄准目标');
}
export async function roomOperation(db,request,registry){
  ensure(request&&typeof request==='object'&&typeof request.type==='string','消息格式错误',true);
  const {type}=request;
  const hello=['create','join','resume'].includes(type);
  if(hello)ensure(request.build===registry.build&&(!registry.teams?.length||request.teamProtocol===1),'联机版本已更新，请刷新页面后再试',true);
  if(type==='create'){
    const now=Date.now();
    const q=db.prepare.bind(db);
    // Bound abandoned data without a cron service. A room has no persistent
    // profile or match history and expires automatically when no one polls.
    await db.batch([q('DELETE FROM arena_rooms WHERE expires < ?').bind(now),
      q('DELETE FROM arena_actions WHERE id IN (SELECT id FROM arena_actions WHERE expires < ? LIMIT 5000)').bind(now)]);
    for(let i=0;i<6;i++){
      const s=newRoom(makeCode(),registry);
      const p=enter(s,request,now);
      const inserted=await q('INSERT OR IGNORE INTO arena_rooms(code,revision,expires,state) SELECT ?,0,?,? WHERE (SELECT count(*) FROM arena_rooms)<128')
        .bind(s.code,now+grace,JSON.stringify(s)).run();
      if(inserted.meta.changes)return {welcome:{me:p.id,token:p.token,conn:p.conn},room:publicRoom(s,now),now};
    }
    throw new Invalid('房间已满，请稍后再试',true);
  }
  const code=String(request.code??'').trim().toUpperCase();
  ensure(/^[A-HJ-NP-Z2-9]{6}$/.test(code),'房间码格式错误',true);
  for(let attempt=0;attempt<8;attempt++){
    const row=await db.prepare('SELECT revision,state,expires,'+dbTime+' AS clock FROM arena_rooms WHERE code=?').bind(code).first();
    ensure(row&&row.expires>row.clock,'房间不存在或已关闭',true);
    const now=Number(row.clock),s=JSON.parse(row.state);
    if(hello)ensure(s.build===registry.build,'该房间使用旧版仿真，请房主刷新后重建房间',true);
    refresh(s,now);
    const p=type==='join'?enter(s,request,now):s.players.find(q=>q.token===request.token);
    ensure(p,'席位已过期，请重新加入',true);
    if(type==='resume'){
      p.conn=random();
      p.epoch=(p.epoch||0)+1;
      if(s.phase==='lobby')p.ready=false;
    }
    else if(!hello)ensure(p.conn===request.conn,'这个席位已在另一个窗口恢复',true);
    const refreshDue=now-p.seen>=2500||!p.connected;
    if(refreshDue||hello){p.seen=now;p.connected=true;elect(s);}
    if(!hello&&type!=='sync')control(s,p,request,registry,now);
    let revision=row.revision;
    if(type!=='sync'||refreshDue||row.state!==JSON.stringify(s)){
      if(s.players.length===0){
        const del=await db.prepare('DELETE FROM arena_rooms WHERE code=? AND revision=?').bind(code,revision).run();
        if(!del.meta.changes)continue;
        return {left:true};
      }
      const w=await db.prepare('UPDATE arena_rooms SET state=?, revision=revision+1, expires=? WHERE code=? AND revision=?')
        .bind(JSON.stringify(s),now+grace,code,revision).run();
      if(!w.meta.changes)continue;
      revision++;
    }
    const result={now,room:publicRoom(s,now),game:s.game,start:s.start,seed:s.seed};
    if(hello)result.welcome={me:p.id,token:p.token,conn:p.conn};
    if(type!=='sync'||!s.game)return result;
    const seat=seated(s,p.id);
    const statements=[];
    if(request.input&&seat&&request.game===s.game&&s.phase==='playing'){
      const m=request.input;
      validateInput(m,s.seats);
      const serialized=JSON.stringify({action:m.action,assist:m.assist||null,...(m.action&&m.tap===true&&{tap:true})});
      // The browser restarts sequence numbers on reconnect. Check the last
      // committed sequence across ticks so a late packet cannot undo a brake
      // or replace the bot after the driver has handed over control.
      const seq=(p.epoch||0)*0x100000000+m.seq;
      const pilot=seat.team+'-'+seat.slot;
      // Time is assigned at insertion, not by the client. Only the final
      // sample per seat/tick is needed. An expired connection cannot write.
      statements.push(db.prepare(`INSERT INTO arena_actions(game,seat,tick,seq,payload,expires)
        SELECT ?,?,CAST((${dbTime}-?)/50 AS INTEGER),?,?,? FROM arena_rooms
        WHERE code=? AND revision=? AND expires>${dbTime}
        AND ?>coalesce((SELECT seq FROM arena_actions WHERE game=? AND seat=? ORDER BY tick DESC LIMIT 1),0)
        ON CONFLICT(game,seat,tick) DO UPDATE SET seq=excluded.seq,
          payload=CASE WHEN json_type(excluded.payload,'$.action')='object'
            THEN json_patch(json_object('tap',max(coalesce(json_extract(arena_actions.payload,'$.tap'),0),
              coalesce(json_extract(arena_actions.payload,'$.action.fire'),0)),'action',json_object(
              'buy_ammo',arena_actions.payload -> '$.action.buy_ammo',
              'assembly_cancel',arena_actions.payload -> '$.action.assembly_cancel',
              'assembly_extract',arena_actions.payload -> '$.action.assembly_extract',
              'jump',arena_actions.payload -> '$.action.jump',
              'revive',arena_actions.payload -> '$.action.revive',
              'remote_heal',arena_actions.payload -> '$.action.remote_heal'
            )),excluded.payload) ELSE excluded.payload END
        WHERE excluded.seq>arena_actions.seq`)
        .bind(s.game,pilot,s.start,seq,serialized,s.start+lifetime,code,revision,seq,s.game,pilot));
    }
    const after=Number.isSafeInteger(request.after)&&request.after>=0&&request.game===s.game?request.after:0;
    const target=Math.max(0,Math.min(ticks,Math.floor((now-s.start)/frameMs)));
    statements.push(db.prepare('SELECT id,tick,seat,payload FROM arena_actions WHERE game=? AND id>? AND tick<? ORDER BY id LIMIT 301').bind(s.game,after,target));
    const rows=await db.batch(statements);
    result.inputs=rows.at(-1).results;
    // Never step a partially delivered tick, even when reconnecting mid-match.
    result.target=result.inputs.length===301?Math.min(target,result.inputs.at(-1).tick):target;
    result.more=result.inputs.length===301;
    result.accepted=statements.length===2&&rows[0].meta.changes>0;
    if(statements.length===2&&!result.accepted){
      const check=await db.prepare('SELECT revision FROM arena_rooms WHERE code=?').bind(code).first();
      if(check?.revision!==revision)continue;
      result.superseded=true;
    }
    return result;
  }
  throw new Invalid('房间正在更新，请重试');
}

export function handle(registry){
  const json=(v,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  return {async fetch(request,env){
    const url=new URL(request.url);
    if(url.pathname==='/api/health')return json({season:'2027',engine:'rust-wasm',build:registry.build,online:true,simulation_hz:20,
      transport:registry.realtime?'websocket':'room-log',realtime:registry.realtime,storage:!!env.DB});
    if(url.pathname==='/game/models.json')return json(registry);
    if(url.pathname==='/api/online/room'){
      if(request.method!=='POST')return json({error:'需要 POST'},405);
      const origin=request.headers.get('Origin');
      if(origin&&origin!==url.origin)return json({error:'不允许跨站请求'},403);
      if(!request.headers.get('Content-Type')?.startsWith('application/json')||Number(request.headers.get('Content-Length'))>4096)return json({error:'消息格式错误'},400);
      try{
        const raw=await request.text();
        ensure(raw.length<=4096,'消息过长',true);
        const input=JSON.parse(raw);
        // Older tabs may still be finishing a match. Do not start parallel
        // HTTP rooms that new clients would be unable to join.
        if(registry.realtime&&['create','join'].includes(input?.type))
          return json({error:'联机版本已更新，请刷新页面后再试',fatal:true},409);
        return json(await roomOperation(env.DB,input,registry));
      }catch(e){
        if(e instanceof Invalid)return json({error:e.message,fatal:e.fatal},400);
        if(e instanceof SyntaxError)return json({error:'消息格式错误'},400);
        return json({error:'云端房间服务暂时不可用'},503);
      }
    }
    if(request.method!=='GET'&&request.method!=='HEAD')return json({error:'不支持的操作'},405);
    if(url.pathname==='/'||url.pathname==='/online'||url.pathname==='/online/')url.pathname='/index.html';
    return env.ASSETS.fetch(new Request(url,request));
  }};
}

// Both transports apply the same seat, strategy and input rules.
export {Invalid,control,elect,ensure,enter,frameMs,grace,makeCode,publicRoom,random,refresh,seated,ticks,validateInput};
