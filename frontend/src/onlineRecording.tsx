import {useCallback,useEffect,useRef,useState,type MutableRefObject} from 'react';
import {Download,X} from 'lucide-react';
import {BroadcastRecorder,download,type ArenaAudio} from './media';
import {RecordingChoice} from './RecordingChoice';
import type {OnlineRoom,RoomCommand} from './onlineTypes';
import type {RenderFeed} from './types';

type Options={
  room:OnlineRoom|null;me:string;connected:boolean;audio:ArenaAudio;sound:boolean;
  inGame:boolean;finished:boolean;feed:MutableRefObject<RenderFeed>;
  onCommand:(command:RoomCommand)=>void;
};
type Prompt={round:string;next:'start'|'ready'|null};
type Capture={recorder:BroadcastRecorder;finish:()=>void};
type Clip={blob:Blob;name:string;round:number};

// A preparation choice stays on this device, scoped to the *next* round.
// Neither the choice nor the recording is part of a room command.
export function useOnlineRecording({room,me,connected,audio,sound,feed,inGame,finished,onCommand}:Options){
  const number=room?room.round+(room.phase==='lobby'?1:0):0;
  const round=room?`${room.code}:${me}:${number}`:'';
  const [choice,setChoice]=useState<{round:string;enabled:boolean}|null>(null);
  const [prompt,setPrompt]=useState<Prompt|null>(null);
  const enabled=choice?.round===round?choice.enabled:null;
  const ready=room?.players.some(p=>p.id===me&&p.ready);
  const command=(cmd:RoomCommand)=>{
    if(enabled===null&&(cmd.type==='start'||cmd.type==='ready'&&!ready)){
      setPrompt({round,next:cmd.type});
    }else onCommand(cmd);
  };
  const choose=(record:boolean)=>{
    setPrompt(null);
    if(!connected||room?.phase!=='lobby'||prompt?.round!==round)return;
    setChoice({round,enabled:record});
    if(record&&sound)void audio.enable().catch(()=>{});
    if(prompt.next==='ready'&&!ready&&room.seats.some(s=>s.owner===me))onCommand({type:'ready'});
    if(prompt.next==='start'&&room.host===me)onCommand({type:'start'});
  };
  const modal=prompt?.round===round&&room?.phase==='lobby'&&connected
    ?<RecordingChoice online onChoose={choose} onCancel={()=>setPrompt(null)}/>:null;

  const [canvas,onCanvas]=useState<HTMLCanvasElement|null>(null);
  const [recording,setRecording]=useState(false);
  const [files,setFiles]=useState<Clip[]>([]);
  const [error,setError]=useState('');
  const capture=useRef<Capture|null>(null);
  const withAudio=useRef(sound);
  withAudio.current=sound;
  const countdown=useRef<number|null>(null);
  countdown.current=room?.phase==='countdown'?room.countdown:null;
  const captureKey=inGame&&enabled?round:'';
  const onRender=useCallback(()=>{
    const current=capture.current,frame=feed.current.frame;
    if(!current||!frame)return;
    const {recorder}=current;
    if(recorder.active){
      recorder.overlay=countdown.current===null?null:{kind:'countdown',n:countdown.current};
      try{recorder.draw(frame,null);}
      catch{setError('无法继续录制画面，已结束本机录像');current.finish();return;}
    }
    if(recorder.recorder?.state==='inactive')current.finish();
  },[feed]);
  useEffect(()=>{
    if(!inGame)onCanvas(null);
  },[inGame]);
  useEffect(()=>{
    if(!captureKey||!canvas||feed.current.frame?.status==='finished')return;
    const recorder=new BroadcastRecorder(audio);
    recorder.source=canvas;
    const name=`Arena-1-online-round-${number}-${Date.now()}.webm`;
    let ended=false;
    const start=recorder.start(withAudio.current);
    // Keep the warning through the last asynchronous MediaRecorder chunk,
    // even when leaving a room has already unmounted its canvas.
    const warn=(e:BeforeUnloadEvent)=>e.preventDefault();
    const release=()=>window.removeEventListener('beforeunload',warn);
    window.addEventListener('beforeunload',warn);
    const fail=(reason:unknown)=>setError((reason as Error)?.message||'本机录像失败');
    const finish=()=>{
      if(ended)return;
      ended=true;
      if(capture.current?.recorder===recorder)capture.current=null;
      setRecording(false);
      // Do not start a hidden capture if the audio context is still waiting
      // for permission when a pilot leaves before the opening frame.
      if(!recorder.recorder){release();void recorder.cancel();return;}
      // The room can reset before MediaRecorder delivers its final chunk.
      // Hold this round's recorder in the closure, separate from the next one.
      void start.then(()=>recorder.stop()).then(({blob,error})=>{
        if(error)setError(error);
        if(!blob.size){setError('录像没有可保存的画面');return;}
        setFiles(old=>[...old,{name,blob,round:number}]);
        download(blob,name);
      }).catch(fail).finally(release);
    };
    setError('');
    capture.current={recorder,finish};
    void start.then(()=>{if(!ended)setRecording(true);},e=>{
      if(!ended){release();ended=true;capture.current=null;fail(e);}
    });
    return finish;
  },[audio,canvas,captureKey,feed,number]);
  // Give the final scoreboard a frame to reach MediaRecorder, but finish
  // even if a backgrounded tab stops drawing. Cleanup also handles a reset.
  useEffect(()=>{
    if(!finished)return;
    const timer=window.setTimeout(()=>capture.current?.finish(),250);
    return()=>window.clearTimeout(timer);
  },[finished,round]);

  const status=<>
    {recording&&<span className="oa-recording" role="status"><i/>录像中</span>}
    {files.length>0&&(!inGame||finished)&&<details className="oa-files">
      <summary><Download size={16}/>本机录像 <b className="num">{files.length}</b></summary>
      <div>
        <p>已请求下载。若浏览器拦截了下载，请在离开页面前手动保存。</p>
        {files.map(file=><div key={file.name}>
          <button onClick={()=>download(file.blob,file.name)} title={file.name}>
            <Download size={16}/><span>下载录像，第 {file.round} 局<small>WebM，{(file.blob.size/1048576).toFixed(1)} MB</small></span>
          </button>
          <button className="icon-button" aria-label="从列表移除录像" title="从列表移除" onClick={()=>setFiles(old=>old.filter(it=>it!==file))}><X size={15}/></button>
        </div>)}
      </div>
    </details>}
    {error&&<button className="oa-record-error" role="alert" onClick={()=>setError('')}>{error}<X size={14}/></button>}
  </>;
  return {enabled,ask:()=>setPrompt({round,next:null}),command,modal,status,onCanvas,onRender};
}
