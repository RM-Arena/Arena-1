import {useEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import {CircleDot, HardDrive, Video, VideoOff, X} from 'lucide-react';
import './recordingChoice.css';

type Props={online?:boolean;onChoose:(record:boolean)=>void;onCancel:()=>void};

// A choice belongs to this launch only. Nothing is persisted in browser preferences.
export function RecordingChoice({online=false,onChoose,onCancel}:Props){
  const ref=useRef<HTMLDialogElement>(null);
  const chosen=useRef(false);
  const choose=(record:boolean)=>{
    if(chosen.current)return;
    chosen.current=true;
    onChoose(record);
  };
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('#record-no')?.focus();
    return ()=>dialog.close();
  },[]);
  return createPortal(<dialog ref={ref} className="record-choice" aria-labelledby="record-title"
    aria-describedby="record-detail" onCancel={e=>{e.preventDefault();onCancel();}}
    onClick={e=>{if(e.target===e.currentTarget)onCancel();}}>
    <section>
      <header><span><CircleDot size={16}/> 本局设置</span>
        <button id="record-cancel" type="button" onClick={onCancel} aria-label="取消"><X size={19}/></button>
      </header>
      <h2 id="record-title">本局要录像吗？</h2>
      <p id="record-detail">{online?'录制自己的比赛画面和游戏声音，视频只保存在当前设备。':'录像从赛前展示录到赛后结算。选择不录像，仍会保存可回看的对局数据。'}</p>
      <div className="record-location"><HardDrive size={16}/>{online?'WebM · 本机保存，不上传到房间':'MP4 · 保存到「比赛与回放」'}</div>
      <div className="record-buttons">
        <button id="record-no" type="button" onClick={()=>choose(false)}><VideoOff size={17}/>不录像</button>
        <button id="record-yes" type="button" onClick={()=>choose(true)}><Video size={17}/>录制本局</button>
      </div>
    </section>
  </dialog>,document.fullscreenElement||document.body);
}
