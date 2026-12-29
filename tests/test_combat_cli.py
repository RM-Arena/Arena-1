from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from rmuc_arena.cli import main
from rmuc_arena.paths import ROOT
from rmuc_arena.replays import verify_replay
from rmuc_arena.seasons import slots
from rmuc_arena.strategy_sources import NEON_KEY, NEON_PATH
from rmuc_arena.submissions import save_submission


AGENT = json.dumps([sys.executable, '-c', """
import json, sys
start = json.loads(sys.stdin.buffer.readline())
assert start["type"] == "start" and start["protocol"] == 1
for line in sys.stdin.buffer:
    frame = json.loads(line)
    if frame["type"] != "observation":
        break
    obs = frame["observation"]
    assert obs["team"] == start["team"] and obs["controlled_ids"] == start["controlled_ids"]
    slot = "3" if "3" in obs["controlled_ids"] else obs["controlled_ids"][0]
    print(json.dumps({"type": "actions", "seq": obs["tick"], "based_on_tick": obs["tick"],
                      "actions": {slot: {"move": [0.125, 0.25]}}}), flush=True)
"""])


def combat_cli(*args):
    with redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
        try:
            code = main(['combat', *args])
        except SystemExit as exc:
            code = exc.code
    return code, out.getvalue(), err.getvalue()


class CombatCliTests(unittest.TestCase):
    def test_external_against_saved_strategy_and_replay(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'idle.py'
            source.write_text('def act(obs,state):\n return {},state\n', encoding='utf-8')
            save_submission(root / 'idle', 'team', {'team': source}, season='2027')
            output = root / 'replays' / 'combat.json'
            command = [sys.executable, '-m', 'rmuc_arena', 'combat', '--trusted-local',
                       '--red-harness', AGENT, '--blue', str(root / 'idle'), '--seed', '17',
                       '--duration', '1', '--timeout', '0.5', '--output', str(output)]
            process = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=30)
            self.assertEqual(process.returncode, 0, process.stderr or process.stdout)
            result = json.loads(process.stdout)
            self.assertEqual(result['seed'], 17)
            self.assertEqual(result['replay'], str(output))
            self.assertEqual(verify_replay(output)['digest'], result['digest'])
            replay = json.loads(output.read_text(encoding='utf-8'))
            self.assertEqual(result['combat'], replay['metadata']['combat'])
            self.assertEqual(set(result['combat']['teams']), {'red'})
            self.assertTrue(any(frame['red'].get('3', {}).get('move') == [0.125, 0.25]
                                for frame in replay['actions']))

    def test_two_harnesses_need_no_saved_strategies(self):
        with patch('rmuc_arena.cli_options.strategy_index', side_effect=AssertionError('Unexpected catalog lookup')):
            code, out, err = combat_cli('--trusted-local', '--season', '2026', '--duration', '1',
                                        '--red-harness', AGENT, '--blue-harness', AGENT)
        self.assertEqual(code, 0, err or out)
        result = json.loads(out)
        self.assertIsNone(result['replay'])
        self.assertEqual(set(result['combat']['teams']), {'red', 'blue'})
        for stats in result['combat']['teams'].values():
            self.assertGreater(stats['applied'], 0)

    def test_distributed_runs_one_process_per_slot(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'distributed.json'
            code, out, err = combat_cli('--trusted-local', '--duration', '1', '--season', '2027',
                                        '--red-harness', AGENT, '--blue-harness', AGENT,
                                        '--blue-harness-mode', 'distributed', '--output', str(output))
            self.assertEqual(code, 0, err or out)
            frames = json.loads(output.read_text(encoding='utf-8'))['actions']
            self.assertEqual({slot for frame in frames for slot in frame['red']}, {'3'})
            self.assertEqual({slot for frame in frames for slot in frame['blue']}, set(map(str, slots('2027'))))

    def test_bundled_opponent_and_policy_error_exit_status(self):
        bad = json.dumps([sys.executable, '-c', 'import sys; input(); print("invalid", flush=True); sys.stdin.buffer.read()'])
        for opponent in ([], ['--red', 'bundled:' + NEON_KEY]):
            with self.subTest(opponent=opponent), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / 'stopped.json'
                code, out, err = combat_cli('--trusted-local', '--duration', '3', '--blue-harness', bad,
                                            '--output', str(output), *opponent)
                self.assertEqual(code, 1, err)
                self.assertIn('blue policy at tick', err)
                self.assertIn('Invalid combat action JSON', err)
                result = json.loads(out)
                self.assertEqual(result['policy_errors'], 1)
                self.assertEqual(result['reason'], 'stopped')
                self.assertEqual(verify_replay(output)['digest'], result['digest'])
                metadata = json.loads(output.read_text(encoding='utf-8'))['metadata']
                self.assertEqual(metadata['teams']['red']['name'], NEON_KEY)
                self.assertEqual(metadata['sandbox'], 'trusted-local')

    def test_invalid_commands_do_not_launch_a_battle(self):
        cases = [
            (['--red-harness', AGENT], '--trusted-local'),
            (['--trusted-local'], 'at least one'),
            (['--trusted-local', '--red', NEON_KEY, '--red-harness', AGENT], '--red'),
            (['--trusted-local', '--blue-harness', AGENT, '--red-harness-mode', 'team'], '--red-harness'),
            (['--trusted-local', '--red-harness', json.dumps([str(Path(__file__) / 'missing')])], 'program not found'),
            (['--trusted-local', '--blue-harness', AGENT, '--duration', '0'], 'duration'),
            (['--trusted-local', '--red-harness', AGENT, '--timeout', 'nan'], 'timeout'),
            (['--trusted-local', '--red-harness', AGENT, '--blue', NEON_KEY, '--season', '2026'], 'season'),
            (['--trusted-local', '--red-harness', AGENT, '--output', __file__], 'output exists'),
        ]
        for invalid in ('', 'agent.py', '"python"', 'null', '{}', '[]', '[""]', '["python", 42]'):
            cases.append((['--trusted-local', '--blue-harness', invalid], '--blue-harness'))
        index = {NEON_KEY: {'path': NEON_PATH}}
        with patch('rmuc_arena.cli_options.strategy_index', return_value=index), patch('rmuc_arena.runner.Battle') as battle:
            for args, expected in cases:
                with self.subTest(args=args):
                    code, out, err = combat_cli(*args)
                    self.assertNotEqual(code, 0)
                    self.assertEqual(out, '')
                    self.assertIn(expected, err)
            battle.assert_not_called()
