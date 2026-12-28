"""The application owns three offline teams; other strategies belong to Arena-Strategies."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from rmuc_arena.catalog import resolve_strategy, strategy_index
from rmuc_arena.paths import ROOT
from rmuc_arena.strategy_sources import BLITZ_KEY, DEFAULT_PAIRS, NEON_KEY
from rmuc_arena.submissions import scaffold, save_submission, load_submission
from rmuc_arena.training import TrainingService


class ExamplesPolicyTests(unittest.TestCase):
    def test_only_the_three_default_teams_are_shipped(self):
        shipped={'gemini4_neon','claude_opus56_blitz','gpt63_astra_persistent'}
        self.assertEqual({p.name for p in (ROOT/'examples').iterdir() if p.is_dir() and p.name!='__pycache__'}, {'2027'})
        self.assertEqual({p.parent.name for p in (ROOT/'examples').rglob('manifest.json')}, shipped)
        with patch.dict(os.environ):
            os.environ.pop('RMUC_TEST_STRATEGIES',None)
            bundled={v['key'] for v in strategy_index().values() if v['source']=='bundled'}
        self.assertEqual(bundled,shipped)
        self.assertEqual(DEFAULT_PAIRS['2027'],(NEON_KEY,BLITZ_KEY))
        self.assertTrue(set(DEFAULT_PAIRS['2027'])<=shipped)
        for key,hangar in (('gemini4_neon',2761),('claude_opus56_blitz',2761),('gpt63_astra_persistent',2763)):
            expected = ROOT / 'examples/2027' / key
            self.assertEqual(resolve_strategy('bundled:'+key,{}),expected)
            self.assertEqual(load_submission(expected)[0]['team_lineup'],
                             {'1':2712, '3':305, '4':305, '6':hangar, '7':2772})

    def test_new_workspaces_do_not_require_a_downloaded_strategy(self):
        with tempfile.TemporaryDirectory() as temporary,patch.dict(os.environ):
            os.environ.pop('RMUC_TEST_STRATEGIES',None)
            root=Path(temporary)
            for season in ('2026','2027'):
                for mode,robot in [('team',None),('distributed',None),('robot',3),('adaptive',3)]:
                    path=root/(season+'-'+mode)
                    scaffold(path,mode,robot,registry=root/'registry.json',season=season)
                    source=next(path.glob('strategy.py'),None) or next(path.glob('robot_*.py'))
                    compile(source.read_bytes(),str(source),'exec')

    def test_single_robot_self_practice_has_offline_teammates(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);source=root/'robot.py'
            source.write_text('def act(obs,state):\n return {"3":{"aim":.3}},state\n')
            service=TrainingService(root/'practice',sandbox='trusted-local')
            self.addCleanup(service.shutdown)
            for season,count in [('2026',6),('2027',5)]:
                candidate=root/(season+'-candidate')
                save_submission(candidate,'robot',{'3':source},3,season=season)
                with patch.object(service,'example',side_effect=ValueError('no downloaded strategies')):
                    result=service._squad(candidate,root/(season+'-squad'))
                _,entries=load_submission(result)
                self.assertEqual(len(entries),count)
                self.assertEqual(entries['3'].read_bytes(),source.read_bytes())
                self.assertNotEqual(entries['4'].read_bytes(),source.read_bytes())
