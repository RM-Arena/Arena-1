import {useRef} from 'react';
import {Download,X} from 'lucide-react';
import {useDialog} from './dialogFocus';
import './matchTools.css';

// The saved MP4 of one match.
export function MatchVideo({id,onClose}:{id:string;onClose:()=>void}){
  const panel=useRef<HTMLElement>(null),url=`/api/matches/${encodeURIComponent(id)}/video`;
  useDialog(panel,onClose);
  return <div className="match-tool-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><section ref={panel} tabIndex={-1} className="mp4-player" role="dialog" aria-modal="true" aria-label="对局 MP4">
    <header><strong>对局 MP4</strong><a href={url} download={`rmuc-${id}.mp4`}><Download size={16}/>下载 MP4</a><button className="icon-button" aria-label="关闭 MP4" onClick={onClose}><X size={18}/></button></header><video controls autoPlay src={url}/></section></div>;
}
