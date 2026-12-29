import {useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Cable, Check, Eye, EyeOff, LockKeyhole, Monitor, Radio, Timer, X} from 'lucide-react';
import {AgentLogo} from './agentLogos';
import {useDialog} from './dialogFocus';
import type {TeamId} from './types';
import './commanderSetup.css';

type Plan = {
  model: string;
  plan_interval: number;
  max_calls: number;
};

export type CommanderConfig = Plan & {
  base_url: string;
  api_key?: string;
  plan_timeout: number;
  strategy?: Plan;
  mode?: 'realtime' | 'multi' | 'hybrid';
  sensor?: 'state' | 'vision';
  model_slots?: number[];
  practice_seconds?: number;
  practice_max_calls?: number;
  persistent_memory?: boolean;
};

type Props = {
  team: TeamId;
  initial?: CommanderConfig;
  onApply: (config: CommanderConfig) => void;
  onClear: (config: CommanderConfig) => Promise<{removed: boolean}>;
  onDisable: () => void;
  onClose: () => void;
};

const presets = {
  deepseek: {name: 'DeepSeek', url: 'https://api.deepseek.com', model: 'deepseek-flash', icon: <AgentLogo provider="deepseek" size={18}/>},
  openai: {name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-6-luna', icon: <AgentLogo provider="openai" size={18}/>},
  local: {name: '本地服务', url: 'http://127.0.0.1:1234/v1', model: '', icon: <Monitor size={16}/>},
  custom: {name: '自定义', url: '', model: '', icon: <Cable size={16}/>},
};
type Service = keyof typeof presets;

const sol = ['gpt-6.2-sol', 'GPT-6.2 Sol'] as const;
const terra = ['gpt-6.1-terra', 'GPT-6.1 Terra'] as const;
const luna = [presets.openai.model, 'GPT-6 Luna'] as const;
const astra = ['gpt-6.3-astra', 'GPT-6.3 Astra'] as const;
const modes = {
  single: {label: '单层指挥', short: '单层', interval: 4, calls: 100,
    brief: '模型为 3、4 号步兵和 7 号哨兵分配任务。Astra Persistent 以 10 Hz 持续控制全队。'},
  dual: {label: '双层指挥', short: '双层', interval: 2, calls: 220,
    brief: '全局模型定目标，战术模型调整 3、4、7 号分工。Astra Persistent 以 10 Hz 控制全队。'},
  realtime: {label: '端到端实时', short: '端到端', interval: 1, calls: 120,
    brief: '一个模型根据全队视野，直接为五台机器人生成移动、瞄准和射击等动作。'},
  multi: {label: '多智能体', short: '多智能体', interval: 2, calls: 300,
    brief: '五个智能体各自观察、独立控制一台机器人，通过队内消息协作。'},
  hybrid: {label: '混合控制', short: '混合', interval: 1, calls: 120,
    brief: '全局模型定目标，实时模型控制所选机位。其余机位或缺少指令时由 Astra 脚本接管。'},
};
type Mode = keyof typeof modes;
const modeIds = Object.keys(modes) as Mode[];
const hybridSlots = [3, 4, 7];

function endpoint(input: string): {service: Service; url: string; error?: string} {
  const value = input.trim();
  const invalid = (error: string) => ({service: 'custom' as const, url: '', error});
  if (!value) return invalid('请填写兼容 Chat Completions 的 API 根地址。');
  if (!/^https?:\/\/[^/]/i.test(value) || /[?#\\\s]/.test(value) || value.split('/')[2].includes('@'))
    return invalid('请填写完整的服务地址，去掉账号、密码、查询参数和片段。');
  let parsed: URL;
  try { parsed = new URL(value); }
  catch { return invalid('请检查 API 根地址及端口号。'); }
  if (parsed.port === '0') return invalid('端口号应在 1 到 65535 之间。');
  const url = parsed.href.replace(/\/+$/, '');
  if (url.length > 2048) return invalid('API 根地址最多 2048 个字符。');
  if (url.toLowerCase().endsWith('/chat/completions')) return invalid('系统会自动补全地址，请去掉末尾的 /chat/completions。');
  const local = ['localhost', '[::1]'].includes(parsed.hostname) || /^127(\.\d+){3}$/.test(parsed.hostname);
  if (!local && parsed.protocol !== 'https:') return invalid('远程服务请使用 HTTPS，只有本机回环地址可以使用 HTTP。');
  const builtInProvider = (['deepseek', 'openai'] as const).find(provider =>
    value === presets[provider].url || value === presets[provider].url + '/');
  return {url, service: local ? 'local' : builtInProvider ?? 'custom'};
}

type PlanDraft = {model: string; interval: string; calls: string};

function draft(plan: Plan): PlanDraft {
  return {model: plan.model, interval: String(plan.plan_interval), calls: String(plan.max_calls)};
}

function modeDraft(mode: Mode, saved?: CommanderConfig) {
  const preset = mode === 'single' ? presets.deepseek : presets.openai;
  return {
    address: saved?.base_url ?? preset.url,
    main: saved ? draft(saved) : {model: preset.model, interval: String(modes[mode].interval), calls: String(modes[mode].calls)},
    strategy: draft(saved?.strategy ?? {model: sol[0], plan_interval: 12, max_calls: 40}),
    timeout: String(saved?.plan_timeout ?? 5),
    practice: String(saved?.practice_seconds ?? 0),
    practiceCalls: String(saved?.practice_max_calls ?? 60),
    persist: saved?.persistent_memory ?? false,
    sensor: saved?.sensor ?? 'state',
    slots: hybridSlots.filter(slot => !saved?.model_slots || saved.model_slots.includes(slot)),
  };
}

type ModeDraft = ReturnType<typeof modeDraft>;

function numericField(label: string, unit: '仿真秒' | '秒' | '次', min: number, max: number,
                      text: string, onEdit: (value: string) => void, conflict?: string, integer = unit === '次') {
  const value = Number(text);
  const error = !text || !(value >= min && value <= max) || (integer && !Number.isInteger(value))
    ? `${label}应为 ${min} 到 ${max} 之间的${integer ? '整数' : '数值'}。` : conflict;
  return {value, error, input: <label className={unit === '仿真秒' ? 'field cs-number cs-interval' : 'field cs-number'}>{label}
    <span><input type="number" aria-label={label} value={text} required min={min} max={max}
      step={integer ? 1 : 'any'} aria-invalid={!!error} onChange={e => onEdit(e.currentTarget.value)}/>
      <small>{unit}</small></span>
  </label>};
}

function planFields(kind: Mode | 'strategy', values: PlanDraft, onEdit: (value: PlanDraft) => void,
                    child?: {interval: number; label: string}) {
  const global = kind === 'strategy', direct = kind === 'realtime' || kind === 'multi' || kind === 'hybrid';
  const prefix = global ? '全局' : direct ? '实时' : kind === 'dual' ? '战术' : '';
  const standalone = !global && kind !== 'dual' && kind !== 'hybrid';
  const models = standalone ? [sol, terra, luna, astra] : global ? [sol, astra] : [luna, terra];
  const name = values.model.trim();
  const modelError = !name ? `请填写${prefix}模型 ID。`
    : [...name].length > 160 || /[\p{C}\p{Z}]/u.test(name.replaceAll(' ', '')) ? `${prefix}模型 ID 最多 160 个可打印字符。` : '';
  const conflict = child && Number(values.interval) <= child.interval ? `全局间隔应大于${child.label}间隔。` : undefined;
  const interval = numericField((prefix || '规划') + '间隔', '仿真秒', global ? 1 : direct ? .1 : .5, global ? 120 : 60,
    values.interval, interval => onEdit({...values, interval}), conflict);
  const calls = numericField((prefix || '单局') + '调用上限', '次', kind === 'multi' ? 5 : 1, 1000,
    values.calls, calls => onEdit({...values, calls}));
  return {
    plan: {model: name, plan_interval: interval.value, max_calls: calls.value},
    error: modelError || interval.error || calls.error,
    quick: <div className="cs-models" role="group" aria-label={(prefix || 'OpenAI ') + '模型快选'}>
      {standalone && <span>模型快选</span>}
      {models.map(([modelId, label]) =>
        <button key={modelId} type="button" title={modelId} value={modelId} aria-pressed={name === modelId}
          onClick={() => onEdit({...values, model: modelId})}>{label}</button>)}
    </div>,
    model: <label className="field">{prefix}模型 ID
      <input value={values.model} placeholder="填写模型名称" spellCheck={false} autoCapitalize="none" required
        aria-invalid={!!modelError} onChange={e => onEdit({...values, model: e.currentTarget.value})}/>
    </label>,
    interval: interval.input, calls: calls.input,
  };
}

export function CommanderSetup(props: Props) {
  return createPortal(<SetupForm key={props.team} {...props}/>, document.fullscreenElement || document.body);
}

function ClearMemory({disabled, clear}: {disabled: boolean; clear: () => ReturnType<Props['onClear']>}) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'done' | 'empty' | 'error'>('idle');
  async function remove() {
    setStep('pending');
    try {
      const result = await clear();
      setStep(result.removed ? 'done' : 'empty');
    } catch {
      setStep('error');
    }
  }
  return <div className="cs-clear">
    {step === 'confirm' ? <>
      <span>清除当前配置的本机记忆？历史回放仍保留。</span>
      <button type="button" onClick={() => setStep('idle')}>取消清除</button>
      <button type="button" disabled={disabled} onClick={remove} className="cs-erase">确认清除</button>
    </> : <>
      <span role="status">{step === 'done' ? '已清除当前配置的跨局记忆。'
        : step === 'empty' ? '当前配置没有已保存的记忆。'
        : step === 'error' ? '清除失败，请检查模型服务设置并确认没有对局在进行。'
        : '本机按阵营、模型、服务、模式、感知和机位区分记忆。'}</span>
      <button type="button" className="ghost" disabled={disabled || step === 'pending'}
        onClick={() => setStep('confirm')}>{step === 'pending' ? '正在清除…' : '清除记忆'}</button>
    </>}
  </div>;
}

function SetupForm({team, initial, onApply, onClear, onDisable, onClose}: Props) {
  const panel = useRef<HTMLFormElement>(null);
  useDialog(panel, onClose);
  const id = useId();
  const initialMode = initial?.mode ?? (initial?.strategy ? 'dual' : 'single');
  const [mode, setMode] = useState<Mode>(initialMode);
  // Keep each mode's draft when switching. Credentials only follow an unchanged endpoint.
  const [drafts, setDrafts] = useState(() => Object.fromEntries(modeIds.map(candidate => {
    const restore = candidate === initialMode || (initialMode === 'dual' && candidate === 'single');
    return [candidate, modeDraft(candidate, restore ? initial : undefined)];
  })) as Record<Mode, ModeDraft>);
  const [secret, setSecret] = useState(initial?.api_key ?? '');
  const [reveal, setReveal] = useState(false);
  const active = drafts[mode];
  const direct = mode !== 'single' && mode !== 'dual';
  const layered = mode === 'dual' || mode === 'hybrid';

  function clearCredential() {
    setSecret('');
    setReveal(false);
  }

  function edit(patch: Partial<ModeDraft>) {
    if (patch.address !== undefined && patch.address !== active.address) clearCredential();
    setDrafts(old => ({...old, [mode]: {...old[mode], ...patch}}));
  }

  const {service, url, error: urlError} = endpoint(active.address);
  const main = planFields(mode, active.main, next => edit({main: next}));
  const global = layered ? planFields('strategy', active.strategy, next => edit({strategy: next}),
    {interval: main.plan.plan_interval, label: direct ? '实时' : '战术'}) : undefined;
  const timeout = numericField('推理超时', '秒', .1, 30, active.timeout, value => edit({timeout: value}));
  const practice = numericField('练习时长', '秒', 0, 300, active.practice, value => edit({practice: value}), undefined, true);
  const practiceCalls = numericField('练习调用上限', '次', mode === 'multi' ? 5 : 1, 1000,
    active.practiceCalls, value => edit({practiceCalls: value}));
  const key = secret.trim();
  const keyError = !key && service === 'custom' ? '自定义远程服务需要 API Key。'
    : key.length > 4096 || /[^ -~]/.test(key) ? 'API Key 最多 4096 个可打印的 ASCII 字符。' : '';
  const slotsError = mode === 'hybrid' && !active.slots.length ? '请至少选择一个由实时模型控制的机位。' : '';
  const profileError = urlError || main.error || global?.error || timeout.error || slotsError
    || (direct && (practice.error || practiceCalls.error));
  const error = profileError || keyError;
  const reviews = (mode === 'multi' ? 5 : 1) * (Number(practice.value > 0) + Number(active.persist));
  const extra = direct ? reviews + (practice.value > 0 ? practiceCalls.value : 0) : 0;
  const total = main.plan.max_calls + (global?.plan.max_calls ?? 0) + extra;
  const config: CommanderConfig = {...main.plan, base_url: url,
    plan_timeout: timeout.value, ...(global && {strategy: global.plan}),
    ...(direct && {mode, sensor: active.sensor, practice_seconds: practice.value,
      practice_max_calls: practiceCalls.value, persistent_memory: active.persist}),
    ...(mode === 'hybrid' && {model_slots: active.slots})};
  const placeholder = service === 'deepseek' ? '留空读取 DEEPSEEK_API_KEY'
    : service === 'openai' ? '留空读取 OPENAI_API_KEY'
    : service === 'local' ? '本地服务无需认证时可留空' : '输入此服务的 API Key';

  return <div className="modal" onMouseDown={e => {if (e.target === e.currentTarget) onClose();}}>
    <form ref={panel} className={`sheet commander-setup ${team}${layered ? ' cs-dual' : ''}`} tabIndex={-1} role="dialog" aria-modal="true"
      aria-labelledby={id + '-title'} autoComplete="off" noValidate onSubmit={e => {
        e.preventDefault();
        if (!error) onApply(key ? {...config, api_key: key} : config);
      }}>
      <header className="sheet-head">
        <h2 id={id + '-title'}><span className={`bars on ${team}`}>{team === 'red' ? '红方' : '蓝方'}</span>
          LLM 指挥官 <small className="num">RMUC 2027</small></h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="关闭" title="关闭 (Esc)"><X size={20}/></button>
      </header>
      <div className="seg cs-mode" role="group" aria-label="指挥模式">
        {modeIds.map(choice => <button type="button" key={choice} value={choice} aria-pressed={mode === choice}
          aria-label={modes[choice].label} onClick={() => {
            if (active.address !== drafts[choice].address) clearCredential();
            setMode(choice);
          }}><span>{modes[choice].label}</span><span>{modes[choice].short}</span></button>)}
      </div>
      <div className="sheet-body" key={mode}>
        <p className="cs-brief">{modes[mode].brief}</p>
        <div className="seg cs-services" role="group" aria-label="模型服务">
          {(Object.keys(presets) as Service[]).map(choice => {
            const preset = presets[choice];
            return <button type="button" key={choice} className={`bars ${team}`} aria-pressed={service === choice}
              onClick={() => {
                if (service === choice) return;
                edit({address: preset.url, main: {...active.main, model: preset.model},
                  strategy: {...active.strategy, model: choice === 'openai' ? sol[0] : preset.model}});
              }}><span aria-hidden="true">{preset.icon}</span>{preset.name}</button>;
          })}
        </div>
        {!layered && service === 'openai' && main.quick}
        <div className="cs-endpoint">
          {!layered && main.model}
          <label className="field">API 根地址（Chat Completions）
            <input type="url" value={active.address} placeholder="https://example.com/v1" spellCheck={false} required
              aria-invalid={!!urlError} onChange={e => edit({address: e.currentTarget.value})}/>
          </label>
          <div className="cs-secret field">
            <div><label htmlFor={id + '-key'}>API Key</label><small><LockKeyhole size={12}/>密钥仅保存在当前窗口内存中</small></div>
            <div><input id={id + '-key'} type={reveal ? 'text' : 'password'} value={secret} placeholder={placeholder}
              autoComplete="off" autoCapitalize="none" spellCheck={false} required={service === 'custom'}
              aria-invalid={!!keyError} onChange={e => {setSecret(e.currentTarget.value); if (!e.currentTarget.value) setReveal(false);}}/>
              <button type="button" className="icon-button" disabled={!secret} aria-label={reveal ? '隐藏密钥' : '显示密钥'}
                onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
          </div>
        </div>
        {direct && <div className={mode === 'hybrid' ? 'cs-controls cs-hybrid' : 'cs-controls'}>
          <div className="cs-choice" role="group" aria-label="实时感知">
            <span>实时感知</span>
            <div className="seg">
              <button type="button" aria-pressed={active.sensor === 'state'} title="发送视野内的结构化战况" onClick={() => edit({sensor: 'state'})}>紧凑状态</button>
              <button type="button" aria-pressed={active.sensor === 'vision'} title="仅绘制可见战况的俯视图，需支持视觉输入" onClick={() => edit({sensor: 'vision'})}>战术画面</button>
            </div>
            <small>{active.sensor === 'vision' ? '仅绘制可见战况的俯视图，需支持视觉输入。' : '发送视野内的结构化战况。'}</small>
          </div>
          {mode === 'hybrid' && <div className="cs-choice cs-slots" role="group" aria-label="实时控制机位">
            <span>直控机位</span>
            {hybridSlots.map(slot => {
              const selected = active.slots.includes(slot);
              return <button type="button" key={slot} value={slot} aria-pressed={selected}
                onClick={() => edit({slots: hybridSlots.filter(s => s === slot ? !selected : active.slots.includes(s))})}>
                <Check size={13} aria-hidden="true"/>{slot} 号{slot === 7 ? '哨兵' : '步兵'}</button>;
            })}
            <small>可多选</small>
          </div>}
        </div>}
        {global ? <>
          {[global, main].map(layer => <section key={layer === global ? 'strategy' : 'tactics'} className="cs-layer">
            <div className="cs-schedule">
              <h3>{layer === global ? '全局规划' : direct ? '实时控制' : '战术调整'}<small>{layer === global ? '低频' : '高频'}</small></h3>
              {service === 'openai' && layer.quick}
            </div>
            <div className="cs-limits">{layer.model}{layer.interval}{layer.calls}</div>
          </section>)}
          <div className="cs-timeout">{timeout.input}<span>{mode === 'hybrid' && active.sensor === 'vision'
            ? '只绘制可见战况的俯视图，实时模型需支持视觉输入。'
            : '两层共用服务和超时设置。等待回复时，脚本继续作战。'}</span></div>
        </> : <>
          <div className="cs-schedule"><h3><Radio size={17}/>{direct ? '实时控制' : '战术调度'}</h3>
            <p>{mode === 'multi' ? '间隔按单机计算，5 个机位均分全队调用额度。'
              : direct ? '每次请求覆盖全队，决策间隔最短 0.1 仿真秒。' : '战况突变时提前调整，超时由脚本接管。'}</p></div>
          <div className="cs-limits">{main.interval}{timeout.input}{main.calls}</div>
        </>}
        {direct && <section className="cs-practice" aria-label="赛前练习">
          <div className="cs-schedule"><h3><Timer size={17}/>赛前练习</h3>
            <p>独立对战 Astra，0 秒跳过，最长 300 秒。</p></div>
          <div className="cs-limits">
            {practice.input}{practiceCalls.input}
            <label className="cs-persist"><input type="checkbox" checked={active.persist}
              onChange={e => edit({persist: e.currentTarget.checked})}/>保留跨局记忆</label>
          </div>
          <p>{mode === 'hybrid' && '仅实时模型和脚本参加练习。'}
            {active.persist ? '读取本机经验，练习和正式比赛结束后复盘并保存。' : '练习后复盘，经验仅供本局使用。'}
            {!!reviews && <>复盘另计，最多 {reviews} 次。</>}</p>
          <ClearMemory key={JSON.stringify([team, mode, url, config.model, config.sensor, config.model_slots])}
            disabled={!!profileError} clear={() => onClear(config)}/>
        </section>}
      </div>
      <p role="status" className={error ? 'cs-status bad' : 'cs-status'}>
        {error || <>
          {mode !== 'single' && `全队每局最多调用 ${total} 次${extra ? practice.value ? '（含练习和复盘）' : '（含赛后复盘）' : ''}。`}
          {(mode === 'realtime' || mode === 'multi') && '额度用尽后机器人制动。'}
          战况会发给模型，云端调用可能收费。
        </>}
      </p>
      <footer className="sheet-foot">
        {initial && <button type="button" className="ghost cs-disable" onClick={onDisable}>切回脚本</button>}
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" className="solid" disabled={!!error}>{initial ? '保存设置' : '保存并启用'}</button>
      </footer>
    </form>
  </div>;
}
