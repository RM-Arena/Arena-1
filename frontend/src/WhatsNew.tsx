import {useEffect,useMemo,useRef} from 'react';
import {X} from 'lucide-react';
import {LanguageSwitch} from './LanguageSwitch';
import {useDialog} from './dialogFocus';
import {parseReleaseNotes,type Inline,type ReleaseNotes} from './releaseNotes';
import './whatsNew.css';

const rich=(parts:Inline[])=>parts.map((p,i)=>p.href?<a key={i} href={p.href} target="_blank" rel="noreferrer">{p.text}</a>:p.bold?<strong key={i}>{p.text}</strong>:p.code?<code key={i}>{p.text}</code>:p.text);

// Shown once, on the first run of the desktop app after an upgrade.
export function WhatsNew({notes,onClose}:{notes:ReleaseNotes;onClose:()=>void}){
  const panel=useRef<HTMLElement>(null),body=useRef<HTMLDivElement>(null);
  const blocks=useMemo(()=>parseReleaseNotes(notes.markdown),[notes]);
  useDialog(panel,onClose);
  useEffect(()=>{body.current?.focus();},[]); // The arrow keys scroll the notes straight away.
  return <div className="modal" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <section ref={panel} tabIndex={-1} className="sheet whats-new" role="dialog" aria-modal="true" aria-labelledby="whats-new-title">
      <header className="sheet-head"><div><h2 id="whats-new-title">更新内容</h2><p>已更新到 Arena-1 v{notes.version}</p></div>
        <LanguageSwitch/><button className="icon-button" onClick={onClose} aria-label="关闭更新内容" title="关闭 (Esc)"><X size={20}/></button></header>
      <div ref={body} tabIndex={0} className="sheet-body">
        {blocks.map((b,i)=>b.kind==='list'?<ul key={i}>{b.items.map((item,j)=><li key={j}>{rich(item)}</li>)}</ul>:b.kind==='heading'?<h3 key={i}>{rich(b.content)}</h3>:<p key={i}>{rich(b.content)}</p>)}
      </div>
      <footer className="sheet-foot"><button className="solid" onClick={onClose}>知道了</button></footer>
    </section></div>;
}
