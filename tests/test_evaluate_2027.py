"""Regression checks for general 2027 comparisons and isolated policy sessions."""

import csv
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

from rmuc_arena.strategy_sources import ASTRA_PATH
from scripts import benchmark_astra_2027
from scripts.evaluate_2027 import play, valid_match
from tests.strategy_fixtures import STRATEGIES

ROOT = Path(__file__).resolve().parents[1]


class Evaluation2027Tests(unittest.TestCase):
    def test_unselected_and_mismatched_references_cannot_start_astra_games(self):
        for args in ([], ["--reference", str(STRATEGIES / "dsv41_1017_pair")]):
            with (
                self.subTest(args=args),
                patch.object(sys, "argv", ["benchmark", *args]),
                patch.object(subprocess, "run") as run,
                redirect_stderr(io.StringIO()),
            ):
                with self.assertRaises(SystemExit) as result:
                    benchmark_astra_2027.main()
                self.assertEqual(result.exception.code, 2)
                run.assert_not_called()

    def test_explicit_opponents_default_to_docker(self):
        with (
            patch(
                "rmuc_arena.runner.Battle",
                side_effect=RuntimeError("stop before launch"),
            ) as battle,
            self.assertRaisesRegex(RuntimeError, "stop before launch"),
        ):
            play((ASTRA_PATH, STRATEGIES / "dsv41_1017_pair", 1, "red", 1, None))
        self.assertEqual(battle.call_args.kwargs["sandbox"], "docker")

    def test_guard_alerts_are_kept_separate_from_failed_decisions(self):
        notices = [{"type": "runtime_warning"}, {"type": "runtime_recovered"}]
        self.assertTrue(valid_match(notices, []))
        for failure in ("policy_error", "policy_lag", "unexpected"):
            self.assertFalse(valid_match(notices + [{"type": failure}], []))
        self.assertFalse(valid_match(notices, [{"type": "invalid_action"}]))

    def test_cancelled_evaluation_closes_its_isolated_policy_sessions(self):
        with tempfile.TemporaryDirectory(prefix="evaluation-cancel-") as folder:
            ready = Path(folder) / "ready.json"
            stop = Path(folder) / "stop"
            script = """
import json,os,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from rmuc_arena import runner
Original=runner.Battle
class TrackedBattle(Original):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs)
        Path(sys.argv[2]).write_text(json.dumps([p.process.pid for _,_,p in self.policies]))
runner.Battle=TrackedBattle
from scripts.evaluate_2027 import play
root=Path(sys.argv[1])
from tests.strategy_fixtures import STRATEGIES
from rmuc_arena.paths import ROOT
play((str(ROOT / 'examples/2027/gpt63_astra_persistent'),str(STRATEGIES/'dsv41_1017_pair'),1,'red',420,None),
     sandbox='trusted-local')
"""
            env = dict(os.environ, RMUC_EVAL_STOP_FILE=str(stop))
            process = subprocess.Popen(
                [sys.executable, "-c", script, str(ROOT), str(ready)],
                cwd=ROOT,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
            try:
                deadline = time.monotonic() + 30.0
                while (
                    not ready.exists()
                    and process.poll() is None
                    and time.monotonic() < deadline
                ):
                    time.sleep(0.05)
                self.assertTrue(ready.exists(), "Evaluation did not initialize")
                workers = json.loads(ready.read_text())
                stop.write_text("stop\n")
                process.communicate(timeout=10.0)
                self.assertNotEqual(process.returncode, 0)
                for pid in workers:
                    if os.name == "nt":
                        # Windows os.kill(pid, 0) is not a process-existence probe.
                        listing = subprocess.check_output(
                            ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                            text=True,
                        )
                        self.assertFalse(
                            any(
                                len(row) > 1 and row[1] == str(pid)
                                for row in csv.reader(listing.splitlines())
                            ),
                            listing,
                        )
                    else:
                        with self.assertRaises(ProcessLookupError):
                            os.kill(pid, 0)
            finally:
                if process.poll() is None:
                    stop.write_text("stop\n")
                    process.kill()
                    process.communicate()

    def test_native_hardware_is_not_rebound_to_the_candidate(self):
        candidate = ROOT / "examples/2027/gpt63_astra_persistent"
        opponent = STRATEGIES / "dsv41_1017_pair"
        own = json.loads((candidate / "manifest.json").read_text())
        other = json.loads((opponent / "manifest.json").read_text())
        self.assertNotEqual(own["team_lineup"], other["team_lineup"])
        record = play(
            (str(candidate), str(opponent), 1, "red", 1, None),
            native=True,
            sandbox="trusted-local",
        )
        self.assertTrue(record["native_hardware"])
        self.assertTrue(record["valid"], record["diagnostics"])
        actual = record["actual_lineups"]
        self.assertEqual(
            {str(x["slot"]): x["model"] for x in actual["red"]}, own["team_lineup"]
        )
        self.assertEqual(
            {str(x["slot"]): x["model"] for x in actual["blue"]}, other["team_lineup"]
        )


if __name__ == "__main__":
    unittest.main()
