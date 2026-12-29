import {useSyncExternalStore} from 'react';
import {translate,type Language} from './translate';

declare global {
  interface Window {
    arenaLanguage?:{initial:Language;save:(language:Language)=>void};
  }
}
const key='arena-1.language';
const subscribers=new Set<()=>void>();
function initial():Language{
  if(typeof window==='undefined')return 'zh';
  try{return (window.arenaLanguage?.initial??localStorage.getItem(key))==='en'?'en':'zh';}
  catch{return 'zh';}
}
let language=initial();
function apply(){
  if(typeof document==='undefined')return;
  document.documentElement.lang=language==='en'?'en':'zh-CN';
  if(document.title.startsWith('Arena-1 · '))document.title=language==='en'?'Arena-1 · Online':'Arena-1 · 在线对战';
}
apply();

export const getLanguage=()=>language;
export const t=(text:string)=>translate(text,language);
export function setLanguage(next:Language){
  if(next===language||!['zh','en'].includes(next))return;
  language=next;
  apply();
  try{
    localStorage.setItem(key,next);
  }catch{ /* Private browsing still supports an in-session switch. */ }
  window.arenaLanguage?.save(next);
  subscribers.forEach(fn=>fn());
}
function subscribe(fn:()=>void){subscribers.add(fn);return ()=>{subscribers.delete(fn);};}
export const useLanguage=()=>useSyncExternalStore(subscribe,getLanguage);
