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
