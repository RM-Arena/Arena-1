"""Run the Astra wheel-leg controller against the actual 2027 kerbs."""

import importlib.util
import math
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.engine import Match
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.strategy_sources import ASTRA_PATH


class HighlandTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("astra_terrain", ASTRA_PATH / "strategy.py")
        cls.team = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"sdk": sdk}):
            spec.loader.exec_module(cls.team)

    def test_opening_clears_kerb_within_three_seconds_of_departure(self):
        # In aa81bfcc, slot 4 touched the rim at 2.95 s and never cleared it.
        lineup = {"1": 2712, "3": 305, "4": 305, "6": 2763, "7": 2772}
        sides = mirrored_lineups(lineup, "2027")
        with Match(42, 420, "rmuc2027", lineups=sides) as game:
            states = {side: None for side in sides}
            # The second rifle now stages at spawn. Keep the original
            # three-second travel limit and check its departure separately.
            departures = {}
            jumps = {side: 0 for side in sides}
            for _ in range(39):
                orders = {}
                for side in sides:
                    orders[side], states[side] = self.team.act(game.observation(side), states[side])
                    rifle = orders[side]["4"]
                    if math.hypot(*rifle["move"]) > 0.1:
                        departures.setdefault(side, game.time)
                    jumps[side] += bool(rifle.get("jump"))
                game.step(orders)
                game.step(orders)
            for robot in game.robots:
                if robot["slot"] == 4:
                    self.assertAlmostEqual(departures[robot["team"]], 0.9)
                    self.assertEqual(jumps[robot["team"]], 1)
                    x, _ = self.team.local_point(robot["team"], (robot["x"], robot["y"]))
                    self.assertGreater(x, 10.4)
                    self.assertGreater(robot["upright"], 0.9)

    def test_return_from_supply_clears_the_rim_in_one_jump(self):
        for slot, model in ((3, 305), (7, 2772)):
            with self.subTest(slot=slot):
                sides = {team: [{"slot": slot, "model": model}] for team in ("red", "blue")}
                poses = {
                    f"red-{slot}": dict(x=2.25, y=12.35, heading=math.pi / 2),
                    f"blue-{slot}": dict(x=25.75, y=2.65, heading=-math.pi / 2),
                }
                with Match(42, 420, "rmuc2027", lineups=sides, training_scenario={"robots": poses}) as game:
                    memories = {team: {} for team in sides}
                    jumps = {team: 0 for team in sides}
                    contexts = {
                        side: SimpleNamespace(team=side, memory=memories[side], obs=game.observation(side))
                        for side in sides
                    }
                    for _ in range(95):
                        orders = {}
                        for robot in game.robots:
                            side = robot["team"]
                            ctx = contexts[side]
                            ctx.time = game.time + 40
                            move = self.team.staged_jump(robot, ctx)
                            orders[side] = {str(slot): move or {"brake": True, "move": (0, 0)}}
                            jumps[side] += bool(move and move.get("jump"))
                        game.step(orders)
                        game.step(orders)
                    for robot in game.robots:
                        side = robot["team"]
                        x, _ = self.team.local_point(side, (robot["x"], robot["y"]))
                        self.assertEqual(jumps[side], 1)
                        self.assertGreater(x, 10.5)
                        self.assertGreater(robot["upright"], 0.9)

    def test_weak_infantry_can_leave_a_kerb_after_respawn(self):
        # Mirror the position and heading where red 4 was stranded for
        # the remaining three minutes of aa81bfcc.
        self.check_escape(10.02, 9.58, 1.4)

    def test_weak_infantry_can_clear_the_middle_strip(self):
        self.check_escape(10.0, 7.5, math.pi / 2)

    def test_a_jump_that_lands_at_the_bend_gets_another_recovery(self):
        self.check_escape(10.0, 8.0, 1.55, decisions=180)

    def check_escape(self, x, y, heading, decisions=85):
        sides = {team: [{"slot": 4, "model": 305}] for team in ("red", "blue")}
        poses = {
            "red-4": dict(x=x, y=y, heading=heading),
            "blue-4": dict(x=28 - x, y=15 - y, heading=heading - math.pi),
        }
        with Match(42, 420, "rmuc2027", lineups=sides, training_scenario={"robots": poses}) as game:
            memories = {side: {} for side in sides}
            for _ in range(decisions):
                orders = {}
                for side in sides:
                    obs = game.observation(side)
                    # Training poses can set only the initial location and heading.
                    robot = dict(obs["robots"][0], weak=True)
                    goal = self.team.local_point(side, (2.8, 13.1))
                    move = self.team.drive(robot, goal, obs, memories[side], 0.14)
                    orders[side] = {"4": move}
                game.step(orders)
                game.step(orders)
            for robot in game.robots:
                x, _ = self.team.local_point(robot["team"], (robot["x"], robot["y"]))
                self.assertLess(x, 9.2)
                self.assertFalse(robot["tipped"])
