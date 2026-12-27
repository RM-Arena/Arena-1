import type {MatchEvent,RenderFeed,Robot} from './types';

// Only a successful purchase emits this referee event. Some early replays
// include the charged cost but omit the instant flag.
export function isBuyback(event:MatchEvent){
  return event.type==='respawn'&&!!event.robot&&
    (event.instant===true||(event.instant===undefined&&(event.cost??0)>0));
}

export const BUYBACK_SECONDS=3;
type Mark={start:number;cost?:number};
type Timeline={generation:string;time:number;events:MatchEvent[];marks:Map<string,Mark>};
type Feed={current:RenderFeed};
type RevivedRobot=Robot&{instant_revives?:number;power_boost_until?:number};
const timelines=new WeakMap<Feed,Timeline>();

// One event scan per snapshot, shared by the in-world effect and the plate.
// The referee clock freezes on pause and follows replay speed and seeks.
export function buybacks(feed:Feed){
  const {frame,generation,events}=feed.current,time=frame?.time??0;
  let track=timelines.get(feed);
  if(!track||track.generation!==generation||track.time>time){
    track={generation,time:-1,events:[],marks:new Map()};
    timelines.set(feed,track);
  }
  const marks=track.marks;
  if(!frame){marks.clear();return marks;}
  if(track.time===time&&track.events===events)return marks;
  track.time=time;track.events=events;
  for(const event of events){
    if(!event.robot||event.type!=='respawn')continue;
    if(!isBuyback(event)){marks.delete(event.robot);continue;}
    const start=event.time??event.tick*(frame.dt||.05);
    if(time-start<BUYBACK_SECONDS)marks.set(event.robot,{start,cost:event.cost});
  }
  // If we seek into the middle of the effect or a worker publishes more than
  // one tick per render, the actual purchase event can be outside this batch.
  // Both rule sets grant a four-second boost exclusively on paid respawns.
  // Restore only the moving marker, never synthesize a second sound or price.
  for(const r of frame.robots as RevivedRobot[]){
    if(!r.alive||!r.instant_revives||!r.power_boost_until||marks.has(r.id))continue;
    const start=r.power_boost_until-4;
    if(start<=time&&time-start<BUYBACK_SECONDS&&!events.some(e=>e.type==='respawn'&&e.robot===r.id)){
      marks.set(r.id,{start});
    }
  }
  for(const [id,mark] of marks){
    if(time-mark.start>=BUYBACK_SECONDS||!frame.robots.some(r=>r.id===id&&r.alive))marks.delete(id);
  }
  return marks;
}
