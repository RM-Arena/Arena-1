"""Locations for the bundled teams and independently maintained strategy sources."""
import os
from pathlib import Path
from .paths import ROOT

STRATEGY_REPOSITORY = 'https://github.com/RM-Arena/Arena-Strategies'
ASTRA_KEY = 'gpt63_astra_persistent'
BLITZ_KEY = 'claude_opus56_blitz'
NEON_KEY = 'gemini4_neon'
# Whole teams shipped with the application, in the order pickers list them.
BUNDLED_TEAMS = {key: ROOT / 'examples' / '2027' / key for key in (NEON_KEY, BLITZ_KEY, ASTRA_KEY)}
ASTRA_PATH, BLITZ_PATH, NEON_PATH = BUNDLED_TEAMS[ASTRA_KEY], BUNDLED_TEAMS[BLITZ_KEY], BUNDLED_TEAMS[NEON_KEY]
DEFAULT_PAIRS = {
    '2026': ('claude_opus55_xhigh_team', 'claude_opus55_xhigh_hold'),
    '2027': (NEON_KEY, BLITZ_KEY),
}


def bundled_examples():
    # Tests explicitly supply the separately versioned historical fixtures.
    return Path(os.environ.get('RMUC_TEST_STRATEGIES', ROOT / 'examples')).resolve()


def authoring_examples():
    """Generators target a separate authoring checkout or ignored staging directory."""
    return Path(os.environ.get('RMUC_TEST_STRATEGIES') or os.environ.get('RMUC_STRATEGY_OUTPUT')
                or ROOT / 'build/strategy-repository/strategies').resolve()


def bundled_manifests():
    """Regression fixtures may supplement the bundled teams, never replace them."""
    examples = ROOT / 'examples'
    fixtures = bundled_examples()
    paths = [path / 'manifest.json' for path in BUNDLED_TEAMS.values()]
    if fixtures != examples.resolve():
        paths += [p for p in fixtures.glob('*/manifest.json') if p.parent.name not in BUNDLED_TEAMS]
    return sorted(paths)
