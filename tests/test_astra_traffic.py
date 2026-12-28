"""Traffic regressions from Astra's 2027 replay aa81bfcc."""

import copy
import importlib.util
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.strategy_sources import ASTRA_PATH


def robot(slot, x, y, vx, vy, heading):
    return dict(
        slot=slot,
        role={1: "heavy", 3: "infantry", 4: "infantry", 7: "sentry"}[slot],
        speed_reference_mps={1: 2.5, 3: 4.4, 4: 4.4, 7: 4.1}[slot],
        radius=0.389 if slot == 1 else 0.277,
        x=x,
        y=y,
        z=0.4,
        vx=vx,
        vy=vy,
        heading=heading,
        alive=True,
        grounded=True,
    )


class TrafficTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("astra_traffic", ASTRA_PATH / "strategy.py")
        cls.team = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"sdk": sdk}):
            spec.loader.exec_module(cls.team)

    def test_crossing_at_ramp_yields_before_the_heavy_reaches_it(self):
        allies = {1: robot(1, 12.29, 13.42, 0.99, -0.70, 0), 3: robot(3, 14.23, 10.74, -1.92, 1.52, -0.66)}
        ctx = SimpleNamespace(time=54.5, team="red", memory={}, allies=allies)
        heavy = sdk.action((-0.11, -0.95), heading=0, power=200)
        orders = {"1": copy.deepcopy(heavy), "3": sdk.action((-0.44, 0.36), aim=1.0, fire=True)}
        self.team.yield_to_allies(ctx, orders)
        self.assertEqual(orders["1"], heavy)
        self.assertEqual(orders["3"]["move"], [0, 0])
        self.assertTrue(orders["3"]["brake"])
        self.assertTrue(orders["3"]["fire"])
        self.assertEqual(orders["3"]["aim"], 1.0)

    def test_sentry_routes_around_assembly_and_holds_the_detour(self):
        for side, sign in (("red", 1), ("blue", -1)):
            with self.subTest(team=side):
                x, y = self.team.local_point(side, (13.54, 7.02))
                sx, sy = self.team.local_point(side, (11.98, 7.95))
                heavy = robot(1, x, y, 0, 0, 0.78)
                sentry = robot(7, sx, sy, 1.28 * sign, -0.91 * sign, -0.67)
                ctx = SimpleNamespace(time=129.5, team=side, memory={}, allies={1: heavy, 7: sentry})
                fitting = sdk.action((0.08 * sign, 0.11 * sign), assembly=3, assembly_lift=True)
                orders = {"1": copy.deepcopy(fitting), "7": sdk.action((0.48 * sign, -0.38 * sign))}
                self.team.yield_to_allies(ctx, orders)
                self.assertEqual(orders["1"], fitting)
                bypass = ctx.memory["passing"]["7"]["goal"]
                self.assertGreater(self.team.distance(heavy, bypass), 0.9)
                self.assertTrue(self.team._SERIAL_ROADMAPS[side].clear((sx, sy), bypass))
                ctx.time += 0.1
                self.team.yield_to_allies(ctx, orders)
                self.assertEqual(ctx.memory["passing"]["7"]["goal"], bypass)
                heavy.update(x=2.0, y=7.0)
                self.team.yield_to_allies(ctx, orders)
                self.assertNotIn("7", ctx.memory["passing"])

    def test_waiting_for_revive_still_blocks_the_lane(self):
        wreck = robot(3, 10.79, 8.69, 0, 0, 2.05)
        wreck["alive"] = False
        allies = {3: wreck, 4: robot(4, 11.32, 6.93, 0.17, 1.71, -1.64)}
        ctx = SimpleNamespace(time=36.25, team="blue", memory={}, allies=allies)
        orders = {"3": sdk.action(revive=True), "4": sdk.action((0.01, 0.57))}
        self.team.yield_to_allies(ctx, orders)
        self.assertEqual(orders["3"], sdk.action(revive=True))
        self.assertNotEqual(orders["4"]["move"], [0.01, 0.57])

    def test_one_side_yields_to_oncoming_sentry(self):
        allies = {3: robot(3, 16.85, 5.12, 0.41, 1.34, 1.31), 7: robot(7, 16.92, 7.45, -0.16, -0.49, 1.27)}
        ctx = SimpleNamespace(time=8.4, team="red", memory={}, allies=allies)
        orders = {"3": sdk.action((0.09, 0.56), yaw_rate=4), "7": sdk.action((-0.04, -0.58))}
        self.team.yield_to_allies(ctx, orders)
        self.assertNotEqual(orders["3"]["move"], [0.09, 0.56])
        self.assertNotIn("yaw_rate", orders["3"])
        self.assertEqual(orders["7"]["move"], [-0.04, -0.58])
        self.assertEqual(set(ctx.memory["passing"]), {"3"})

    def test_manual_leader_is_never_given_orders_and_jump_stays_committed(self):
        allies = {3: robot(3, 11, 8, 0.2, 0, 0), 7: robot(7, 10.2, 8, 1.5, 0, 0)}
        ctx = SimpleNamespace(time=60, team="red", memory={}, allies=allies)
        orders = {"7": sdk.action((0.5, 0))}
        self.team.yield_to_allies(ctx, orders)
        self.assertEqual(set(orders), {"7"})
        self.assertNotEqual(orders["7"]["move"], [0.5, 0])
        jump = {"7": sdk.action((0.5, 0), jump=1.0, power=200)}
        orders = copy.deepcopy(jump)
        self.team.yield_to_allies(ctx, orders)
        self.assertEqual(orders, jump)
        self.assertNotIn("7", ctx.memory["passing"])
