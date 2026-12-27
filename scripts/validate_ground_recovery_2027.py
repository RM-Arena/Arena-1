"""Re-run a journaled pairing with rescue/navigation fixes, retaining its hardware and seed."""
import argparse
from collections import Counter
import json
import hashlib
import math
from pathlib import Path
import sqlite3
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'scripts')]
from rmuc_arena.submissions import load_submission, save_submission
from rmuc_arena.runner import Battle
from rmuc_arena.replays import replay_items
from rmuc_arena.diagnostics import log_payload


class MotionMetrics:
    def __init__(self):
        self.robots, self.events = {}, Counter()

    def update(self, frame, commands):
        for event in frame['events']:
            self.events[event['type']] += 1
        for robot in frame['robots']:
            if robot['role'] == 'aerial':
                continue
            metric = self.robots.setdefault(robot['id'], {'path_m': 0., 'tipped_s': 0., 'max_tipped_s': 0.,
                'max_idle_s': 0., 'idle_s': 0., 'move_ticks': 0, 'fire_ticks': 0, 'rescue_ticks': 0,
                '_tip': 0., '_idle': 0., '_last': (robot['x'], robot['y'])})
            metric['path_m'] += math.dist(metric['_last'], (robot['x'], robot['y']))
            metric['_last'] = (robot['x'], robot['y'])
            action = commands.get(robot['team'], {}).get(str(robot['slot']), {})
            tipped = robot['alive'] and robot.get('tipped')
            metric['_tip'] = metric['_tip'] + .05 if tipped else 0.
            metric['tipped_s'] += .05 * bool(tipped)
            metric['max_tipped_s'] = max(metric['max_tipped_s'], metric['_tip'])
            move = math.hypot(*action.get('move', (0, 0))) > .08
            working = any(action.get(k) for k in ('fire', 'rescue', 'pick_unit', 'install_launcher',
                'assembly', 'assembly_insert', 'assembly_confirm', 'arm', 'arm2'))
            idle = robot['alive'] and robot.get('powered', True) and not tipped and not move and not working
            metric['_idle'] = metric['_idle'] + .05 if idle else 0.
            metric['idle_s'] += .05 * bool(idle)
            metric['max_idle_s'] = max(metric['max_idle_s'], metric['_idle'])
            metric['move_ticks'] += bool(move)
            metric['fire_ticks'] += bool(action.get('fire'))
            metric['rescue_ticks'] += bool(action.get('rescue'))

    def result(self):
        return {'robots': {rid: {key: round(value, 2) if isinstance(value, float) else value
            for key, value in data.items() if not key.startswith('_')} for rid, data in self.robots.items()},
            'events': dict(self.events)}


def frozen_sources(record):
    sources = {}
    for team, metadata in record['metadata']['teams'].items():
        for path in (ROOT / '.arena_data/strategy-library/versions').glob(f'*/strategies/{metadata["name"]}/manifest.json'):
            if json.loads(path.read_text())['version'] == metadata['version']:
                load_submission(path.parent)
                sources[team] = path.parent
                break
        if team not in sources:
            raise ValueError('Original strategy snapshot is unavailable: ' + metadata['name'])
    return sources


def patched_sources(record, directory):
    from build_dsv41_strategies_2027 import outputs
    sources = frozen_sources(record)
    shared = (ROOT / 'scripts/ground_recovery_2027.py').read_text()
    red_files = next(files for name, files in outputs() if name == 'dsv41_2027_control')
    patched = {}
    for team in ('red', 'blue'):
        source = sources[team]
        base = (source / 'strategy.py').read_text()
        policy = red_files['strategy.py'].decode() if team == 'red' else base + '\n\n' + shared
        folder = directory / (record['metadata']['teams'][team]['name'] + '_repaired_' + hashlib.sha256(policy.encode()).hexdigest()[:8])
        profile = json.loads((source / 'profile.json').read_text())
        showcase = json.loads((source / 'showcase.json').read_text())
        profile['display_name'] = profile.get('display_name', source.name) + ' · 救援导航修复'
        showcase['title'] = profile['display_name']
        draft = directory / (team + '-source.py')
        draft.parent.mkdir(parents=True, exist_ok=True)
        draft.write_text(policy)
        lineup = {str(d['slot']): d['model'] for d in record['metadata']['lineups'][team]}
        save_submission(folder, 'team', {'team': draft}, team_lineup=lineup,
                        season='2027', profile=profile, showcase=showcase)
        draft.unlink()
        patched[team] = folder
    return patched


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--match', default='19069b6e')
    parser.add_argument('--duration', type=int, default=420)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--publish', action='store_true', help='Save the complete verification match in the local match journal')
    args = parser.parse_args()
    if args.publish and args.duration != 420:
        raise ValueError('Only the complete 420-second validation is published')
    connection = sqlite3.connect(f'file:{ROOT / ".arena_data/arena.sqlite3"}?mode=ro', uri=True)
    connection.row_factory = sqlite3.Row
    rows = connection.execute('SELECT * FROM matches WHERE id LIKE ?', (args.match + '%',)).fetchall()
    if len(rows) != 1:
        raise ValueError('Match prefix must identify exactly one saved match')
    record = dict(rows[0])
    record['metadata'] = json.loads(record['metadata'])
    record['result'] = json.loads(record['result'])
    connection.close()
    args.output.mkdir(parents=True, exist_ok=True)
    directory = ROOT / 'submissions' if args.publish else args.output / 'submissions'
    sources = patched_sources(record, directory)
    metrics = MotionMetrics()
    meta = record['metadata']
    started = time.monotonic()
    match_id = uuid.uuid4().hex[:16]
    with Battle(sources['red'], sources['blue'], seed=meta['seed'], duration=args.duration,
                map_name=meta['map'], sandbox=meta['sandbox'], timeout=meta['decision_timeout_s'],
                battle_settings=meta.get('battle_settings')) as battle:
        battle.metadata.update(match_id=match_id, verification_of=record['id'], save_mp4=False)
        if battle.metadata['lineups'] != meta['lineups'] or battle.metadata['engine_hash'] != meta['engine_hash']:
            raise ValueError('Verification hardware or simulator build differs from the original match')
        while battle.match.status != 'finished':
            frame = battle.step(budget=.05)
            metrics.update(frame, battle.actions[-1])
            if frame['tick'] % 400 == 0:
                print(json.dumps({'time': frame['time'], 'wall_s': round(time.monotonic()-started, 1),
                                 'diagnostics': battle.result()['policy_errors'], 'events': dict(metrics.events)}, ensure_ascii=False), flush=True)
        battle.finish_diagnostics()
        result = battle.result()
        replay = args.output / (match_id + '.json')
        if args.publish:
            from rmuc_arena.store import Store
            store = Store(ROOT / '.arena_data', recover=False)
            replay = store.directory / 'replays' / (match_id + '.json')
            store.create(match_id, battle.metadata)
            store.running(match_id, battle.metadata)
        battle.save(replay)
        if args.publish:
            store.finish(match_id, result, replay)
            store.save_logs(match_id, log_payload(store.match(match_id),
                [event for events in battle.frames.events for event in events], battle.diagnostics,
                [(team, slots, list(policy.logs)) for team, slots, policy in battle.policies]))
        report = {'original_match': record['id'], 'match_id': match_id, 'metadata': battle.metadata,
                  'result': result, 'motion': metrics.result(), 'diagnostics': battle.diagnostics,
                  'replay': str(replay), 'wall_s': round(time.monotonic() - started, 2)}
        (args.output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
