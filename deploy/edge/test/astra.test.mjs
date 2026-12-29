import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {loadPyodide} from 'pyodide';
import {openMatch,seedMatch} from '../match.mjs';

const root=new URL('../dist/client/game/',import.meta.url);
const metadata=new URL('models.json',root);
const skip=existsSync(metadata)?false:'Build the web edition to run its team tests';
function fixture(){
  const {teams,build,initial}=JSON.parse(readFileSync(metadata,'utf8'));
  const runtime=new URL(build+'/',root);
  const cards=JSON.parse(readFileSync(new URL('cards.json',runtime),'utf8'));
  const bytes=readFileSync(new URL('arena.wasm',runtime));
  const key='gpt63_astra_persistent',lineups=Object.fromEntries(teams.map(t=>[t.key,t.lineup]));
  function seats(strategies){
    return ['red','blue'].flatMap(team=>lineups[strategies[team]]?
      Object.entries(lineups[strategies[team]]).map(([slot,model])=>({team,slot:Number(slot),model})):
      initial.filter(s=>s.team===team));
  }
  return {teams,bytes,cards,key,seats};
}

test('the edge bundle uses the verified built-in team sources and their real positions',{skip},()=>{
  const {teams,bytes,cards,key,seats}=fixture();
  assert.deepEqual(teams.map(t=>t.key),['gemini4_neon','claude_opus56_blitz','gpt63_astra_persistent']);
  assert.deepEqual(JSON.parse(cards['teams.json']),teams);
  for(const packed of teams){
    const team=new URL(`../../../examples/2027/${packed.key}/`,import.meta.url);
    const manifest=JSON.parse(readFileSync(new URL('manifest.json',team),'utf8'));
    assert.equal(packed.version,manifest.version);
    assert.deepEqual(packed.lineup,manifest.team_lineup);
    assert.equal(cards[`team_${packed.key}.py`],readFileSync(new URL('strategy.py',team),'utf8'));
  }
  const spawn=strategies=>JSON.parse(openMatch(bytes)(0,seedMatch(seats(strategies),3761))).robots;
  const both=spawn({red:key,blue:key});
  for(const team of ['red','blue']){
    const ours=robots=>robots.filter(r=>r.team===team).map(r=>[r.slot,r.model_slot,r.x,r.y]);
    assert.deepEqual(ours(spawn({[team]:key})),ours(both));
  }
});

test('Astra shares one decision per side, releases pilot slots and restarts with fresh memory',{skip},async t=>{
  const {bytes,cards,key,seats}=fixture();
  const py=await loadPyodide({env:{PYTHONHASHSEED:'0'}});
  for(const [name,source] of Object.entries(cards))py.FS.writeFile(name,source);
  py.runPython('import controllers');
  const begin=py.runPython('controllers.begin_match'),act=py.runPython('controllers.decisions');
  t.after(()=>{begin.destroy();act.destroy();});
  const both={red:key,blue:key};
  const layout=JSON.stringify(seats(both));
  assert.throws(()=>begin(layout,JSON.stringify({red:'external'})),/Unknown team/);
  assert.throws(()=>begin(JSON.stringify(seats({})),JSON.stringify(both)),/Unexpected team lineup/);

  // Exercise the production worker's command queue and its real WASM module,
  // using a local Pyodide bridge in place of a browser's nested Worker.
  const plans=[],frames=[];
  const replaced={Worker:globalThis.Worker,self:globalThis.self,postMessage:globalThis.postMessage};
  t.after(()=>{for(const [k,v] of Object.entries(replaced))if(v===undefined)delete globalThis[k];else globalThis[k]=v;});
  globalThis.self={};
  let range;
  globalThis.postMessage=m=>{
    if(m.type==='failure')range.reject(new Error(m.message));
    if(m.type==='frame'){
      frames.push(m);
      if(m.frame.tick===range.end)range.resolve(m);
    }
  };
  t.mock.method(globalThis,'fetch',async()=>new Response(bytes));
  globalThis.Worker=class {
    postMessage(m){
      if(m.type==='start')return begin(JSON.stringify(m.seats),JSON.stringify(m.teamStrategies));
      const solved=act(m.red,m.blue,m.manual,m.tick,m.frame);
      plans.push({tick:m.tick,...JSON.parse(solved)});
      this.onmessage({data:{job:m.job,solved}});
    }
  };
  await import('../simulation.mjs?astra-test');
  async function play(game,teamStrategies){
    range={end:60,...Promise.withResolvers()};
    plans.length=frames.length=0;
    await self.onmessage({data:{type:'start',game,seed:3761,seats:seats(teamStrategies),teamStrategies}});
    const action={move:[0,0],brake:true};
    const entries=[[0,'red-3',action],[2,'red-4',action],[4,'red-4',null]].map(([tick,seat,action],n)=>
      ({id:n+1,tick,seat,payload:JSON.stringify({action})}));
    await self.onmessage({data:{game,target:range.end,entries}});
    return (await range.promise).frame;
  }
  const first=await play('a',both);
  assert.equal(py.runPython('controllers.team_states["red"] is not controllers.team_states["blue"]'),true);
  assert.equal(plans.length,30);
  for(const {tick,auto} of plans){
    assert.deepEqual(Object.keys(auto.blue),['1','3','4','6','7']);
    assert.equal('3' in auto.red,tick>=50,'silent pilot expires at tick 50');
    assert.equal('4' in auto.red,tick!==2,'explicit handback takes effect immediately');
    assert.ok(auto.red[6].drones);
  }
  assert.ok(frames.some(m=>m.manual==='red-3'));
  assert.equal(frames.at(-1).manual,'');
  // Astra now stages its infantry for 0.9 s behind the drone strike. Check
  // both the delayed launch and the actual crossing in the WASM simulation.
  assert.equal(plans.find(p=>p.auto.blue[3].move[0]<0)?.tick,18,'blue 3 leaves at 0.9 s');
  assert.ok(first.robots.find(r=>r.id==='blue-3').x<19,'blue 3 crosses x=19 by 3 s');
  assert.deepEqual(await play('b',both),first);
  const mixed=await play('d',{red:'claude_opus56_blitz',blue:key});
  assert.ok(mixed.robots.find(r=>r.id==='red-7').x>3,'the second bundled team commands its own side');
  assert.deepEqual(Object.keys(plans[0].auto.red),['1','4','6','7']);
  const neon=await play('e',{red:'gemini4_neon',blue:'claude_opus56_blitz'});
  assert.ok(neon.robots.find(r=>r.id==='red-7').x>3,'the third bundled team commands its own side');
  assert.deepEqual(Object.keys(plans[0].auto.red),['1','4','6','7']);
  await play('c',{red:key,blue:'cards'});
  assert.deepEqual(Object.keys(plans[0].auto.blue),['1','2','3','4','5']);
  assert.deepEqual(Object.keys(plans[0].auto.red),['1','4','6','7']);
  assert.equal(py.runPython('len(controllers.team_states)'),1);

  // A click merged with a release must fire just once. The next movement
  // sample must not erase a jump, and the WASM rules must charge for ammo.
  frames.length=0;
  await self.onmessage({data:{type:'start',game:'controls',seed:3761,seats:seats(both),teamStrategies:both}});
  const hold={move:[0,0],fire:false,brake:true};
  const inputs=[[1,hold],[15,hold],[19,hold],[23,{...hold,jump:.5}],[25,hold]];
  const entries=inputs.map(([tick,action],i)=>({tick,id:i+1,seat:'red-3',payload:JSON.stringify({action,tap:tick===23})}));
  for(let target=1;target<=40;target++){
    range={end:target,...Promise.withResolvers()};
    await self.onmessage({data:{game:'controls',target,entries:entries.filter(e=>e.tick===target-1)}});
    await range.promise;
  }
  const events=frames.flatMap(m=>m.frame.events.filter(e=>e.robot==='red-3'));
  assert.deepEqual(events.filter(e=>e.type==='ammo_purchase').map(e=>[e.amount,e.cost]),[[50,50]]);
  assert.equal(events.filter(e=>e.type==='shot').length,1);
  assert.equal(events.filter(e=>e.type==='jump').length,1);
  assert.equal(frames.at(-1).frame.robots.find(r=>r.id==='red-3').ammo,49);
});
