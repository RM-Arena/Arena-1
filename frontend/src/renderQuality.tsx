import {useSyncExternalStore} from 'react';

// One cap per preset across all cameras. The director alone owns the live
// drawing buffer, including the independent first-person logistics penalty.
export const qualityPresets={
  performance:{label:'性能',dpr:1,shadow:2048,legacyShadow:512,lodScale:1.35},
  balanced:{label:'均衡',dpr:1.2,shadow:4096,legacyShadow:768,lodScale:1},
  ultra:{label:'极致',dpr:1.5,shadow:4096,legacyShadow:1024,lodScale:0},
} as const;
export type RenderQuality=keyof typeof qualityPresets;
const key='arena-render-quality-v1';
const valid=(v:unknown):v is RenderQuality=>typeof v==='string'&&Object.hasOwn(qualityPresets,v);
function initial():RenderQuality{
  try{const saved=localStorage.getItem(key);if(valid(saved))return saved;}catch{/* Storage may be blocked. */}
  return 'balanced';
}
let current=initial();
const listeners=new Set<()=>void>();
function subscribe(notify:()=>void){
  listeners.add(notify);
  return ()=>{listeners.delete(notify);};
}
function change(value:string){
  if(!valid(value)||value===current)return;
  current=value;
  try{localStorage.setItem(key,current);}catch{/* Keep the selection for this session. */}
  listeners.forEach(notify=>notify());
}
export const useRenderQuality=()=>useSyncExternalStore(subscribe,()=>current);

export function QualitySelect({compact=false}:{compact?:boolean}){
  const value=useRenderQuality();
  const select=<select aria-label="渲染画质" value={value} onChange={e=>change(e.target.value)}
    title="性能降低渲染分辨率，均衡保留近景细节，极致全程使用完整模型">
    {Object.entries(qualityPresets).map(([id,preset])=>
      <option key={id} value={id}>{compact?'画质 · ':''}{preset.label}</option>)}
  </select>;
  return compact?select:<label>渲染画质{select}</label>;
}
