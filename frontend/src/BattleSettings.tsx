import {useEffect, useState} from 'react';
import {Camera, Check, Crosshair, Download, List, Move3D, Plane, RotateCcw, Save, Scan, SlidersHorizontal, Terminal, Undo2, Wrench} from 'lucide-react';
import {SEASON_LABELS, SEASON_MAPS, type RobotHardware, type Season} from './types';
import {isValid, overrides, sliderStep, topicFor, type Field, type Settings, type Topic, type Values} from './battleTuning';
import {BattlePreview, Range, SpreadGoal} from './BattlePreview';
import type {RangeChoice} from './ballistics';
import './battleSettings.css';

const topics = [
  ['spread', '弹丸散布', Crosshair], ['vision', '相机视野', Camera], ['arm', '机械臂', Move3D],
  ['assembly', '装配判定', Scan], ['launcher', '发射机构', Wrench], ['drone', '无人机', Plane],
  ['all', '全部参数', List],
] as const;

function Parameter({field, value, baseline, saved, disabled, onEdit}: {
  field:Field; value:number; baseline:number; saved:number; disabled:boolean; onEdit:(value:number)=>void;
}) {
  const {path, label, min, max, unit} = field;
  const valid = isValid(field, value);
  const position = valid ? value : baseline;
  const step = sliderStep(field, position, baseline);
  const bounds = {min, max, step, disabled};
  return <div className={'bt-field' + (valid ? '' : ' invalid')}>
    <div className="bt-label">
      <label htmlFor={path}>{label}{value !== saved && <i title="未保存"/>}</label>
      <div className="bt-number">
        <input {...bounds} id={path} type="number" aria-label={label} aria-invalid={!valid}
          aria-describedby={path + '-hint'} value={Number.isFinite(value) ? value : ''}
          onChange={e => onEdit(e.currentTarget.valueAsNumber)}/>
        {unit && <span>{unit}</span>}
      </div>
    </div>
    <div className="bt-track">
      <i style={{left:`calc(7px + (100% - 14px) * ${(baseline-min)/(max-min)})`}}/>
      <Range {...bounds} label={label + '滑杆'} value={position} unit={unit} onChange={onEdit}/>
    </div>
    <div className="bt-scale" id={path + '-hint'}>
      <span>{min}</span>
      {!valid && <strong>请输入 {min}–{max} 之间的数值</strong>}
      <button disabled={disabled || value === baseline} aria-label={`恢复${label}默认值`}
        onClick={() => onEdit(baseline)}><RotateCcw size={11}/>默认 {baseline}{unit}</button>
      <span>{max}</span>
    </div>
  </div>;
}

function exportSettings(season: Season, values: Values) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(values, null, 2)], {type:'application/json'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = `battle-settings-${season}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BattleSettings({initialSeason='2027', models}: {initialSeason?:Season; models:Record<string, RobotHardware>}) {
  const [season, setSeason] = useState<Season>(initialSeason);
  const [data, setData] = useState<Settings | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<Season, Values>>>({});
  const [topic, setTopic] = useState<Topic | 'all'>('spread');
  const [level, setLevel] = useState(0);
  const [range, setRange] = useState<RangeChoice>({distance:15, caliber:17, wide:false});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/battle-settings?season=' + season, {signal:controller.signal})
      .then(async response => {
        if (!response.ok) throw new Error('无法读取战场设置');
        const settings: Settings = await response.json();
        if (!controller.signal.aborted) setData(settings);
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [season]);

  const values = {...data?.values, ...drafts[season]};
  const fields = data?.fields ?? [];
  const invalid = fields.filter(f => !isValid(f, values[f.path]));
  const changed = fields.filter(f => values[f.path] !== data?.values[f.path]);
  const custom = data ? overrides(data, values) : {};
  const canSave = !!data && !invalid.length && !saving;
  const available = topics.filter(([id]) => id === 'all' || fields.some(f => topicFor(f.path) === id));
  const active = available.some(([id]) => id === topic) ? topic : 'spread';
  const group = fields.filter(f => topicFor(f.path) === active);
  const inLevel = (f: Field, i:number) => f.path.startsWith(`assembly_difficulties.${i}.`);
  const visible = active === 'assembly' ? group.filter(f => inLevel(f, level)) : group;

  function edit(patch: Values | null) {
    const next = patch ? {...drafts[season], ...patch} : {};
    for (const key of Object.keys(next)) {
      if (next[key] === data?.values[key]) delete next[key];
    }
    setDrafts(old => ({...old, [season]:next}));
    setError('');
    setMessage('');
  }

  async function save(next: Values) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/battle-settings', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({season, values:next}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || '保存失败');
      setData(result);
      setDrafts(old => ({...old, [season]:{}}));
      setMessage(Object.keys(result.overrides).length ? '已保存，将用于此赛季的新对局。' : '已恢复当前版本的默认参数。');
    } catch(e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function renderField(f: Field) {
    if (!data) return null;
    return <Parameter key={f.path} field={f} value={values[f.path]} baseline={data.defaults[f.path]}
      saved={data.values[f.path]} disabled={saving} onEdit={value => edit({[f.path]:value})}/>;
  }

  function marker(subset: Field[]) {
    if (subset.some(f => invalid.includes(f))) return <i className="bt-error-dot" title="数值超出范围"/>;
    if (subset.some(f => changed.includes(f))) return <i title="未保存"/>;
  }

  return <section className="archive-page battle-settings-page">
    <div className="archive-heading">
      <div>
        <span className="eyebrow">BATTLE SETTINGS</span>
        <h1>战场调参</h1>
        <p>保存后用于该赛季的新对局，红蓝双方共用。自定义参数的比赛不计 Elo，参数随回放保留。</p>
      </div>
      <select aria-label="设置赛季" value={season} disabled={saving} onChange={e => {
        if (e.target.value === season) return;
        setData(null);
        setSeason(e.target.value as Season);
        setError('');
        setMessage('');
      }}>
        {(['2027','2026'] as const).map(s => <option key={s} value={s}>{SEASON_LABELS[s]}{s !== season && Object.keys(drafts[s] ?? {}).length ? ' · 未保存' : ''}</option>)}
      </select>
    </div>

    {!data && (error ? <p role="alert">{error}</p> : <p>载入设置…</p>)}
    {data && <div className="bt-console">
      <div className="bt-topics" role="group" aria-label="参数分组">
        {available.map(([id, label, Icon]) =>
          <button key={id} aria-label={label} aria-pressed={active === id} onClick={() => setTopic(id)}>
            <Icon size={16}/>{label}{id !== 'all' && marker(fields.filter(f => topicFor(f.path) === id))}
          </button>)}
      </div>
      {active === 'all' ?
        <div className="bt-all">
          {[...new Set(fields.map(f => f.group))].map(name => <section key={name}>
            <h2>{name}</h2>
            <div>{fields.filter(f => f.group === name).map(renderField)}</div>
          </section>)}
        </div> :
        <div className={'bt-workspace' + (active === 'spread' ? ' firing' : '')}>
          <div className="bt-controls">
            <div className="bt-heading">
              <h2><SlidersHorizontal size={16}/>参数调整</h2>
              {active === 'assembly' && <div className="bt-toggle" role="group" aria-label="装配等级">
                {[0,1,2,3].map(i => <button key={i} aria-label={`${i+1} 级`} aria-pressed={level === i} onClick={() => setLevel(i)}>
                  {i+1} 级{marker(group.filter(f => inLevel(f, i)))}
                </button>)}
              </div>}
            </div>
            {visible.map(renderField)}
            {active === 'spread' && <SpreadGoal models={models} season={season} range={range} disabled={saving}
              max={Math.min(...visible.map(f => f.max))}
              onApply={angle => edit(Object.fromEntries(visible.map(f => [f.path,angle])))}/>}
          </div>
          <BattlePreview topic={active} season={season} values={values} defaults={data.defaults}
            models={models} range={range} onRange={setRange} level={level} invalid={invalid.filter(f => group.includes(f))}/>
        </div>}

      <div className="bt-actions">
        <div>
          {error || invalid.length ? <span role="alert">{error || `${invalid[0].label} 数值无效`}</span> :
            <span role="status" className={changed.length ? 'dirty' : ''}>
              {changed.length ? `${changed.length} 项更改未保存` : <><Check size={15}/>{message || (Object.keys(custom).length ? `已使用 ${Object.keys(custom).length} 项自定义参数` : '使用默认参数')}</>}
            </span>}
          {!!changed.length && <button disabled={saving} onClick={() => edit(null)}><Undo2 size={13}/>撤销更改</button>}
        </div>
        <button disabled={saving} title="立即恢复并保存本赛季的全部默认值" onClick={() => save({})}><RotateCcw size={14}/>恢复默认</button>
        <button disabled={!canSave} onClick={() => exportSettings(season, custom)}><Download size={14}/>导出 CLI 参数</button>
        <button className="primary" disabled={!canSave || !changed.length} onClick={() => save(custom)}><Save size={14}/>{saving ? '保存中…' : '保存设置'}</button>
      </div>
    </div>}

    <details className="bt-command">
      <summary><Terminal size={15}/>无界面运行</summary>
      <code>uv run --locked python -m rmuc_arena headless --map {SEASON_MAPS[season]} --settings battle-settings-{season}.json --output replays/headless.json</code>
      <p>将导出的 JSON 放在项目根目录后运行。可用 --red、--blue、--seed 和 --duration 指定对局。默认使用 Docker，运行自己的可信代码时可加 --trusted-local。</p>
      <p>并行评测使用 run --games 32 --workers 4，外部训练器可使用 env --num-envs 4 的 JSONL reset/step 接口。完整广播 MP4 在观战页面勾选保存。</p>
    </details>
  </section>;
}
