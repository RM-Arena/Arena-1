"""The commander may change Astra's formation, never its execution protocol."""
from copy import deepcopy
import json
import sys
import unittest
from unittest.mock import patch

from rmuc_arena.astra_controller import AstraController, DUTIES, validate_orders
from rmuc_arena.engine import Match, POLICY_INTERVAL
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.runner import Policy
from rmuc_arena.strategy_sources import ASTRA_PATH
from rmuc_arena.submissions import load_submission


AUTO = {"3": "auto", "4": "auto", "7": "auto"}


class AstraControllerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = AstraController()
        cls.lineups = mirrored_lineups(cls.template.lineup, "2027")
        with Match(42, 420, "rmuc2027", lineups=cls.lineups) as game:
            cls.openings = {team: game.observation(team) for team in ("red", "blue")}

    def test_only_complete_fighter_orders(self):
        for duty in DUTIES:
            plan = {**AUTO, "4": duty}
            self.assertEqual(validate_orders(plan), plan)
            self.assertIsNot(validate_orders(plan), plan)
        for invalid in (None, [], {}, {"4": "raid"}, {3: "raid", 4: "auto", 7: "auto"},
                        {**AUTO, "1": "home"}, {**AUTO, "6": "base"},
                        {**AUTO, "3": {"fire": True}}, {**AUTO, "3": "unexpected"},
                        {**AUTO, "3": "relief", "7": "relief"}):
            with self.subTest(orders=invalid), self.assertRaises(ValueError):
                validate_orders(invalid)

    def test_auto_matches_the_unmodified_worker_across_live_frames(self):
        manifest, entries = load_submission(ASTRA_PATH)
        self.assertEqual(self.template.lineup, manifest["team_lineup"])
        native = Policy(entries["team"], 4200, sandbox="trusted-local", timeout=2)
        self.addCleanup(native.close)
        controller = self.template.fresh()
        with Match(42, 420, "rmuc2027", lineups=self.lineups) as game:
            for i in range(20):
                obs = game.observation("red")
                expected, error = native.decide(obs)
                self.assertIsNone(error)
                actual = controller.act(obs, AUTO if i % 2 else None)
                self.assertEqual(json.loads(json.dumps(actual)), expected, f"tick {obs['tick']}")
                for _ in range(POLICY_INTERVAL):
                    game.step({"red": expected, "blue": {}})

    def test_orders_change_real_motion_on_the_same_highland_on_both_sides(self):
        for team, sign in (("red", 1), ("blue", -1)):
            with self.subTest(team=team):
                obs = deepcopy(self.openings[team])
                obs.update(time=10, tick=200, remaining=410, enemies=[])
                rifle = next(r for r in obs["robots"] if r["slot"] == 4)
                rifle.update(x=14 - sign * 3.2, y=7.5 + sign * 1.75, z=.43,
                             ammo=90, grounded=True, last_raw_zones=[team + "_central"])
                controller = self.template.fresh()
                held = controller.act(obs, {**AUTO, "4": "home"})
                push = controller.act(obs, {**AUTO, "4": "support"})
                self.assertEqual(controller.assignments["4"], "support")
                self.assertEqual(held["4"]["move"], [0, 0])
                self.assertGreater(sign * push["4"]["move"][0], .1)
                self.assertEqual(push["4"]["aim"], held["4"]["aim"])
                back = controller.act(obs, {**AUTO, "4": "home"})
                self.assertEqual(back["4"]["move"], [0, 0])
                self.assertEqual(controller.assignments["4"], "home")

    def test_replacing_the_guard_releases_the_automatic_reserve(self):
        obs = deepcopy(self.openings["red"])
        obs.update(time=210, tick=4200, remaining=210, enemies=[])
        obs["positions"]["red_base"]["active"] = ["red", "blue"]
        obs["zones"]["red_base"]["occupants"] = ["red-1", "blue-4"]
        for robot in obs["robots"]:
            if robot["slot"] in (3, 4, 7):
                robot["ammo"] = 80
        controller = self.template.fresh()
        controller.act(obs, AUTO)
        self.assertEqual(controller.assignments["4"], "relief")
        controller.act(obs, {**AUTO, "3": "relief"})
        self.assertEqual(controller.assignments["3"], "relief")
        self.assertEqual(list(controller.assignments.values()).count("relief"), 1)
        controller.act(obs, {**AUTO, "4": "outpost"})
        self.assertNotIn("relief", controller.assignments.values())
        controller.act(obs, AUTO)
        self.assertEqual(controller.assignments["4"], "relief")

    def test_fresh_shares_geometry_but_has_no_command_or_route_history(self):
        original = self.template.fresh()
        obs = self.openings["red"]
        original.act(obs, {**AUTO, "3": "relief"})
        with patch("rmuc_arena.astra_controller.load_submission", side_effect=AssertionError):
            fresh = original.fresh()
        self.assertIsNot(original.lineup, fresh.lineup)
        self.assertEqual(fresh.assignments, {})
        self.assertIsNone(fresh._state)
        a, b = original._strategy, fresh._strategy
        self.assertIs(a._FIELD, b._FIELD)
        self.assertIs(a._SERIAL_ROADMAPS["red"].nodes, b._SERIAL_ROADMAPS["red"].nodes)
        self.assertIsNot(a._SERIAL_ROADMAPS["red"].costs, b._SERIAL_ROADMAPS["red"].costs)
        self.assertIsNot(a.navigate.__globals__["_NAV_ROUTE_COSTS"], b.navigate.__globals__["_NAV_ROUTE_COSTS"])
        fresh.act(obs)
        self.assertNotIn("relief", fresh.assignments.values())
        self.assertEqual(original.assignments["3"], "relief")

    def test_private_sdk_and_ownership(self):
        path = sys.path.copy()
        sentinel = object()
        with patch.dict(sys.modules, {"sdk": sentinel}):
            controller = AstraController()
            obs = dict(self.openings["red"], controlled_ids=["1", "6"])
            actions = controller.act(obs, {**AUTO, "4": "relief"})
            self.assertEqual(set(actions), {"1", "6"})
            self.assertIs(sys.modules["sdk"], sentinel)
            self.assertEqual(sys.path, path)
        with self.assertRaises(ValueError):
            controller.act(dict(obs, season="2026"))
