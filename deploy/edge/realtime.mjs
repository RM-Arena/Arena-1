// A single SQLite-backed Durable Object owns each room. No D1 or network
// round-trip is needed to accept an input or decide which tick it belongs to.
import {Invalid,control,elect,ensure,enter,frameMs,grace,makeCode,newRoom,publicRoom,random,refresh,seated,ticks,validateInput} from './room.mjs';

export function routeSocket(request,env){
  if(!env.ROOMS)return new Response('Realtime rooms unavailable',{status:503});
  if(request.method!=='GET'||request.headers.get('Upgrade')?.toLowerCase()!=='websocket')
    return new Response('WebSocket required',{status:426});
  const url=new URL(request.url),origin=request.headers.get('Origin');
  if(origin!==null&&origin!==url.origin&&(!env.ALLOWED_ORIGIN||origin!==env.ALLOWED_ORIGIN))
    return new Response('Invalid origin',{status:403});
  const requested=url.searchParams.get('code');
  const code=requested===null?makeCode():requested.trim().toUpperCase();
  if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code))return new Response('Invalid room code',{status:400});
  // Only a server-generated ID may create a room. Credentials never go in a URL.
  url.search=new URLSearchParams({code,create:requested===null?'1':'0'});
  return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(new Request(url,request));
}

const encoded=new TextEncoder();
function close(socket,code=1000){
  try{socket.close(code);}catch{/* Already disconnected. */}
}
function send(socket,data){
  try{socket.send(JSON.stringify(data));}catch{close(socket,1011);}
}
const countdown=(s,now)=>Math.max(0,Math.ceil((s.start-now)/1000));
const expires=s=>Math.max(0,...s.players.map(p=>p.seen))+grace;
const targetAt=(s,now)=>Math.max(0,Math.min(ticks,Math.floor((now-s.start)/frameMs)));

export function createArenaRoom(registry){
  return class ArenaRoom {
    sessions=new Map();
    pending=new Map();
    target=0;lastId=0;timer=null;lastSave=0;
    constructor(state){
      this.storage=state.storage;
      this.sql=state.storage.sql;
      // Looking up a nonexistent invitation must not allocate persistent tables.
      if(![...this.sql.exec("SELECT name FROM sqlite_schema WHERE name='room'")].length)return;
      const [row]=this.sql.exec('SELECT contents FROM room WHERE id=1');
      if(!row)return;
      this.s=JSON.parse(row.contents);
      // Room checkpoints are intentionally less frequent than input commits.
      // Never reopen a tick already consumed by a client before an eviction.
      const [last]=this.sql.exec('SELECT last_id,entries FROM frames ORDER BY last_id DESC LIMIT 1');
      this.target=Math.max(this.s.target,last?JSON.parse(last.entries)[0].tick+1:0);
      this.lastId=last?.last_id??0;
    }
    save(now){
      this.lastSave=now;
      this.s.target=this.target;
      this.sql.exec('INSERT OR REPLACE INTO room(id,contents) VALUES(1,?)',JSON.stringify(this.s));
    }
    erase(){
      clearTimeout(this.timer);this.timer=null;
      for(const socket of this.sessions.keys())close(socket);
      this.sessions.clear();this.pending.clear();
      this.target=0;this.lastId=0;this.s=null;
      this.storage.deleteAlarm();
      this.storage.deleteAll();
    }
    alarm(){
      if(!this.s||expires(this.s)<=Date.now())return this.erase();
      return this.storage.setAlarm(expires(this.s));
    }
    fetch(request){
      const url=new URL(request.url);
      const [client,socket]=Object.values(new WebSocketPair());
      const route={create:url.searchParams.get('create')==='1',code:url.searchParams.get('code')};
      socket.accept();
      const timeout=setTimeout(()=>close(socket,1008),10000);
      socket.addEventListener('message',event=>{
        clearTimeout(timeout);
        this.message(socket,route,event.data,Date.now());
      });
      const detach=()=>{
        clearTimeout(timeout);
        this.sessions.delete(socket);
        close(socket);
      };
      socket.addEventListener('close',detach);
      socket.addEventListener('error',detach);
      return new Response(null,{status:101,webSocket:client});
    }
    state(now){
      const s=this.s;
      return {room:publicRoom(s,now),game:s.game,start:s.start,seed:s.seed,now};
    }
    broadcast(data,except){
      const text=JSON.stringify(data);
      for(const socket of this.sessions.keys()){
        if(socket===except)continue;
        try{socket.send(text);}catch{this.sessions.delete(socket);close(socket,1011);}
      }
    }
    hello(socket,route,cmd,now){
      ensure(!route.used,'这个席位已在另一个窗口恢复',true);
      route.used=true;
      ensure(cmd.build===registry.build&&(!registry.teams?.length||cmd.teamProtocol===1),'联机版本已更新，请刷新页面后再试',true);
      const {code,create}=route;
      ensure(create?cmd.type==='create':['join','resume'].includes(cmd.type),'请先加入房间',true);
      let player;
      if(create){
        ensure(!this.s,'房间码已占用，请重新创建',true);
        const s=newRoom(code,registry);
        player=enter(s,cmd,now);
        this.s=s;
        this.sql.exec('CREATE TABLE IF NOT EXISTS room(id INTEGER PRIMARY KEY,contents TEXT NOT NULL)');
        this.sql.exec('CREATE TABLE IF NOT EXISTS frames(last_id INTEGER PRIMARY KEY,entries TEXT NOT NULL)');
        this.storage.setAlarm(now+grace);
      }else{
        const s=this.s;
        ensure(s&&s.code===code,'房间不存在或已关闭',true);
        ensure(s.build===registry.build,'该房间使用旧版仿真，请房主刷新后重建房间',true);
        if(cmd.type==='join')player=enter(s,cmd,now);
        else{
          player=s.players.find(p=>p.token===cmd.token);
          ensure(player,'席位已过期，请重新加入',true);
          for(const [old,session] of this.sessions){
            if(session.player!==player)continue;
            this.sessions.delete(old);
            close(old,4001);
          }
          player.conn=random();player.seen=now;player.connected=true;
          if(s.phase==='lobby')player.ready=false;
          elect(s);
        }
      }
      this.sessions.set(socket,{player,seq:0});
      this.save(now);
      const state=this.state(now);
      send(socket,{...state,welcome:{me:player.id,token:player.token,conn:player.conn}});
      this.broadcast(state,socket);
      if(this.s.game)this.replay(socket,cmd,now);
    }
    replay(socket,cmd,now){
      const game=this.s.game;
      const after=cmd.game===game&&Number.isSafeInteger(cmd.after)&&cmd.after>=0&&cmd.after<=this.lastId?cmd.after:0;
      let inputs=[];
      for(const row of this.sql.exec('SELECT entries FROM frames WHERE last_id>? ORDER BY last_id',after)){
        // A stale cursor inside a tick is safe. Replay that full tick and let
        // the client discard IDs it has already consumed.
        const frame=JSON.parse(row.entries);
        // A page ends before the next *whole* tick, never halfway through it.
        if(inputs.length+frame.length>301){
          send(socket,{game,now,inputs,target:frame[0].tick,more:true});
          inputs=[];
        }
        inputs.push(...frame);
      }
      send(socket,{game,now,inputs,target:this.target,more:false});
    }
    input(session,cmd){
      const s=this.s,seat=seated(s,session.player.id);
      if(!seat||s.phase!=='playing'||cmd.game!==s.game||cmd.round!==undefined&&cmd.round!==s.round)return;
      validateInput(cmd,s.seats);
      if(cmd.seq<=session.seq)return;
      session.seq=cmd.seq;
      const key=seat.team+'-'+seat.slot;
      const action=cmd.action,prior=this.pending.get(key),previous=prior?.action;
      if(action&&previous)for(const name of ['buy_ammo','revive','remote_heal','assembly_extract','assembly_cancel','jump']){
        if(name in previous&&!(name in action))action[name]=previous[name];
      }
      // A click and its release can land in the same 50 ms window. Keep one
      // shot without turning the trigger back on for subsequent steps.
      const tap=action&&!action.fire&&(prior?.tap||previous?.fire);
      this.pending.set(key,{action,assist:action&&cmd.assist||null,...(tap&&{tap:true})});
    }
    advance(now){
      const s=this.s;
      if(!s)return;
      if(expires(s)<=now)return this.erase();
      const before=s.phase,count=s.players.length,connected=s.players.filter(p=>p.connected).length;
      refresh(s,now);
      const changed=before!==s.phase||count!==s.players.length||connected!==s.players.filter(p=>p.connected).length;
      const update=changed||this.countdown!==countdown(s,now);
      this.countdown=countdown(s,now);
      for(const [socket,{player}] of this.sessions){
        if(!player.connected){
          this.sessions.delete(socket);
          close(socket,4000);
        }
      }
      if(!s.players.length)return this.erase();
      if(changed||(now-this.lastSave>=2500&&s.players.some(p=>p.seen>this.lastSave)))this.save(now);
      if(update)this.broadcast(this.state(now));
      if(s.phase!=='playing'&&before!=='playing')return;
      const next=targetAt(s,now);
      if(next<=this.target)return;
      const inputs=[];
      for(const [seat,action] of this.pending){
        inputs.push({id:++this.lastId,tick:this.target,seat,payload:JSON.stringify(action)});
      }
      this.pending.clear();
      // Commit the sealed tick before broadcasting. The DO output gate keeps
      // clients from seeing any frame that would be lost on a restart.
      if(inputs.length)this.sql.exec('INSERT INTO frames VALUES(?,?)',this.lastId,JSON.stringify(inputs));
      this.target=next;
      if(s.phase==='finished')this.save(now);
      this.broadcast({game:s.game,now,inputs,target:next,more:false});
    }
    schedule(now){
      const s=this.s;
      if(!s||(!this.sessions.size&&!this.pending.size)){
        clearTimeout(this.timer);this.timer=null;return;
      }
      let deadline=now+1000;
      if(s.phase==='countdown')deadline=s.start-(countdown(s,now)-1)*1000;
      if(s.phase==='playing')deadline=s.start+(this.target+1)*frameMs;
      // Inputs from several pilots share one timer at the tick boundary.
      if(this.timer&&this.wakeAt<=deadline)return;
      clearTimeout(this.timer);
      this.wakeAt=deadline;
      this.timer=setTimeout(()=>{
        this.timer=null;
        const at=Date.now();
        this.advance(at);
        this.schedule(at);
      },Math.max(1,deadline-now));
    }
    message(socket,route,text,now){
      try{
        ensure(typeof text==='string'&&text.length<=4096&&encoded.encode(text).length<=4096,'消息格式错误',true);
        const cmd=JSON.parse(text);
        ensure(cmd&&typeof cmd.type==='string','消息格式错误',true);
        this.advance(now);
        const session=this.sessions.get(socket);
        if(!session)return this.hello(socket,route,cmd,now);
        const s=this.s;
        session.player.seen=now;
        if(cmd.type==='ping')return send(socket,{type:'pong'});
        if(cmd.type==='input')return this.input(session,cmd);
        control(s,session.player,cmd,registry,now);
        if(s.phase==='finished')this.pending.clear();
        if(cmd.type==='leave'){
          this.sessions.delete(socket);
          send(socket,{left:true});close(socket);
          if(!s.players.length)return this.erase();
        }
        if(cmd.type==='reset'||cmd.type==='start'){
          this.sql.exec('DELETE FROM frames');
          this.pending.clear();this.target=0;this.lastId=0;
          this.countdown=countdown(s,now);
          for(const peer of this.sessions.values())peer.seq=0;
        }
        this.save(now);
        this.broadcast(this.state(now));
      }catch(e){
        if(!(e instanceof Invalid||e instanceof SyntaxError))throw e;
        const fatal=e instanceof SyntaxError||e.fatal||!this.sessions.has(socket);
        send(socket,{error:e instanceof SyntaxError?'消息格式错误':e.message,fatal});
        if(fatal){this.sessions.delete(socket);close(socket,1008);}
      }finally{this.schedule(now);}
    }
  };
}
