"""Command-line matches, parallel evaluation and persistent training actors."""
import argparse
import signal
import threading
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import sys

from . import __version__, seasons
from .paths import ROOT, data_path
from .replays import verify_replay


_COMMANDER_OPTIONS = {
    'model': ('deepseek-flash', 'Chat Completions model'),
    'base_url': ('https://api.deepseek.com', 'Provider base URL'),
    'api_key_env': (None, 'Name of the environment variable containing the API key'),
    'plan_interval': (4.0, 'Seconds between tactical requests'),
    'plan_timeout': (5.0, 'Deadline in seconds for each request in either layer'),
    'max_calls': (100, 'Maximum tactical requests per team per match'),
    'strategy_model': (None, 'Enable global planning with this model. Dual defaults: OpenAI, gpt-6-luna tactics every 2 s, 220 tactical calls'),
    'strategy_interval': (12.0, 'Simulation seconds between global plans'),
    'strategy_max_calls': (40, 'Maximum global requests per team per match'),
}


def emit(value, pretty=False):
    print(json.dumps(value,ensure_ascii=False,allow_nan=False,indent=2 if pretty else None),flush=True)


def _field_options(parser):
    parser.add_argument('--season',choices=['2027','2026'])
    parser.add_argument('--map',choices=['rmuc2027','rmuc2026'])
    parser.add_argument('--duration',type=int,default=420,help='1..420 simulation seconds; short runs are unranked')
    parser.add_argument('--lineup',help='Shared slot-to-model JSON object or JSON file')
    parser.add_argument('--settings',help='Battle settings JSON object or exported JSON file')


def _policy_options(parser, *, combat=False):
    parser.add_argument('--trusted-local',action='store_true',required=combat,
                        help='Run trusted harnesses and strategies locally without Docker' if combat else
                        'Run your trusted strategy code locally; default: Docker isolation')
    parser.add_argument('--timeout',type=float,default=.2,
                        help='Saved strategy decision deadline in seconds (default: .2)' if combat else
                        'Per-policy decision deadline in seconds (default: .2)')


def _run_options(parser, command):
    _field_options(parser); _policy_options(parser)
    parser.add_argument('--red',help='Submission directory or saved strategy key')
    parser.add_argument('--blue',help='Submission directory or saved strategy key')
    group=parser.add_mutually_exclusive_group()
    group.add_argument('--games',type=int,help='Number of consecutive seeds (batch default: 4; otherwise 1)')
    group.add_argument('--seeds',type=int,nargs='+',help='Explicit reproducible seeds')
    parser.add_argument('--seed',type=int,default=42,help='First seed for --games')
    parser.add_argument('--swap-sides',action='store_true',help='Play every seed/configuration in both orientations')
    parser.add_argument('-j','--workers',type=int,default=1 if command == 'match' else min(4,os.cpu_count() or 1),help='Maximum simultaneous match processes')
    parser.add_argument('--output',type=Path,help='Run directory, or a single .json replay filename')
    parser.add_argument('--replays',choices=['none','all','errors'],help='Recording policy; default: none for parallel runs, all for legacy single-match output')
    parser.add_argument('--no-replay',action='store_true',help='Alias for --replays none')
    parser.add_argument('--resume',action='store_true',help='Skip completed games in an identical run; retry failed/incomplete jobs')
    parser.add_argument('--fail-fast',action='store_true',help='Stop scheduling after the first failed game or policy error')
    parser.add_argument('--match-timeout',type=float,help='Wall-clock limit per job, including policy startup')
    parser.add_argument('--jobs',type=Path,help='JSON list of heterogeneous match configurations')
    parser.add_argument('--mode',choices=['standard','deck'],default='standard')
    for team in ('red','blue'):
        parser.add_argument('--'+team+'-deck',help='JSON array/file of adaptive strategy keys; duplicates allowed')
        parser.add_argument('--'+team+'-control',choices=['independent','team'],default='independent')
        parser.add_argument('--'+team+'-team-strategy')
    parser.add_argument('--progress',action='store_true',help='Write human-readable progress to stderr; stdout remains JSONL')


def build_parser():
    parser=argparse.ArgumentParser(prog='rmuc-arena',description='Arena-1: strategy tools, parallel matches and reinforcement-learning actors')
    parser.add_argument('--version',action='version',version=__version__)
    sub=parser.add_subparsers(dest='command',required=True)
    p=sub.add_parser('serve',help='Start the local API and 3D spectator')
    p.add_argument('--port',type=int,default=8765)
    p.add_argument('--submissions',default=str(data_path('submissions')))
    p.add_argument('--trusted-local',action='store_true')
    p=sub.add_parser('online', help='Host online rooms and the browser client only')
    p.add_argument('--host', default='127.0.0.1')
    p.add_argument('--port', type=int, default=8766)
    p.add_argument('--max-games', type=int, default=4, help='Maximum simultaneous matches in this server process')
    for command in ('run','batch','headless','match'):
        _run_options(sub.add_parser(command,help='Parallel match scheduler' if command != 'match' else 'Run and record one match'),command)
    p=sub.add_parser('combat',allow_abbrev=False,help='Run one real-time match with custom harnesses or model agents',
                     description='Choose a harness, commander or agent for at least one side. An omitted opponent uses the season default.',
                     epilog='Agents use OpenAI gpt-6-luna at 1 s intervals for up to 120 calls per team. Multi-agent uses '
                            '2 s and 300 calls split among five robots. Hybrid adds gpt-6.2-sol for global planning. '
                            'An explicit model and endpoint apply to both sides. Direct control brakes when commands expire.')
    _field_options(p); _policy_options(p,combat=True)
    for team in ('red','blue'):
        side=p.add_mutually_exclusive_group()
        side.add_argument('--'+team,help='Submission directory or saved strategy key')
        side.add_argument('--'+team+'-harness',metavar='ARGV',
                          help="""Trusted program and arguments, e.g. '["python", "scripts/combat_demo.py"]'""")
        side.add_argument('--'+team+'-commander',action='store_true',
                          help='Use an LLM to direct the 2027 Astra team (may incur API charges)')
        side.add_argument('--'+team+'-agent',choices=['realtime','multi','hybrid'],
                          help='Stream actions for the team, five independent robots, or selected Astra fighters (may incur API charges)')
        p.add_argument('--'+team+'-harness-mode',choices=['team','distributed'],
                       help='Launch one harness for the team (default) or one per robot')
    p.add_argument('--seed',type=int,default=42)
    p.add_argument('--output',type=Path,help='Save the replay to a new JSON file (default: no recording)')
    commander=p.add_argument_group('Shared model settings (defaults below are for single-layer commanders)')
    commander.add_argument('--sensor', choices=['state','vision'], help='Agent input: compact state or a visible-field image')
    commander.add_argument('--model-slots', metavar='3,4,7', help='Hybrid agents only: comma-separated directly controlled slots')
    for key,(default,description) in _COMMANDER_OPTIONS.items():
        commander.add_argument('--'+key.replace('_','-'),type=str if default is None else type(default),
                               help=description if default is None else f'{description} (default: {default})')
    p=sub.add_parser('env',help='Persistent parallel RL environments over stdin/stdout JSONL')
    _field_options(p); _policy_options(p)
    p.add_argument('-n','--num-envs',type=int,default=1)
    p.add_argument('--action-repeat',type=int,default=2,help='Even number of physics ticks per learner action')
    p.add_argument('--reward',choices=['terminal','score'],default='terminal')
    p.add_argument('--score-scale',type=float,default=.001)
    p.add_argument('--max-steps',type=int,help='Truncate an episode after this many learner decisions')
    p.add_argument('--lineups',help='Separate red/blue deployment lists (free-battle training)')
    p.add_argument('--record',action='store_true',help='Enable explicit save_replay requests')
    p.add_argument('--compact',action='store_true',help='Send static arena/rule summaries only on reset')
    p.add_argument('--full-state',action='store_true',help='Include privileged simulator state in info for centralized training')
    p.add_argument('--opponent',help='Optional saved opponent strategy; default: both teams controlled externally')
    p.add_argument('--team',choices=['red','blue'],default='red',help='Learner side when --opponent is supplied')
    p.add_argument('--rpc-timeout',type=float,default=60)
    p=sub.add_parser('strategies',help='Discover or inspect saved strategies without opening the GUI')
    choices=p.add_subparsers(dest='action',required=True)
    q=choices.add_parser('list');q.add_argument('--season',choices=['2026','2027']);q.add_argument('--mode',choices=['team','squad','distributed','adaptive','robot']);q.add_argument('--search',default='');q.add_argument('--source',choices=['bundled','remote','local'])
    q=choices.add_parser('show');q.add_argument('strategy')
    q=choices.add_parser('sync',help='Check and install one verified strategy-library update');q.add_argument('--cache',type=Path,default=data_path('.arena_data/strategy-library'))
    p=sub.add_parser('models',help='Inspect legal robot models and the default lineup')
    p.add_argument('--season',choices=['2026','2027'],default='2027');p.add_argument('--role',choices=['hero','heavy','engineer','infantry','aerial','sentry']);p.add_argument('--model',type=int)
    p=sub.add_parser('settings',help='Export the shipped defaults and parameter ranges')
    p.add_argument('--season',choices=['2026','2027'],default='2027');p.add_argument('--schema',action='store_true');p.add_argument('--output',type=Path)
    p=sub.add_parser('validate',help='Validate a saved submission and its source checksums');p.add_argument('strategy')
    p=sub.add_parser('replay',help='Inspect or verify a replay');p.add_argument('action',choices=['info','verify']);p.add_argument('path')
    p=sub.add_parser('verify-replay',help='Alias for replay verify');p.add_argument('replay')
    sub.add_parser('doctor',help='Report runtime paths and available backends as JSON')
    p=sub.add_parser('new-agent',help='Create a strategy development workspace');p.add_argument('output')
    p.add_argument('--mode',choices=['team','robot','distributed','adaptive'],default='team');p.add_argument('--robot',type=int)
    p.add_argument('--lineup');p.add_argument('--season',choices=['2027','2026']);p.add_argument('--minutes',type=int,default=90);p.add_argument('--training-url',default='http://127.0.0.1:8765')
    p.add_argument('--references',choices=['visible','hidden'],default='hidden',help='Copy existing strategies into reference/ for the agent to read and practise against, or ask for an independent design')
    p=sub.add_parser('start-training',help='Start a development workspace clock');p.add_argument('workspace')
    p=sub.add_parser('refresh-agent',help='Refresh a workspace SDK and references');p.add_argument('workspace')
    p=sub.add_parser('submit',help='Validate and freeze a workspace submission');p.add_argument('workspace');p.add_argument('output')
    p=sub.add_parser('assemble',help='Assemble fixed-slot robot submissions');p.add_argument('output');p.add_argument('robots',nargs='+')
    return parser


def run_matches(args):
    from .batch import execute_jobs
    from .cli_options import make_spec, swap_spec
    from .catalog import strategy_index
    defaults={k:getattr(args,k) for k in ('red','blue','seed','duration','season','map','lineup','settings','trusted_local','timeout','mode','red_deck','blue_deck','red_control','blue_control','red_team_strategy','blue_team_strategy')}
    index=strategy_index()
    specs=[]
    if args.jobs:
        if args.games is not None or args.seeds is not None:
            raise ValueError('--jobs cannot be combined with --games or --seeds')
        entries=json.loads(args.jobs.read_text(encoding='utf-8'))
        if not isinstance(entries,list) or not entries:
            raise ValueError('--jobs requires a nonempty JSON list')
        allowed=set(defaults)|{'swap_sides'}
        for i,entry in enumerate(entries):
            if not isinstance(entry,dict) or set(entry)-allowed:
                raise ValueError(f'Invalid keys in job {i}')
            if 'swap_sides' in entry and not isinstance(entry['swap_sides'],bool):
                raise ValueError('swap_sides must be a JSON boolean')
            spec=make_spec({**defaults,'seed':args.seed+i,**entry},base=args.jobs.resolve().parent,index=index)
            specs.append(spec)
            if entry.get('swap_sides',args.swap_sides):specs.append(swap_spec(spec))
    else:
        games=args.games if args.games is not None else 4 if args.command == 'batch' else 1
        if not 1 <= games <= 10000:
            raise ValueError('games must be in [1,10000]')
        seeds=args.seeds if args.seeds is not None else range(args.seed,args.seed+games)
        if len(seeds)>10000:
            raise ValueError('At most 10000 seeds may be scheduled')
        template=make_spec({**defaults,'seed':seeds[0]},index=index)
        for seed in seeds:
            if isinstance(seed,bool) or not isinstance(seed,int) or not -(2**31)<=seed<2**31:
                raise ValueError('seed must be a signed 32-bit integer')
            spec={'options':{**template['options'],'seed':seed},'swapped':False}
            specs.append(spec)
            if args.swap_sides:specs.append(swap_spec(spec))
    output=args.output
    if output is None:
        legacy=len(specs)==1 and args.command in ('match','headless') and not args.no_replay and args.replays in (None,'all')
        output=Path('replays/match.json' if legacy else 'replays/'+args.command)
    single=output.suffix.lower()=='.json'
    if single and len(specs)!=1:
        raise ValueError('Multiple games require an output directory, not one .json file')
    if args.no_replay and args.replays not in (None,'none'):
        raise ValueError('--no-replay conflicts with --replays')
    replays='none' if args.no_replay else args.replays or ('all' if single else 'none')
    if single:
        if replays!='all':
            raise ValueError('A .json output filename requires --replays all; use a run directory for unrecorded games')
        if output.exists() and not args.resume:
            raise ValueError('Replay output exists; choose a new filename')
        specs[0]['replay_path']=str(output.resolve())
        output=output.with_suffix('.run')
    def completed(result):
        emit(result)
        if args.progress:
            print(f"[job {result['job_id']}] seed={result['seed']} swap={result['swapped']} {result['status']}",file=sys.stderr,flush=True)
    summary=execute_jobs(specs,output,workers=args.workers,replays=replays,resume=args.resume,
                         fail_fast=args.fail_fast,match_timeout=args.match_timeout,on_result=completed)
    if not (single and args.command in ('match','headless')):
        emit(summary)
    return 130 if summary['cancelled'] else 1 if summary['failed'] or summary['policy_errors'] or summary['completed']<summary['games'] or summary.get('error') else 0


class _CommanderLog:
    """All independent robots and both planning layers share one team journal lock."""
    def __init__(self, model, settings):
        from .desktop_commander import CommanderJournal
        self.lock = threading.Lock()
        self.mode = settings['mode']
        self.main = CommanderJournal(model=model, plan_interval=settings['plan_interval'], max_calls=settings['max_calls'],
                                     mode=self.mode, sensor=settings['sensor'], model_slots=settings['model_slots'])
        self.strategy = None
        if settings['strategy_model']:
            self.strategy = CommanderJournal(model=settings['strategy_model'], plan_interval=settings['strategy_interval'],
                                             max_calls=settings['strategy_max_calls'], strategic=True)

    def __call__(self, event):
        strategic = event.get('layer') == 'strategy'
        with self.lock:
            (self.strategy if strategic else self.main).record(event)
        kind = event['type']
        if kind == 'applied' and strategic:
            detail = f"strategy #{event['revision']} {event['objective']}/{event['risk']}  {event['plan']}"
        elif kind == 'completed':
            detail = f"received {event['commands']} actions in {event['latency_ms']} ms"
        elif kind == 'applied' and not self.mode:
            orders = ' '.join(f'{slot}={duty}' for slot, duty in event['orders'].items())
            prefix = f"strategy #{event['strategy_revision']} · " if event.get('strategy_revision') else ''
            detail = f"{prefix}{orders}  {event['plan']}"
        elif kind == 'failed':
            if strategic:
                detail = f"global planning failed ({event['error']})"
            elif self.mode:
                detail = f"action stream failed ({event['error']})"
            else:
                detail = f"planning failed ({event['error']}), using Astra script"
        elif kind in ('expired', 'stale'):
            subject = 'action' if self.mode and not strategic else 'plan'
            detail = f"{subject} {kind} ({event['reason']})"
        else:
            return
        slot = f"-{event['slot']}" if event.get('slot') else ''
        sys.stderr.write(f"[{event['team']}{slot} tick {event['tick']}] {detail}\n")
        sys.stderr.flush()

    def snapshot(self):
        with self.lock:
            result = self.main.snapshot(full=True).copy()
            if self.strategy:
                result['strategy'] = self.strategy.snapshot(full=True)
            elif not self.mode:
                # Keep the existing single-layer output schema.
                result.pop('plan_interval')
                result.pop('max_calls')
        return result


def _commander_summary(report):
    return {k: _commander_summary(v) if k == 'strategy' else v for k, v in report.items() if k != 'events'}


def _control_failure(report):
    mode = report.get('mode')
    applied = [e for e in report['events'] if e['type'] == 'applied']
    if mode == 'multi':
        missing = set(map(str, report['model_slots'])) - {str(e['slot']) for e in applied}
        if missing:
            return 'applied no real-time actions for slots ' + ', '.join(sorted(missing))
    if not applied:
        return 'applied no real-time actions' if mode else 'commander applied no orders. Astra used its scripted tactics'
    if 'strategy' in report and not any(e.get('strategy_revision') for e in applied):
        return ('applied no real-time actions based on a global plan' if mode else
                'applied no tactical orders based on a global plan')


def _combat_commander(settings):
    from .commander import astra_commander
    from .commander_api import ChatPlanner

    endpoint = dict(base_url=settings['base_url'], api_key_env=settings['api_key_env'])
    planner = ChatPlanner(settings['model'], **endpoint)
    log = _CommanderLog(planner.model, settings)
    strategy = {}
    if settings['strategy_model']:
        strategy = dict(strategy_planner=ChatPlanner(settings['strategy_model'], strategic=True, **endpoint),
                        strategy_interval_s=settings['strategy_interval'], strategy_max_calls=settings['strategy_max_calls'])
    options = dict(interval_s=settings['plan_interval'], timeout_s=settings['plan_timeout'],
                   max_calls=settings['max_calls'], on_event=log, **strategy)
    if settings['mode']:
        from .realtime import realtime_commander
        harness = realtime_commander(planner, mode=settings['mode'], sensor=settings['sensor'],
                                     model_slots=settings['model_slots'], **options)
    else:
        harness = astra_commander(planner, **options)
    return harness, log


def _combat_settings(args):
    modes = {team: getattr(args, team + '_agent') for team in ('red', 'blue')
             if getattr(args, team + '_commander') or getattr(args, team + '_agent')}
    has_agent = any(modes.values())
    hybrid = 'hybrid' in modes.values()
    overrides = {k: getattr(args, k) for k in _COMMANDER_OPTIONS if getattr(args, k) is not None}
    if overrides and not modes:
        raise ValueError(f"--{next(iter(overrides)).replace('_', '-')} requires a commander or agent")
    if args.sensor is not None and not has_agent:
        raise ValueError('--sensor requires --red-agent or --blue-agent')
    slots = None
    if args.model_slots is not None:
        if not hybrid:
            raise ValueError('--model-slots requires a hybrid agent')
        selected = [s.strip() for s in args.model_slots.split(',')]
        if len(set(selected)) != len(selected) or not set(selected) <= {'3', '4', '7'}:
            raise ValueError('--model-slots must be distinct slots from 3,4,7')
        slots = list(map(int, selected))
    if args.strategy_model is not None:
        if not args.strategy_model.strip():
            raise ValueError('Specify a nonempty --strategy-model')
        if not hybrid and None not in modes.values():
            raise ValueError('--strategy-model requires an Astra commander or hybrid agent')
    elif not hybrid and (args.strategy_interval is not None or args.strategy_max_calls is not None):
        raise ValueError('Strategy planning options require --strategy-model or a hybrid agent')
    if not modes:
        return {}
    if args.season not in (None, '2027') or args.map not in (None, 'rmuc2027'):
        raise ValueError('Model controllers require the 2027 season and map')

    defaults = {key: default for key, (default, _) in _COMMANDER_OPTIONS.items()}
    # Both sides share a provider. Never forward one explicit API key to two default hosts.
    if has_agent or args.strategy_model:
        from .commander_api import OPENAI_BASE_URL
        defaults.update(model='gpt-6-luna', base_url=OPENAI_BASE_URL)
    per_side = {}
    for team, mode in modes.items():
        settings = dict(defaults, mode=mode, sensor=args.sensor or 'state', model_slots=None)
        if mode:
            settings.update(plan_interval=2. if mode == 'multi' else 1., max_calls=300 if mode == 'multi' else 120)
        elif args.strategy_model:
            settings.update(plan_interval=2., max_calls=220)
        settings.update(overrides)
        if mode == 'hybrid':
            settings.update(strategy_model=args.strategy_model or 'gpt-6.2-sol', model_slots=slots)
        elif mode:
            settings['strategy_model'] = None
        per_side[team] = settings
    return per_side


def run_combat(args):
    from .cli_options import make_spec
    from .combat_stdio import stdio_harness
    from .runner import Battle

    commanders = _combat_settings(args)
    harnesses = {}
    for team in ('red', 'blue'):
        raw = getattr(args, team + '_harness')
        mode = getattr(args, team + '_harness_mode')
        if raw is None:
            if mode:
                raise ValueError(f'--{team}-harness-mode requires --{team}-harness')
            continue
        try:
            argv = json.loads(raw)
            harnesses[team] = stdio_harness(argv, mode=mode or 'team')
        except (TypeError, ValueError, RecursionError) as exc:
            raise ValueError(f'--{team}-harness requires a JSON argument array: {exc}') from exc
        if not shutil.which(argv[0]):
            raise ValueError(f'--{team}-harness program not found or not executable')
    if not harnesses and not commanders:
        raise ValueError('Specify at least one harness, commander or agent')
    if args.output and (args.output.exists() or args.output.is_symlink()):
        raise ValueError('Replay output exists; choose a new filename')
    values = {**vars(args), 'season': '2027'} if commanders else vars(args)
    options = make_spec(values, external_teams=harnesses.keys() | set(commanders))['options']
    options.update(harnesses)
    logs = {}
    for team, settings in commanders.items():
        options[team], logs[team] = _combat_commander(settings)
    with Battle(**options, record=args.output is not None) as battle:
        result = battle.run()
        reports = {team: log.snapshot() for team, log in logs.items()}
        if reports:
            battle.metadata['commanders'] = reports
            result['commanders'] = {team: _commander_summary(report) for team, report in reports.items()}
        if args.output:
            battle.save(args.output)
    emit({**result, 'seed': args.seed, 'combat': battle.metadata['combat'],
          'replay': str(args.output) if args.output else None})
    unsuccessful = False
    for team, report in reports.items():
        if reason := _control_failure(report):
            print(f'Error: {team} {reason}.', file=sys.stderr)
            unsuccessful = True
    if result['policy_errors']:
        failure = next(d for d in battle.diagnostics if d['type'] == 'policy_error')
        message = ' '.join(failure['message'].split())[:256]
        print(f"Error: {failure['team']} policy at tick {failure['tick']}: {message}", file=sys.stderr)
        return 1
    return 1 if unsuccessful else 0


def _main(argv=None):
    parser=build_parser();args=parser.parse_args(argv)
    try:
        if args.command in ('run','batch','headless','match'):
            return run_matches(args)
        if args.command=='combat':
            return run_combat(args)
        if args.command=='serve':
            from .server import serve
            serve(args.port,'trusted-local' if args.trusted_local else 'docker',args.submissions)
        elif args.command=='online':
            from .online_server import serve_online
            serve_online(args.host, args.port, args.max_games)
        elif args.command=='env':
            from .cli_options import json_value
            from .catalog import resolve_strategy
            from .vector_env import serve_jsonl
            season=args.season or (seasons.season_of_map(args.map) if args.map else None)
            if args.map and seasons.season_of_map(args.map)!=season:raise ValueError('season and map disagree')
            serve_jsonl(args.num_envs,rpc_timeout=args.rpc_timeout,season=season,duration=args.duration,
                        team_lineup=json_value(args.lineup),lineups=json_value(args.lineups),battle_settings=json_value(args.settings),
                        action_repeat=args.action_repeat,reward=args.reward,score_scale=args.score_scale,max_steps=args.max_steps,
                        record=args.record,compact=args.compact,full_state=args.full_state,
                        opponent=str(resolve_strategy(args.opponent)) if args.opponent else None,team=args.team,
                        sandbox='trusted-local' if args.trusted_local else 'docker',timeout=args.timeout)
        elif args.command=='strategies':
            from .catalog import strategy_index, resolve_strategy, describe_strategy
            if args.action=='show':emit(describe_strategy(resolve_strategy(args.strategy)),True)
            elif args.action=='sync':
                from .strategy_library import StrategyLibrary
                library=StrategyLibrary(args.cache)
                library.enabled=True  # Explicit manual sync is independent of the background-update preference.
                try:status=library.sync()
                finally:library.shutdown()
                emit(status,True)
                return 1 if status.get('error') else 0
            else:
                entries=[]
                for item in strategy_index().values():
                    if args.season and item['season']!=args.season or args.mode and item['mode']!=args.mode or args.source and item['source']!=args.source:continue
                    value={**item,'path':str(item['path'])}
                    if args.search.casefold() not in json.dumps(value,ensure_ascii=False).casefold():continue
                    entries.append(value)
                emit(sorted(entries,key=lambda item:item['key']),True)
        elif args.command=='models':
            from .models import model_catalog
            models=model_catalog()
            selected={k:v for k,v in models.items() if seasons.legal(int(k),args.season) and (not args.role or v['role']==args.role) and (args.model is None or int(k)==args.model)}
            if args.model is not None and not selected:raise ValueError('Model is unavailable for this season/role')
            emit({'season':args.season,'default_lineup':seasons.default_lineup(args.season),'models':selected},True)
        elif args.command=='settings':
            from .battle_settings import defaults,schema
            value={'season':args.season,'fields':schema(args.season),'defaults':defaults(args.season)} if args.schema else defaults(args.season)
            if args.output:
                if args.output.exists():raise ValueError('Settings output already exists')
                args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
            else:emit(value,True)
        elif args.command=='validate':
            from .catalog import resolve_strategy
            from .submissions import load_submission
            path=resolve_strategy(args.strategy);manifest,_=load_submission(path)
            emit({'valid':True,'path':str(path),'manifest':manifest},True)
        elif args.command in ('replay','verify-replay'):
            path=args.replay if args.command=='verify-replay' else args.path
            if args.command=='verify-replay' or args.action=='verify':emit(verify_replay(path),True)
            else:
                value=json.loads(Path(path).read_text(encoding='utf-8'))
                emit({k:v for k,v in value.items() if k not in ('frames','actions','static')},True)
        elif args.command=='doctor':
            from .engine import binary_path
            from .video_export import ffmpeg_executable
            try:binary=str(binary_path())
            except RuntimeError:binary=None
            emit({'version':__version__,'python':sys.executable,'engine':binary,'docker':shutil.which('docker'),
                  'mp4_encoder':ffmpeg_executable(),'cpus':os.cpu_count(),'seasons':seasons.summary()},True)
        else:
            from .submissions import assemble,scaffold,submit,start_training,refresh_workspace
            from .cli_options import json_value
            if args.command=='new-agent':
                lineup=json_value(args.lineup);season=args.season or (None if lineup else '2027')
                print(scaffold(args.output,args.mode,args.robot,minutes=args.minutes,training_url=args.training_url,team_lineup=lineup,season=season,references=args.references))
            elif args.command=='start-training':emit(start_training(args.workspace),True)
            elif args.command=='refresh-agent':print(refresh_workspace(args.workspace))
            elif args.command=='submit':emit(submit(args.workspace,args.output),True)
            elif args.command=='assemble':emit(assemble(args.robots,args.output,'2026' if len(args.robots)==6 else '2027'),True)
        return 0
    except KeyboardInterrupt:
        print('Interrupted',file=sys.stderr)
        return 130
    except (RuntimeError,ValueError,OSError,KeyError,TypeError) as exc:
        print(f'Error: {exc}',file=sys.stderr)
        return 1


@contextmanager
def _termination_signals():
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    previous=signal.getsignal(signal.SIGTERM)
    def interrupt(*args):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM,previous)


def main(argv=None):
    with _termination_signals():
        return _main(argv)


if __name__=='__main__':
    raise SystemExit(main())
