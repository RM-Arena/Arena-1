import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RoomLink} from '../transport.mjs';

async function connect(t,command,fetch){
  t.mock.method(globalThis,'fetch',fetch);
  const link=new RoomLink(),events=[];
  link.onmessage=({data})=>events.push(data);
  link.onclose=()=>events.push({type:'closed'});
  await Promise.resolve();
  link.send(JSON.stringify(command));
  await link.pending;
  return events;
}
test('a network outage during resume keeps the existing seat eligible for retry',async t=>{
  const events=await connect(t,{type:'resume'},async()=>{throw new TypeError('offline');});
  assert.deepEqual(events,[{type:'closed'}]);
});
test('a rejected resume releases the local session',async t=>{
  const events=await connect(t,{type:'resume'},async url=>url.includes('models')?
    Response.json({build:'a'}):Response.json({error:'席位过期',fatal:true},{status:400}));
  assert.deepEqual(events,[{type:'error',message:'席位过期',fatal:true},{type:'closed'}]);
});
test('rooms report connection failures when no seat exists yet',async t=>{
  const events=await connect(t,{type:'create'},async()=>{throw new TypeError('offline');});
  assert.equal(events[0].fatal,true);
  assert.equal(events.at(-1).type,'closed');
});
test('mid-round resume forwards the server roster and both commander selections to the worker',async t=>{
  const previous=globalThis.Worker,messages=[],requests=[];
  globalThis.Worker=class {
    postMessage(data){messages.push(data);}
    terminate(){}
  };
  t.after(()=>{if(previous)globalThis.Worker=previous;else delete globalThis.Worker;});
  const teamStrategies={red:'cards',blue:'gpt63_astra_persistent'};
  const room={code:'AA22BB',players:[{id:'user',connected:true}],teamStrategies,
    seats:[{team:'blue',slot:7,owner:'user',model:2772}],round:3,phase:'playing'};
  t.mock.method(globalThis,'fetch',async(url,req)=>{
    if(url.includes('models'))return Response.json({build:'test-2',models:[]});
    requests.push(JSON.parse(req.body));
    return Response.json({room,game:'third',seed:456,now:requests.length,
      welcome:{token:'token',conn:'new-link',me:'user'}});
  });
  const link=new RoomLink(),updates=[];
  link.onmessage=({data})=>{if(data.type==='room')updates.push(data.room);};
  link.poll=()=>{};
  await Promise.resolve();
  link.send(JSON.stringify({type:'resume',token:'token',code:room.code}));
  await link.pending;
  assert.equal(requests[0].teamProtocol,1);
  assert.deepEqual(messages,[{type:'start',game:'third',seed:456,team:'blue',seats:room.seats,teamStrategies}]);
  assert.deepEqual(updates[0].teamStrategies,teamStrategies);
  link.send(JSON.stringify({type:'leave'}));
  link.close();
});
test('the room remains usable but cannot be readied before both workers load',async t=>{
  const previous=globalThis.Worker;
  let worker;
  globalThis.Worker=class {
    constructor(){worker=this;}
    terminate(){}
  };
  t.after(()=>{if(previous)globalThis.Worker=previous;else delete globalThis.Worker;});
  const room={code:'AA22BB',players:[{id:'user',connected:true}],seats:[],round:0,phase:'lobby'};
  const commands=[];
  t.mock.method(globalThis,'fetch',async (url,req)=>{
    if(url.includes('models'))return Response.json({build:'test',models:[]});
    const cmd=JSON.parse(req.body);
    commands.push(cmd.type);
    return Response.json({room,game:'',now:commands.length,
      welcome:cmd.type==='create'?{token:'unit-test',conn:'link',me:'user'}:undefined});
  });
  const link=new RoomLink(),states=[];
  link.onmessage=({data})=>{if(data.type==='room')states.push(data.room.engineLoading);};
  link.poll=()=>{};
  await Promise.resolve();
  link.send(JSON.stringify({type:'create',name:'driver'}));
  await link.pending;
  link.send(JSON.stringify({type:'ready'}));
  link.send(JSON.stringify({type:'start'}));
  await link.pending;
  assert.deepEqual(commands,['create']);
  assert.deepEqual(states,[true]);
  worker.onmessage({data:{type:'loaded'}});
  link.send(JSON.stringify({type:'ready'}));
  await link.pending;
  assert.deepEqual(states,[true,false]);
  assert.deepEqual(commands,['create','ready']);
  link.send(JSON.stringify({type:'leave'}));
  link.close();
});

test('WebSocket rooms push whole ticks, resume from the worker cursor and never poll D1',async t=>{
  const saved={WebSocket:globalThis.WebSocket,Worker:globalThis.Worker,location:globalThis.location};
  t.after(()=>{for(const [k,v] of Object.entries(saved)){
    if(v===undefined)delete globalThis[k];else globalThis[k]=v;
  }});
  const requests=[],sockets=[],frames=[];
  const endpoint='wss://worker.example/api/online/ws';
  globalThis.location=new URL('https://site.example/#room=AA22BB');
  t.mock.method(globalThis,'fetch',async url=>{
    requests.push(url);
    return Response.json({build:'socket-build',models:[],realtime:endpoint});
  });
  globalThis.Worker=class {
    postMessage(packet){frames.push(packet);}
    terminate(){}
  };
  globalThis.WebSocket=class {
    sent=[];readyState=1;bufferedAmount=81;
    constructor(url){this.url=url;sockets.push(this);}
    send(raw){this.sent.push(JSON.parse(raw));}
    receive(data){this.onmessage({data:JSON.stringify(data)});}
    close(){this.readyState=3;}
  };
  const room={code:'AA22BB',players:[{id:'pilot',connected:true}],seats:[{team:'red',slot:3,owner:'pilot'}],
    round:1,phase:'playing'};
  const welcome={me:'pilot',token:'private',conn:'connection'};
  async function join(hello){
    const link=new RoomLink();
    t.after(()=>link.close());
    await Promise.resolve();
    link.send(JSON.stringify(hello));
    await link.pending;
    const ws=sockets.at(-1);
    ws.onopen();
    ws.receive({now:1,room,welcome,game:'g',seed:20});
    return {ws,link};
  }
  const {ws,link}=await join({type:'create',name:'pilot'});
  assert.equal(ws.url,endpoint);
  assert.equal(link.bufferedAmount,81);
  link.send(JSON.stringify({type:'input',round:0,seq:1,action:null}));
  link.send(JSON.stringify({type:'input',round:1,seq:2,action:{move:[1,0]}}));
  assert.deepEqual(ws.sent.map(m=>m.type),['create','input']);
  assert.equal(ws.sent[1].game,'g');
  const first={id:1,tick:0};
  ws.receive({now:2,inputs:[first],game:'g',target:1});
  assert.deepEqual(frames.at(-1),{type:'advance',game:'g',target:1,entries:[first]});
  link.close();
  const resumed=await join({type:'resume',code:room.code,token:welcome.token});
  assert.equal(resumed.ws.url,endpoint+'?code=AA22BB');
  assert.equal(resumed.ws.sent[0].after,1);
  assert.equal(resumed.ws.sent[0].game,'g');
  const second={id:2,tick:1};
  resumed.ws.receive({now:3,inputs:[first,second],game:'g',target:2});
  assert.deepEqual(frames.at(-1).entries,[second]);
  resumed.link.send('{"type":"leave"}');
  assert.deepEqual(resumed.ws.sent.at(-1),{type:'leave'});
  assert.deepEqual(requests,['/game/models.json','/game/models.json']);
});
