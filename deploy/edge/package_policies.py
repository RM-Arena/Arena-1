"""Package the bundled teams, fixed preset cards and pilot helpers for WASM."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from rmuc_arena.online_battle import MODELS
from rmuc_arena.online import initial_seats
from rmuc_arena.strategy_sources import BUNDLED_TEAMS
from rmuc_arena.submissions import load_submission, manifest_season


def build(out):
    out.mkdir(parents=True,exist_ok=True)
    # Verify the shipped manifests and source hashes. No library lookup, player
    # submission or network-supplied file path is used to populate the worker.
    teams, sources = [], {}
    for key, path in BUNDLED_TEAMS.items():
        manifest, entries = load_submission(path)
        if manifest['mode'] != 'team' or manifest_season(manifest) != '2027' or not manifest.get('team_lineup'):
            raise ValueError(f'{key} must be a registered 2027 team')
        teams.append(dict(key=key, version=manifest['version'], lineup=manifest['team_lineup']))
        sources[f'team_{key}.py'] = entries['team'].read_text(encoding='utf-8')
    src=(ROOT/'rmuc_arena/runner.py').read_text()
    helpers="import math\nimport sdk\n"+src[src.index('FPV_EYE_LIFT ='):src.index('class FrameLog')].replace('from . import sdk','import sdk')
    policies={
        'sdk.py':(ROOT/'rmuc_arena/sdk.py').read_text(),
        'pilot_helpers.py':helpers,
        'policy_2027.py':(ROOT/'scripts/robot_policy_2027.py').read_text(),
        **sources,
        'teams.json':json.dumps(teams, separators=(',',':')),
        'controllers.py':Path(__file__).with_name('controllers.py').read_text(),
        'rules.json':(ROOT/'config/rules.json').read_text(),
    }
    (out/'cards.json').write_text(json.dumps(policies,ensure_ascii=False,separators=(',',':')))
    (out/'models.json').write_text(json.dumps({'models':MODELS,'initial':initial_seats(),'teams':teams},ensure_ascii=False,separators=(',',':')))


if __name__=='__main__':
    build(Path(sys.argv[1]))
