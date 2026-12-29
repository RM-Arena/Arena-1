// node scripts/online_latency.mjs http://127.0.0.1:18767 --transport ws --seconds 11
// Two real seats, one monotonic clock. Measure outbound input to sealed input
// delivery, excluding keyboard sampling, local simulation and rendering.
import http from 'node:http';
import http2 from 'node:http2';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseArgs} from 'node:util';

const {positionals,values}=parseArgs({allowPositionals:true,options:{
  transport:{type:'string',default:'ws'},seconds:{type:'string',default:'11'},help:{type:'boolean'},
  'ws-origin':{type:'string'}
}});
const duration=Number(values.seconds)*1000,ws=values.transport==='ws';
const override=values['ws-origin'];
if(values.help||positionals.length>1||!['ws','http'].includes(values.transport)||!ws&&override!==undefined||
   !(duration>=1000&&duration<=60000)){
  console.error('Usage: node scripts/online_latency.mjs [origin] --transport ws|http --seconds 1..60 [--ws-origin https://worker.example]');
  process.exit(values.help?0:1);
}
const url=new URL(positionals[0]??'http://127.0.0.1:18767');
const local=u=>['127.0.0.1','localhost','[::1]'].includes(u.hostname);
if(url.protocol!=='https:'&&!(local(url)&&url.protocol==='http:')||url.username||url.password)
  throw Error('Expected an HTTPS origin or a local HTTP server');
const {origin}=url,tls=url.protocol==='https:',now=()=>performance.now();
const edges=new Set(),health=[];
let stopped=false,endpoint;

// The page origin stays fixed when the socket runs on a separate Worker.
// Require an explicit override for custom domains outside the hosting origin.
function socketEndpoint(realtime){
  const path='/api/online/ws';
  const address=override??realtime??path;
  if(typeof address!=='string'||/[\\?#\s]/.test(address))throw Error('Invalid WebSocket address');
  const target=address===path?new URL(path,origin):new URL(address);
  if(override!==undefined&&target.pathname==='/')target.pathname=path;
  if(override!==undefined||address===path){
    if(target.protocol==='https:')target.protocol='wss:';
    if(target.protocol==='http:')target.protocol='ws:';
  }
  const loopback=!tls&&local(target)&&target.protocol==='ws:';
  if((target.protocol!=='wss:'&&!loopback)||target.username||target.password||target.pathname!==path)
    throw Error('Expected a secure WebSocket address at '+path);
  if(override===undefined&&target.host!==url.host&&
    !(tls&&!target.port&&/^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(target.hostname)))
    throw Error('Untrusted WebSocket host. Use --ws-origin to select the backend explicitly.');
  return target.href;
}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{stopped=true;});
function stats(samples){
  const sorted=[...samples].sort((a,b)=>a-b);
  const percentile=p=>sorted.length?Math.round(sorted[Math.ceil(sorted.length*p)-1]):null;
  return {n:sorted.length,p50:percentile(.5),p95:percentile(.95),max:percentile(1)};
}

// Keep an independent connection pool per pilot. The public site supports
// HTTP/2 multiplexing. Local Wrangler serves plain HTTP/1.1 by default.
function request(client,command){
  const method=command?'POST':'GET',path=command?'/api/online/room':'/api/health';
  const headers=command?{origin,'content-type':'application/json'}:{};
  const body=command?JSON.stringify({...client.auth,...command}):undefined;
  return new Promise((resolve,reject)=>{
    const start=now();
    const req=tls?client.connection.request({':method':method,':path':path,...headers}):
      http.request(origin+path,{method,headers,agent:client.connection});
    req.on('error',reject);
    req.setTimeout(6500,()=>req.destroy(Error('HTTP timeout')));
    req.on('response',response=>{
      const status=tls?response[':status']:response.statusCode;
      const ray=(tls?response:response.headers)['cf-ray'];
      if(ray)edges.add(ray.split('-').at(-1));
      const stream=tls?req:response;
      let text='';
      stream.setEncoding('utf8');
      stream.on('error',reject);
      stream.on('data',chunk=>{text+=chunk;});
      stream.on('end',()=>{
        const end=now();
        try{
          const data=JSON.parse(text);
          if(status!==200||data.error)throw Error(data.error||'HTTP '+status);
          resolve({data,end,ms:end-start});
        }catch(error){reject(error);}
      });
    });
    req.end(body);
  });
}

class Pilot {
  sent=new Map();own=new Map();peer=new Map();sync=[];
  after=0;lastClock=0;skips=0;errors=0;rejected=0;unknown=0;
  constructor(team){
    this.team=team;
    this.connection=tls?http2.connect(origin):new http.Agent({keepAlive:true,maxSockets:3});
    this.connection.on('error',e=>{this.failed=e;});
  }
  check(){
    if(this.failed)throw this.failed;
    if(stopped)throw Error('Interrupted');
  }
  async waitFor(done,step){
    const until=now()+12000;
    while(!done()){
      this.check();
      if(now()>until)throw Error(this.team+' timed out waiting for '+step);
      await sleep(10);
    }
  }
  receive(data,end){
    if(data.error)throw Error(data.error);
    if(data.left){this.left=true;return;}
    if(data.welcome){
      const {token,conn,me}=data.welcome;
      this.auth={code:data.room.code,token,conn};
      this.me=me;
    }
    if(data.now<this.lastClock)return;
    if(data.now)this.lastClock=data.now;
    if(data.room)this.room=data.room;
    if(data.game)this.game=data.game;
    for(const entry of data.inputs??[]){
      if(entry.id<=this.after)continue;
      this.after=entry.id;
      const sender=pilots.find(p=>p.seat===entry.seat);
      const aim=JSON.parse(entry.payload).action?.aim;
      const sent=sender?.sent.get(aim);
      if(sent===undefined){this.unknown++;continue;}
      (sender===this?this.own:this.peer).set(aim,end-sent);
    }
  }
  async join(build,code){
    const type=code?'join':'create';
    if(ws){
      const address=new URL(endpoint);
      if(code)address.searchParams.set('code',code);
      const socket=this.socket=new WebSocket(address,{headers:{origin}});
      socket.onmessage=event=>{
        const end=now();
        try{this.receive(JSON.parse(event.data),end);}
        catch(e){this.failed=e;}
      };
      socket.onerror=e=>{this.failed=e.error||Error('WebSocket connection failed');};
      socket.onclose=e=>{if(!this.leaving)this.failed=Error('Unexpected WebSocket close '+e.code);};
      await this.waitFor(()=>socket.readyState===WebSocket.OPEN,'WebSocket open');
      this.heartbeat=setInterval(()=>{
        if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'ping'}));
      },3000);
    }
    const start=now();
    await this.control({type,build,teamProtocol:1,code,name:'Timing-'+this.team},()=>this.auth);
    this.joinMs=Math.round(now()-start);
    const {team,room}=this;
    const slot=room.seats.find(s=>s.team===team&&s.open&&!s.owner)?.slot;
    if(slot===undefined)throw Error('No open seat for '+team);
    this.seat=team+'-'+slot;
    await this.control({type:'claim',team,slot,layout:room.teamStrategies?.[team]},
      ()=>this.room.seats.some(s=>s.owner===this.me));
  }
  async control(command,done){
    this.check();
    if(ws)this.socket.send(JSON.stringify(command));
    else{
      const {data,end}=await request(this,command);
      this.receive(data,end);
    }
    await this.waitFor(done,command.type);
  }
  async poll(input){
    try{
      const {data,end,ms}=await request(this,{type:'sync',game:this.game,after:this.after,input});
      if(input){
        this.sync.push(ms);
        if(data.accepted===false)this.rejected++;
      }
      this.receive(data,end);
    }catch(e){
      if(++this.errors>=3)this.failed=e;
    }
  }
  async play(start,offset){
    const inFlight=new Set();
    await sleep(offset);
    try{
      // Keep receiving for 650 ms after both clients stop producing inputs.
      while(now()<start+duration+650){
        this.check();
        if(inFlight.size>=3){this.skips++;await sleep(45);continue;}
        let input;
        const t=now();
        if(t<start+duration){
          // A unique legal aim per sample survives across both transports,
          // including when the server coalesces changes in the same tick.
          const seq=this.sent.size+1,aim=(this.team==='red'?seq:-seq)/1000;
          this.sent.set(aim,t);
          input={seq,action:{move:[0,0],aim,pitch:0,fire:false}};
        }
        if(ws){
          if(input)this.socket.send(JSON.stringify({type:'input',game:this.game,...input}));
        }else{
          const task=this.poll(input);
          inFlight.add(task);
          task.finally(()=>inFlight.delete(task));
        }
        await sleep(55);
      }
    }finally{await Promise.all(inFlight);}
    this.check();
  }
  async leave(){
    this.leaving=true;
    clearInterval(this.heartbeat);
    try{
      if(this.auth){
        if(ws){
          if(this.socket.readyState!==WebSocket.OPEN)throw Error('Socket already closed');
          this.socket.send(JSON.stringify({type:'leave'}));
          const until=now()+2500;
          while(!this.left&&this.socket.readyState===WebSocket.OPEN&&now()<until)await sleep(10);
          if(!this.left)throw Error('Missing WebSocket leave acknowledgement');
        }else await request(this,{type:'leave'});
      }
    }finally{
      this.socket?.close();
      this.connection.destroy();
    }
  }
}
const pilots=[new Pilot('red'),new Pilot('blue')];
const [red,blue]=pilots;
function results(group){
  const sum=field=>group.reduce((total,p)=>total+p[field],0);
  return {
    sent:group.reduce((n,p)=>n+p.sent.size,0),
    ownMs:stats(group.flatMap(p=>[...p.own.values()])),
    peerMs:stats(group.flatMap(p=>[...p.peer.values()])),
    ...(!ws&&{syncMs:stats(group.flatMap(p=>p.sync)),rejected:sum('rejected'),throttled:sum('skips')}),
    errors:sum('errors'),unmatched:sum('unknown')
  };
}
try{
  const warm=await Promise.all(pilots.map(p=>request(p)));
  const {build}=warm[0].data;
  if(!build||build!==warm[1].data.build)throw Error('Inconsistent /api/health build');
  if(ws)endpoint=socketEndpoint(warm[0].data.realtime);
  for(let i=0;i<10;i++){
    health.push((await request(pilots[i%2])).ms);
    await sleep(70);
  }
  await red.join(build);
  await blue.join(build,red.auth.code);
  for(const pilot of pilots)await pilot.control({type:'ready'},()=>pilot.room.players.some(p=>p.id===pilot.me&&p.ready));
  await red.control({type:'start'},()=>red.game);
  if(!ws){
    await sleep(5050);
    for(const p of pilots)await p.control({type:'sync',game:red.game,after:0},()=>p.room.phase==='playing');
  }else for(const p of pilots)await p.waitFor(()=>p.room.phase==='playing','playing');
  const start=now();
  const runs=await Promise.allSettled([red.play(start,0),blue.play(start,26)]);
  for(const run of runs)if(run.status==='rejected')throw run.reason;
  console.log(JSON.stringify({
    origin,build,transport:values.transport,endpoint,durationMs:duration,httpEdges:[...edges],
    healthMs:stats(health),createMs:red.joinMs,joinMs:blue.joinMs,
    total:results(pilots),red:results([red]),blue:results([blue])
  },null,2));
  if(pilots.some(p=>!p.own.size||!p.peer.size||p.errors||p.unknown))process.exitCode=1;
}catch(e){
  console.error('Latency test failed:',e.message);
  process.exitCode=1;
}finally{
  for(const p of [blue,red]){
    try{await p.leave();}
    catch(e){console.error('Failed to leave as '+p.team+':',e.message);process.exitCode=1;}
  }
}
