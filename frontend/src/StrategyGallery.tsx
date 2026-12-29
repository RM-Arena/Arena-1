import {translate} from './i18n/translate';
import {getLanguage} from './i18n/locale';
import {useEffect,useMemo,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Check,ChevronDown,CircleAlert,ExternalLink,Pencil,RotateCw,Search,SlidersHorizontal,Swords,TriangleAlert,Upload,X} from 'lucide-react';
import {MODE_LABELS,ROLE_NAMES,SEASON_LABELS,type ControlMode,type Season,type Showcase,type StrategyDetail,type StrategySummary,type StrategyTag,type Tactic} from './types';
import {LLM_PROVIDERS,PROVIDERS,detectProvider,providerOf,type AgentProvider} from './agents';
import {AgentBadge,AgentLogo} from './agentLogos';
import {STYLE_AXES,TACTICS,TAGS,UNIT_COLORS,PhaseTimeline,StyleRadar,TacticalMap,fallbackShowcase,fallbackStyle,strategyTitle,tacticOf,unitPlate,useArena} from './showcaseViz';
import {StrategyUpdates} from './StrategyUpdates';
import {strategySeason} from './strategyMatchup';
import {useDialog} from './dialogFocus';
import './gallery.css';

// 策略库: every saved strategy as a tactics card drawn from its showcase.json (docs/STRATEGY_SHOWCASE.md), never its source code.
const AUTHORS:AgentProvider[]=[...LLM_PROVIDERS,'human','unknown'];
const MODE_ORDER:ControlMode[]=['team','distributed','squad','robot','adaptive'];
const TACTIC_ORDER:Tactic[]=['balanced','assault','siege','guard','economy'];
const TAG_ORDER=Object.keys(TAGS) as StrategyTag[];
type Sort='elo'|'new'|'name';
// The library opens on the ranking: the strongest strategies first, unranked ones after them.
const SORTS:[Sort,string][]=[['elo','Elo'],['new','最新'],['name','名称']];
// The presets (3 per robot model and season) are near-identical, so they live in a folded table below the other strategies.
const isPreset=(s:StrategySummary)=>s.bundled&&s.mode==='adaptive'&&!!s.preset;
const authorOf=(s:StrategySummary)=>providerOf(s.profile?.agent??s.agent);
const stamp=(s:StrategySummary)=>{const t=s.created_at??s.profile?.created_at??0;return t&&t<1e12?t*1000:t;};
const day=(ms:number)=>ms?new Date(ms).toLocaleDateString(getLanguage(),{year:'numeric',month:'long',day:'numeric'}):'未知';
const bytes=(n:number)=>n<1024?`${n} B`:n<1048576?`${(n/1024).toFixed(1)} KB`:`${(n/1048576).toFixed(2)} MB`;
const byTitle=(a:StrategySummary,b:StrategySummary)=>strategyTitle(a).localeCompare(strategyTitle(b),getLanguage());
const SORTERS:Record<Sort,(a:StrategySummary,b:StrategySummary)=>number>={new:(a,b)=>stamp(b)-stamp(a)||Number(a.bundled)-Number(b.bundled)||byTitle(a,b),elo:(a,b)=>(b.standing?.rating??-1)-(a.standing?.rating??-1)||(b.standing?.games??0)-(a.standing?.games??0)||byTitle(a,b),name:byTitle};
// Who uploaded the strategy: the library's own entries are RM-Arena's, an upload names its uploader.
function Uploader({s}:{s:StrategySummary}){
  const login=s.profile?.github;
  if(!login)return <span title="上传时没有填写 GitHub 用户名，可在「编辑分类」中补充">未填写</span>;
  return <a href={`https://github.com/${login}`} target="_blank" rel="noopener noreferrer" aria-label={`上传者 GitHub 主页：${login}`}>{login}<ExternalLink size={12}/></a>;
}
const modelOf=(s:StrategySummary)=>(s.profile?.agent??s.agent)?.model||'';
function modelLine(s:StrategySummary){const p=authorOf(s);return modelOf(s)||(p==='human'?s.profile?.author||'人工编写':p==='unknown'?'未标注生成者':PROVIDERS[p].name);}
function haystack(s:StrategySummary){const p=authorOf(s);return [s.name,s.key,strategyTitle(s),s.showcase?.tagline,s.profile?.description,s.profile?.author,modelOf(s),PROVIDERS[p].name,PROVIDERS[p].maker,PROVIDERS[p].examples,s.model_name,s.preset?.name,MODE_LABELS[s.mode],SEASON_LABELS[strategySeason(s)],TACTICS[tacticOf(s)].name,...(s.profile?.tags||[]).map(t=>TAGS[t])].filter(Boolean).flatMap(item=>typeof item==='string'?[item,translate(item,'en')]:[item]).join(' ').toLowerCase();}

type Facet='author'|'mode'|'tactic'|'season';
export function StrategyGallery({onUpload,onBattle,refreshKey}:{onUpload:()=>void;onBattle?:(s:StrategySummary)=>void;refreshKey:number}){
  const [list,setList]=useState<StrategySummary[]|null>(null),[error,setError]=useState(''),[reload,setReload]=useState(0),[loading,setLoading]=useState(false);
  const [authors,setAuthors]=useState<Set<AgentProvider>>(()=>new Set()),[mode,setMode]=useState<ControlMode|'all'>('all'),[tactic,setTactic]=useState<Tactic|'all'>('all'),[season,setSeason]=useState<Season|'all'>('all'),[query,setQuery]=useState(''),[sort,setSort]=useState<Sort>('elo');
  const [filtersOpen,setFiltersOpen]=useState(false),[presetsOpen,setPresetsOpen]=useState<boolean|null>(null),[openKey,setOpenKey]=useState<string|null>(null);
  useEffect(()=>{let live=true;setLoading(true);setError('');
    fetch('/api/strategies').then(async r=>{if(!r.ok)throw new Error(`策略库读取失败（HTTP ${r.status}）`);return r.json() as Promise<StrategySummary[]>;})
      .then(v=>{if(live)setList(Array.isArray(v)?v:[]);}).catch(e=>{if(live)setError((e as Error).message||'策略库读取失败');}).finally(()=>{if(live)setLoading(false);});
    return()=>{live=false;};},[refreshKey,reload]);
  const all=useMemo(()=>list||[],[list]),index=useMemo(()=>new Map(all.map(s=>[s.key,haystack(s)])),[all]);
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Each facet counts what the other filters leave, so an option's number is what choosing it would show.
  const pass=(s:StrategySummary,skip?:Facet)=>words.every(w=>index.get(s.key)?.includes(w))&&(skip==='author'||!authors.size||authors.has(authorOf(s)))&&(skip==='mode'||mode==='all'||s.mode===mode)&&(skip==='tactic'||tactic==='all'||tacticOf(s)===tactic)&&(skip==='season'||season==='all'||strategySeason(s)===season);
  function facet<K>(skip:Facet,key:(s:StrategySummary)=>K){const counts=new Map<K,number>();for(const s of all)if(pass(s,skip))counts.set(key(s),(counts.get(key(s))||0)+1);return counts;}
  const shown=all.filter(s=>pass(s)).sort(SORTERS[sort]),main=shown.filter(s=>!isPreset(s)),presets=shown.filter(isPreset);
  const chosen:{id:string;label:string;remove:()=>void}[]=[
    ...(season==='all'?[]:[{id:'season',label:SEASON_LABELS[season],remove:()=>setSeason('all')}]),
    ...AUTHORS.filter(p=>authors.has(p)).map(p=>({id:p,label:PROVIDERS[p].name,remove:()=>toggleAuthor(p)})),
    ...(mode==='all'?[]:[{id:'mode',label:MODE_LABELS[mode],remove:()=>setMode('all')}]),
    ...(tactic==='all'?[]:[{id:'tactic',label:TACTICS[tactic].name,remove:()=>setTactic('all')}])];
  const filtered=words.length>0||chosen.length>0,presetsExpanded=presetsOpen??(filtered&&!main.length);
  const open=openKey?all.find(s=>s.key===openKey)??null:null;
  const clear=()=>{setAuthors(new Set());setMode('all');setTactic('all');setSeason('all');setQuery('');};
  function toggleAuthor(p:AgentProvider){setAuthors(old=>{const next=new Set(old);if(next.has(p))next.delete(p);else next.add(p);return next;});}
  const shelf=useRef<HTMLDivElement>(null);
  function showPresets(){setPresetsOpen(true);requestAnimationFrame(()=>{shelf.current?.scrollIntoView({behavior:'smooth',block:'start'});shelf.current?.querySelector('button')?.focus({preventScroll:true});});}
  const saved=(v:StrategySummary)=>setList(old=>old?.map(s=>s.key===v.key?{...s,...v}:s)??old);
  const byAuthor=facet('author',authorOf),byMode=facet('mode',s=>s.mode),byTactic=facet('tactic',tacticOf),bySeason=facet('season',strategySeason);
  return <section className="sg">
    <div className="sg-bar">
      <label className="sg-search"><Search size={17}/><input type="search" value={query} placeholder="搜索策略、模型、作者或标签" aria-label="搜索策略" onChange={e=>setQuery(e.target.value)}/></label>
      <button className={`sg-filter ${filtersOpen?'on':''}`} aria-expanded={filtersOpen} aria-controls="sg-filters" onClick={()=>setFiltersOpen(v=>!v)}><SlidersHorizontal size={16}/>筛选{chosen.length>0&&<b className="num">{chosen.length}</b>}</button>
      <div className="sg-sort"><span>排序</span><div className="seg" role="group" aria-label="排序">{SORTS.map(([v,text])=><button key={v} aria-pressed={sort===v} onClick={()=>setSort(v)}>{text}</button>)}</div></div>
    </div>
    {filtersOpen&&<div id="sg-filters" className="sg-filters">
      <FacetRow label="赛季" value={season} onChange={v=>setSeason(v===season?'all':v)} options={(['2027','2026'] as const).map(v=>({value:v,label:SEASON_LABELS[v],count:bySeason.get(v)||0}))}/>
      <div className="sg-facet" role="group" aria-label="生成者"><span>生成者</span><div>{AUTHORS.filter(p=>authors.has(p)||all.some(s=>authorOf(s)===p)).map(p=>{const n=byAuthor.get(p)||0;return <button key={p} className="bars" aria-pressed={authors.has(p)} aria-label={`${PROVIDERS[p].name}，${n} 份`} title={PROVIDERS[p].examples} onClick={()=>toggleAuthor(p)}><AgentLogo provider={p} size={17}/>{PROVIDERS[p].name}<b className="num">{n}</b></button>;})}</div></div>
      <FacetRow label="控制方式" value={mode} onChange={v=>setMode(v===mode?'all':v)} options={MODE_ORDER.filter(m=>all.some(s=>s.mode===m)).map(m=>({value:m,label:MODE_LABELS[m],count:byMode.get(m)||0}))}/>
      <FacetRow label="打法" value={tactic} onChange={v=>setTactic(v===tactic?'all':v)} options={TACTIC_ORDER.map(t=>({value:t,label:TACTICS[t].name,count:byTactic.get(t)||0,title:TACTICS[t].brief}))}/>
    </div>}
    <div className="sg-result">
      <p aria-live="polite">{!list?error?'':'正在读取策略…':filtered?`找到 ${main.length} 份策略${presets.length?`和 ${presets.length} 份预置策略`:''}`:`共 ${main.length} 份策略`}</p>
      {!filtered&&presets.length>0&&<button className="ghost" onClick={showPresets}>另有 {presets.length} 份预置策略<ChevronDown size={14}/></button>}
      {chosen.map(c=><button key={c.id} className="sg-chosen" aria-label={`移除筛选 ${c.label}`} onClick={c.remove}>{c.label}<X size={13}/></button>)}
      {filtered&&<button className="ghost" onClick={clear}>清除筛选</button>}
      <StrategyUpdates loading={loading} onReload={()=>setReload(n=>n+1)}/>
    </div>
    {error&&list&&<p className="note bad" role="alert">{error}。下面是上次读取的结果。</p>}
    {!list?error?<div className="empty"><CircleAlert size={34}/><p>{error}</p><button className="solid" onClick={()=>setReload(n=>n+1)}><RotateCw size={16}/>重试</button></div>
      :<div className="sg-grid" aria-busy="true">{Array.from({length:9},(_,i)=><div key={i} className="sg-card sg-waiting" aria-hidden="true"><StyleRadar thumb size={152} marks={0} style={WAITING}/></div>)}</div>
    :!all.length?<div className="empty"><Upload size={34}/><p>策略库还是空的。上传第一份策略和它的 showcase.json，这里就会出现战术卡。</p><button className="solid" onClick={onUpload}>上传策略</button></div>
    :<>
      {main.length?<div className="sg-grid">{main.map(s=><StrategyCard key={s.key} s={s} onOpen={()=>setOpenKey(s.key)}/>)}</div>
        :<div className="empty sg-none"><Search size={30}/><p>{presets.length?'只有预置策略符合条件，见下方。':'没有符合条件的策略。'}</p><button onClick={clear}>清除筛选</button></div>}
      {presets.length>0&&<div ref={shelf}><PresetShelf items={presets} open={presetsExpanded} onToggle={()=>setPresetsOpen(!presetsExpanded)} onOpen={setOpenKey}/></div>}
    </>}
    {open&&<DetailView key={open.key} s={open} onClose={()=>setOpenKey(null)} onBattle={onBattle} onSaved={saved}/>}
  </section>;
}
const WAITING={aggression:0,defense:0,economy:0,objective:0,teamwork:0,adaptability:0};

function FacetRow<T extends string>({label,value,options,onChange}:{label:string;value:T|'all';options:{value:T;label:string;count:number;title?:string}[];onChange:(v:T)=>void}){
  return <div className="sg-facet" role="group" aria-label={label}><span>{label}</span><div>{options.map(o=><button key={o.value} className="bars" aria-pressed={value===o.value} title={o.title} onClick={()=>onChange(o.value)}>{o.label}<b className="num">{o.count}</b></button>)}</div></div>;
}

// Name, maker, plan and rating; the radar is the picture. Everything else waits in the opened card.
function StrategyCard({s,onOpen}:{s:StrategySummary;onOpen:()=>void}){
  const p=authorOf(s),title=strategyTitle(s),tactic=TACTICS[tacticOf(s)],tagline=s.showcase?.tagline||s.profile?.description||s.preset?.description||tactic.brief;
  return <button className="sg-card" onClick={onOpen} aria-label={`${title}，${PROVIDERS[p].name} ${modelLine(s)}，${tactic.name}，${MODE_LABELS[s.mode]}${s.standing?`，Elo ${Math.round(s.standing.rating)}`:''}。查看战术卡`}>
    <span className="sg-card-head"><span><strong title={title}>{title}</strong><span className="sg-maker"><AgentLogo provider={p} size={15}/>{modelLine(s)}</span></span>
      {s.standing&&<span className="sg-elo"><b className="num">{Math.round(s.standing.rating)}</b><small>Elo</small></span>}</span>
    <StyleRadar thumb size={152} marks={2} style={s.showcase?.style??fallbackStyle(s)} auto={!s.showcase}/>
    <span className="sg-card-plan"><span>{tagline}</span><small><b>{tactic.name}</b>{s.mode==='adaptive'||s.mode==='robot'?s.model_name||MODE_LABELS[s.mode]:MODE_LABELS[s.mode]}，{strategySeason(s)}</small></span>
  </button>;
}

function PresetShelf({items,open,onToggle,onOpen}:{items:StrategySummary[];open:boolean;onToggle:()=>void;onOpen:(key:string)=>void}){
  const seasons=useMemo(()=>(['2027','2026'] as const).map(season=>{const robots=new Map<number,StrategySummary[]>();for(const s of items)if(strategySeason(s)===season)robots.set(s.robot??0,[...(robots.get(s.robot??0)||[]),s]);
    return {season,robots:[...robots].sort((a,b)=>a[0]-b[0]).map(([robot,list])=>({robot,head:list[0],list:[...list].sort((a,b)=>TACTIC_ORDER.indexOf(tacticOf(a))-TACTIC_ORDER.indexOf(tacticOf(b)))}))};}).filter(g=>g.robots.length),[items]);
  return <section className="sg-presets">
    <button className="sg-presets-head" aria-expanded={open} aria-controls="sg-presets-body" onClick={onToggle}><span><b>预置策略</b>每个机型配三种打法，自由对战时直接选用</span><em>{items.length} 份</em><ChevronDown size={18}/></button>
    {open&&<div id="sg-presets-body">{seasons.map(g=><div key={g.season}><h3>{SEASON_LABELS[g.season]}</h3><ul>{g.robots.map(({robot,head,list})=><li key={robot}><b className="num">{robot||'?'}</b><span><strong>{head.model_name||`${robot} 型`}</strong>{head.role&&<small>{ROLE_NAMES[head.role]}</small>}</span>
      <div>{list.map(s=><button key={s.key} title={s.preset?.description||TACTICS[tacticOf(s)].brief} aria-label={`${head.model_name||robot} ${s.preset?.name||TACTICS[tacticOf(s)].name}，查看战术卡`} onClick={()=>onOpen(s.key)}>{s.preset?.name||TACTICS[tacticOf(s)].short}{s.standing&&<b className="num" title="Elo">{Math.round(s.standing.rating)}</b>}</button>)}</div></li>)}</ul></div>)}</div>}
  </section>;
}

const Bone=({h=16,w='100%'}:{h?:number;w?:string})=><i className="sg-bone" style={{height:h,width:w}} aria-hidden="true"/>;
const listed=(names:string[])=>names.join('和');

function DetailView({s,onClose,onBattle,onSaved}:{s:StrategySummary;onClose:()=>void;onBattle?:(s:StrategySummary)=>void;onSaved:(s:StrategySummary)=>void}){
  const [detail,setDetail]=useState<StrategyDetail|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0),[editing,setEditing]=useState(false),[hover,setHover]=useState<number|null>(null),[pinned,setPinned]=useState<number|null>(null);
  const panel=useRef<HTMLElement>(null);
  // Escape leaves the editor first, then the card.
  useDialog(panel,()=>{if(editing)setEditing(false);else onClose();});
  useEffect(()=>{let live=true;setDetail(null);setError('');
    fetch(`/api/strategies/${encodeURIComponent(s.key)}`).then(async r=>{if(!r.ok)throw new Error(`战术卡读取失败（HTTP ${r.status}）`);return r.json() as Promise<StrategyDetail>;})
      .then(v=>{if(live)setDetail(v);}).catch(e=>{if(live)setError((e as Error).message||'战术卡读取失败');});
    return()=>{live=false;};},[s.key,s.version,retry]);
  const arena=useArena(strategySeason(s)),p=authorOf(s),info=PROVIDERS[p],tactic=TACTICS[tacticOf(s)];
  const auto=detail?!detail.showcase:!s.showcase&&!error;
  const show:Showcase|null=detail?.showcase??(auto?fallbackShowcase(s):null);
  const style=show?.style??s.showcase?.style??fallbackStyle(s),title=strategyTitle(s),tagline=show?.tagline??s.showcase?.tagline??tactic.brief;
  // Many summaries open with the tagline that already stands above them.
  const summary=show?.summary.startsWith(tagline)?show.summary.slice(tagline.length).trim():show?.summary;
  const ranked=STYLE_AXES.map(([k,label])=>({label,v:style[k]??0})).sort((a,b)=>b.v-a.v);
  const units=show?.units??[],routed=units.some(u=>u.route?.length>1||u.anchor),focus=hover??pinned,record=s.standing;
  return createPortal(<div className="modal" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <article ref={panel} tabIndex={-1} className="sheet sg-detail" role="dialog" aria-modal="true" aria-labelledby="sg-detail-title">
      <header className="sheet-head"><AgentBadge provider={p} size={54} ring="var(--rule-2)"/>
        <div className="sg-detail-name"><h2 id="sg-detail-title">{editing?'编辑分类':title}</h2><p>{editing?title:`${info.name}${modelOf(s)&&modelOf(s)!==info.name?`，${modelOf(s)}`:''}`}</p></div>
        {!editing&&<><button className="ghost" onClick={()=>setEditing(true)}><Pencil size={15}/>编辑分类</button>{onBattle&&<button className="solid" onClick={()=>onBattle(s)}><Swords size={17}/>用它对战</button>}</>}
        <button className="icon-button" aria-label="关闭战术卡" title="关闭 (Esc)" onClick={onClose}><X size={20}/></button></header>
      {editing?<ProfileEditor s={s} onClose={()=>setEditing(false)} onSaved={onSaved}/>:<div className="sheet-body">
        {error&&!detail&&<div className="note bad sg-detail-note" role="alert">{error}<button onClick={()=>setRetry(v=>v+1)}><RotateCw size={14}/>重试</button></div>}
        <section className="sg-brief">
          <div><p className="sg-tagline">{tagline}</p>
            {show?summary&&<p className="sg-summary">{summary}</p>:<div className="sg-bones"><Bone/><Bone/><Bone w="70%"/></div>}
            <p className="sg-tags"><span className="tag">{tactic.name}</span><span className="tag">{MODE_LABELS[s.mode]}</span>{(s.mode==='adaptive'||s.mode==='robot')&&s.model_name&&<span className="tag">{s.robot?`${s.robot} 型，`:''}{s.model_name}</span>}<span className="tag">{SEASON_LABELS[strategySeason(s)]}</span>{(s.profile?.tags||[]).map(t=><span key={t} className="tag">{TAGS[t]}</span>)}</p>
            {record?<dl className="sg-record"><div><dt>Elo</dt><dd className="num">{Math.round(record.rating)}</dd></div><div><dt>胜</dt><dd className="num">{record.wins}</dd></div><div><dt>负</dt><dd className="num">{record.losses}</dd></div><div><dt>平</dt><dd className="num">{record.draws}</dd></div><div><dt>胜率</dt><dd className="num">{record.games?Math.round(record.wins/record.games*100):0}%</dd></div></dl>:<p className="sg-unranked">还没有打过计分比赛。</p>}</div>
          <figure><StyleRadar style={style} size={268} auto={auto}/><figcaption>{auto?'作者没有提供展示文件，图形按打法推断。':`${listed(ranked.slice(0,2).map(a=>a.label))}最强，${ranked[5].label}最弱`}</figcaption></figure>
        </section>
        {!auto&&<section><h3>比赛节奏</h3>{show?<PhaseTimeline phases={show.phases}/>:<Bone h={150}/>}</section>}
        {(!auto||units.length>0)&&<section><h3>{routed||!show?'路线与分工':'分工'}</h3>
          {!show?<Bone h={320}/>:<div className={routed?'sg-field':'sg-field flat'}>
            {routed&&<div><TacticalMap units={units} arena={arena} focus={focus} onFocus={setHover}/><p>己方在左，向右进攻。圆点是起点，圆圈是主要站位。点选机器人可以单独看它的路线。</p></div>}
            {units.length?<ul>{units.map((u,i)=>{const placed=u.route?.length>1||!!u.anchor,body=<><i className="num" style={{background:UNIT_COLORS[i%UNIT_COLORS.length]}}>{unitPlate(u,i)}</i><span><b>{u.name}</b><small>{u.role}</small><span>{u.task}</span></span></>;
              return <li key={i}>{routed&&placed?<button className={focus!==null&&focus!==i?'dim':''} aria-pressed={pinned===i} onMouseEnter={()=>setHover(i)} onMouseLeave={()=>setHover(null)} onFocus={()=>setHover(i)} onBlur={()=>setHover(null)} onClick={()=>setPinned(v=>v===i?null:i)}>{body}</button>:<div>{body}</div>}</li>;})}</ul>:<p className="sg-muted">作者没有写机器人的分工。</p>}
            {!routed&&!auto&&units.length>0&&<p className="sg-muted">作者没有标出路线和站位。</p>}</div>}</section>}
        {show&&!auto&&<>
          {(show.rules.length>0||show.priorities.length>0)&&<section><h3>关键决策</h3>
            {show.priorities.length>0&&<ol className="sg-priorities" aria-label="目标优先级">{show.priorities.map((t,i)=><li key={i}><b className="num">{i+1}</b>{t}</li>)}</ol>}
            {show.rules.length>0&&<dl className="sg-rules rows">{show.rules.map((r,i)=><div key={i}><dt>{r.when}</dt><dd>{r.then}</dd></div>)}</dl>}</section>}
          {(show.strengths.length>0||show.weaknesses.length>0)&&<section className="sg-pros"><div className="good"><h3>优势</h3><Points items={show.strengths} icon={<Check size={15}/>}/></div><div className="bad"><h3>弱点</h3><Points items={show.weaknesses} icon={<TriangleAlert size={15}/>}/></div></section>}
        </>}
        {show&&auto&&<p className="note">想让这里显示比赛节奏、路线、关键决策和优劣势，作者需要按 docs/STRATEGY_SHOWCASE.md 写一份 showcase.json，和策略一起重新上传。</p>}
        <details className="sg-tech"><summary><span>版本、文件与上传信息</span><small>版本 {s.version.slice(0,8)}</small><ChevronDown size={17}/></summary>
          <dl><div><dt>完整版本号</dt><dd>{s.version}</dd></div><div><dt>作者</dt><dd>{s.profile?.author||modelOf(s)||'未署名'}</dd></div><div><dt>上传者 GitHub</dt><dd><Uploader s={s}/></dd></div><div><dt>入库日期</dt><dd>{day(stamp(s))}</dd></div></dl>
          {detail?detail.files.length?<table className="table"><thead><tr><th>文件</th><th>大小</th><th>行数</th><th>SHA-256</th></tr></thead><tbody>{detail.files.map(f=><tr key={f.name}><td>{f.name}</td><td>{bytes(f.bytes)}</td><td>{f.lines}</td><td title={f.sha256}>{f.sha256.slice(0,16)}…</td></tr>)}</tbody></table>:<p className="sg-muted">没有文件信息。</p>:!error&&<Bone h={60}/>}
          <p className="sg-muted">策略库不公开源代码。版本号由代码内容决定，修改展示文件或分类不影响版本和 Elo。</p></details>
      </div>}
    </article>
  </div>,document.body);
}
const Points=({items,icon}:{items:string[];icon:ReactNode})=>items.length?<ul>{items.map((t,i)=><li key={i}>{icon}{t}</li>)}</ul>:<p className="sg-muted">没有写。</p>;

function ProfileEditor({s,onClose,onSaved}:{s:StrategySummary;onClose:()=>void;onSaved:(s:StrategySummary)=>void}){
  const p=s.profile,first=useRef<HTMLInputElement>(null);
  const [provider,setProvider]=useState<AgentProvider>(authorOf(s)),[model,setModel]=useState(modelOf(s)),[tactic,setTactic]=useState<Tactic>(tacticOf(s)),[tags,setTags]=useState<StrategyTag[]>(p?.tags||[]);
  const [name,setName]=useState(p?.display_name||''),[author,setAuthor]=useState(p?.author||''),[github,setGithub]=useState(p?.github||''),[description,setDescription]=useState(p?.description||''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>first.current?.focus({preventScroll:true}),[]);
  async function submit(e:FormEvent){
    e.preventDefault();setBusy(true);setError('');
    try{
      const body={agent:{provider,...(model.trim()?{model:model.trim()}:{})},tactic,tags:TAG_ORDER.filter(t=>tags.includes(t)),display_name:name.trim(),author:author.trim(),github:github.trim(),description:description.trim()};
      const r=await fetch(`/api/strategies/${encodeURIComponent(s.key)}/profile`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const value=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(typeof value?.detail==='string'?value.detail:`保存分类失败（HTTP ${r.status}）`);
      onSaved(value as StrategySummary);onClose();
    }catch(err){setError((err as Error).message||'保存分类失败');}finally{setBusy(false);}
  }
  return <form className="sg-edit" onSubmit={submit} aria-label="编辑分类">
    <div className="sheet-body">
      <p className="sg-muted">只影响策略库里的展示和筛选，不改变策略版本和 Elo。</p>
      <fieldset><legend>生成者</legend><div className="sg-choices makers">{AUTHORS.map(a=><label key={a} className={`bars ${provider===a?'on':''}`} title={PROVIDERS[a].examples}><input type="radio" name="sg-provider" value={a} checked={provider===a} onChange={()=>setProvider(a)}/><AgentLogo provider={a} size={18}/>{PROVIDERS[a].name}</label>)}</div></fieldset>
      <div className="sg-edit-grid">
        <label className="field">模型名称<input ref={first} value={model} maxLength={64} placeholder="如 Claude Opus 5.5、GPT-5、Kimi K2" onChange={e=>{const v=e.target.value,d=detectProvider(v);setModel(v);if(d&&provider==='unknown')setProvider(d);}}/></label>
        <label className="field">展示名称<input value={name} maxLength={40} placeholder={strategyTitle(s)} onChange={e=>setName(e.target.value)}/></label>
        <label className="field">作者署名<input value={author} maxLength={40} placeholder="可留空" onChange={e=>setAuthor(e.target.value)}/></label>
        <label className="field">上传者 GitHub<input value={github} maxLength={80} placeholder="用户名或主页链接" spellCheck={false} onChange={e=>setGithub(e.target.value)}/></label>
      </div>
      <fieldset><legend>打法</legend><div className="sg-choices">{TACTIC_ORDER.map(t=><label key={t} className={`bars ${tactic===t?'on':''}`} title={TACTICS[t].brief}><input type="radio" name="sg-tactic" value={t} checked={tactic===t} onChange={()=>setTactic(t)}/>{TACTICS[t].name}</label>)}</div><p className="sg-muted">{TACTICS[tactic].brief}</p></fieldset>
      <fieldset><legend>标签，可多选</legend><div className="sg-choices">{TAG_ORDER.map(t=>{const on=tags.includes(t);return <label key={t} className={`bars ${on?'on':''}`}><input type="checkbox" checked={on} onChange={()=>setTags(old=>on?old.filter(x=>x!==t):[...old,t])}/>{TAGS[t]}</label>;})}</div></fieldset>
      <label className="field">简介<textarea rows={3} maxLength={600} value={description} placeholder="一两句话说明这份策略怎么打" onChange={e=>setDescription(e.target.value)}/><small className="num">{description.length} / 600</small></label>
      {error&&<p className="note bad" role="alert">{error}</p>}
    </div>
    <div className="sheet-foot"><button type="button" className="ghost" onClick={onClose}>取消</button><button type="submit" className="solid" disabled={busy}>{busy?'保存中…':'保存分类'}</button></div>
  </form>;
}
