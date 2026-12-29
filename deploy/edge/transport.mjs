// Same lobby, cockpit and room protocol as the standalone server. The edge
// server owns the seating and the command timeline. Each browser runs the
// game engine independently in a Web Worker; the room has no host socket.
let activeEngine=null;
const registry=()=>fetch('/game/models.json',{cache:'no-store',priority:'high'}).then(r=>r.json());
const transient='房间服务暂时不可用，正在重试';
const oneShot=['buy_ammo','revive','remote_heal','assembly_extract','assembly_cancel','jump'];

export class RoomLink {
  readyState=0;socket=null;session=null;round=0;latest=null;
  get bufferedAmount(){return this.socket?.bufferedAmount??0;}
  pending=Promise.resolve();received=0;inflight=0;lastSuccess=performance.now();
  lastInput='';lastSent=0;timer=null;after=0;game='';manual='';
  constructor(){
    this.registry=registry();
    this.registry.catch(()=>{});
    queueMicrotask(()=>{if(!this.readyState){this.readyState=1;this.onopen?.({});}});
  }
  emit(packet){if(this.readyState===1)this.onmessage?.({data:packet});}
  close(code=1000){
    if(this.readyState>1)return;
    this.readyState=3;
    clearTimeout(this.timer);
    const socket=this.socket;
    this.socket=null;
    socket?.close();
    if(activeEngine?.link===this)activeEngine.link=null;
    this.onclose?.({code});
  }
  // Only the build's own manifest can select the realtime service. Invitations
  // never supply an origin or a token. Resume credentials go in the first frame.
  connectSocket(manifest,hello){
    const endpoint=new URL(manifest.realtime,location.origin);
    if(endpoint.origin===location.origin)endpoint.protocol=location.protocol==='https:'?'wss:':'ws:';
    else if(endpoint.protocol!=='wss:')throw new Error('Invalid room endpoint');
    if(hello.code)endpoint.searchParams.set('code',hello.code);
    if(hello.type==='resume'&&activeEngine&&!activeEngine.failed&&activeEngine.token===hello.token&&activeEngine.build===manifest.build){
      hello.game=activeEngine.game;
      hello.after=activeEngine.after;
    }
    const ws=this.socket=new WebSocket(endpoint.href);
    this.timer=setTimeout(()=>this.close(),13000);
    ws.onopen=()=>{if(this.socket===ws)ws.send(JSON.stringify(hello));};
    ws.onclose=event=>{if(this.socket===ws)this.close(event.code);};
    ws.onmessage=event=>{
      if(this.socket!==ws)return;
      let data;
      try{data=JSON.parse(event.data);}catch{this.close();return;}
      if(data.error){
        this.emit({type:'error',message:data.error,fatal:data.fatal});
        if(data.fatal)this.close();
        return;
      }
      if(data.type==='pong'){this.emit(data);return;}
      if(data.left){this.close();return;}
      if(data.welcome){
        clearTimeout(this.timer);
        this.welcome(data,manifest);
      }
      if(this.session)this.receive(data);
    };
  }
  welcome(data,{models,build}){
    const {token,conn,me}=data.welcome;
    this.me=me;
    this.session={code:data.room.code,token,conn};
    this.emit({type:'welcome',me,token,code:data.room.code,models});
    this.prepareEngine(build);
  }
  sendSocket(msg){
    if(this.socket?.readyState===1)this.socket.send(JSON.stringify(msg));
  }
  async post(command,signal){
    const r=await fetch('/api/online/room',{method:'POST',cache:'no-store',priority:'high',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({...this.session,...command}),signal,
      keepalive:command.type==='leave'});
    if(r.status>=500)throw new Error(transient);
    const data=await r.json();
    if(!r.ok||data.error){
      const err=new Error(data.error||transient);
      err.fatal=data.fatal;err.rejected=true;
      throw err;
    }
    this.lastSuccess=performance.now();
    return data;
  }
  send(raw){
    const msg=JSON.parse(raw);
    // Slot numbers are reused by the two layouts. Ignore stale clicks when
    // a remote host changes a side while a pilot is picking a seat.
    if(msg.type==='claim'||msg.type==='configure')msg.layout=this.room?.teamStrategies?.[msg.team];
    if((msg.type==='ready'||msg.type==='start')&&!activeEngine?.loaded)return;
    if(this.socket){
      if(msg.type==='input'){
        if(msg.round!==this.round||this.room?.phase!=='playing'||this.ended)return;
        msg.game=this.game;
      }
      this.sendSocket(msg);
      if(msg.type==='leave'&&activeEngine?.link===this){activeEngine.worker.terminate();activeEngine=null;}
      return;
    }
    if(msg.type==='ping'){
      if(performance.now()-this.lastSuccess<6000)this.emit({type:'pong'});
      return;
    }
    if(msg.type==='leave'){
      if(this.session)this.post({type:'leave'}).catch(()=>{});
      if(activeEngine?.link===this){activeEngine.worker.terminate();activeEngine=null;}
      return;
    }
    if(msg.type==='input'){
      if(msg.round!==this.round)return;
      // One-shot orders survive later movement samples in the same batch.
      if(msg.action&&this.latest?.action){
        for(const k of oneShot)if(k in this.latest.action&&!(k in msg.action))msg.action[k]=this.latest.action[k];
        if(this.latest.action.fire||this.latest.tap)msg.tap=true;
      }
      this.latest=msg;
      return;
    }
    this.pending=this.pending.then(()=>this.command(msg));
  }
  async command(msg){
    if(this.readyState!==1)return;
    try{
      if(!this.session){
        const manifest=await this.registry;
        if(this.readyState!==1)return;
        msg.build=manifest.build;
        msg.teamProtocol=1;
        if(manifest.realtime)return this.connectSocket(manifest,msg);
      }
      const data=await this.post(msg,AbortSignal.timeout(13000));
      if(this.readyState!==1)return;
      if(data.welcome)this.welcome(data,await this.registry);
      this.receive(data);
      this.poll(0);
    }catch(e){
      // A failed network request while resuming is not a rejected seat.
      // Let the existing reconnect loop keep the tab's credentials and worker.
      if(msg.type==='resume'&&!e.fatal)this.close();
      else this.failure(e);
    }
  }
  failure(e){
    if(this.readyState!==1)return;
    if(e.fatal||!this.session){
      this.emit({type:'error',message:e.rejected?e.message:'无法连接云端房间，请稍后重试',fatal:true});
      this.close();
    }else if(e.rejected)this.emit({type:'error',message:e.message});
    else if(performance.now()-this.lastSuccess>8500)this.close();
    else this.poll(Math.min(1100,250+(performance.now()-this.lastSuccess)/5));
  }
  prepareEngine(build){
    if(activeEngine?.token!==this.session.token||activeEngine?.build!==build||activeEngine.failed){
      activeEngine?.worker.terminate();
      const worker=new Worker('/game/'+build+'/simulation.mjs',{type:'module'});
      const engine={worker,build,loaded:false,failed:false,token:this.session.token,link:this};
      activeEngine=engine;
      worker.onmessage=({data})=>{
        if(data.type==='loaded'){
          engine.loaded=true;
          engine.link?.publish();
        }else{
          if(data.type==='failure')engine.failed=true;
          engine.link?.deliver(data);
        }
      };
      worker.onerror=()=>{
        engine.failed=true;
        engine.link?.deliver({type:'failure',message:'仿真加载失败，请刷新页面'});
      };
    }
    activeEngine.link=this;
  }
  deliver(packet){
    if(this.readyState!==1)return;
    if(packet.type==='failure'){
      this.emit({type:'error',message:packet.message});
      return;
    }
    if(packet.game!==this.game)return;
    if(packet.type==='init'){
      this.emit({type:'init',round:this.round,frame:packet.frame});
    }else if(packet.type==='frame'){
      if(packet.manual!==this.manual){this.manual=packet.manual;this.publish();}
      this.emit({type:'frame',round:this.round,frame:packet.frame});
      if(packet.frame.status==='finished'&&!this.ended){
        this.ended=true;
        this.room.phase='finished';this.publish();
        const ended={type:'ended',game:this.game};
        if(this.socket)this.sendSocket(ended);
        else this.post(ended).catch(e=>this.failure(e));
      }
    }
  }
  publish(){
    if(!this.room)return;
    const pilots=new Set(this.room.players.filter(p=>p.connected).map(p=>p.id));
    const room={...this.room,engineLoading:!activeEngine?.loaded,seats:this.room.seats.map(s=>({...s,
      manual:pilots.has(s.owner)&&this.manual.split(',').includes(s.team+'-'+s.slot)
    }))};
    if(this.ended)room.phase='finished';
    const key=JSON.stringify(room);
    if(key===this.roomKey)return;
    this.roomKey=key;
    this.emit({type:'room',room});
  }
  receive(data){
    if(this.readyState!==1||data.now<this.received)return;
    if(!data.room&&(!this.room||this.game!==data.game))return;
    this.received=data.now;
    if(this.game!==data.game){
      this.game=data.game;this.round=data.room.round;
      this.latest=null;this.lastInput='';this.lastSent=0;this.manual='';this.after=0;this.ended=false;
      if(this.game){
        if(activeEngine.game===this.game)this.after=activeEngine.after;
        activeEngine.game=this.game;activeEngine.after=this.after;
        const mine=data.room.seats.find(s=>s.owner===this.me);
        activeEngine.worker.postMessage({type:'start',game:data.game,seed:data.seed,seats:data.room.seats,
          teamStrategies:data.room.teamStrategies,team:mine?.team});
      }else activeEngine?.worker.postMessage({type:'stop'});
    }
    if(data.room){
      this.room=data.room;
      this.publish();
    }
    if(this.game&&data.inputs&&data.target!==undefined){
      const entries=data.inputs.filter(m=>m.id>this.after);
      if(entries.length)this.after=entries.at(-1).id;
      activeEngine.worker.postMessage({type:'advance',game:this.game,target:data.target,entries});
      activeEngine.after=this.after;
    }
  }
  retryInput(query){
    const sample=query.input;
    if(!sample||query.game!==this.game||this.readyState!==1)return;
    if(sample.seq<this.lastSequence)return;
    if(!this.latest)this.latest=sample;
    else if(this.latest.action&&sample.action)for(const k of oneShot){
      if(k in sample.action&&!(k in this.latest.action))this.latest.action[k]=sample.action[k];
    }
    this.lastInput='';
  }
  poll(delay){
    if(this.readyState!==1)return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.sync(),delay);
  }
  async sync(){
    if(this.readyState!==1)return;
    const live=this.game&&!this.ended&&this.room?.phase!=='lobby';
    if(this.inflight>=(live?3:1)){this.poll(45);return;}
    this.inflight++;
    const was=this.game;
    const query={type:'sync',game:this.game,after:this.after};
    if(live&&this.latest&&this.room?.phase==='playing'){
      const signature=JSON.stringify([this.latest.action,this.latest.assist]);
      if(this.latest.tap||signature!==this.lastInput||performance.now()-this.lastSent>=175){
        query.input=this.latest;
        this.lastSequence=query.input.seq;
        this.lastInput=signature;this.lastSent=performance.now();
        this.latest=null;
      }
    }
    this.poll(live?55:780);
    try{
      const result=await this.post(query,AbortSignal.timeout(6500));
      if(was!==this.game)return;
      if(query.input&&!result.accepted&&!result.superseded)this.retryInput(query);
      this.receive(result);
      if(result.more)this.poll(0);
    }catch(e){
      if(!e.rejected)this.retryInput(query);
      this.failure(e);
    }
    finally{this.inflight--;}
  }
}
