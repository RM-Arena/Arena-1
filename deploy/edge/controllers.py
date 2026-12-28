"""Arena-1's preinstalled teams, robot cards and manual aiming bridge."""
import json
from importlib import import_module
from importlib.util import spec_from_file_location, module_from_spec
from pathlib import Path

import sdk
from pilot_helpers import aim_assist, next_shot_overheats, lob_climb_seconds, LOB_READY_RAD

_teams = {team['key']: team for team in json.loads(Path('teams.json').read_text())}
_policies = {}
for _tactic in ('balanced','assault','guard'):
    # The template is identical for all three cards apart from its policy constant.
    spec = spec_from_file_location(_tactic, 'policy_2027.py')
    policy = module_from_spec(spec)
    spec.loader.exec_module(policy)
    policy.TACTIC = _tactic
    _policies[_tactic] = policy.act


def begin_match(layout, team_strategies='{}'):
    global controllers, memories, automated, lob, team_states, team_acts
    controllers, memories, lob, team_states, team_acts = {}, {}, {}, {}, {}
    automated = {'red': {}, 'blue': {}}
    seats = json.loads(layout)
    for team, strategy in json.loads(team_strategies).items():
        if team not in automated or strategy != 'cards' and strategy not in _teams:
            raise ValueError('Unknown team or controller')
        if strategy != 'cards':
            lineup = {str(s['slot']): s['model'] for s in seats if s['team'] == team}
            if lineup != _teams[strategy]['lineup']:
                raise ValueError('Unexpected team lineup')
            # Imported on first use: a room that never picks a team pays nothing for it.
            team_acts[team] = import_module('team_' + strategy).act
            team_states[team] = None
    for seat in seats:
        if seat['team'] in team_states:
            continue
        key = (seat['team'], str(seat['slot']))
        controllers[key] = _policies[seat['tactic']]
        memories[key] = None


def decisions(red, blue, manual, tick, snap):
    pilots = json.loads(manual) if manual else []
    if red:
        occupied = {p['seat'] for p in pilots}
        for name, value in (('red',red),('blue',blue)):
            obs = json.loads(value)
            obs['arena'] = sdk.ARENAS_BY_SEASON['2027']
            if name in team_states:
                # Keep the full allied view for planning but do not allocate
                # ammunition, revivals or orders for human-controlled robots.
                slots = [s for s in obs['controlled_ids'] if f'{name}-{s}' not in occupied]
                obs['controlled_ids'] = slots
                result, team_states[name] = team_acts[name](obs, team_states[name])
                automated[name] = {s: result[s] for s in slots if s in result}
                continue
            for slot in tuple(obs['controlled_ids']):
                key = name, str(slot)
                obs['controlled_ids'] = [str(slot)]
                result, memories[key] = controllers[key](obs,memories[key])
                action = result.get(str(slot),{})
                action.pop('messages',None)
                automated[name][str(slot)] = action
    commands = {'pilots':{},'auto':automated}
    if pilots and snap:
        frame = json.loads(snap)
        robots = {(r['team'],str(r['slot'])):r for r in frame['robots']}
        structures = {name+'_'+kind:dict(o,kind=kind) for kind in ('base','outpost')
                      for name,o in frame[kind+'s'].items()}
        for item in pilots:
            if not item.get('assist') and not item['action'].get('aim_point'):
                continue
            team, slot = item['seat'].split('-')
            cmd = item['action']
            bot = robots[team,slot]
            if cmd.get('fire') and next_shot_overheats(bot):
                cmd['fire'] = False
            if item.get('assist'):
                lock = aim_assist(bot,item['assist'],robots,sdk.ARENAS_BY_SEASON['2027'],cmd.get('aim'),
                                  structures,cmd.get('pitch'))
                if lock:
                    cmd['aim'], cmd['pitch'] = lock
            point = cmd.pop('aim_point',None)
            if point:
                solved = sdk.lob_aim(bot,point)
                if solved:
                    cmd['aim'],cmd['pitch'] = solved
                    old = lob.get(item['seat'])
                    if not old or any(abs(x-y)>LOB_READY_RAD for x,y in zip(solved,old)):
                        lob[item['seat']] = (*solved,tick+20*lob_climb_seconds(bot,solved[1]))
                    if tick < lob[item['seat']][2]:
                        cmd['fire'] = False
                else:
                    cmd['fire'] = False
            commands['pilots'][item['seat']] = {k:cmd[k] for k in ('aim','pitch','fire') if k in cmd}
    return json.dumps(commands,separators=(',',':'),allow_nan=False)
