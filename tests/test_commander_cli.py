"""Commander CLI contracts, with real matches and no provider requests."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, call, patch

from rmuc_arena.commander import astra_commander
from rmuc_arena.commander_api import ChatPlanner, PlannerError
from rmuc_arena.replays import verify_replay
from rmuc_arena.strategy_sources import ASTRA_PATH, NEON_KEY
from rmuc_arena.submissions import load_submission
from tests.test_combat_cli import AGENT, combat_cli


def decision(duty):
    return {'plan': '稳住高地', 'orders': {'3': duty, '4': 'support', '7': 'home'}}


def planner(*answers):
    fake = AsyncMock(side_effect=answers)
    fake.model = 'fixture-model'
    return fake


class CommanderCliTests(unittest.TestCase):
    def setUp(self):
        patcher = patch('rmuc_arena.commander_api.ChatPlanner')
        self.factory = patcher.start()
        self.addCleanup(patcher.stop)

    def test_defaults_and_replay_include_tactical_orders(self):
        self.factory.return_value = planner(decision('outpost'))
        with tempfile.TemporaryDirectory() as directory, patch(
                'rmuc_arena.commander.astra_commander', wraps=astra_commander) as build:
            output = Path(directory) / 'command.json'
            code, out, err = combat_cli('--trusted-local', '--blue-commander', '--duration', '1',
                                        '--output', str(output))
            self.assertEqual(code, 0, err)
            self.factory.assert_called_once_with('deepseek-flash', base_url='https://api.deepseek.com', api_key_env=None)
            self.assertEqual(build.call_args.kwargs['interval_s'], 4.)
            self.assertEqual(build.call_args.kwargs['timeout_s'], 5.)
            self.assertEqual(build.call_args.kwargs['max_calls'], 100)
            self.assertIn('3=outpost', err)
            self.assertIn('稳住高地', err)
            result = json.loads(out)
            self.assertEqual(result['commanders'], {'blue': dict(model='fixture-model', calls=1,
                                                                   applied=1, failed=0, changes=0)})
            self.assertEqual(verify_replay(output)['digest'], result['digest'])
            metadata = json.loads(output.read_text(encoding='utf-8'))['metadata']
            self.assertEqual(metadata['teams']['red']['name'], NEON_KEY)
            lineup = {str(r['slot']): r['model'] for r in metadata['lineups']['blue']}
            self.assertEqual(lineup, load_submission(ASTRA_PATH)[0]['team_lineup'])
            report = metadata['commanders']['blue']
            events = report.pop('events')
            self.assertEqual(report, result['commanders']['blue'])
            tasks = [e for e in events if e['type'] == 'tasks']
            self.assertEqual(tasks[0]['tick'], 0)
            self.assertEqual(set(tasks[0]['assignments']), {'1', '3', '4', '6', '7'})
            self.assertEqual(tasks[0]['assignments']['6'], 'ram_outpost')
            events = [e for e in events if e['type'] != 'tasks']
            self.assertEqual([e['type'] for e in events], ['requested', 'applied'])
            self.assertEqual(events[-1]['orders'], decision('outpost')['orders'])
            self.assertEqual(events[-1]['assignments']['3'], 'outpost')

    def test_separate_commanders_share_settings_and_recover_independently(self):
        red = planner(decision('home'), decision('retake'))
        blue = planner(PlannerError('network'), decision('home'))
        self.factory.side_effect = [red, blue]
        code, out, err = combat_cli('--trusted-local', '--red-commander', '--blue-commander',
                                    '--duration', '2', '--model', 'test', '--base-url', 'http://localhost:8000',
                                    '--api-key-env', 'TEST_KEY', '--plan-interval', '.5', '--plan-timeout', '1',
                                    '--max-calls', '2')
        self.assertEqual(code, 0, err)
        self.assertEqual(self.factory.call_args_list, [
            call('test', base_url='http://localhost:8000', api_key_env='TEST_KEY')] * 2)
        self.assertIn('network', err)
        self.assertNotIn('TEST_KEY', out + err)
        summaries = json.loads(out)['commanders']
        self.assertEqual(summaries['red'], dict(model='fixture-model', calls=2, applied=2, failed=0, changes=1))
        self.assertEqual(summaries['blue'], dict(model='fixture-model', calls=2, applied=1, failed=1, changes=0))
        for name, fake in (('red', red), ('blue', blue)):
            self.assertEqual([c.args[0]['team'] for c in fake.await_args_list], [name, name])

    def test_dual_defaults_route_through_openai_and_journal_both_layers(self):
        tactical = planner(decision('home'), decision('retake'))
        tactical.model = 'gpt-6-luna'
        global_model = planner(dict(plan='保住控制点', objective='control', risk='cautious'))
        self.factory.side_effect = [tactical, global_model]
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'dual.json'
            code, out, err = combat_cli('--trusted-local', '--red-commander', '--duration', '2',
                                        '--strategy-model', 'gpt-6.2-sol', '--strategy-max-calls', '1',
                                        '--max-calls', '2', '--plan-interval', '.5', '--output', str(output))
            self.assertEqual(code, 0, err)
            calls = self.factory.call_args_list
            self.assertEqual(calls[0], call('gpt-6-luna', base_url='https://api.openai.com/v1', api_key_env=None))
            self.assertEqual(calls[1], call('gpt-6.2-sol', strategic=True,
                                            base_url='https://api.openai.com/v1', api_key_env=None))
            record = json.loads(output.read_text(encoding='utf-8'))['metadata']['commanders']['red']
            self.assertEqual(record['strategy']['events'][-1]['objective'], 'control')
            self.assertTrue(any(e['type'] == 'applied' and e['strategy_revision'] == 1 for e in record['events']))
            self.assertEqual(json.loads(out)['commanders']['red']['strategy']['applied'], 1)
            self.assertEqual(verify_replay(output)['digest'], json.loads(out)['digest'])

    def test_strategy_flags_require_a_model_and_slower_cadence(self):
        for flags in (['--strategy-interval', '8'], ['--strategy-max-calls', '10'],
                      ['--strategy-model', 'gpt-6.3-astra', '--strategy-interval', '2']):
            with self.subTest(flags=flags), patch('rmuc_arena.runner.Battle') as battle:
                code, _, err = combat_cli('--trusted-local', '--red-commander', *flags)
                self.assertNotEqual(code, 0, err)
                self.assertIn('strategy', err.lower())
                battle.assert_not_called()

    def test_no_orders_runs_script_to_completion_but_exits_nonzero(self):
        self.factory.return_value = planner(PlannerError('http_401', retryable=False))
        code, out, err = combat_cli('--trusted-local', '--red-commander', '--blue-harness', AGENT,
                                    '--duration', '1')
        self.assertEqual(code, 1)
        self.assertIn('http_401', err)
        self.assertIn('red commander applied no orders', err)
        result = json.loads(out)
        self.assertEqual(result['time'], 1.)
        self.assertEqual(result['policy_errors'], 0)
        self.assertGreater(result['combat']['teams']['red']['applied'], 0)
        self.assertEqual(result['commanders']['red'], dict(model='fixture-model', calls=1, applied=0,
                                                            failed=1, changes=0))

    def test_one_success_cannot_mask_a_second_team_without_orders(self):
        self.factory.side_effect = [planner(decision('home')), planner(PlannerError('timeout'))]
        code, out, err = combat_cli('--trusted-local', '--red-commander', '--blue-commander',
                                    '--max-calls', '1', '--duration', '1')
        self.assertEqual(code, 1)
        self.assertIn('blue commander applied no orders', err)
        self.assertNotIn('red commander applied no orders', err)
        self.assertEqual(json.loads(out)['commanders']['red']['applied'], 1)

    def test_invalid_budget_is_rejected_before_startup(self):
        self.factory.return_value = planner()
        with patch('rmuc_arena.runner.Battle') as battle:
            for flag, value in (('--plan-interval', 'nan'), ('--plan-timeout', '0'), ('--max-calls', '0')):
                with self.subTest(flag=flag):
                    code, out, err = combat_cli('--trusted-local', '--red-commander', '--blue-harness', AGENT,
                                                flag, value)
                    self.assertNotEqual(code, 0)
                    self.assertEqual(out, '')
                    self.assertIn('Error', err)
            battle.assert_not_called()
            self.factory.return_value.assert_not_awaited()

    def test_commander_flags_require_a_trusted_2027_team(self):
        cases = [
            (['--red-commander'], '--trusted-local'),
            (['--trusted-local', '--blue-commander', '--blue', NEON_KEY], '--blue'),
            (['--trusted-local', '--red-commander', '--red-harness', AGENT], '--red'),
            (['--trusted-local', '--red-commander', '--red-harness-mode', 'distributed'], '--red-harness-mode'),
            (['--trusted-local', '--blue-commander', '--season', '2026'], '2027'),
            (['--trusted-local', '--red-commander', '--map', 'rmuc2026'], '2027'),
        ]
        for option, value in (('--model', 'deepseek-flash'), ('--base-url', 'https://api.deepseek.com'),
                              ('--api-key-env', 'TEST_KEY'), ('--plan-interval', '4'),
                              ('--plan-timeout', '5'), ('--max-calls', '100')):
            cases.append((['--trusted-local', '--red-harness', AGENT, option, value], option))
        with patch('rmuc_arena.runner.Battle') as battle:
            for args, expected in cases:
                with self.subTest(args=args):
                    code, out, err = combat_cli(*args)
                    self.assertNotEqual(code, 0)
                    self.assertEqual(out, '')
                    self.assertIn(expected, err)
            battle.assert_not_called()
            self.factory.assert_not_called()


class AgentCliTests(unittest.TestCase):
    """Run the real streaming controller, replacing both provider calls and credential lookup."""
    def setUp(self):
        self.observations = []
        self.omit = set()
        self.fail_global = False

        def make(model, *, base_url, api_key_env, strategic=False):
            return ChatPlanner(model, base_url='http://127.0.0.1', strategic=strategic)

        async def plan(planner, scene):
            if not planner.strategic:
                return decision('home')
            if self.fail_global:
                raise PlannerError('network')
            return dict(objective='control', risk='cautious', plan='守住前哨')

        async def stream(planner, client, prompt, scene, image=None):
            slots = tuple(scene['slots'])
            self.observations.append((slots, bool(image and image.startswith('data:image/png;base64,'))))
            if slots in self.omit:
                return
            for slot in slots:
                yield slot + ' '
                yield '170 36 20 push\n' if slot == '6' else '9 0 0 2 - push\n'

        factory = patch('rmuc_arena.commander_api.ChatPlanner', side_effect=make)
        self.factory = factory.start()
        self.addCleanup(factory.stop)
        for method, replacement in [('__call__', plan), ('stream_actions', stream)]:
            stub = patch.object(ChatPlanner, method, replacement)
            stub.start()
            self.addCleanup(stub.stop)

    def test_direct_and_independent_robots_share_provider_but_not_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'agents.json'
            code, out, err = combat_cli('--trusted-local', '--red-agent', 'realtime', '--blue-agent', 'multi',
                                        '--sensor', 'vision', '--duration', '2', '--output', str(output))
            self.assertEqual(code, 0, err)
            self.assertEqual(self.factory.call_args_list, [
                call('gpt-6-luna', base_url='https://api.openai.com/v1', api_key_env=None)] * 2)
            result = json.loads(out)
            red, blue = (result['commanders'][t] for t in ('red', 'blue'))
            self.assertEqual((red['mode'], red['max_calls'], red['plan_interval']), ('realtime', 120, 1.))
            self.assertEqual((blue['mode'], blue['max_calls'], blue['plan_interval']), ('multi', 300, 2.))
            self.assertGreaterEqual(blue['completed'], 5)
            self.assertNotIn('events', red)
            roster = ('1', '3', '4', '6', '7')
            self.assertEqual(set(self.observations), {(roster, True)} | {((s,), True) for s in roster})
            archive = json.loads(output.read_text(encoding='utf-8'))['metadata']['commanders']
            self.assertEqual(archive['red']['sensor'], 'vision')
            actions = [e for e in archive['blue']['events'] if e['type'] == 'applied']
            self.assertEqual({e['slot'] for e in actions}, set(roster))
            self.assertTrue(all(e['signal'] == 'push' for e in actions))
            self.assertEqual(verify_replay(output)['digest'], result['digest'])

    def test_hybrid_selects_fighters_and_journals_global_plan(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'hybrid.json'
            code, out, err = combat_cli('--trusted-local', '--red-agent', 'hybrid', '--blue-harness', AGENT,
                                        '--model-slots', '3,7', '--duration', '2', '--max-calls', '4',
                                        '--plan-interval', '.3', '--output', str(output))
            self.assertEqual(code, 0, err)
            self.assertEqual(set(self.observations), {(('3', '7'), False)})
            result = json.loads(out)
            summary = result['commanders']['red']
            self.assertEqual(summary['model_slots'], [3, 7])
            self.assertNotIn('events', summary['strategy'])
            self.assertEqual(summary['strategy']['model'], 'gpt-6.2-sol')
            self.assertEqual(summary['strategy']['max_calls'], 40)
            self.assertEqual(summary['strategy']['plan_interval'], 12.)
            archived = json.loads(output.read_text(encoding='utf-8'))['metadata']['commanders']['red']
            self.assertTrue(any(e['type'] == 'applied' and e.get('strategy_revision') == 1
                                for e in archived['events']))
            self.assertEqual(verify_replay(output)['digest'], result['digest'])

    def test_a_missing_robot_and_an_empty_stream_are_reported(self):
        self.omit = {('1', '3', '4', '6', '7'), ('7',)}
        code, out, err = combat_cli('--trusted-local', '--red-agent', 'multi', '--blue-agent', 'realtime',
                                    '--max-calls', '5', '--duration', '2')
        self.assertEqual(code, 1, err)
        self.assertIn('red applied no real-time actions for slots 7', err)
        self.assertIn('blue applied no real-time actions', err)
        report = json.loads(out)['commanders']
        self.assertEqual(report['red']['applied'], 4)
        self.assertEqual(report['blue']['applied'], 0)

    def test_hybrid_requires_actions_informed_by_a_strategy(self):
        self.fail_global = True
        code, out, err = combat_cli('--trusted-local', '--red-agent', 'hybrid', '--blue-commander',
                                    '--duration', '1', '--strategy-max-calls', '1', '--max-calls', '1')
        self.assertEqual(code, 1, err)
        self.assertIn('red applied no real-time actions based on a global plan', err)
        reports = json.loads(out)['commanders']
        self.assertGreater(reports['red']['applied'], 0)
        self.assertEqual(reports['red']['strategy']['failed'], 1)
        self.assertNotIn('strategy', reports['blue'])

    def test_incompatible_flags_never_start_a_battle(self):
        cases = [
            (['--red-agent', 'multi', '--red-commander'], '--red'),
            (['--red-agent', 'multi', '--max-calls', '4'], 'call'),
            (['--red-commander', '--sensor', 'vision'], '--sensor'),
            (['--red-agent', 'realtime', '--model-slots', '3'], '--model-slots'),
            (['--red-agent', 'realtime', '--strategy-model', 'gpt-6.2-sol'], '--strategy-model'),
            (['--red-agent', 'hybrid', '--strategy-interval', '1'], 'global'),
            (['--red-agent', 'realtime', '--plan-interval', '0.01'], 'interval'),
        ]
        for slots in ('', '3,3', '1', '7,6', '3.0', '3,'):
            cases.append((['--red-agent', 'hybrid', '--model-slots', slots], '--model-slots'))
        with patch('rmuc_arena.runner.Battle') as battle:
            for args, expected in cases:
                with self.subTest(args=args):
                    code, out, err = combat_cli('--trusted-local', '--blue-harness', AGENT, *args)
                    self.assertNotEqual(code, 0)
                    self.assertFalse(out)
                    self.assertIn(expected, err)
            battle.assert_not_called()
