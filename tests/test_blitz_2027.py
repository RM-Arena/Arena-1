"""Claude Opus 5.6 · 闪击: registration, symmetry, the opening rush and its fallbacks."""
import copy
import importlib.util
import json
import math
import sys
import time
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.engine import Match
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.showcase import is_bundled, load_profile, load_showcase
from rmuc_arena.strategy_sources import BLITZ_KEY, BLITZ_PATH, BUNDLED_TEAMS, DEFAULT_PAIRS, NEON_KEY
from rmuc_arena.submissions import load_submission

LINEUP = {"1": 2712, "3": 305, "4": 305, "6": 2761, "7": 2772}
ENEMY = {"red": "blue", "blue": "red"}


class BlitzTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _, entries = load_submission(BLITZ_PATH)
        spec = importlib.util.spec_from_file_location("blitz_2027", entries["team"])
        cls.team = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"sdk": sdk}):
            spec.loader.exec_module(cls.team)
        with Match(7, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as game:
            cls.openings = {side: game.observation(side) for side in ENEMY}

    def play(self, side, until, *, seed=7, silent=False, watch=None):
        """Run the team against an idle side through the real engine."""
        state, slowest, faults = None, 0.0, []
        events = []
        shot = (lambda view, r: None) if silent else self.team.structure_shot
        with patch.object(self.team, "structure_shot", shot), \
                Match(seed, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as game:
            while game.status != "finished" and game.time < until:
                obs = game.observation(side)
                started = time.process_time()
                orders, state = self.team.act(obs, state)
                slowest = max(slowest, time.process_time() - started)
                state = json.loads(json.dumps(state, allow_nan=False))
                for _ in range(2):
                    frame = game.step({side: orders})
                    events += [(frame["time"], e) for e in frame["events"]]
                    if watch:
                        watch(frame)
            return game.snapshot(), events, state, slowest

    def test_registration_and_public_card(self):
        manifest, _ = load_submission(BLITZ_PATH)
        self.assertEqual((manifest["mode"], manifest["team_lineup"]), ("team", LINEUP))
        self.assertTrue(is_bundled(BLITZ_PATH))
        self.assertIn(BLITZ_KEY, BUNDLED_TEAMS)
        self.assertEqual(DEFAULT_PAIRS["2027"], (NEON_KEY, BLITZ_KEY))
        profile, card = load_profile(BLITZ_PATH), load_showcase(BLITZ_PATH)
        self.assertEqual(profile["agent"], {"provider": "anthropic", "model": "Claude Opus 5.6"})
        self.assertEqual(profile["display_name"], card["title"])
        # The pre-match tactics cut needs one numbered unit with a route per robot.
        self.assertEqual([u["name"].split()[0] for u in card["units"]], ["1", "3", "4", "6", "7"])
        for unit in card["units"]:
            self.assertTrue(unit["role"])
            self.assertGreaterEqual(len(unit["route"]), 2)

    def test_red_and_blue_openings_mirror_each_other(self):
        orders = {side: self.team.act(copy.deepcopy(self.openings[side]), None)[0] for side in ENEMY}
        self.assertEqual(set(orders["red"]), {"1", "3", "4", "6", "7"})
        for slot in ("3", "4", "7"):
            red, blue = orders["red"][slot], orders["blue"][slot]
            for a, b in zip(red["move"], blue["move"]):
                self.assertAlmostEqual(a, -b, places=6)
            # Aim is left out: both outpost rotors start at the same field angle, not mirrored.
            self.assertAlmostEqual(abs(self.team.wrap(red["heading"] - blue["heading"])), math.pi, places=6)
        self.assertEqual(orders["red"]["6"]["drones"], {str(k): {"launch": True} for k in range(1, 5)})

    def test_rush_breaks_the_outpost_and_the_base(self):
        for side in ENEMY:
            with self.subTest(side=side):
                final, events, state, slowest = self.play(side, 40)
                opened = next(t for t, e in events if e["type"] == "outpost_destroyed" and e["team"] == ENEMY[side])
                self.assertLess(opened, 4.5)
                self.assertEqual((final["status"], final["winner"]), ("finished", side))
                self.assertLess(final["time"], 30)
                self.assertNotIn("faults", state)
                self.assertFalse([e for _, e in events if e["type"] in ("invalid_action", "overheat")
                                  and str(e.get("robot", side)).startswith(side)])
                friendly = [e for _, e in events if e["type"] == "drone_hit"]
                self.assertFalse(friendly, "our own pellets must not bring our drones down")
                self.assertLess(slowest, 0.1)

    def test_every_ram_waits_its_turn_on_a_plate(self):
        _, events, _, _ = self.play("red", 12)
        strikes = [e for _, e in events if e["type"] == "drone_strike"]
        self.assertGreaterEqual(sum(e["valid"] for e in strikes), 11)
        self.assertLessEqual(sum(not e["valid"] for e in strikes), 1)

    def test_no_orders_for_robots_a_pilot_has_taken(self):
        obs = copy.deepcopy(self.openings["red"])
        obs["controlled_ids"] = ["1", "4", "6"]
        orders, _ = self.team.act(obs, None)
        self.assertEqual(set(orders), {"1", "4", "6"})

    def test_one_failing_robot_does_not_stop_the_others(self):
        obs = copy.deepcopy(self.openings["red"])
        with patch.object(self.team, "porter", side_effect=RuntimeError("boom")):
            orders, state = self.team.act(obs, None)
        self.assertEqual(state["faults"], 1)
        self.assertEqual(orders["1"]["move"], [0.0, 0.0])
        self.assertTrue(orders["6"]["drones"])

    def test_opponents_are_never_recognised_by_name(self):
        """Opponents are judged by role, position and referee data only."""
        source = (BLITZ_PATH / "strategy.py").read_text(encoding="utf-8")
        for word in ("astra", "gpt", "gemini", "deepseek", "dsv4", "step5", "obs[\"seed\"]", "roster"):
            self.assertNotIn(word, source.lower())

    def test_heavy_reserve_assembles_when_the_rush_does_not_finish(self):
        final, _, state, _ = self.play("red", 75, silent=True)
        done = final["teams"]["red"]["completed_difficulties"]
        self.assertIn(1, done)
        self.assertNotIn("faults", state)
        self.assertEqual(final["status"], "running")


if __name__ == "__main__":
    unittest.main()
