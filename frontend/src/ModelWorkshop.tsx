import {useEffect,useMemo,useRef,useState,type DragEvent} from 'react';
import {Box,Trash2,Upload,X} from 'lucide-react';
import {ROLE_NAMES,type RobotHardware,type RobotSkin,type TeamId} from './types';
import {RobotPreview} from './RobotPreview';
import {robotImage} from './thumbnails';
import {FilePick} from './FilePick';
import {useDialog} from './dialogFocus';
import './modelWorkshop.css';

export type CustomModel=RobotSkin&{role?:string;base_name?:string;triangles?:number;meshes?:number};
const AXES:{id:RobotSkin['forward'];label:string}[]=[{id:'+x',label:'+X'},{id:'-x',label:'−X'},{id:'+z',label:'+Z'},{id:'-z',label:'−Z'}];
const ROLE_ORDER=['heavy','hero','engineer','infantry','sentry','aerial'];
const mb=(n=0)=>n>1048576?`${(n/1048576).toFixed(1)} MB`:`${Math.round(n/1024)} KB`;
async function base64(file:File){const bytes=new Uint8Array(await file.arrayBuffer());let out='';for(let i=0;i<bytes.length;i+=0x8000)out+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(out);}

function Thumb({asset}:{asset:string}){
  const [src,setSrc]=useState('');
  useEffect(()=>{let live=true;robotImage(asset,'red','card').then(png=>{if(live)setSrc(png);}).catch(()=>{});return()=>{live=false;};},[asset]);
  return src?<img src={src} alt=""/>:<Box size={22}/>;
}

// Upload a GLB as the appearance of one hardware model; the simulated physics stay those of the base model.
export function ModelWorkshop({models,customs,onChanged}:{models:Record<string,RobotHardware>;customs:CustomModel[];onChanged:()=>void}){
  const designs=useMemo(()=>Object.values(models).sort((a,b)=>ROLE_ORDER.indexOf(a.role)-ROLE_ORDER.indexOf(b.role)||a.slot-b.slot),[models]);
  const [file,setFile]=useState<File|null>(null),[blob,setBlob]=useState(''),[name,setName]=useState(''),[base,setBase]=useState('3'),[forward,setForward]=useState<RobotSkin['forward']>('+x'),[author,setAuthor]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[viewing,setViewing]=useState<string|null>(null),[over,setOver]=useState(false);
  useEffect(()=>()=>{if(blob)URL.revokeObjectURL(blob);},[blob]);
  const design=models[base];
  const shown=viewing?customs.find(c=>c.id===viewing):null;
  const previewModel=useMemo(()=>{
    if(shown){const hw=models[String(shown.base_model)];return hw?{...hw,name:shown.name,asset:shown.asset}:null;}
    if(blob&&design)return {...design,name:name||file?.name||design.name,asset:`${blob}#fit=${design.stowed_m.join(',')}&fwd=${forward}`};
    return design||null;
  },[shown,blob,design,forward,name,file,models]);
  function choose(next?:File|null){
    if(!next)return;setError('');setNotice('');
    if(!next.name.toLowerCase().endsWith('.glb')){setError('请上传二进制 glTF（.glb）文件；.gltf 需先导出为 .glb');return;}
    if(next.size>24*1048576){setError('模型不能超过 24 MB');return;}
    if(blob)URL.revokeObjectURL(blob);setBlob(URL.createObjectURL(next));setFile(next);setViewing(null);if(!name)setName(next.name.replace(/\.glb$/i,'').slice(0,40));
  }
  async function upload(){
    if(!file)return;setBusy(true);setError('');
    try{const response=await fetch('/api/custom-models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name.trim(),base_model:Number(base),forward,...(author.trim()?{author:author.trim()}:{}),glb_base64:await base64(file)})});
      const value=await response.json();if(!response.ok)throw new Error(typeof value.detail==='string'?value.detail:'上传失败');
      setNotice(`「${value.name}」已加入模型库。对战前在「机器人外观」里选用。`);setFile(null);if(blob)URL.revokeObjectURL(blob);setBlob('');setName('');setViewing(value.id);onChanged();
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function remove(model:CustomModel){
    if(!window.confirm(`删除外观「${model.name}」？已保存的回放会改用原型号外观。`))return;
    const response=await fetch('/api/custom-models/'+model.id,{method:'DELETE'});if(!response.ok){setError('删除失败');return;}
    if(viewing===model.id)setViewing(null);onChanged();
  }
  function drop(e:DragEvent){e.preventDefault();setOver(false);choose(e.dataTransfer.files[0]);}
  function discard(){if(blob)URL.revokeObjectURL(blob);setBlob('');setFile(null);setError('');}
  const caption=shown?{name:shown.name,note:`已上传，替换 ${shown.base_model} 型${shown.author?`，作者 ${shown.author}`:''}`}:blob?{name:name||file?.name||'',note:`本地预览，还没有上传，替换 ${base} 型`}:{name:design?.name||'',note:'原型号外观'};
  return <section className="model-workshop">
    <div className="mw-editor">
      <div className="mw-stage">{previewModel?<RobotPreview key={previewModel.asset} model={previewModel} slot={previewModel.slot>100?Math.floor(previewModel.slot/100):previewModel.slot} framing={1.05} shift={[0,-.05]}><p className="mw-caption"><b className="num">{shown?.base_model??base}</b><strong>{caption.name}</strong><span>{caption.note}</span></p></RobotPreview>:<div className="mw-empty">正在读取机器人型号…</div>}</div>
      <form className="mw-form" onSubmit={e=>{e.preventDefault();void upload();}}>
        <label className="field">替换的机器人型号<select value={base} onChange={e=>{setBase(e.target.value);setViewing(null);}}>{designs.map(m=><option key={m.slot} value={m.slot}>{m.slot} {m.name}（{ROLE_NAMES[m.role]}）</option>)}</select>{design&&<small>模型会缩放到 {design.stowed_m.map(v=>v.toFixed(2)).join(' × ')} m 的收纳尺寸内。</small>}</label>
        {!file?<div className={`mw-drop ${over?'over':''}`} onDragOver={e=>{e.preventDefault();setOver(true);}} onDragLeave={()=>setOver(false)} onDrop={drop}><Upload size={24}/><p>把 .glb 模型拖到这里</p><small>glTF 2.0 二进制文件，贴图内嵌，不超过 24 MB</small><FilePick accept=".glb,model/gltf-binary" className="solid" onFiles={files=>choose(files[0])}>选择文件</FilePick></div>
        :<><div className={`mw-file ${over?'over':''}`} onDragOver={e=>{e.preventDefault();setOver(true);}} onDragLeave={()=>setOver(false)} onDrop={drop}><span><b>{file.name}</b><small>{mb(file.size)}</small></span><FilePick accept=".glb,model/gltf-binary" className="ghost" onFiles={files=>choose(files[0])}>更换</FilePick><button type="button" className="icon-button" aria-label="移除文件" title="移除文件" onClick={discard}><X size={17}/></button></div>
          <label className="field">外观名称<input value={name} maxLength={40} placeholder="例如 赤焰战车" onChange={e=>setName(e.target.value)}/></label>
          <div className="field"><span>模型正前方</span><div className="seg" role="radiogroup" aria-label="模型正前方">{AXES.map(a=><button key={a.id} type="button" role="radio" aria-checked={forward===a.id} className={`num ${forward===a.id?'active':''}`} onClick={()=>setForward(a.id)}>{a.label}</button>)}</div><small>炮口应当朝向底座上三角标记指的方向，不对就换一个轴。</small></div>
          <label className="field">作者，可以不填<input value={author} maxLength={40} onChange={e=>setAuthor(e.target.value)}/></label>
          <button type="submit" className="solid" disabled={!name.trim()||busy}>{busy?'正在检查并上传…':'上传到模型库'}</button></>}
        {error&&<p className="note bad" role="alert">{error}</p>}{notice&&<p className="note ok" role="status">{notice}</p>}
      </form>
    </div>
    <div className="mw-library"><h2>已上传的外观</h2>
      {customs.length?<ul>{customs.map(c=><li key={c.id}>
        <button className="mw-card bars" onClick={()=>setViewing(viewing===c.id?null:c.id)} aria-pressed={viewing===c.id} title={`${(c.triangles||0).toLocaleString()} 个三角面，${mb(c.bytes)}`}><span className="mw-thumb"><Thumb asset={c.asset}/></span><strong>{c.name}</strong><small>替换 {c.base_model} 型 {c.base_name||models[String(c.base_model)]?.name}</small><small>{(c.triangles||0).toLocaleString()} 面，{mb(c.bytes)}{c.author?`，${c.author}`:''}</small></button>
        <button className="icon-button" aria-label={`删除 ${c.name}`} title="删除" onClick={()=>remove(c)}><Trash2 size={16}/></button></li>)}</ul>
        :<p>还没有。上传后的外观会列在这里，对战前可以给红蓝双方分别选用。</p>}
    </div>
  </section>;
}

// Per-match appearance choice: each hardware model a team fields may use one uploaded mesh. Only models that have one get a control.
export function SkinPicker({models,customs,fielded,value,onChange,onClose,onManage}:{models:Record<string,RobotHardware>;customs:CustomModel[];fielded:Record<TeamId,number[]>;value:Record<TeamId,Record<string,string>>;onChange:(value:Record<TeamId,Record<string,string>>)=>void;onClose:()=>void;onManage:()=>void}){
  const panel=useRef<HTMLElement>(null);useDialog(panel,onClose);
  const set=(team:TeamId,model:number,id:string)=>{const next={...value[team]};if(id)next[String(model)]=id;else delete next[String(model)];onChange({...value,[team]:next});};
  const usable=customs.some(c=>[...fielded.red,...fielded.blue].includes(c.base_model));
  return <div className="modal" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><section ref={panel} tabIndex={-1} className="sheet skin-picker" role="dialog" aria-modal="true" aria-labelledby="skin-title">
    <header className="sheet-head"><div><h2 id="skin-title">机器人外观</h2><p>只换外观，硬件和规则不变。</p></div><button className="icon-button" onClick={onClose} aria-label="关闭" title="关闭 (Esc)"><X size={20}/></button></header>
    <div className="sheet-body">
      <div className="skin-teams">{(['red','blue'] as const).map(team=><section key={team} className={team}><h3>{team==='red'?'红方':'蓝方'}</h3>
        {[...new Set(fielded[team])].sort((a,b)=>a-b).map(model=>{const options=customs.filter(c=>c.base_model===model),chosen=value[team]?.[String(model)],count=fielded[team].filter(m=>m===model).length,name=models[String(model)]?.name||`${model} 型`;return <div key={model} className="skin-row"><b className="num">{model}</b><span>{name}{count>1&&<small>{count} 台</small>}</span>
          {options.length?<select aria-label={`${team==='red'?'红方':'蓝方'} ${name} 外观`} value={options.some(o=>o.id===chosen)?chosen:''} onChange={e=>set(team,model,e.target.value)}><option value="">默认外观</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>:<small>默认外观</small>}</div>;})}
        {!fielded[team].length&&<p>还没有上场机器人</p>}</section>)}</div>
      {!usable&&<p className="note">上场的型号都还没有可用的外观。上传一个 .glb 模型后，就能在这里选用。</p>}</div>
    <footer className="sheet-foot"><button className="ghost" onClick={onManage}><Upload size={16}/>上传新模型</button><button className="solid" onClick={onClose}>完成</button></footer>
  </section></div>;
}
