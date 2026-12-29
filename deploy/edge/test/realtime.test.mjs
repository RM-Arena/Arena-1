import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {createArenaRoom,routeSocket} from '../realtime.mjs';

const code='ABCD23',build='web-1';
const registry={build,models:[{id:3,role:'infantry',tactics:{balanced:'test'}}],
  initial:['red','blue'].map(team=>({team,slot:1,owner:null,open:true,model:3,tactic:'balanced'}))};

// Drive the same synchronous SQLite statements and WebSocket handlers used in
// production, with a controllable clock so no test depends on a real network.
function fixture(t,manifest=registry){
  const ArenaRoom=createArenaRoom(manifest);
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const storage={
    sql:{exec:(sql,...values)=>db.prepare(sql).all(...values)},
    setAlarm(at){this.at=at;},deleteAlarm(){this.at=null;},
    deleteAll(){db.exec('DROP TABLE IF EXISTS frames; DROP TABLE IF EXISTS room');}
  };
  let room,now=100000;
  const restart=()=>{room=new ArenaRoom({storage});room.schedule=()=>{};};
  restart();
  const connect=(type,name,props={})=>{
    const route={create:type==='create',code};
    const socket={messages:[],send(text){this.messages.push(JSON.parse(text));},close(status){this.closed??=status;},
      get last(){return this.messages.at(-1);},
      command(cmd){room.message(this,route,JSON.stringify(cmd),now);return this.last;}};
    socket.command({type,name,build,teamProtocol:1,...props});
    socket.welcome=socket.last?.welcome;
    return socket;
  };
  const a=connect('create','房主'),b=connect('join','访客');
  const tick=ms=>{now+=ms;room.advance(now);};
  const start=()=>{
    a.command({type:'claim',team:'red',slot:1});
    b.command({type:'claim',team:'blue',slot:1});
    a.command({type:'ready'});
    b.command({type:'ready'});
    const {game,room:state}=a.command({type:'start'});
    assert.equal(state.phase,'countdown');
    tick(5000);
    assert.equal(b.last.room.phase,'playing');
    return game;
  };
  return {storage,db,tick,connect,restart,start,a,b,get room(){return room;}};
}
const input=(game,seq,action,props={})=>({type:'input',game,seq,action,...props});

test('WebSocket rooms select Astra vs Opus once and retain host changes after a restart',t=>{
  const red='gpt63_astra_persistent',blue='claude_opus56_blitz';
  const {a,b,connect,restart}=fixture(t,{...registry,teams:[
    {key:red,lineup:{3:3}},{key:blue,lineup:{7:3}}
  ]});
  assert.deepEqual(a.messages[0].room.teamStrategies,{red,blue});
  assert.deepEqual(b.last.room.seats.map(s=>s.slot),[3,7]);
  a.command({type:'team_strategy',team:'blue',strategy:'cards'});
  assert.equal(b.last.room.seats[1].slot,1);
  restart();
  const host=connect('resume','房主',{token:a.welcome.token});
  assert.deepEqual(host.last.room.teamStrategies,{red,blue:'cards'});
  assert.equal(host.command({type:'start'}).room.phase,'countdown');
});

test('only server-issued names create rooms, and foreign origins need an explicit match',()=>{
  const ROOMS={idFromName:n=>n,get:id=>({fetch:req=>({id,url:new URL(req.url)})})};
  const route=(search,origin,env={ROOMS},upgrade='websocket')=>routeSocket(
    new Request('https://lobby.test/api/online/ws'+search,{headers:{Upgrade:upgrade,...(origin?{Origin:origin}:{})}}),env);
  assert.equal(route('',null,{}).status,503);
  assert.equal(route('',null,{ROOMS},'http').status,426);
  assert.equal(route('','null').status,403);
  assert.equal(route('','https://foreign.test').status,403);
  assert.equal(route('?code=INVALID',null).status,400);
  const fresh=route('','https://lobby.test');
  assert.match(fresh.id,/^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(fresh.url.searchParams.get('create'),'1');
  const join=route('?create=1&code=abcd23&token=hidden','https://lobby.test');
  assert.equal(join.id,code);
  assert.equal(join.url.search,'?code=ABCD23&create=0');
  assert.equal(route('?code=abcd23','https://allowed.test',{ROOMS,ALLOWED_ORIGIN:'https://allowed.test'}).id,code);
});

test('welcome secrets are private and a resumed seat invalidates the former socket',t=>{
  const {a,b,connect}=fixture(t);
  assert.equal(a.messages[0].room.code,code);
  assert.ok(!JSON.stringify(b.messages).includes(a.welcome.token));
  assert.ok(!JSON.stringify(a.messages).includes(b.welcome.conn));
  assert.equal(connect('join','新版本',{build:'web-2'}).closed,1008);
  assert.equal(connect('resume','访客',{token:'invalid'}).last.fatal,true);
  assert.deepEqual(b.command({type:'ping'}),{type:'pong'});
  assert.match(b.command({type:'start'}).error,/房主/);
  a.command({type:'claim',team:'red',slot:1});
  a.command({type:'ready'});
  const resumed=connect('resume','房主',{token:a.welcome.token});
  assert.equal(a.closed,4001);
  assert.equal(resumed.welcome.me,a.welcome.me);
  assert.notEqual(resumed.welcome.conn,a.welcome.conn);
  assert.equal(resumed.last.room.players[0].ready,false);
  a.command({type:'release'});
  assert.equal(resumed.last.room.seats[0].owner,a.welcome.me);
  assert.match(b.command({type:'claim',team:'red',slot:1}).error,/有人/);
});

test('two drivers see identical completed input ticks, with server timing and one-shot orders',t=>{
  const {a,b,start,tick,db}=fixture(t);
  const game=start();
  a.command(input(game,1,{fire:true,jump:.5,buy_ammo:{remote:true},revive:true,assembly_extract:true}));
  a.command(input(game,2,{fire:false}));
  a.command(input(game,3,{move:[1,0]},{seat:'blue-1',tick:999}));
  a.command(input(game,1,{move:[-1,0]}));
  a.command(input('stale',3,{move:[-1,0]}));
  assert.match(b.command(input(game,1,{move:[99,0]})).error,/无效/);
  b.command(input(game,2,null));
  tick(49);
  assert.equal(db.prepare('SELECT count(*) AS n FROM frames').get().n,0);
  tick(1);
  assert.deepEqual(a.last,b.last);
  assert.equal(a.last.target,1);
  assert.deepEqual(a.last.inputs.map(m=>[m.seat,m.id,m.tick]),[['red-1',1,0],['blue-1',2,0]]);
  const payload=JSON.parse(a.last.inputs[0].payload);
  assert.equal(payload.tap,true);
  assert.deepEqual(payload.action,{move:[1,0],jump:.5,buy_ammo:{remote:true},revive:true,assembly_extract:true});
  assert.equal(JSON.parse(a.last.inputs[1].payload).action,null);
  tick(2200);
  assert.equal(a.last.target,45);
  assert.equal(db.prepare('SELECT count(*) AS n FROM frames').get().n,1);
  a.command({type:'ended',game});
  b.command({type:'ended',game});
  assert.equal(a.last.room.phase,'finished');
  assert.equal(a.command({type:'reset'}).room.phase,'lobby');
  assert.equal(db.prepare('SELECT count(*) AS n FROM frames').get().n,0);
});

test('eviction between checkpoints replays whole ticks in bounded pages and allows a new input sequence',t=>{
  const f=fixture(t),{a,b,start,tick,connect,restart}=f;
  const game=start();
  for(let seq=1;seq<=156;seq++){
    a.command(input(game,seq,{aim:seq/100}));
    b.command(input(game,seq,{aim:-seq/100}));
    tick(50);
  }
  restart();
  assert.equal(f.room.target,156);
  const red=connect('resume','房主',{token:a.welcome.token});
  const pages=red.messages.slice(1);
  assert.deepEqual(pages.map(p=>[p.inputs.length,p.target,p.more]),[[300,150,true],[12,156,false]]);
  assert.equal(pages[0].inputs.at(-1).tick,149);
  assert.equal(pages[1].inputs[0].tick,150);
  const blue=connect('resume','访客',{token:b.welcome.token,game,after:310});
  assert.equal(blue.last.inputs.length,2);
  red.command(input(game,1,{aim:2}));
  tick(50);
  assert.deepEqual(red.last,blue.last);
  assert.equal(red.last.inputs[0].id,313);
  assert.equal(red.last.inputs[0].tick,156);
});

test('lost sockets trigger host election and expiry, and closing the last seat frees storage',t=>{
  const f=fixture(t),{a,b,db,storage,tick}=f;
  f.room.sessions.delete(a);
  tick(5000);
  b.command({type:'ping'});
  tick(5000);
  assert.equal(b.last.room.host,b.welcome.me);
  assert.equal(b.last.room.players[0].connected,false);
  assert.deepEqual(b.command({type:'leave'}),{left:true});
  assert.equal(storage.at,160000);
  t.mock.method(Date,'now',()=>160001);
  f.room.alarm();
  assert.equal(storage.at,null);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='room'").get(),undefined);
  assert.equal(f.connect('join','旧邀请').last.fatal,true);
  const fresh=f.connect('create','新房主');
  assert.deepEqual(fresh.command({type:'leave'}),{left:true});
  assert.equal(storage.at,null);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='room'").get(),undefined);
});
