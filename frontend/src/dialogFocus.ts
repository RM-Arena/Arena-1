import {useEffect,useRef,useState,type RefObject} from 'react';

const FOCUSABLE='a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]';

let locks=0;
// Modal behaviour of the strategy dialogs: the page behind stays still, Tab cycles inside, Escape closes, and focus
// returns to whatever opened the dialog.
export function useDialog(panel:RefObject<HTMLElement|null>,onEscape:()=>void){
  // Read during the first render: an autofocused field takes the focus before any effect runs.
  const [opener]=useState(()=>document.activeElement as HTMLElement|null),escape=useRef(onEscape);escape.current=onEscape;
  useEffect(()=>{
    locks++;document.body.style.overflow='hidden';
    if(!panel.current?.contains(document.activeElement))panel.current?.focus({preventScroll:true});
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.preventDefault();escape.current();return;}
      if(e.key!=='Tab'||!panel.current)return;
      const nodes=[...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(n=>n.checkVisibility()),first=nodes[0],last=nodes[nodes.length-1],at=document.activeElement;
      if(!first){e.preventDefault();return;}
      if(!panel.current.contains(at)){e.preventDefault();first.focus();}
      else if(e.shiftKey&&(at===first||at===panel.current)){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&at===last){e.preventDefault();first.focus();}
    };
    document.addEventListener('keydown',key);
    return()=>{document.removeEventListener('keydown',key);if(!--locks)document.body.style.overflow='';if(opener?.isConnected)opener.focus({preventScroll:true});};
  },[]);// eslint-disable-line react-hooks/exhaustive-deps
}
