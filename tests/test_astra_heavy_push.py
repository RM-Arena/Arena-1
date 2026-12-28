"""Regression cases for the 2712 after a side impact during grade-three assembly."""

import copy
import importlib.util
import math
import sys
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.engine import Match
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.strategy_sources import ASTRA_PATH


class HeavyPushTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("astra_heavy", ASTRA_PATH / "strategy.py")
        cls.team = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"sdk": sdk}):
            spec.loader.exec_module(cls.team)
        lineup = {"1": 2712, "3": 305, "4": 305, "6": 2763, "7": 2772}
        with Match(42, 420, "rmuc2027", lineups=mirrored_lineups(lineup, "2027")) as game:
            cls.openings = {side: game.observation(side) for side in ("red", "blue")}

    def at_socket(self, side, now=150):
        obs = copy.deepcopy(self.openings[side])
        obs["time"] = now
        obs["teams"][side].update(completed_difficulties=[1, 2], launcher_unlock_s=245.4)
        obs["assemblies"][side].update(
            stage="inserting",
            difficulty=3,
            operation="rotating",
            progress=0.6,
            rotation=-6.0,
            target_rotation=-70.0,
            requirements={"confirm_hold_s": 0.4},
        )
        state = {"production": {"core": 3, "payload": True, "best": 0.6, "changed": now - 5, "rotation": -6}}
        ctx = self.team.Context(obs, state)
        h = ctx.allies[1]
        h.update(launcher="fitted", ammo=20, last_raw_zones=[side + "_assembly"])
        h["x"], h["y"] = self.team.world_point(ctx, (13.54, 7.02))
        return ctx, h

    def test_recenter_after_side_impact(self):
        for side in ("red", "blue"):
            ctx, h = self.at_socket(side)
            h["x"], h["y"] = self.team.world_point(ctx, (13.81, 6.84))
            ctx.state["production"]["skew"] = -math.pi / 3
            ctx.obs["assemblies"][side]["blocked_reason"] = "chassis_unstable"
            order = self.team.production(h, ctx)
            self.assertAlmostEqual(order["heading"], self.team.dock_heading(ctx))
            tangent = ctx.arena["assembly_frames"][side]["y_axis"]
            self.assertLess(sum(v * t for v, t in zip(order["move"], tangent)), 0)
            self.assertTrue(order["assembly_insert"])

    def test_collision_grace_has_a_deadline_and_does_not_send_a_locked_gun_forward(self):
        ctx, h = self.at_socket("red", 154)
        ctx.state["production"]["changed"] = 128
        ctx.obs["assemblies"]["red"]["blocked_reason"] = "chassis_unstable"
        self.assertTrue(self.team.heavy_orders(h, ctx)["assembly_insert"])
        ctx.time = 176
        self.assertTrue(self.team.heavy_orders(h, ctx)["assembly_cancel"])
        self.assertNotIn("battery", ctx.state)

    def test_blocked_supply_exit_uses_the_inside_lane_then_rejoins(self):
        for side in ("red", "blue"):
            ctx, h = self.at_socket(side, 115)
            memo = {"waypoint": 1, "leg_started": 110}
            h["x"], h["y"] = self.team.world_point(ctx, (2.4, 11.65))
            order = self.team.tech_route(h, ctx, memo)
            sign = 1 if side == "red" else -1
            self.assertLess(sign * order["move"][0], 0)
            h["x"], h["y"] = self.team.world_point(ctx, (1.48, 10.25))
            order = self.team.tech_route(h, ctx, memo)
            self.assertGreater(sign * order["move"][0], 0)

    def test_rotation_is_progress_even_when_the_overall_bar_is_flat(self):
        ctx, h = self.at_socket("red")
        ctx.time = 157
        ctx.obs["assemblies"]["red"]["rotation"] = -12
        order = self.team.heavy_orders(h, ctx)
        self.assertTrue(order["assembly_flip"])
        self.assertFalse(order["assembly_confirm"])
        self.assertFalse(order.get("fire"))
        self.assertEqual(ctx.state["production"]["changed"], ctx.time)
        ctx.obs["assemblies"]["red"].update(operation="verifying", confirm_progress_s=0.3)
        self.assertTrue(self.team.heavy_orders(h, ctx)["assembly_confirm"])

    def test_stalled_final_rotation_releases_previous_wrist_correction(self):
        for side in ("red", "blue"):
            ctx, h = self.at_socket(side)
            ctx.state["production"]["skew"] = -math.pi / 3
            ctx.obs["assemblies"][side]["blocked_reason"] = "arm_out_of_reach"
            order = self.team.production(h, ctx)
            self.assertAlmostEqual(order["heading"], self.team.dock_heading(ctx))
            self.assertFalse(order.get("assembly_cancel"))
