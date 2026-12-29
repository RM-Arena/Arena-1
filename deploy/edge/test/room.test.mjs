import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {handle,roomOperation} from '../room.mjs';

const registry={
  build:'release-1',
  models:[{id:305,role:'infantry',tactics:{balanced:'巡守',assault:'进攻'}},
          {id:2763,role:'aerial',tactics:{balanced:'空巡'}}],
  initial:['red','blue'].flatMap(team=>[1,2,3,4,5].map(slot=>
    ({team,slot,model:305,owner:null,open:true,tactic:'balanced',manual:false})))
};

// Execute the actual D1 SQL under SQLite, including the revision and unique
// constraints. Promise boundaries also let competing joins interleave.
function database(t){
  const sql=new DatabaseSync(':memory:');
  const dir=new URL('../drizzle/',import.meta.url);
  for(const file of readdirSync(dir).sort())if(file.endsWith('.sql'))sql.exec(readFileSync(new URL(file,dir),'utf8'));
  t.after(()=>sql.close());
  return {sql,prepare(text){
    const q=sql.prepare(text);
    return {bind(...args){
      return {first:()=>q.get(...args),run:()=>({meta:q.run(...args)}),
        execute:()=>q.columns().length?{results:q.all(...args)}:{meta:q.run(...args)}};
    }};
  },batch(statements){
    sql.exec('BEGIN');
    try{const result=statements.map(p=>p.execute());sql.exec('COMMIT');return result;}
    catch(e){sql.exec('ROLLBACK');throw e;}
  }};
}
const astra='gpt63_astra_persistent',blitz='claude_opus56_blitz',neon='gemini4_neon';
const teamsRegistry={
  ...registry,
  models:[...registry.models,{id:2712,role:'heavy',tactics:{balanced:'重型'}},
    {id:2761,role:'aerial',tactics:{balanced:'空巡'}},
    {id:2772,role:'sentry',tactics:{balanced:'哨兵'}}],
  teams:[{key:neon,version:'test',lineup:{1:2712,3:305,4:305,6:2761,7:2772}},
    {key:blitz,version:'test',lineup:{1:2712,3:305,4:305,6:2761,7:2772}},
    {key:astra,version:'test',lineup:{1:2712,3:305,4:305,6:2763,7:2772}}]
};
async function createRoom(t,defaults=registry){
  const db=database(t);
  const send=(packet,reg=defaults)=>roomOperation(db,{build:reg.build,teamProtocol:1,...packet},reg);
  const a=await send({type:'create',name:'发起人'});
  const code=a.room.code;
  const b=await send({type:'join',name:'访客',code:code.toLowerCase()});
  const as=welcome=>packet=>send({code,...welcome,...packet});
  const change=fn=>{
    const s=JSON.parse(db.sql.prepare('SELECT state FROM arena_rooms WHERE code=?').get(code).state);
    fn(s);
    db.sql.prepare('UPDATE arena_rooms SET state=?,revision=revision+1 WHERE code=?').run(JSON.stringify(s),code);
  };
  return {db,send,a,b,code,as,change,red:as(a.welcome),blue:as(b.welcome)};
}
const choose=(team,strategy=astra)=>({type:'team_strategy',team,strategy});
test('new web rooms start Astra vs Opus and can restore the original card decks',async t=>{
  const {a,b,red}=await createRoom(t,teamsRegistry);
  assert.deepEqual(a.room.teamStrategies,{red:astra,blue:blitz});
  assert.deepEqual(b.room.teamStrategies,a.room.teamStrategies);
  assert.deepEqual(a.room.seats.filter(p=>p.slot===6).map(p=>[p.team,p.model,p.open]),
    [['red',2763,false],['blue',2761,false]]);
  assert.deepEqual(a.room.seats.map(p=>p.slot),[1,3,4,6,7,1,3,4,6,7]);
  await red(choose('red','cards'));
  const restored=await red(choose('blue','cards'));
  assert.deepEqual(restored.room.seats,teamsRegistry.initial);
});
async function cardRoom(t){
  const state=await createRoom(t,teamsRegistry);
  await state.red(choose('red','cards'));
  await state.red(choose('blue','cards'));
  return state;
}
test('Astra is independent per side, server-picked and reversible without losing pilots or cards',async t=>{
  const {b,red,blue,send}=await cardRoom(t);
  await assert.rejects(send({type:'create',name:'old',teamProtocol:undefined}),/刷新/);
  const initial=(await red({type:'sync'})).room;
  assert.deepEqual(initial.teamStrategies,{red:'cards',blue:'cards'});
  await assert.rejects(blue(choose('red')),/房主/);
  await assert.rejects(red(choose('green')),/阵营/);
  await assert.rejects(red(choose('red','remote:unknown')),/策略/);
  await red({type:'configure',team:'red',slot:2,tactic:'assault'});
  await red({type:'configure',team:'red',slot:3,open:false});
  await blue({type:'claim',team:'red',slot:2});
  await blue({type:'ready'});
  const {room}=await red(choose('red'));
  assert.deepEqual(room.teamStrategies,{red:astra,blue:'cards'});
  assert.deepEqual(room.seats.slice(0,5).map(p=>[p.slot,p.model,p.open]),[
    [1,2712,true],[3,305,true],[4,305,true],[6,2763,false],[7,2772,true]]);
  assert.deepEqual(room.seats.slice(5),initial.seats.slice(5));
  assert.equal(room.seats[1].owner,b.welcome.me);
  assert.ok(room.players.every(p=>!p.ready));
  assert.equal(room.cardLoadouts,undefined);
  await assert.rejects(red({type:'start'}),/准备/);
  await assert.rejects(red({type:'configure',team:'red',slot:1,model:305}),/锁定/);
  await assert.rejects(blue({type:'configure',team:'red',slot:3,tactic:'assault'}),/锁定/);
  await assert.rejects(red({type:'claim',team:'red',slot:4,layout:'cards'}),/更新/);
  await assert.rejects(red({type:'configure',team:'red',slot:6,open:true}),/空中/);
  await red({type:'configure',team:'red',slot:7,open:false});
  await assert.rejects(red({type:'claim',team:'red',slot:7}),/策略卡/);
  await red(choose('blue'));
  const restored=(await red(choose('red','cards'))).room;
  assert.equal(restored.seats[1].slot,2);
  assert.equal(restored.seats[1].owner,b.welcome.me);
  assert.equal(restored.seats[1].tactic,'assault');
  assert.equal(restored.seats[2].open,false);
  assert.deepEqual(restored.teamStrategies,{red:'cards',blue:astra});
});
test('switching between bundled whole teams keeps the original deck and offers only bundled keys',async t=>{
  const {red}=await cardRoom(t);
  await red({type:'configure',team:'red',slot:2,tactic:'assault'});
  const first=(await red(choose('red',neon))).room;
  assert.deepEqual(first.seats.slice(0,5).map(p=>[p.slot,p.model]),[[1,2712],[3,305],[4,305],[6,2761],[7,2772]]);
  const second=(await red(choose('red',blitz))).room;
  assert.equal(second.seats[3].model,2761);
  const third=(await red(choose('red'))).room;
  assert.equal(third.seats[3].model,2763);
  await red(choose('blue',neon));
  const back=(await red(choose('red','cards'))).room;
  assert.deepEqual(back.seats.slice(0,5).map(p=>[p.slot,p.model,p.tactic]),
    [[1,305,'balanced'],[2,305,'assault'],[3,305,'balanced'],[4,305,'balanced'],[5,305,'balanced']]);
  assert.deepEqual(back.teamStrategies,{red:'cards',blue:neon});
  await assert.rejects(red(choose('red','claude_opus55_xhigh_2027_team')),/策略/);
});
test('a driver must release an air row first and is never restored from an old deck',async t=>{
  const {blue,red,b}=await cardRoom(t);
  await blue({type:'claim',team:'red',slot:4});
  await assert.rejects(red(choose('red')),/让出/);
  assert.equal((await blue({type:'sync'})).room.seats[3].owner,b.welcome.me);
  await blue({type:'release'});
  await red({type:'configure',team:'red',slot:1,model:2763});
  await red(choose('red'));
  await blue({type:'claim',team:'red',slot:1});
  await assert.rejects(red(choose('red','cards')),/让出/);
  await blue({type:'release'});
  const old=await red(choose('red','cards'));
  assert.equal(old.room.seats[0].model,2763);
  assert.ok(old.room.seats.every(p=>!p.owner));
});
test('Astra exhibition needs no drivers, persists across reset, no premature reset by spectators',async t=>{
  const {red,blue,change}=await cardRoom(t);
  await assert.rejects(red({type:'start'}),/入席/);
  await red(choose('blue'));
  const {game}=await red({type:'start'});
  await assert.rejects(red(choose('blue','cards')),/锁定/);
  change(s=>{s.start=Date.now()-3000;});
  await blue({type:'ended',game});
  await assert.rejects(red({type:'reset'}),/未结束/);
  await red({type:'ended',game});
  const next=await red({type:'reset'});
  assert.deepEqual(next.room.teamStrategies,{red:'cards',blue:astra});
  assert.equal(next.room.phase,'lobby');
});
test('registered slot 7 survives a resume, is aimable and cannot be addressed as old slot 5',async t=>{
  const {red,blue,as,change}=await createRoom(t,teamsRegistry);
  await red(choose('red'));await red(choose('blue'));
  await red({type:'claim',team:'red',slot:7});await blue({type:'claim',team:'blue',slot:3});
  await red({type:'ready'});await blue({type:'ready'});
  const {game}=await red({type:'start'});
  change(s=>{s.start=Date.now()-3000;});
  const sync={type:'sync',game};
  const resume=await red({type:'resume'});
  assert.deepEqual(resume.room.teamStrategies,{red:astra,blue:astra});
  const pilot=as(resume.welcome);
  assert.equal((await pilot({...sync,input:{seq:1,action:{move:[1,0]}}})).accepted,true);
  change(s=>{s.start-=500;});
  const input={seq:1,action:{aim:0,pitch:0},assist:'red-7'};
  assert.equal((await blue({...sync,input})).inputs[0].seat,'red-7');
  await assert.rejects(blue({...sync,input:{...input,seq:2,assist:'red-5'}}),/瞄准/);
});
async function game(t){
  const s=await createRoom(t);
  await s.red({type:'claim',team:'red',slot:2});
  await s.blue({type:'claim',team:'blue',slot:3});
  await s.red({type:'ready'});await s.blue({type:'ready'});
  const match=await s.red({type:'start'});
  assert.equal(match.room.phase,'countdown');
  s.change(r=>{r.start=Date.now()-2000;});
  return {...s,match,sync:{type:'sync',game:match.game}};
}
test('only seat owners can change occupied slots and only host can start',async t=>{
  const {red,blue,b,a,code,send}=await createRoom(t);
  assert.match(code,/^[A-HJ-NP-Z2-9]{6}$/);
  assert(!JSON.stringify(b).includes(a.welcome.token));
  assert(!JSON.stringify(b.room).includes(b.welcome.conn));
  await assert.rejects(send({type:'join',name:'访客',code}),/同名/);
  await assert.rejects(send({type:'join',code,name:'新版'},{...registry,build:'release-2'}),/旧版/);
  await assert.rejects(send({type:'create',build:'old',name:'旧版'}),/刷新/);
  await blue({type:'claim',team:'blue',slot:1});
  await assert.rejects(red({type:'configure',team:'blue',slot:1,tactic:'assault'}),/只能/);
  await blue({type:'ready'});
  const changed=await red({type:'configure',team:'red',slot:2,model:2763});
  assert.equal(changed.room.players.every(p=>!p.ready),true);
  assert.equal(changed.room.seats[1].open,false);
  await assert.rejects(blue({type:'claim',team:'red',slot:2}),/策略卡/);
  await assert.rejects(blue({type:'start'}),/房主/);
  await assert.rejects(red({type:'start'}),/准备/);
});
test('racing claims have one winner and no lost membership',async t=>{
  const {red,blue}=await createRoom(t);
  const q={type:'claim',team:'red',slot:1};
  const r=await Promise.allSettled([red(q),blue(q)]);
  assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
  const {room}=await red({type:'sync'});
  assert.equal(room.players.length,2);
  assert.equal(room.seats.filter(x=>x.owner).length,1);
});
test('commands are server timed, scoped to the pilot, monotone and reconnectable',async t=>{
  const {red,blue,sync,change,as}=await game(t);
  const input={seq:51,seat:'blue-3',tick:1,action:{move:[1,0],aim:1,fire:true}};
  const first=await red({...sync,input});
  assert.equal(first.accepted,true);
  assert(!first.inputs.length);
  change(s=>{s.start-=600;});
  const seen=await blue(sync);
  assert.equal(seen.inputs.length,1);
  assert.equal(seen.inputs[0].seat,'red-2');
  assert(seen.inputs[0].tick>30&&seen.inputs[0].tick<seen.target);
  assert.equal((await red({...sync,input:{seq:54,action:null}})).accepted,true);
  change(s=>{s.start-=600;});
  assert.equal((await red({...sync,input:{...input,seq:53}})).superseded,true);
  const again=await red({type:'resume'});
  await assert.rejects(red(sync),/另一个窗口/);
  assert.equal((await as(again.welcome)({...sync,input:{...input,seq:1}})).accepted,true);
  assert.equal((await blue({...sync,game:'past',input})).accepted,false);
  await assert.rejects(blue({...sync,input:{...input,action:{move:[123,0]}}}),/无效/);
  await assert.rejects(blue({...sync,input:{...input,action:{slot:3}}}),/无效/);
});
test('a disconnected host is replaced; its seat stays reserved during play',async t=>{
  const {a,b,change,red,blue,sync}=await game(t);
  change(s=>{s.players[0].seen-=62000;});
  const {room}=await blue(sync);
  assert.equal(room.host,b.welcome.me);
  assert.equal(room.seats[1].owner,a.welcome.me);
  assert.equal(room.players[0].connected,false);
  const resumed=await red({type:'resume'});
  assert.equal(resumed.room.players[0].connected,true);
  assert.equal(resumed.room.host,b.welcome.me);
  await assert.rejects(blue({type:'reset'}),/还未结束/);
});
test('same-tick movement preserves one-shot orders without latching fire',async t=>{
  const {db,red,sync}=await game(t);
  // Freeze SQL time to put both packets in the exact same simulation step.
  const prepare=db.prepare;
  const at=Date.now();
  db.prepare=text=>prepare(text.replaceAll("CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)",String(at)));
  const ammo={amount:20,remote:false};
  await red({...sync,input:{seq:1,action:{buy_ammo:ammo,remote_heal:true,fire:true,jump:.5,assembly_cancel:true}}});
  await red({...sync,input:{seq:2,action:{move:[0,1]}}});
  const rows=db.sql.prepare('SELECT payload FROM arena_actions').all();
  assert.equal(rows.length,1);
  const {action,tap}=JSON.parse(rows[0].payload);
  assert.ok(tap);
  assert.equal(action.jump,.5);
  assert.equal(action.assembly_cancel,true);
  assert.equal(action.remote_heal,true);
  assert.deepEqual(action.buy_ammo,ammo);
  assert.deepEqual(action.move,[0,1]);
  assert.equal(action.fire,undefined);
});
test('pagination never advances through a partially fetched tick',async t=>{
  const {db,match,red,sync,change}=await game(t);
  change(s=>{s.start-=12000;});
  const q=db.sql.prepare('INSERT INTO arena_actions(game,seat,tick,seq,payload,expires) VALUES (?,?,?,?,?,?)');
  for(let i=0;i<316;i++)q.run(match.game,i%2?'red-2':'blue-3',Math.floor(i/2),i+1,'{}',Date.now()+5000);
  const first=await red(sync);
  assert.equal(first.more,true);
  assert.equal(first.target,150);
  const second=await red({...sync,after:first.inputs.at(-1).id});
  assert.equal(second.inputs[0].tick,first.target);
  assert.equal(second.inputs.length,15);
  assert.equal(second.more,false);
  assert(second.target>158);
});
test('only same-origin JSON clients may submit rooms',async t=>{
  const app=handle(registry),DB=database(t);
  const call=(origin,body)=>app.fetch(new Request('https://game.example/api/online/room',{
    method:'POST',body,headers:{'Content-Type':'application/json',Origin:origin}
  }),{DB});
  assert.equal((await call('null','{}')).status,403);
  assert.equal((await call('https://game.example','x'.repeat(4100))).status,400);
  assert.equal((await call('https://game.example',JSON.stringify({type:'create',name:'A',build:registry.build}))).status,200);
});
test('a lobby refresh clears readiness while a new browser loads the engine',async t=>{
  const {red,blue,b}=await createRoom(t);
  await blue({type:'claim',team:'blue',slot:3});
  await blue({type:'ready'});
  const resumed=await blue({type:'resume'});
  assert.equal(resumed.room.players.find(p=>p.id===b.welcome.me).ready,false);
  await assert.rejects(red({type:'start'}),/准备/);
});
