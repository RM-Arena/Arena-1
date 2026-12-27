"""Game telemetry and journal integrity for the paired Astra benchmark."""

from concurrent.futures import ThreadPoolExecutor
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from rmuc_arena.diagnostics import RuntimeMonitor
from scripts import benchmark_astra_sortie as bench


def sample(team, x, now, events=()):
    robots = [
        dict(
            team=team,
            slot=slot,
            id=f"{team}-{slot}",
            x=x,
            y=7.5,
            alive=True,
            damage=0,
            launcher="fitted" if slot == 1 else None,
            role="heavy" if slot == 1 else "infantry",
        )
        for slot in (1, 3, 4)
    ]
    return dict(
        tick=round(now / bench.DT),
        time=now,
        robots=robots,
        events=list(events),
        bases={"red": dict(x=2, y=7.5), "blue": dict(x=26, y=7.5)},
    )


class SortieTests(unittest.TestCase):
    def test_base_credit_uses_damage_events_not_nearby_fire(self):
        for team, enemy, x in (("red", "blue", 21), ("blue", "red", 7)):
            with self.subTest(team=team):
                stats = bench.Activity(team, 28)
                actor = f"{team}-3"
                hit = dict(type="base_hit", robot=actor, target_team=enemy, damage=20, time=8.2)
                f = sample(
                    team,
                    x,
                    8.2,
                    [
                        dict(type="shot", robot=actor, x=x, y=7.5),
                        dict(type="shot", robot=actor, x=14, y=7.5),
                        dict(hit, drone="drone-1"),
                        dict(hit, robot=f"{team}-6"),
                        dict(hit, target_team=team),
                        dict(hit, damage=0),
                        hit,
                    ],
                )
                monitor = RuntimeMonitor()
                monitor.update(f, {})
                stats.step(f, monitor.robots)
                raid = stats.slots["3"]
                self.assertEqual((raid["shots"], raid["shots_near_base"]), (2, 1))
                self.assertEqual((raid["base_hits"], raid["base_damage"]), (1, 20))
                self.assertEqual(raid["first_base_hit_s"], 8.2)
                self.assertEqual(stats.slots["4"]["enemy_half_s"], bench.DT)
                self.assertEqual(stats.slots["1"]["armed_max_x_m"], 21)

    def test_idle_duration_includes_warning_grace_and_excludes_death(self):
        stats = bench.Activity("red", 28)
        monitor = RuntimeMonitor()
        for tick in range(1, 605):
            f = sample("red", 7, tick * bench.DT)
            f["robots"][0]["launcher"] = "locked" if tick <= 200 else "fitted"
            f["robots"][1]["alive"] = tick < 300
            f["events"].extend(monitor.update(f, {"red": {"4": {"move": [1, 0]}}}))
            stats.step(f, monitor.robots)
        self.assertAlmostEqual(stats.slots["1"]["long_idle_s"], 30.2)
        self.assertAlmostEqual(stats.slots["1"]["armed_forward_s"], 20.2)
        self.assertEqual(stats.slots["3"]["idle_warnings"], 0)
        self.assertEqual(stats.slots["4"]["no_progress_warnings"], 1)
        self.assertEqual(stats.slots["4"]["long_idle_s"], 0)

    def test_untrusted_location_is_refused_before_reading_any_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            with self.assertRaisesRegex(ValueError, "directly authored"):
                bench.freeze(root / "downloads", root / "output")
            self.assertFalse((root / "output").exists())

    def test_resume_retries_failed_side_and_refuses_duplicates(self):
        attempted = []

        def play(source, baseline, settings, seed, side):
            invalid = side == "red" and not attempted
            attempted.append(side)
            stats = dict(
                control=1,
                damage=1,
                completed_levels=[],
                runes={},
                overheat=0,
                slots={slot: dict(max_idle_s=0, armed_forward_s=0, base_hits=0) for slot in bench.SLOTS},
            )
            return dict(
                seed=seed,
                side=side,
                outcome="win",
                valid=not invalid,
                policy_errors=int(invalid),
                invalid_actions=0,
                policy_lags=0,
                candidate=stats,
                baseline=stats,
            )

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "results.json"
            argv = ["benchmark_astra_sortie.py", "--seeds", "42", "--report", str(path)]
            with (
                patch.object(bench, "play", play),
                patch.object(bench, "ProcessPoolExecutor", ThreadPoolExecutor),
                patch.object(bench, "freeze"),
                patch.object(bench, "protocol", return_value={"candidate": 1, "baseline": 2}),
                patch.object(bench.sys, "argv", argv),
                contextlib.redirect_stdout(io.StringIO()),
                contextlib.redirect_stderr(io.StringIO()),
            ):
                with self.assertRaisesRegex(SystemExit, "Incomplete"):
                    bench.main()
                self.assertFalse(json.loads(path.read_text())["complete"])
                argv.append("--resume")
                bench.main()
                result = json.loads(path.read_text())
                self.assertEqual(attempted, ["red", "blue", "red"])
                self.assertTrue(result["complete"])
                self.assertEqual(result["summary"]["valid_games"], 2)
                self.assertEqual(result["summary"]["excluded_attempts"], 1)
                result["matches"].append(result["matches"][-1])
                path.write_text(json.dumps(result))
                with self.assertRaises(SystemExit):
                    bench.main()
