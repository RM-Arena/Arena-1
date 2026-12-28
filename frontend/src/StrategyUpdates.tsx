import {useEffect,useRef,useState} from 'react';
import {RotateCw} from 'lucide-react';

type Status={enabled:boolean;checking:boolean;version:string|null;count:number;checked_at:number|null;error:string|null};

// One quiet button for "is there anything newer?": it asks the online library when that is on and re-reads the local list either way.
export function StrategyUpdates({loading=false,onReload}:{loading?:boolean;onReload:()=>void}){
  const [status,setStatus]=useState<Status|null>(null),[requesting,setRequesting]=useState(false),[failed,setFailed]=useState(false),seen=useRef<string|null|undefined>(undefined),reload=useRef(onReload);reload.current=onReload;
  useEffect(()=>{let disposed=false,timer=0;
    const poll=async()=>{let checking=false;try{const r=await fetch('/api/strategy-library');if(!r.ok)throw new Error();const value:Status=await r.json();checking=value.checking;if(!disposed){setStatus(value);setFailed(false);}}catch{if(!disposed)setFailed(true);}finally{if(!disposed)timer=window.setTimeout(poll,checking?1500:5000);}};
    void poll();return()=>{disposed=true;window.clearTimeout(timer);};},[]);
  // A finished download changes the version: the list on screen is then out of date.
  useEffect(()=>{if(!status)return;if(seen.current!==undefined&&seen.current!==status.version)reload.current();seen.current=status.version;},[status]);
  async function sync(){
    if(!status?.enabled){onReload();return;}
    setRequesting(true);try{const r=await fetch('/api/strategy-library/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!r.ok)throw new Error();setStatus(await r.json());setFailed(false);}catch{setFailed(true);}finally{setRequesting(false);onReload();}
  }
  const busy=requesting||!!status?.checking,online=!!status?.enabled;
  const message=failed?'暂时无法检查更新，本地策略仍可使用':!status?'':!online?'在线更新已关闭':busy?'正在检查策略更新…':status.error?'更新暂不可用，继续使用本地策略':status.version?`已同步 ${status.count} 份在线策略`:'启动后自动获取最新策略';
  return <div className="sg-updates"><span role="status" title={status?.error||undefined}>{message}</span><button className="ghost" onClick={()=>void sync()} disabled={busy||loading}><RotateCw size={15}/>{busy?'检查中…':online?'检查更新':'刷新'}</button></div>;
}
