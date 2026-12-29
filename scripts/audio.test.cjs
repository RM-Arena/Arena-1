const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function compile(name,imports={},extras={}){
 if(name==='media')imports={'./recordingLayers':{},'./i18n/locale':{t:text=>text},...imports};
 const source=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const scope={exports:{},require:n=>{if(!(n in imports))throw new Error('Unexpected import '+n);return imports[n];},Float32Array,Map,Set,Math,Promise,Error,window:{setTimeout:()=>0},...extras};vm.runInNewContext(code,scope);return scope.exports;
}
const identity=compile('strategyIdentity'),playlist=compile('audioPlaylist'),killAnnouncements=compile('killAnnouncements'),{MUSIC,broadcastMusicCue,audibleEvents}=playlist;
// Constant-level stand-ins for the masters: the shared target, a hot upload and the very quiet MVP
// theme (the shipped file measures about -36 dBFS gated RMS; the stub uses -39 to exercise the same
// path). The last one catches a clamp that would leave a quiet soundtrack inaudible.
const LEVEL_AMPLITUDE=10**(-10/20),HOT_AMPLITUDE=10**(-6/20),QUIET_AMPLITUDE=10**(-39/20);
class Param{value=0;setValueAtTime(v){this.value=v;}setTargetAtTime(v){this.value=v;}exponentialRampToValueAtTime(v){this.value=v;}cancelScheduledValues(){}}
class Node{gain=new Param();frequency=new Param();Q=new Param();playbackRate=new Param();connections=[];connect(node){this.connections.push(node);return node;}disconnect(){}start(at,offset=0){this.started={at,offset};}stop(at){this.stopped=at;}}
class Context{
 currentTime=0;state='suspended';sampleRate=1000;destination=new Node();sources=[];
 createPanner(){const n=new Node();for(const p of ['positionX','positionY','positionZ'])n[p]=new Param();return n;}createGain(){return new Node();}createMediaStreamDestination(){return new Node();}createConvolver(){return new Node();}
 createDynamicsCompressor(){const n=new Node();for(const p of ['threshold','knee','ratio','attack','release'])n[p]=new Param();return n;}
 createBuffer(channels,length,rate){return {duration:length/rate,getChannelData:()=>new Float32Array(length)};}
 createBufferSource(){const n=new Node();this.sources.push(n);return n;}createOscillator(){return new Node();}createWaveShaper(){return new Node();}createBiquadFilter(){return new Node();}
 decodeAudioData(data){
  const duration=data.url.includes('/announcer/')?3:data.url.includes('countdown')?5:(data.url.includes('summoning')||data.url.includes('match-theme'))?113.92:32;
  // A real decoded buffer, so the player's loudness pass runs. The default already sits on the
  // shared -10 dBFS target; victory is a hot upload and mvp-theme is the quiet real-world master.
  const amplitude=data.url.includes('victory')?HOT_AMPLITUDE:data.url.includes('mvp-')?QUIET_AMPLITUDE:LEVEL_AMPLITUDE;
  const channel=new Float32Array(Math.max(1,Math.round(duration*1000)));channel.fill(amplitude);
  return Promise.resolve({duration,url:data.url,length:channel.length,sampleRate:1000,numberOfChannels:1,getChannelData:()=>channel});
 }
 resume(){this.state='running';return Promise.resolve();}suspend(){this.state='suspended';return Promise.resolve();}close(){this.state='closed';return Promise.resolve();}
 advance(seconds){if(this.state==='running')this.currentTime+=seconds;}
}
function harness(fetcher=async url=>({ok:true,arrayBuffer:async()=>({url})})){
 const {ArenaAudio}=compile('media',{'./arenaFoley':compile('arenaFoley',{'./foleyCues':compile('foleyCues'),'./buyback':compile('buyback')},{fetch:fetcher}),'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{AudioContext:Context,fetch:fetcher});return new ArenaAudio();
}
async function flush(){for(let i=0;i<12;i++)await Promise.resolve();}
test('recorded video headings use display names and the actual season and roster',()=>{
 const labels=[],ctx={fillRect(){},drawImage(){},fillText(text){labels.push(text);}};
 const {BroadcastRecorder}=compile('media',{'./arenaFoley':compile('arenaFoley',{'./foleyCues':compile('foleyCues'),'./buyback':compile('buyback')}),'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{document:{createElement:()=>({getContext:()=>ctx})}});
 const recorder=new BroadcastRecorder({});recorder.source={width:1920,height:1080};recorder.recorder={state:'recording'};
 const robots=['red','blue'].flatMap(team=>[1,3,4,6,7].map(slot=>({team,slot,role:'infantry',alive:true,hp:100,max_hp:100,heat:0,max_heat:40})));
 const frame={season:'2027',remaining:420,seed:42,status:'running',arena:{name:'rmuc2027'},robots,teams:{red:{score:0},blue:{score:0}},bases:{red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}}};
 recorder.draw(frame,{teams:{red:{name:'claude_opus55_xhigh_2027_team',display_name:'赛事基线 2027'},blue:{name:'claude_opus55_xhigh_2027_hold'}}});
 assert.ok(labels.some(t=>t.includes('基线策略 2027')));
 assert.ok(labels.some(t=>t.includes('5v5 / RMUC 2027')));
 assert.doesNotMatch(labels.join('\n'),/rulebook|赛事|6v6|RMUC 2026/i);
});
test('2027 recordings carry both control degrees, which decide timeouts, and 2026 ones do not',()=>{
 const labels=[],ctx={fillRect(){},drawImage(){},fillText(text,x){labels.push([String(text),x]);}};
 const {BroadcastRecorder}=compile('media',{'./arenaFoley':compile('arenaFoley',{'./foleyCues':compile('foleyCues'),'./buyback':compile('buyback')}),'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{document:{createElement:()=>({getContext:()=>ctx})}});
 const recorder=new BroadcastRecorder({});recorder.source={width:1920,height:1080};recorder.recorder={state:'recording'};
 const bases={red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}};
 recorder.draw({season:'2027',remaining:200,seed:42,status:'running',arena:{name:'rmuc2027'},robots:[],teams:{red:{score:0,control:37.8},blue:{score:0,control:12.2}},bases},null);
 assert.ok(labels.some(([t])=>t==='控制度'));
 assert.ok(labels.some(([t,x])=>t==='37'&&x<960)&&labels.some(([t,x])=>t==='12'&&x>960));
 labels.length=0;
 recorder.draw({remaining:200,seed:42,status:'running',arena:{name:'rmuc2026'},robots:[],teams:{red:{score:0},blue:{score:0}},bases},null);
 assert.ok(!labels.some(([t])=>t==='控制度'));
});
const state={page:'arena',hangar:false,prematch:null,post:null,status:'ready'};

test('every cue ships a real theme file, with the MP3 twin as its fallback',()=>{
 const exists=url=>fs.existsSync(path.join(__dirname,'../frontend/public',url));
 const listed=value=>Array.isArray(value)?value:value?[value]:[];
 assert.equal(new Set(Object.values(MUSIC).map(t=>t.url)).size,12);
 assert.equal(Object.keys(MUSIC).filter(cue=>MUSIC[cue].uploadOnly).length,0,'no cue may rely on an operator install');
 for(const cue of Object.keys(MUSIC)){
  const chain=[...listed(MUSIC[cue].override),MUSIC[cue].url,...listed(MUSIC[cue].fallback)];
  // The theme is a project asset: every cue names a file the repository ships, so it is scored out
  // of the box. Only the `<cue>-custom.*` override may be absent.
  assert.ok(exists(MUSIC[cue].url),cue+' has no shipped file: '+MUSIC[cue].url);
  assert.ok(chain.every(url=>!url.includes('-custom.')||listed(MUSIC[cue].override).includes(url)),cue+' names a stray override');
  // The opening is the project's own theme; the sting is what looping falls back to.
  assert.ok(!chain.some(url=>url.includes('summoning-glory')&&cue==='match'),'match must not fall back to the old track');
  if(cue!=='match')assert.notEqual(MUSIC[cue].url,MUSIC.match.url);
  // Both encodings ship for the cues the player can hand off or loop, so a browser without AAC is
  // never silent where a theme exists.
  if(MUSIC[cue].override)assert.ok(chain.some(url=>url.endsWith('-theme.mp3')),cue+' ships no MP3 twin');
 }
 assert.ok(MUSIC.match_alt.url.includes('summoning-glory'),'the looping hand-off is the repository sting');
});
test('menus, hangar, self-check, pick, countdown and each result screen select their own cue',()=>{
 for(const [stage,cue] of [[{page:'home'},'home'],[{page:'history'},'lobby'],[{hangar:true},'hangar'],[{modal:true},'setup'],[{prematch:'self_check'},'pick'],[{prematch:'self_check',free:true},'self_check_free'],[{prematch:'self_check',picking:true},'setup'],[{prematch:'self_check',free:true,picking:true},'setup'],[{prematch:'countdown'},'match'],[{post:'victory'},'victory'],[{post:'results'},'results'],[{post:'mvp'},'mvp'],[{status:'running'},'match']])assert.equal(broadcastMusicCue({...state,...stage}),cue);
 // The lineup theme starts only after the picker. Countdown starts the match theme.
 assert.equal(broadcastMusicCue({...state,prematch:'countdown',picking:true}),'match');
 // The installed recording scores the opening once; every loop after it is the repository's sting.
 assert.equal(MUSIC.match.then,'match_alt');
 assert.equal(MUSIC.match_alt.then,undefined,'the sting itself keeps looping');
 // The match states still name one cue: which recording it is gets latched when the match starts.
 assert.equal(broadcastMusicCue({...state,status:'running'}),'match');
 assert.equal(broadcastMusicCue({...state,prematch:'countdown'}),'match');
 assert.equal(MUSIC.pick.override[0],'/assets/audio/pick-custom.m4a');
 assert.equal(MUSIC.pick.url,'/assets/audio/pick-theme.m4a','the shipped prep theme scores the walk-on');
 assert.equal(broadcastMusicCue({...state,status:'running',page:'leaderboard'}),'lobby');
 assert.equal(broadcastMusicCue({...state,started:true}),'match');
 assert.equal(broadcastMusicCue({...state,busy:true}),'setup');
 // A finished live match hands back to the setup panel with no cue at all; a replay of one still
 // reads as its data panel, and the ceremony keeps its own music until it is dismissed.
 assert.equal(broadcastMusicCue({...state,status:'finished',started:true}),null);
 assert.equal(broadcastMusicCue({...state,status:'finished',replay:true}),'results');
 assert.equal(broadcastMusicCue({...state,status:'finished',post:'results'}),'results');
 // A falling base keeps the match music until the victory screen brings its own theme.
 assert.equal(broadcastMusicCue({...state,status:'finished',post:'collapse'}),'match');
 assert.equal(broadcastMusicCue({...state,status:'finished',post:'collapse',replay:true}),'match');
});
test('the settled setup screen after a finished match plays no music at all',async()=>{
 const a=harness();a.bgm('results','game-1');await a.enable();await flush();
 assert.equal(a.diagnostics.cue,'results');
 a.bgm(broadcastMusicCue({...state,status:'finished'}),'game-1');await flush();
 assert.equal(a.diagnostics.cue,null,'the next-match setup panel is silent');
 assert.equal(a.diagnostics.wanted,null,'and nothing is queued to come back');
});
test('the RM pre-match plays the pick cue while free battles keep their own walk-on track',()=>{
 // The RM pre-match names its own shipped prep theme.
 assert.equal(broadcastMusicCue({...state,prematch:'self_check'}),'pick');
 assert.equal(MUSIC[broadcastMusicCue({...state,prematch:'self_check'})].url,'/assets/audio/pick-theme.m4a');
 assert.equal(broadcastMusicCue({...state,prematch:'self_check',free:true}),'self_check_free');
 assert.equal(MUSIC.self_check_free.url,'/assets/audio/intro-free.m4a');
 // The 5-4-3-2-1 countdown is already scored with the competition theme: the beeps are layered on it.
 assert.equal(broadcastMusicCue({...state,prematch:'countdown',free:true}),'match');
});
test('the judged plate hit replaces the generic contact, without hiding other impacts',()=>{
 const hit={type:'hit',tick:12,team:'red',x:2,y:3,z:.4},duplicate={...hit,type:'impact'},wall={...duplicate,x:4},later={...duplicate,tick:13};
 const list=audibleEvents([hit,duplicate,wall,later]);assert.equal(list.length,3);assert.ok(!list.includes(duplicate));assert.ok(list.includes(wall));assert.ok(list.includes(later));
});
test('formal music starts at zero after the countdown and plays the MP3 twin when AAC is refused',async()=>{
 // A browser only serves files it can decode: everything here answers 404 except the MP3 twin, which
 // is exactly what a Chromium build without AAC sees for the shipped theme.
 const a=harness(async url=>({ok:url==='/assets/audio/match-theme.mp3',arrayBuffer:async()=>({url})}));
 a.bgm('countdown','game-1',5);await a.enable();await flush();a.context.advance(2);a.bgm('match','game-1');await flush();
 assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.startOffset,0);assert.equal(a.diagnostics.track,MUSIC.match.url);
 assert.equal(a.diagnostics.file,'/assets/audio/match-theme.mp3','the shipped MP3 twin is the in-match source here');
 const s=a.context.sources.at(-1);assert.equal(s.loopStart,0);assert.equal(s.loopEnd,113.92);assert.equal(s.playbackRate.value,1);
});
test('the opening recording plays once, then the repository sting loops for the rest of the match',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();
 assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.track,MUSIC.match.url);
 const opening=a.context.sources.at(-1);
 assert.equal(opening.loop,false,'the opening has to reach its own end, not wrap around');
 a.context.advance(113.92);opening.onended();await flush();
 assert.equal(a.diagnostics.cue,'match_alt');assert.equal(a.diagnostics.track,MUSIC.match_alt.url);
 assert.equal(a.context.sources.at(-1).loop,true,'the sting is what loops afterwards');
 // A speed change or a re-render after the hand-off must not bring the opening back.
 const starts=a.diagnostics.starts;a.bgm('match','game-1',5,4);await flush();
 assert.equal(a.diagnostics.cue,'match_alt');assert.equal(a.diagnostics.starts,starts);
 // The next match opens on the installed recording again.
 a.bgm('match','game-2');await flush();
 assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.track,MUSIC.match.url);
});
test('repeated render updates and playback-speed controls do not restart match music',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();const starts=a.diagnostics.starts;a.context.advance(3);
 for(let i=0;i<20;i++)a.bgm('match','game-1',5,8);
 assert.equal(a.diagnostics.starts,starts);assert.equal(a.diagnostics.position,3);assert.equal(a.context.sources.at(-1).playbackRate.value,1);
});
test('a new match or replay generation restarts at zero even when the cue is still match',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.context.advance(17);const starts=a.diagnostics.starts;
 a.bgm('match','game-2');assert.equal(a.diagnostics.starts,starts+1);assert.equal(a.diagnostics.position,0);assert.equal(a.diagnostics.startOffset,0);
});
test('pause freezes the soundtrack; resume continues without rewinding',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.context.advance(2.5);const starts=a.diagnostics.starts;
 a.setPaused(true);a.context.advance(60);assert.equal(a.diagnostics.position,2.5);a.setPaused(false);await flush();a.context.advance(1);
 assert.equal(a.diagnostics.position,3.5);assert.equal(a.diagnostics.starts,starts);
});
test('switching sound off really mutes the master and re-enabling match music starts from the head',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.context.advance(9);a.disable();assert.equal(a.enabled,false);assert.ok(a.master.gain.value<=.001);assert.equal(a.musicPlaying,false);
 await a.enable();assert.equal(a.diagnostics.startOffset,0);assert.equal(a.diagnostics.position,0);
});
test('each post-match stage changes the actual source buffer',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();
 for(const cue of ['victory','results','mvp','results']){a.bgm(cue,'game-1');await flush();assert.equal(a.diagnostics.cue,cue);assert.equal(a.diagnostics.track,MUSIC[cue].url);assert.notEqual(a.diagnostics.track,MUSIC.match.url);}
});
test('every cue shares one level trim, and cue changes crossfade',async()=>{
 for(const cue of Object.keys(MUSIC))assert.equal(MUSIC[cue].gain,1,cue+' has an unequal level trim');
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();
 assert.ok(Math.abs(a.source.gain.gain.value-1)<1e-6,'the shipped track lands on the common loudness');
 const first=a.context.sources.at(-1),starts=a.diagnostics.starts;
 a.context.advance(2);a.bgm('victory','game-1');await flush();
 assert.equal(a.diagnostics.cue,'victory');assert.equal(a.diagnostics.starts,starts+1);
 assert.ok(first.stopped>2.5,'the old track keeps playing through the crossfade');
 // `victory` is the hot upload in the stub: -6 dBFS is attenuated to the shared -10 dBFS target.
 assert.ok(a.source.gain.gain.value>.6&&a.source.gain.gain.value<.66,'a hot recording is leveled down');
 // A quiet master (-39 dBFS in the stub) must receive the full normalization and land on the
 // shared level, rather than being clamped back to inaudible.
 a.bgm('mvp','game-1');await flush();
 const mvpGain=a.source.gain.gain.value;
 assert.ok(mvpGain>4,'a quiet master is not clamped back to the old 12 dB ceiling');
 const mvpLevel=mvpGain*QUIET_AMPLITUDE,referenceLevel=LEVEL_AMPLITUDE;
 assert.ok(Math.abs(20*Math.log10(mvpLevel/referenceLevel))<1e-6,'the MVP cue lands on the shared level');
});
test('home and match setup swap music while match, post-match and archive tracks stay original',async()=>{
 const a=harness();a.bgm(broadcastMusicCue({...state,page:'home',post:'mvp',status:'finished'}),'preview');await a.enable();await flush();
 assert.equal(a.diagnostics.track,'/assets/audio/arena-theme.m4a');
 a.bgm(broadcastMusicCue(state),'preview');await flush();assert.equal(a.diagnostics.track,'/assets/audio/home.mp3');
 a.bgm(broadcastMusicCue({...state,page:'history'}),'preview');await flush();assert.equal(a.diagnostics.track,'/assets/audio/arena-theme.m4a');
 for(const [post,url] of [[null,MUSIC.match.url],['victory','/assets/audio/victory.m4a'],['results','/assets/audio/results-theme.m4a'],['mvp','/assets/audio/mvp-theme.m4a']]){
  a.bgm(broadcastMusicCue({...state,page:'arena',status:'running',post}),'preview');await flush();assert.equal(a.diagnostics.track,url);
 }
});
test('a custom overrides slot wins over the shipped theme, and a browser without AAC keeps the MP3 twin',async()=>{
 // `mvp-custom.mp3` is tried first and wins over the shipped `mvp-theme.*`.
 const b=harness(async url=>({ok:url==='/assets/audio/mvp-custom.mp3',arrayBuffer:async()=>({url})}));
 b.bgm('mvp','result');await b.enable();await flush();
 assert.equal(b.diagnostics.cue,'mvp');
 assert.equal(b.diagnostics.file,'/assets/audio/mvp-custom.mp3');
 // A browser that only decodes MP3 skips every .m4a in the chain; the override slot is empty on this
 // machine, so only the shipped MP3 twin answers.
 const asked=[];const a=harness(async url=>{asked.push(url);return {ok:url.endsWith('.mp3')&&!url.includes('-custom.'),arrayBuffer:async()=>({url})};});
 a.bgm('highlight','reel');await a.enable();await flush();
 assert.equal(a.diagnostics.file,'/assets/audio/highlight-theme.mp3','the shipped MP3 twin is what such a browser plays');
 assert.equal(asked[0],'/assets/audio/highlight-custom.m4a','the override slot is tried before the shipped theme');
 assert.equal(MUSIC.pick.url,'/assets/audio/pick-theme.m4a','the pre-match screen always has a shipped theme');
});
test('a late asset response cannot replace the requested match with lobby music',async()=>{
 let release;const a=harness(url=>url===MUSIC.lobby.url?new Promise(r=>{release=()=>r({ok:true,arrayBuffer:async()=>({url})});}):Promise.resolve({ok:true,arrayBuffer:async()=>({url})}));
 a.bgm('lobby','game-1');const enabled=a.enable();await flush();a.bgm('match','game-1');await flush();assert.equal(a.diagnostics.cue,'match');release();await enabled;await flush();assert.equal(a.diagnostics.cue,'match');assert.equal(a.diagnostics.startOffset,0);
});
test('paused or hidden playback never queues a stale burst of effects for resume',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();a.setPaused(true);const count=a.context.sources.length;
 a.play({type:'hit',damage:200,tick:1});a.countdown(3);assert.equal(a.context.sources.length,count);
});
test('countdown follows a faster referee clock while match playback returns to normal rate',async()=>{
 const a=harness();a.bgm('countdown','game-1',3,2);await a.enable();await flush();assert.equal(a.diagnostics.startOffset,2);assert.equal(a.context.sources.at(-1).playbackRate.value,2);
 a.bgm('match','game-1',0,4);await flush();assert.equal(a.diagnostics.startOffset,0);assert.equal(a.context.sources.at(-1).playbackRate.value,1);
});

test('BGM volume adjusts live without restarting music or changing the effects bus',async()=>{
 const a=harness();a.setBgmVolume(.25);a.bgm('match','game-1');await a.enable();a.context.advance(4);
 const starts=a.diagnostics.starts,effects=a.bus.gain.value;assert.equal(a.music.gain.value,.2);
 a.setBgmVolume(0);assert.equal(a.music.gain.value,0);assert.equal(a.diagnostics.position,4);assert.equal(a.diagnostics.starts,starts);assert.equal(a.master.gain.value,.8);assert.equal(a.bus.gain.value,effects);
 a.setBgmVolume(2);assert.equal(a.diagnostics.bgmVolume,1);a.setBgmVolume(NaN);assert.equal(a.diagnostics.bgmVolume,1);
});
test('rotor voices persist during flight, move in space, and stop on landing or leaving the arena',async()=>{
 const a=harness();await a.enable();const drone={id:'red-6',role:'aerial',x:3,y:4,z:1.6,vx:1,vy:0,vz:0,support_active:true,grounded:false,motor_power_w:600};
 const frame={status:'running',arena:{width:28,height:15},robots:[drone]};
 a.field(frame);assert.equal(a.diagnostics.drones,1);const voice=a.foley.loops.get('rotor:red-6'),count=a.context.sources.length;
 for(let i=0;i<20;i++)a.field({...frame,robots:[{...drone,x:6}]});assert.equal(a.context.sources.length,count);assert.equal(voice.panner.positionX.value,-8);
 a.setPaused(true);a.field(frame);assert.equal(a.diagnostics.drones,1);a.setPaused(false);await flush();
 a.field({...frame,robots:[{...drone,alive:false,support_active:false}]});assert.equal(a.diagnostics.drones,1);
 a.field({...frame,robots:[{...drone,z:0,support_active:false,grounded:true}]});assert.equal(a.diagnostics.drones,0);assert.ok(voice.source.stopped>0);
 a.field(frame);a.field(null);assert.equal(a.diagnostics.drones,0);a.field(frame);a.disable();assert.equal(a.diagnostics.drones,0);
});
test('multiple aerial models have separate voices and finished matches stop all rotors',async()=>{
 const a=harness();await a.enable();const drone={role:'aerial',x:3,y:4,z:2,vx:0,vy:0,vz:0,support_active:true};
 const frame={status:'running',arena:{width:28,height:15},robots:[{...drone,id:'red-1'},{...drone,id:'blue-3'}]};
 a.field(frame);assert.equal(a.diagnostics.drones,2);a.field({...frame,status:'finished'});assert.equal(a.diagnostics.drones,0);
});


test('interface sounds are distinct, throttled, and independent of paused match audio',async()=>{
 const a=harness();await a.enable();a.setPaused(true);
 a.ui('click');await flush();assert.equal(a.diagnostics.interfaceSounds,1);assert.equal(a.diagnostics.interfaceCue,'click');
 assert.equal(a.context.state,'suspended');assert.equal(a.interfaceContext.state,'running');
 a.ui('click');assert.equal(a.diagnostics.interfaceSounds,1);
 a.ui('confirm');assert.equal(a.diagnostics.interfaceSounds,2);assert.equal(a.diagnostics.interfaceCue,'confirm');
 a.interfaceContext.advance(.2);a.ui('hover');a.ui('hover');assert.equal(a.diagnostics.interfaceSounds,3);
 a.ui('select');assert.equal(a.diagnostics.interfaceSounds,4);
 a.disable();a.interfaceContext.advance(1);a.ui('open');assert.equal(a.diagnostics.interfaceSounds,4);assert.ok(a.interfaceGain.gain.value<.001);
 a.dispose();assert.equal(a.interfaceContext.state,'closed');
});
test('muting during audio unlock cancels pending interface feedback',async()=>{
 const a=harness();await a.enable();a.ui('confirm');a.disable();await flush();assert.equal(a.diagnostics.interfaceSounds,0);
});

const announcement=(cue,key=cue)=>({cue,key,team:'red',killer:'red-3',victim:'blue-3',at:1,count:2});
function finishVoice(a){const voice=a.announcementVoice;assert.ok(voice);a.context.advance(voice.node.buffer.duration);voice.node.onended();}
test('each kill cue decodes and plays the user-supplied original clip',async()=>{
 const a=harness();await a.enable();await flush();assert.equal(a.diagnostics.announcer.loaded,6);
 for(const cue of Object.keys(killAnnouncements.KILL_CUES)){
  let started=0;a.announce(announcement(cue),()=>started++);
  assert.equal(a.announcementVoice.node.buffer.url,killAnnouncements.KILL_CUES[cue].url);assert.equal(started,1);finishVoice(a);
 }
 assert.equal(a.diagnostics.announcer.starts,6);
});
test('announcements serialize, upgrade pending multi-kills, and play ace after penta',async()=>{
 const a=harness();await a.enable();await flush();const shown=[];
 for(const cue of Object.keys(killAnnouncements.KILL_CUES))a.announce(announcement(cue),()=>shown.push(cue));
 assert.deepEqual(shown,['first-blood']);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),['penta-kill','aced']);
 finishVoice(a);assert.deepEqual(shown,['first-blood','penta-kill']);finishVoice(a);assert.deepEqual(shown,['first-blood','penta-kill','aced']);finishVoice(a);
 assert.equal(a.diagnostics.announcer.cue,null);assert.equal(a.diagnostics.announcer.starts,3);
});
test('all kill announcements leave music volume, playback and the user volume control independent',async()=>{
 const a=harness();a.bgm('match','game-1');await a.enable();await flush();const starts=a.diagnostics.starts;
 for(const cue of Object.keys(killAnnouncements.KILL_CUES)){
  const volume=a.music.gain.value;a.announce(announcement(cue),()=>{});assert.equal(a.music.gain.value,volume);
  a.setBgmVolume(.4);assert.ok(Math.abs(a.music.gain.value-.8*.4)<1e-10);finishVoice(a);
  assert.ok(Math.abs(a.music.gain.value-.8*.4)<1e-10);assert.equal(a.diagnostics.starts,starts);assert.equal(a.bus.gain.value,.58);
 }
 const volume=a.music.gain.value;a.announce(announcement('first-blood'),()=>{});a.cancelAnnouncements();assert.equal(a.music.gain.value,volume);
});
test('music does not share the compressor driven by gunfire and announcer peaks',async()=>{
 const a=harness();await a.enable();await flush();
 const musicLimiter=a.music.connections[0],effectsLimiter=a.bus.connections[0];
 assert.notEqual(musicLimiter,effectsLimiter);assert.equal(a.announcementBus.connections[0],effectsLimiter);
 assert.equal(musicLimiter.connections[0],a.master);assert.equal(effectsLimiter.connections[0],a.master);
 assert.equal(musicLimiter.threshold.value,-3,'music keeps a true-peak ceiling, not a -9 dB squash');
 assert.equal(effectsLimiter.threshold.value,-9);
});
test('pause freezes the current speech and does not accumulate new paused announcements',async()=>{
 const a=harness();await a.enable();await flush();a.announce(announcement('first-blood'),()=>{});a.context.advance(1);
 a.setPaused(true);a.context.advance(30);a.announce(announcement('double-kill'),()=>assert.fail('Paused cue must be ignored'));
 assert.equal(a.context.currentTime,1);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);assert.ok(!a.announcementVoice.node.stopped);
 a.setPaused(false);await flush();finishVoice(a);assert.equal(a.diagnostics.announcer.starts,1);
});
test('seek or match replacement invalidates late clip responses before sound or animation starts',async()=>{
 let release;const first=killAnnouncements.KILL_CUES['first-blood'].url;
 const a=harness(url=>url===first?new Promise(resolve=>{release=()=>resolve({ok:true,arrayBuffer:async()=>({url})});}):Promise.resolve({ok:true,arrayBuffer:async()=>({url})}));
 await a.enable();await flush();let shown=0;a.announce(announcement('first-blood'),()=>shown++);a.cancelAnnouncements();release();await flush();
 assert.equal(shown,0);assert.equal(a.diagnostics.announcer.starts,0);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);
});
test('muting cancels active and queued speech while muted kills retain their visual cue',async()=>{
 const a=harness();await a.enable();await flush();a.announce(announcement('first-blood'),()=>{});const node=a.announcementVoice.node;
 a.announce(announcement('double-kill'),()=>assert.fail('Muted queue must not resume'));a.disable();assert.notEqual(node.stopped,undefined);
 assert.equal(a.diagnostics.announcer.cue,null);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);
 let shown=0;a.announce(announcement('quadra-kill'),()=>shown++);assert.equal(shown,1);await a.enable();await flush();assert.equal(a.diagnostics.announcer.starts,1);
});
test('an unavailable announcer asset still presents the visual and drains its failed request',async()=>{
 const a=harness(async url=>({ok:!url.endsWith('aced.mp3'),arrayBuffer:async()=>({url})}));await a.enable();await flush();let shown=0;
 a.announce(announcement('aced'),()=>shown++);await flush();assert.equal(shown,1);assert.deepEqual(Array.from(a.diagnostics.announcer.queued),[]);assert.match(a.diagnostics.announcer.error,/aced/);
});
test('seeking while paused stops the active source before the suspended clock can resume it',async()=>{
 const a=harness();await a.enable();await flush();a.announce(announcement('first-blood'),()=>{});a.context.advance(1);const node=a.announcementVoice.node;
 a.setPaused(true);a.cancelAnnouncements();assert.equal(node.stopped,1);
 assert.equal(a.diagnostics.announcer.cue,null);a.setPaused(false);await flush();assert.equal(a.diagnostics.announcer.starts,1);
});

test('recording renders lineup credits, the actual data panel and MVP stats into the video canvas',()=>{
 const labels=[],ctx={fillRect(){},drawImage(){},fillText(text){labels.push(text);},save(){},restore(){}};
 const {BroadcastRecorder}=compile('media',{'./arenaFoley':compile('arenaFoley',{'./foleyCues':compile('foleyCues'),'./buyback':compile('buyback')}),'./audioPlaylist':playlist,'./killAnnouncements':killAnnouncements,'./strategyIdentity':identity},{document:{createElement:()=>({getContext:()=>ctx})}});
 const r=new BroadcastRecorder({});r.source={width:1920,height:1080};r.recorder={state:'recording'};
 const f={remaining:0,seed:42,status:'finished',season:'2027',arena:{name:'rmuc2027'},robots:[],teams:{red:{score:50},blue:{score:20}},bases:{red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}}};
 r.overlay={kind:'intro',title:'红方阵容介绍',sub:'测试策略',lines:['3号 串联腿 · Model A']};r.draw(f,null);
 assert.ok(labels.includes('红方阵容介绍'));assert.ok(labels.includes('3号 串联腿 · Model A'));
 r.overlay={kind:'results',headline:'基地剩余血量判胜',rows:[{label:'总伤害量',red:'1234',blue:'567'}]};r.draw(f,null);
 assert.ok(labels.includes('赛后数据面板'));assert.ok(labels.includes('1234'));assert.ok(labels.includes('567'));
 r.overlay={kind:'mvp',name:'3号 步兵',team:'红方',lines:['击毁机器人  7']};r.draw(f,null);
 assert.ok(labels.includes('MVP'));assert.ok(labels.includes('击毁机器人  7'));
});
test('the MVP card theme plays once for the match and never restarts itself',async()=>{
 const a=harness();a.bgm('mvp','live:m1');await a.enable();await flush();
 assert.equal(a.diagnostics.starts,1);
 assert.equal(a.source.loop,false,'the MVP theme is not a loop');
 // The panel re-renders many times a second; none of those restarts the track.
 a.bgm('mvp','live:m1');await flush();assert.equal(a.diagnostics.starts,1);
 a.source.node.onended();await flush();
 assert.equal(a.musicPlaying,false,'after its one play the card stays silent');
 a.bgm('mvp','live:m1');await flush();assert.equal(a.diagnostics.starts,1,'returning to the card does not replay it');
 a.bgm('mvp','live:m2');await flush();assert.equal(a.diagnostics.starts,2,'the next match is a new scope and may play it again');
});

test('packed field sounds are decodable mono PCM and every cue falls inside the bank',()=>{
 const {sampleRate,cues,bankId}=compile('foleyCues');
 const bytes=fs.readFileSync(path.resolve(__dirname,'../frontend/public/assets/audio/match-foley.wav'));
 assert.equal(bankId,require('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0,16));
 assert.equal(Object.keys(cues).length,45);
 assert.ok(!('cheer' in cues)&&!('hall' in cues));
 assert.equal(bytes.toString('ascii',0,4),'RIFF');
 assert.equal(bytes.readUInt16LE(20),1);assert.equal(bytes.readUInt16LE(22),1);
 assert.equal(bytes.readUInt32LE(24),sampleRate);assert.equal(bytes.readUInt16LE(34),16);
 const at=bytes.indexOf(Buffer.from('data'))+8;
 let end=0;
 for(const [id,[start,n]] of Object.entries(cues)){
  assert.equal(start,end?end+640:0,'no unindexed samples between mechanical cues');
  assert.ok(start>=end&&n>0&&at+2*(start+n)<=bytes.length,id);
  let energy=0,peak=0;
  for(let i=0;i<n;i++){
   const v=bytes.readInt16LE(at+(start+i)*2)/32768;energy+=v*v;peak=Math.max(peak,Math.abs(v));
  }
  assert.ok(energy/n>.00005&&peak<.97,id);
  end=start+n;
 }
 assert.equal(at+2*(end+640),bytes.length,'no additional track remains at the end of the file');
});

test('empty fields are silent; field impact and referee signals have distinct, non-verbal cues',async()=>{
 const a=harness();await a.enable();await flush();
 const {cues,sampleRate}=compile('foleyCues');
 a.field({status:'running',tick:1,time:.05,arena:{width:28,height:15},robots:[]});
 assert.equal(a.diagnostics.foley.loops,0);
 const events=[
  [{type:'destroy',robot:'blue-7'},['break','knockout']],
  [{type:'explosion'},['break']],
  [{type:'outpost_destroyed',team:'blue'},['break','towerDown']],
  [{type:'outpost_rebuilt',team:'blue'},['release','rebuild']],
  [{type:'assembly_success'},['moduleLock']],
  [{type:'assembly_failed'},['runeReset']],
  [{type:'rune_activated',mode:'small'},['release','runeOn']],
  [{type:'rune_activated',mode:'large'},['release','runeOn','tower3']],
  [{type:'base_armor_opened'},['release','lock','moduleLock']],
  [{type:'finish',reason:'base_destroyed'},['towerDown']]
 ];
 for(const [i,[event,expected]] of events.entries()){
  a.context.advance(5);
  const before=a.context.sources.length;
  a.play({...event,tick:i+2,x:3,y:4,z:.45});
  assert.deepEqual(a.context.sources.slice(before).map(n=>n.started.offset),expected.map(k=>cues[k][0]/sampleRate),event.type);
 }
 assert.equal(a.diagnostics.foley.knockouts,1);
 assert.equal(a.diagnostics.foley.runeActivations,2);
 assert.equal(a.diagnostics.foley.outposts,1);
 a.disable();
});

test('rune target hit, confirmation, lost streak and activation follow referee decisions exactly once',async()=>{
 const a=harness();await a.enable();await flush();
 const {cues,sampleRate}=compile('foleyCues');
 const played=()=>a.context.sources.map(n=>Object.keys(cues).find(k=>n.started.offset===cues[k][0]/sampleRate));
 const contact={type:'rune_hit',team:'red',robot:'red-3',arm:1,x:14,y:7.5,z:2.3,tick:440,valid:true};
 const generic={...contact,type:'impact'};
 const reset={type:'rune_reset',team:'red',tick:442};
 a.play(reset);assert.deepEqual(played(),[]);
 for(const e of audibleEvents([contact,generic,contact]))a.play(e);
 assert.deepEqual(played(),['runePlate1','runeLit']);
 a.play({...contact,arm:2,valid:false,tick:441});
 a.play(reset);a.play({...reset,tick:490});
 assert.deepEqual(played(),['runePlate1','runeLit','runePlate0','runeReset']);
 a.play({...contact,arm:2,tick:499});
 const done={type:'rune_activated',team:'red',mode:'large',tick:499};
 a.play(done);a.play(done);a.play({...reset,tick:550});
 assert.deepEqual(played().slice(-5),['runePlate0','runeLit','release','runeOn','tower3']);
 assert.equal(a.diagnostics.foley.runeHits,2);assert.equal(a.diagnostics.foley.runeActivations,1);
 a.field(null);a.play(contact);assert.equal(a.diagnostics.foley.runeHits,3);
});

test('paired drone reports and structure transitions do not double a judged hit',async()=>{
 const a=harness();await a.enable();await flush();
 const tower={type:'outpost_hit',team:'red',target_team:'blue',robot:'red-6',drone:'red-6-d1',x:9,y:5,z:1,tick:1};
 const contact={type:'drone_strike',team:'red',target_team:'blue',target:'outpost',drone:'red-6-d1',valid:true,tick:1};
 assert.equal(audibleEvents([contact,tower]).length,1);
 assert.equal(audibleEvents([contact,{...tower,drone:'red-6-d2'}]).length,2);
 const f={status:'running',tick:0,time:0,arena:{width:28,height:15},robots:[],outposts:{blue:{hp:5,x:8,y:7}}};
 const down={...f,tick:1,time:.05,outposts:{blue:{hp:0,x:8,y:7}}};
 a.field(f,'test');a.play({type:'outpost_destroyed',team:'blue',tick:1});a.field(down,'test');
 assert.equal(a.diagnostics.foley.outposts,1);
 a.field(f,'other');a.field(down,'other');
 assert.equal(a.diagnostics.foley.outposts,2);
 a.field(f,'other');a.field({...down,tick:78},'other');
 assert.equal(a.diagnostics.foley.outposts,2);
});

test('the match gate uses the mechanical bank; a mute or a fresh round cuts its tail',async()=>{
 const a=harness();await a.enable();await flush();
 const {cues,sampleRate}=compile('foleyCues');
 a.countdown(0);const node=a.context.sources.at(-1);assert.equal(node.started.offset,cues.launchGate[0]/sampleRate);
 a.countdown(0);assert.notEqual(a.context.sources.at(-1),node);assert.ok('stopped' in node);
 a.disable();assert.ok('stopped' in a.context.sources.at(-1));
});

test('dense fire leaves priority slots for knockout and rune judgements',async()=>{
 const a=harness();await a.enable();await flush();
 const {cues,sampleRate}=compile('foleyCues');
 for(let i=0;i<60;i++)a.play({type:'shot',role:'heavy',robot:'red-'+i,tick:200,x:10,y:7});
 assert.ok(a.diagnostics.foley.dropped>0);
 a.play({type:'destroy',robot:'red-3',killer:'blue-7',tick:200,x:12,y:7});
 a.play({type:'rune_activated',team:'blue',tick:200,x:14,y:7});
 const offsets=a.context.sources.map(s=>s.started?.offset);
 for(const cue of ['knockout','runeOn'])assert.ok(offsets.includes(cues[cue][0]/sampleRate));
 assert.ok(a.diagnostics.foley.active<=49);
});

test('different robots can fire on the same tick, with distinct non-repeating mechanical layers',async()=>{
 const a=harness();await a.enable();
 assert.ok(a.diagnostics.foley.ready);
 const shot={type:'shot',robot:'red-1',role:'heavy',x:1,y:2,tick:6};
 a.play(shot);a.play(shot);
 a.play({...shot,robot:'red-2',role:'infantry'});
 assert.equal(a.diagnostics.foley.played,2);
 assert.equal(new Set(a.context.sources.map(s=>s.started?.offset)).size,2);
 a.context.advance(.2);a.play({...shot,tick:10});
 assert.notEqual(a.context.sources[0].started.offset,a.context.sources.at(-1).started.offset);
 const count=a.diagnostics.foley.played;
 a.play({type:'income',tick:4});a.play({type:'collision',impulse_n_s:3,tick:4});
 assert.equal(a.diagnostics.foley.played,count);
 a.disable();assert.equal(a.diagnostics.foley.active,0);
});

test('drivetrain loads follow motion and hidden drones never emit from hangar coordinates',async()=>{
 const a=harness();await a.enable();
 const bot={id:'blue-2',role:'infantry',x:7,y:2,z:.1,vx:1.3,vy:0,vz:0,aim:0,pitch:0,grounded:true,alive:true};
 const hangar={id:'red-6',role:'aerial',x:0,y:0,z:1.7,drones:[]};
 const f={status:'running',tick:1,time:.05,arena:{width:28,height:15},robots:[bot,hangar]};
 a.field(f);const motor=a.foley.loops.get('drive:blue-2'),speed=motor.source.playbackRate.value;
 assert.ok(speed>0);assert.equal(a.diagnostics.drones,0);
 const drone={id:'red-6-d1',state:'flying',x:18,y:4,z:2.1,vx:3,vy:1,vz:1};
 a.field({...f,time:.1,tick:2,robots:[{...bot,vx:3},{...hangar,drones:[drone]}]});
 assert.ok(motor.source.playbackRate.value>speed);
 assert.equal(a.foley.loops.get('rotor:red-6-d1').panner.positionX.value,4);
 assert.equal(a.diagnostics.drones,1);
 a.context.advance(.4);a.field({...f,time:.5,tick:10,robots:[{...bot,vx:0},hangar]});
 assert.equal(a.diagnostics.drones,0);
 assert.equal(a.foley.loops.has('drive:blue-2'),false);
 assert.equal(a.diagnostics.foley.loops,0);
 a.field(null);assert.equal(a.diagnostics.foley.loops,0);
});

test('muting a walk-on preserves its clock through pause and never leaks it into the countdown',async()=>{
 for(const cue of ['pick','self_check_free']){
  const a=harness();a.bgm(cue,'intro-A');await a.enable();await flush();
  const starts=a.diagnostics.starts;
  a.context.advance(.5);a.disable();
  assert.ok(a.master.gain.value<=.001);
  a.context.advance(.5);a.setPaused(true);a.context.advance(3);
  a.setPaused(false);await flush();a.context.advance(.25);
  await a.enable();await flush();
  assert.equal(a.diagnostics.starts,starts);
  assert.equal(a.diagnostics.position,1.25);
  a.disable();a.bgm('match','intro-A');
  assert.equal(a.musicPlaying,false);
  await a.enable();await flush();assert.equal(a.diagnostics.cue,'match');
 }
});

test('neither lineup track restarts at the end, and speed never changes its playback rate',async()=>{
 for(const cue of ['pick','self_check_free']){
  const a=harness();a.bgm(cue,'intro-A',157,8);await a.enable();await flush();
  assert.equal(a.source.node.loop,false);assert.equal(a.source.node.playbackRate.value,1);
  const span=a.introRemaining('intro-A');
  assert.ok(span>0);assert.equal(a.introRemaining('intro-B'),0);
  const starts=a.diagnostics.starts;
  a.context.advance(span+1);a.bgm(cue,'intro-A',.2,1);await flush();
  assert.equal(a.diagnostics.starts,starts);
  a.bgm(cue,'intro-B',157,1);await flush();assert.equal(a.diagnostics.starts,starts+1);
 }
});

test('buybacks sound once per robot, adding an audible servo and metallic click across the arena',async()=>{
 const a=harness();await a.enable();await flush();
 const {cues,sampleRate}=compile('foleyCues');
 const bots=['red-3','blue-7'].map(id=>({id,role:'infantry',x:24,y:10,z:.1,alive:false}));
 const f={status:'running',tick:15,time:.75,arena:{width:28,height:15},robots:bots};
 a.field(f,'live:one');
 const paid={type:'respawn',robot:'red-3',tick:16,instant:true,cost:140};
 const count=a.context.sources.length;
 a.play(paid);a.play({...paid});a.context.advance(.65);a.play({...paid});
 const sounds=a.context.sources.slice(count);
 assert.deepEqual(sounds.map(s=>s.started.offset),['release','slide','tower1','lock'].map(c=>cues[c][0]/sampleRate));
 assert.ok(sounds[1].playbackRate.value>1.5);
 assert.equal(a.diagnostics.foley.buybacks,1);
 a.play({...paid,robot:'blue-7',instant:false,cost:0});
 assert.equal(a.diagnostics.foley.buybacks,1);
 assert.equal(a.context.sources.at(-1).started.offset,cues.lock[0]/sampleRate);
 a.play({...paid,robot:'blue-7',instant:undefined});
 assert.equal(a.diagnostics.foley.buybacks,2);
 a.field({...f,tick:20,time:1.0},'live:two');
 a.play(paid);
 assert.equal(a.diagnostics.foley.buybacks,3);
 a.disable();
 a.play({...paid,tick:25});
 assert.equal(a.diagnostics.foley.buybacks,3);
});
