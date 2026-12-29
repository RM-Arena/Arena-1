// Localize only the presentation of native elements. React component props,
// input values, strategy messages, identifiers and replay data stay intact.
import {Fragment,isValidElement} from 'react';
import {getLanguage,t} from './locale';

const labels=['aria-label','aria-description','aria-valuetext','aria-roledescription','placeholder','label','alt','title'];
const punctuation:Record<string,string>={'。':'.','，':', ','：':': ','、':', ','；':' · ','（':' (','）':')'};
function inlineNode(node:unknown){
  return isValidElement(node)&&typeof node.type==='string'&&['strong','b','em','small','code','kbd','a'].includes(node.type);
}
function localizeRun(value:unknown):unknown{
  if(typeof value==='string')return Object.hasOwn(punctuation,value)?punctuation[value]:t(value);
  if(!Array.isArray(value))return value;
  let copy:unknown[]|undefined;
  for(let i=0;i<value.length;i++){
    const item=value[i],next=localizeRun(item);
    if(next!==item)(copy??=value.slice())[i]=next;
  }
  if(!copy)return value;
  // JSX can split a sentence across labels, numeric expressions and inline
  // elements. Add English word boundaries without touching existing keys.
  for(let i=1;i<copy.length;i++){
    const a=copy[i-1], b=copy[i];
    if(a===value[i-1]&&b===value[i])continue;
    const left=typeof a==='number'||typeof a==='string'&&/[\w.,:;!?%)]$/.test(a);
    const right=typeof b==='number'||typeof b==='string'&&/^[\w#(]/.test(b);
    if(typeof b==='string'&&right&&(left||inlineNode(a)))copy[i]=' '+b;
    else if(typeof a==='string'&&left&&(right||inlineNode(b)))copy[i-1]=a+' ';
  }
  return copy;
}
export function displayProps(type:unknown,props:unknown):unknown{
  if(!props||getLanguage()!=='en'||(typeof type!=='string'&&type!==Fragment))return props;
  const input=props as Record<string,unknown>;
  if(input.translate==='no')return props;
  let out:Record<string,unknown>|undefined;
  if(input.children!==undefined&&type!=='pre'&&type!=='code'&&type!=='textarea'){
    const children=localizeRun(input.children);
    if(children!==input.children)(out??={...input}).children=children;
  }
  for(const k of labels){
    const value=input[k];
    if(typeof value!=='string')continue;
    const localized=t(value);
    if(localized!==value)(out??={...input})[k]=localized;
  }
  return out??input;
}
