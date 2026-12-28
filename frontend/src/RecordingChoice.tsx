import {useEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import {Video,VideoOff,X} from 'lucide-react';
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
  return createPortal(<dialog ref={ref} className="sheet record-choice" aria-labelledby="record-title"
    onCancel={e=>{e.preventDefault();onCancel();}} onClick={e=>{if(e.target===e.currentTarget)onCancel();}}>
    <div className="sheet-head"><h2 id="record-title">本局要录像吗？</h2>
      <button id="record-cancel" className="icon-button" type="button" onClick={onCancel} aria-label="取消" title="取消"><X size={20}/></button></div>
    <div className="record-buttons">
      <button id="record-no" className="bars" type="button" aria-describedby="record-no-detail" aria-label="不录像" onClick={()=>choose(false)}><VideoOff size={26}/><b>不录像</b>
        <span id="record-no-detail">{online?'直接上场，画面和声音都不保存。':'对局数据照常保存，赛后可以回放。'}</span></button>
      <button id="record-yes" className="bars" type="button" aria-describedby="record-yes-detail" aria-label="录制本局" onClick={()=>choose(true)}><Video size={26}/><b>录制本局</b>
        <span id="record-yes-detail">{online?'录下自己的画面和声音，存为 WebM，只留在这台设备。':'从赛前展示录到赛后结算，MP4 存进「比赛与回放」。'}</span></button>
    </div>
  </dialog>,document.fullscreenElement||document.body);
}
