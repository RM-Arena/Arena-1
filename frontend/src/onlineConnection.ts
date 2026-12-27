import {useCallback,useEffect,useRef,useState} from 'react';
import type {Frame,RenderFeed} from './types';
import type {OnlineLobbyProps,OnlineModel,OnlineRoom,RoomCommand} from './onlineTypes';

const KEY='arena-online-session-v1';
export const CLOUD_LOBBY='https://arena-1-match.sergiudm.chatgpt.site/';
type Session={code:string;token:string;endpoint:string;name:string};
function savedSession():Session|null{
  try{return JSON.parse(sessionStorage.getItem(KEY)||'null');}catch{return null;}
}
export function hasOnlineSession(){return !!savedSession();}
export function socketAddress(address:string,base=window.location.origin){
  const explicit=/^[a-z]+:\/\//i.test(address);
  const url=new URL(address?(explicit?address:new URL(base).protocol+'//'+address):base);
  if(address&&url.host===new URL(CLOUD_LOBBY).host)
    throw new Error('请点击「打开云端大厅」在浏览器中加入云端房间');
  if(!['http:','https:','ws:','wss:'].includes(url.protocol)||url.username||url.password||
     !['/','/online','/online/','/api/online/ws'].includes(url.pathname)||url.search||url.hash)
    throw new Error('请填写服务器地址，例如 http://192.168.1.8:8766');
  url.protocol=['https:','wss:'].includes(url.protocol)?'wss:':'ws:';
  if(base.startsWith('https:')&&url.protocol!=='wss:')throw new Error('当前页面需要使用 HTTPS 联机服务');
  url.pathname='/api/online/ws';
  return url.toString();
}

// Put only the shareable six characters in the fragment. Neither the invite
// nor a referrer can disclose a seat token or select a different server.
export function invitationCode(hash:string){
  const code=new URLSearchParams(hash.replace(/^#/, '')).get('room')?.trim().toUpperCase();
  return code&&/^[A-HJ-NP-Z2-9]{6}$/.test(code)?code:'';
}

export function invitationURL(address:string,code:string,base=window.location.origin){
  const url=new URL(socketAddress(address,base));
  url.protocol=url.protocol==='wss:'?'https:':'http:';
  url.pathname='/online';
  url.hash=new URLSearchParams({room:code}).toString();
  return url.href;
}

const emptyFeed=():RenderFeed=>({frame:null,previous:null,received:0,speed:1,paused:true,events:[],generation:'',replay:false});
export type OpenConnection=(address:string)=>WebSocket;
export function useOnlineConnection(onEvents:(frame:Frame)=>void,standalone=false,open?:OpenConnection){
  const [status,setStatus]=useState<OnlineLobbyProps['status']>('idle');
  const [room,setRoom]=useState<OnlineRoom|null>(null);
  const [models,setModels]=useState<OnlineModel[]>([]);
  const [me,setMe]=useState(''),[error,setError]=useState('');
  const [session,setSession]=useState(()=>{
    const saved=savedSession();
    return standalone&&(invitationCode(location.hash)||saved?.endpoint)?null:saved;
  });
  const [endpoint,setEndpoint]=useState(()=>standalone?'':session?.endpoint??localStorage.getItem('online-address')??'');
  const [initialName,setName]=useState(()=>session?.name??localStorage.getItem('online-name')??'');
  const [opening,setOpening]=useState<Frame|null>(null),[frame,setFrame]=useState<Frame|null>(null);
  const feed=useRef<RenderFeed>(emptyFeed());
  const socket=useRef<WebSocket|null>(null),retry=useRef<number|undefined>(undefined),watch=useRef<number|undefined>(undefined);
  const seq=useRef(0),round=useRef(0),attempt=useRef(0);
  const sounds=useRef(onEvents);
  sounds.current=onEvents;

  const detach=useCallback((leave=false)=>{
    clearTimeout(retry.current);
    clearInterval(watch.current);
    const ws=socket.current;
    socket.current=null;
    if(leave&&ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'leave'}));
    ws?.close();
  },[]);
  const forget=useCallback((message='')=>{
    detach(true);
    sessionStorage.removeItem(KEY);
    setSession(null);setRoom(null);setOpening(null);setFrame(null);setMe('');setError(message);
    setStatus('idle');feed.current=emptyFeed();attempt.current=0;
  },[detach]);

  const connect=useCallback(function connect(address:string,name:string,code?:string,token?:string){
    detach();
    setError('');
    let ws:WebSocket;
    try{ws=open?open(address):new WebSocket(socketAddress(address));}
    catch(e){setError((e as Error).message);setStatus('idle');return;}
    socket.current=ws;
    setStatus(token?'reconnecting':'connecting');
    let resume=token&&code?{name,endpoint:address,code,token}:null;
    let start:Frame|null=null,stamp=0,last=performance.now(),joined=false;
    let hudEvents:Frame['events']=[];
    ws.onopen=()=>{
      if(socket.current!==ws)return;
      ws.send(JSON.stringify(token?{type:'resume',code,token}:code?{type:'join',code,name}:{type:'create',name}));
    };
    // A sleeping service can take longer to accept the first connection.
    watch.current=window.setInterval(()=>{
      if(socket.current!==ws)return;
      if(performance.now()-last>(joined?12000:75000)){ws.close();return;}
      if(joined&&ws.readyState===WebSocket.OPEN)ws.send('{"type":"ping"}');
    },3000);
    ws.onmessage=ev=>{
      if(socket.current!==ws)return;
      last=performance.now();
      let data;
      try{data=typeof ev.data==='string'?JSON.parse(ev.data):ev.data;}catch{forget('服务器返回了无效数据');return;}
      switch(data.type){
        case 'welcome':
          joined=true;attempt.current=0;
          resume={code:data.code,token:data.token,name,endpoint:address};
          sessionStorage.setItem(KEY,JSON.stringify(resume));
          localStorage.setItem('online-name',name);
          if(!standalone)localStorage.setItem('online-address',address);
          if(standalone&&invitationCode(location.hash)){
            history.replaceState(history.state,'',location.pathname+location.search);
          }
          setSession(resume);setName(name);setEndpoint(address);setMe(data.me);setModels(data.models);
          setStatus('connected');seq.current=0;
          break;
        case 'room':{
          const next:OnlineRoom=data.room;
          round.current=next.round;
          setRoom(next);
          if(next.phase==='lobby'||next.phase==='loading'){
            start=null;setFrame(null);setOpening(null);feed.current=emptyFeed();
          }
          break;
        }
        case 'init':
          start=data.frame as Frame;hudEvents=[];
          round.current=data.round;
          setOpening(start);setFrame(start);
          feed.current={...emptyFeed(),frame:start,received:last,generation:'online:'+resume?.code+':'+data.round,pace:50};
          break;
        case 'frame':{
          if(!start||data.round!==round.current)return;
          const f:Frame={...start,...data.frame};
          const old=feed.current,prev=old.frame;
          if(prev&&prev.tick>=f.tick)return;
          // Interpolate from the previous authoritative tick. HUD updates are cheaper at 8 Hz.
          const gap=last-old.received;
          const pace=gap>8&&gap<250?(old.pace??50)*.8+gap*.2:old.pace??50;
          feed.current={frame:f,previous:prev,received:last,pace,speed:1,paused:f.status!=='running',
            events:f.events,generation:old.generation,replay:false};
          sounds.current(f);
          hudEvents.push(...f.events);
          if(last-stamp>=120||f.status!==prev?.status){
            stamp=last;
            setFrame({...f,events:hudEvents});
            hudEvents=[];
          }
          break;
        }
        case 'error':
          if(data.fatal)forget(data.message);
          else setError(data.message);
          break;
      }
    };
    ws.onclose=event=>{
      if(socket.current!==ws)return;
      socket.current=null;clearInterval(watch.current);
      if(event.code===4001){forget('这个席位已在另一个窗口恢复');return;}
      if(!resume){
        setStatus('idle');setError('无法连接联机服务，请检查服务器地址和网络');return;
      }
      const saved=resume;
      setStatus('reconnecting');
      retry.current=window.setTimeout(()=>connect(saved.endpoint,saved.name,saved.code,saved.token),
        Math.min(5000,500*2**Math.min(4,attempt.current++)));
    };
  },[detach,forget,standalone,open]);

  const resume=useCallback(()=>{
    const s=savedSession();
    if(standalone&&(invitationCode(location.hash)||s?.endpoint))return;
    if(s)connect(s.endpoint,s.name,s.code,s.token);
  },[connect,standalone]);
  useEffect(()=>{
    resume();
    const hide=()=>detach(),show=(event:PageTransitionEvent)=>{if(event.persisted)resume();};
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',show);
    return()=>{detach();window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',show);};
  },[detach,resume]);

  const command=useCallback((cmd:RoomCommand)=>{
    const ws=socket.current;
    if(ws?.readyState===WebSocket.OPEN){setError('');ws.send(JSON.stringify(cmd));}
  },[]);
  const sendInput=useCallback((action:object|null,assist?:string)=>{
    const ws=socket.current;
    if(ws?.readyState!==WebSocket.OPEN||document.hidden&&action!==null)return;
    // Stop adding stale movement to a congested connection. A release always takes priority.
    if(ws.bufferedAmount>4096&&action!==null)return;
    ws.send(JSON.stringify({type:'input',round:round.current,seq:++seq.current,action,assist}));
  },[]);

  return {room,me,feed,frame,opening,status,models,error,setError,endpoint,initialName,sendInput,
    resumable:!!session,onResume:resume,onCommand:command,onConnect:connect,onLeave:()=>forget(),onCancel:()=>forget()};
}
