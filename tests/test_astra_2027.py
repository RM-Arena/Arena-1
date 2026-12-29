"""The bundled team must work in a fresh, offline 2027 installation."""

import copy
import importlib.util
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.catalog import resolve_strategy, strategy_index
from rmuc_arena.cli_options import make_spec
from rmuc_arena.engine import Match
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.paths import ROOT
from rmuc_arena.showcase import is_bundled, load_profile, load_showcase
from rmuc_arena.strategy_sources import ASTRA_KEY, ASTRA_PATH, BUNDLED_TEAMS, DEFAULT_PAIRS
from rmuc_arena.submissions import load_submission

LINEUP = {"1": 2712, "3": 305, "4": 305, "6": 2763, "7": 2772}


class AstraTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _, entries = load_submission(ASTRA_PATH)
        spec = importlib.util.spec_from_file_location("astra_test_team", entries["team"])
        cls.team = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"sdk": sdk}):
            spec.loader.exec_module(cls.team)
        with Match(42, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as m:
            cls.openings = {side: m.observation(side) for side in ("red", "blue")}

    def obs(self, team="red", time=0.0):
        o = copy.deepcopy(self.openings[team])
        o.update(time=time, remaining=420 - time, tick=round(20 * time))
        o["enemies"] = []
        for side in ("red", "blue"):
            o["positions"][side + "_base"]["active"] = [side]
        return o

    def test_registered_lineup_and_catalog_without_a_network_or_user_library(self):
        self.assertEqual(ASTRA_PATH.relative_to(ROOT), Path("examples/2027/gpt63_astra_persistent"))
        self.assertTrue(is_bundled(ASTRA_PATH))
        self.assertEqual(load_submission(ASTRA_PATH)[0]["team_lineup"], LINEUP)
        self.assertEqual(load_profile(ASTRA_PATH)["display_name"], load_showcase(ASTRA_PATH)["title"])
        self.assertEqual(len(load_showcase(ASTRA_PATH)["units"]), 5)
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, RMUC_USER_DATA=home):
            os.environ.pop("RMUC_TEST_STRATEGIES", None)
            catalog = strategy_index()
            self.assertEqual(set(catalog), set(BUNDLED_TEAMS))
            match = make_spec({"season": "2027"}, index=catalog)["options"]
            for side, key in zip(("red", "blue"), DEFAULT_PAIRS["2027"]):
                self.assertEqual(Path(match[side]), BUNDLED_TEAMS[key])
            self.assertEqual(resolve_strategy("bundled:" + ASTRA_KEY, catalog), ASTRA_PATH)

    def test_remote_namesake_does_not_shadow_the_bundled_team(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, RMUC_USER_DATA=tmp):
            os.environ.pop("RMUC_TEST_STRATEGIES", None)
            with patch(
                "rmuc_arena.strategy_library.StrategyLibrary.paths",
                return_value=[ASTRA_PATH / "manifest.json"],
            ):
                catalog = strategy_index()
            self.assertEqual(catalog[ASTRA_KEY]["source"], "bundled")
            self.assertEqual(catalog["remote-" + ASTRA_KEY]["source"], "remote")

    def test_mirrored_openings_use_only_the_registered_slots_and_launch_three_aircraft(self):
        for side in ("red", "blue"):
            o = self.obs(side)
            controls, state = self.team.act(o, None)
            self.assertEqual(set(controls), set(LINEUP))
            self.assertEqual(set(controls["6"]["drones"]), {"1", "2", "3"})
            self.assertTrue(all(order.get("launch") for order in controls["6"]["drones"].values()))
            for slot in ("3", "4"):
                self.assertEqual(controls[slot]["profile"], {"chassis": "hp", "weapon": "burst"})
            self.assertTrue(controls["7"]["rune_start"])
            self.assertFalse(controls["7"]["fire"])
            self.assertNotIn("posture", controls["7"])
            self.assertLess(len(json.dumps(state, allow_nan=False)), 256 * 1024)
            self.assertLess(len(json.dumps(controls, allow_nan=False)), 16 * 1024)

    def test_opening_sentry_lights_the_rotor_then_attacks_from_the_near_half(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            with self.subTest(side=side), Match(
                42, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")
            ) as game:
                state, lit, first_hit = {}, None, None
                while game.time < 9:
                    if game.tick % 2 == 0:
                        orders, state = self.team.act(game.observation(side), state)
                    frame = game.step({side: orders, enemy: {}})
                    for event in frame["events"]:
                        self.assertNotIn(event["type"], ("invalid_action", "overheat"))
                        if event["type"] == "rune_activated" and event["team"] == side:
                            self.assertEqual(event["mode"], "small")
                            lit = event["time"]
                        if event["type"] == "base_hit" and event["robot"] == side + "-7" and event["damage"] > 0:
                            first_hit = first_hit or event["time"]
                self.assertIsNotNone(lit)
                self.assertLess(lit, 4)
                self.assertIsNotNone(first_hit)
                self.assertLess(lit, first_hit)
                sentry = next(r for r in frame["robots"] if r["id"] == side + "-7")
                self.assertTrue(sentry["posture_enhanced"])
                self.assertEqual(sentry["posture"], "attack")
                x, _ = self.team.local_point(side, (sentry["x"], sentry["y"]))
                self.assertTrue(10.35 < x < 14)

    def test_rifles_screen_visible_guns_before_the_first_base_hit(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            obs = self.obs(side, 8)
            obs["positions"][enemy + "_outpost"].update(controller=enemy, control="temporary")
            ctx = self.team.Context(obs, {})
            rifle = ctx.allies[3]
            rifle["x"], rifle["y"] = self.team.world_point(ctx, (17.2, 8.9))
            rifle.update(z=0.55, ammo=80, grounded=True)
            self.assertFalse(ctx.under_fire)
            self.assertIsNotNone(self.team.base_fire(rifle, ctx))
            x, y = self.team.world_point(ctx, (14.1, 10.0))
            target = dict(id=enemy + "-7", role="sentry", alive=True, x=x, y=y, z=0.55, hp=400)
            ctx.obs["enemies"] = [target]
            self.assertIsNone(self.team.base_fire(rifle, ctx))
            target["invulnerable"] = True
            self.assertIsNotNone(self.team.base_fire(rifle, ctx))
            target["invulnerable"] = False
            ctx.allies[7]["posture_enhanced_time"] = [15.0, 0.0, 0.0]
            self.assertIsNotNone(self.team.base_fire(rifle, ctx))

    def test_sentry_keeps_a_clear_firing_lane_after_losing_the_far_rifle(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            obs = self.obs(side, 33)
            obs["positions"][enemy + "_outpost"].update(controller=enemy, control="temporary")
            ctx = self.team.Context(obs, {})
            self.assertFalse(ctx.race or ctx.covered)
            bot = ctx.allies[7]
            bot["x"], bot["y"] = self.team.world_point(ctx, (11.3, 6.1))
            bot.update(z=0.55, ammo=160, grounded=True, instant_revives=1)
            self.assertIsNotNone(self.team.base_fire(bot, ctx))
            self.assertEqual(self.team.join_formation(bot, ctx)["move"], (0, 0))
            ctx.state["siege"]["7"]["blocked_until"] = 34
            # Repositioning starts by turning the axle in place.
            with patch.object(self.team, "go_to", wraps=self.team.go_to) as route:
                self.team.join_formation(bot, ctx)
            self.assertEqual(route.call_args.args[1], self.team.world_point(ctx, (16.68, 4.21)))

    def test_sentry_saves_burst_time_only_when_it_can_buy_back(self):
        obs = self.obs(time=11)
        obs["positions"]["blue_outpost"].update(controller="blue", control="temporary")
        ctx = self.team.Context(obs, {})
        bot = ctx.allies[7]
        bot.update(
            x=11.3, y=6.1, ammo=230, grounded=True, hp=60, last_damage_time=10.9,
            posture="attack", posture_enhanced=True, posture_enhanced_time=[6, 0, 0],
        )
        self.team.leg_memory(bot, ctx.obs, ctx.memory)["entry_done"] = True
        cost = sdk.instant_revive_cost(bot, ctx.time)
        for budget, enhanced in ((cost - 1, True), (cost, False)):
            ctx.budget = budget
            fields = {"pitch": 0.1}
            self.team.posture(bot, ctx, fields)
            self.assertEqual(fields["posture"], "attack")
            self.assertEqual(fields["posture_enhanced"], enhanced)

    def test_shared_local_orders_cannot_exceed_the_budget_or_last_ten_rounds(self):
        o = self.obs(time=2)
        o["teams"]["red"].update(resources=150, purchased_17=990)
        ctx = self.team.Context(o, {})
        for slot in (3, 4):
            ctx.allies[slot].update(ammo=0, last_raw_zones=["red_base"])
        buys = [self.team.allocate_resources(ctx.allies[k], ctx).get("buy_ammo", {}) for k in (3, 4)]
        self.assertEqual(sum(b.get("amount", 0) for b in buys), 10)
        self.assertEqual(ctx.budget, 140)
        self.assertEqual(ctx.ammo_remaining, 0)

    def test_pressure_response_uses_observations_without_match_identity(self):
        obs = self.obs(time=12)
        state = {}
        _, state = self.team.act(obs, state)
        obs.update(tick=248, time=12.4)
        obs["bases"]["red"]["hp"] -= 240
        obs["enemies"] = [
            dict(id="blue-3", role="infantry", x=14.5, y=7.5, vx=0, vy=0, aim=math.pi, alive=True, hp=200)
        ]
        anonymous = copy.deepcopy(obs)
        anonymous.pop("seed", None)
        anonymous.pop("roster", None)
        self.assertEqual(self.team.act(obs, copy.deepcopy(state)), self.team.act(anonymous, state))

    def test_paid_return_on_the_deck_does_not_restart_the_launch_sequence(self):
        for side in ("red", "blue"):
            ctx = self.team.Context(self.obs(side, 23.0), {})
            bot = ctx.allies[4]
            x, y = self.team.world_point(ctx, (10.65, 5.83))
            bot.update(
                x=x, y=y, z=0.43, weak=True, shield=2.8, grounded=True, last_raw_zones=[side + "_central"]
            )
            self.assertIsNone(self.team.resupply(bot, ctx))
            self.assertIsNone(self.team.highland_entry(bot, ctx))
            self.assertTrue(self.team.leg_memory(bot, ctx.obs, ctx.memory)["entry_done"])
            bot.update(weak=True, hp=20, shield=23.0)
            self.assertIsNotNone(self.team.resupply(bot, ctx))

    def test_only_one_gun_is_recalled_for_a_base_breach(self):
        o = self.obs(time=60)
        for r in o["robots"]:
            if r["slot"] in (3, 4, 7):
                r.update(ammo=100, alive=True)
        for i in (3, 7):
            o["enemies"].append(
                dict(
                    id=f"blue-{i}",
                    slot=i,
                    role="infantry",
                    x=5.0,
                    y=7.0,
                    vx=0.0,
                    vy=0.0,
                    hp=180,
                    alive=True,
                    invulnerable=False,
                )
            )
        ctx = self.team.Context(o, {})
        self.assertIsNotNone(ctx.guard)
        self.assertEqual(list(ctx.assignments.values()).count("relief"), 1)
        self.assertIsNone(self.team.refit(ctx.allies[1], ctx))

    def test_base_occupation_outlasts_a_missing_camera_contact(self):
        o = self.obs(time=210.0)
        o["positions"]["red_base"]["active"] = ["red", "blue"]
        o["zones"]["red_base"]["occupants"] = ["red-1", "blue-4"]
        for unit in o["robots"]:
            if unit["slot"] in (3, 4, 7):
                unit["ammo"] = 80
        state = {}
        self.assertEqual(self.team.Context(o, state).guard, 4)
        o["positions"]["red_base"]["active"] = ["red"]
        o["zones"]["red_base"]["occupants"] = ["red-1"]
        self.assertIsNone(self.team.Context(o, state).guard)

    def test_heavy_fires_from_the_flank_and_breaks_off_to_protect_home(self):
        for side, enemy in (("red", "blue"), ("blue", "red")):
            o = self.obs(side, 220.0)
            o["teams"][side].update(resources=200, completed_difficulties=[1, 2, 3])
            o["positions"][enemy + "_outpost"].update(controller=enemy, control="full")
            h = next(r for r in o["robots"] if r["slot"] == 1)
            h.update(launcher="fitted", hp=600, max_hp=600, ammo=5, last_raw_zones=[side + "_base"])
            h["x"], h["y"] = self.team.local_point(side, (3.85, 7.5))
            self.assertIsNone(self.team.heavy_sortie(h, self.team.Context(o, {})))
            o["positions"][enemy + "_outpost"].update(controller=side, control="temporary")
            ctx = self.team.Context(o, {})
            self.assertGreater(math.hypot(*self.team.heavy_sortie(h, ctx)["move"]), 0.1)
            self.assertEqual(ctx.state["heavy_sortie"]["phase"], "out")
            h["x"], h["y"] = self.team.local_point(side, (8.55, 5.65))
            yaw = 0 if side == "red" else math.pi
            h.update(last_raw_zones=[], heading=yaw, aim=yaw - 1.36, launcher_interlock=True)
            turn = self.team.heavy_sortie(h, ctx)
            self.assertFalse(turn["fire"])
            self.assertNotEqual(turn["heading"], yaw)
            for cause in ("ammo", "hp", "breach"):
                with self.subTest(team=side, cause=cause):
                    obs = copy.deepcopy(o)
                    heavy = next(r for r in obs["robots"] if r["slot"] == 1)
                    if cause == "breach":
                        obs["positions"][side + "_base"]["active"] = [enemy]
                    else:
                        heavy[cause] = 0 if cause == "ammo" else 145
                    retreat = self.team.Context(obs, copy.deepcopy(ctx.state))
                    order = self.team.heavy_sortie(heavy, retreat)
                    self.assertEqual(retreat.state["heavy_sortie"]["phase"], "return")
                    self.assertLess(order["move"][0] * math.cos(yaw), 0)

    def test_four_advances_while_supported_and_returns_on_pressure(self):
        for side in ("red", "blue"):
            o = self.obs(side, 211)
            rival = self.team.other(side)
            o["zones"][side + "_central"].update(occupants=[side + "-4"], owner=side)
            o["positions"][side + "_outpost"].update(active=[side])
            o["runes"][side].update(status="active", active_until=246.0)
            ctx = self.team.Context(o, {})
            r = ctx.allies[4]
            r["x"], r["y"] = self.team.world_point(ctx, (10.8, 9.25))
            r.update(hp=300, max_hp=300, ammo=90, last_raw_zones=[side + "_central"])
            goal = self.team.wing_goal(r, ctx)
            self.assertGreater(self.team.local_point(side, goal)[0], 13)
            r["x"], r["y"] = self.team.world_point(ctx, (13.86, 9.45))
            self.assertGreater(self.team.local_point(side, self.team.wing_goal(r, ctx))[0], 16)
            ctx.active[ctx.home] = {rival}
            goal = self.team.wing_goal(r, ctx)
            self.assertNotIn("since", ctx.state["wing"])
            self.assertTrue(goal is None or self.team.local_point(side, goal)[0] < 13)

    def test_four_uses_the_same_local_strafe_on_both_halves(self):
        paths = []
        for side in ("red", "blue"):
            o = self.obs(side, 37.0)
            ctx = self.team.Context(o, {})
            r = ctx.allies[4]
            home = self.team.world_point(ctx, (10.8, 7.5))
            r.update(x=home[0], y=home[1], last_raw_zones=[side + "_central"])
            target = self.team.world_point(ctx, (13.1, 8.0))
            ctx.obs["enemies"] = [dict(x=target[0], y=target[1], alive=True)]
            with patch.object(self.team, "go_to", return_value={}) as goto:
                self.team.take_position(r, home, ctx)
                paths.append(self.team.local_point(side, goto.call_args.args[1]))
        self.assertNotAlmostEqual(paths[0][1], 7.5)
        for a, b in zip(*paths):
            self.assertAlmostEqual(a, b)

    def test_three_repositions_from_back_of_base_and_hits_only_unshielded_armor(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            for shield in (True, False):
                with self.subTest(side=side, shield=shield):
                    yaw = 0.0 if side == "red" else math.pi
                    x, y = self.team.local_point(side, (27.0, 7.5))
                    robots = {side + "-3": dict(x=x, y=y, heading=yaw, aim=yaw, ammo=100)}
                    if not shield:
                        x4, y4 = self.team.local_point(side, (17.36, 8.2))
                        robots[side + "-4"] = dict(x=x4, y=y4)
                    for n, slot in enumerate((1, 3, 4, 7)):
                        ex, ey = self.team.local_point(side, (1.13, 1.12 + n))
                        robots[f"{enemy}-{slot}"] = dict(x=ex, y=ey)
                    state, hits, shots = {}, 0, 0
                    with Match(42, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027"),
                               training_scenario={"robots": robots}) as match:
                        while match.time < 9:
                            if match.tick % 2 == 0:
                                ctx = self.team.Context(match.observation(side), state)
                                robot = ctx.allies[3]
                                order = self.team.raid_motion(robot, ctx) or {}
                                fire = self.team.base_fire(robot, ctx)
                                if not ctx.enemy_base_vulnerable():
                                    self.assertIsNone(fire)
                                order.update(fire or self.team.weapon(robot, ctx))
                                if not match.tick:
                                    order["profile"] = {"chassis": "hp", "weapon": "burst"}
                            frame = match.step({side: {"3": order}, enemy: {}})
                            for event in frame["events"]:
                                self.assertNotEqual(event["type"], "invalid_action")
                                if event.get("robot") == side + "-3":
                                    hits += int(event["type"] == "base_hit" and event["damage"] > 0)
                                    shots += int(event["type"] == "shot")
                        if shield:
                            self.assertEqual(shots, 0)
                        else:
                            self.assertGreater(hits, 0)

    def test_offset_socket_uses_the_chassis_only_after_the_wrist_reaches_its_limit(self):
        for side in ("red", "blue"):
            o = self.obs(side, time=66.0)
            o["assemblies"][side].update(
                stage="inserting", difficulty=2, blocked_reason="arm_out_of_reach", progress=0.0
            )
            o["teams"][side]["completed_difficulties"] = [1]
            heavy = next(r for r in o["robots"] if r["slot"] == 1)
            heavy.update(carried_units=2, last_raw_zones=[side + "_assembly"])
            heavy["x"], heavy["y"] = sdk.assembly_work_point(heavy, o["arena"])
            state = {"production": {"core": 2, "best": 0.0, "changed": 62.0}}
            ctx = self.team.Context(o, state)
            heading = self.team.dock_heading(ctx)
            heavy["arm_joints"][3] = 0.0
            regular = self.team.production(heavy, ctx)
            self.assertAlmostEqual(self.team.wrap(regular["heading"] - heading), 0.0)
            heavy["arm_joints"][3] = -1.75
            shifted = self.team.production(heavy, ctx)
            self.assertAlmostEqual(self.team.wrap(shifted["heading"] - heading), math.pi / 2)
            self.assertTrue(shifted["assembly_insert"])

    def test_short_reach_insertion_and_flip_use_one_chassis_turn_only_after_settling(self):
        for side in ("red", "blue"):
            for level, operation, error in ((2, "inserting", 0.059), (3, "flipping", 0.0204)):
                with self.subTest(side=side, level=level):
                    self.check_short_reach(side, level, operation, error)

    def check_short_reach(self, side, level, operation, error):
        o = self.obs(side, time=129.0)
        core = o["assemblies"][side]
        core.update(
            stage="inserting",
            operation=operation,
            difficulty=level,
            blocked_reason="arm_out_of_reach",
            progress=0.50,
            ready_at=128.7,
            alignment={"position_error_m": error},
            requirements={"tip_tolerance_m": 0.015},
        )
        o["teams"][side]["completed_difficulties"] = list(range(1, level))
        robot = next(r for r in o["robots"] if r["slot"] == 1)
        robot["x"], robot["y"] = sdk.assembly_work_point(robot, o["arena"])
        robot["arm_joints"][2:4] = [0.18, -0.58]
        state = {"production": {"core": level, "best": 0.5, "changed": 127.0}}
        ctx = self.team.Context(o, state)
        start = self.team.dock_heading(ctx)
        robot["heading"] = start
        waiting = self.team.production(robot, ctx)
        self.assertAlmostEqual(self.team.wrap(waiting["heading"] - start), 0.0)
        core["ready_at"] = 122.0
        core["alignment"]["position_error_m"] = 0.014
        self.assertEqual(self.team.production(robot, ctx)["heading"], waiting["heading"])
        core["alignment"]["position_error_m"] = error
        turn = self.team.production(robot, ctx)
        self.assertAlmostEqual(self.team.wrap(turn["heading"] - start), -0.35)
        self.assertTrue(turn["assembly_insert" if level == 2 else "assembly_flip"])
        self.assertEqual(turn["move"], waiting["move"])
        robot["heading"] = turn["heading"]
        self.assertEqual(self.team.production(robot, ctx)["heading"], turn["heading"])

    def test_quiet_gunner_can_start_the_rotor_but_interrupts_for_a_ground_threat(self):
        o = self.obs(time=190)
        o["positions"]["red_outpost"]["active"] = ["red"]
        o["zones"]["red_central"].update(occupants=["red-4"], owner="red")
        o["runes"]["red"].update(large_chances=1, status="idle")
        gun = next(r for r in o["robots"] if r["slot"] == 4)
        gun.update(
            x=10.65,
            y=6.25,
            vx=0.0,
            vy=0.0,
            grounded=True,
            ammo=70,
            heat=0,
            max_heat=200,
            last_raw_zones=["red_central"],
        )
        o["enemies"] = [dict(id="blue-6", role="aerial", x=14.99, y=6.51, vx=0.0, vy=0.0, alive=True)]
        self.assertTrue(self.team.rune_job(gun, self.team.Context(o, {}))["rune_start"])
        o["enemies"] = [dict(id="blue-3", role="infantry", x=12.0, y=6.0, vx=0.0, vy=0.0, alive=True)]
        self.assertIsNone(self.team.rune_job(gun, self.team.Context(o, {})))

    def test_turning_body_and_hidden_targets_do_not_generate_blind_fire(self):
        ctx = self.team.Context(self.obs(time=89), {})
        bot = ctx.allies[3]
        bot.update(ammo=100, heat=0)
        ctx.obs["enemies"] = [dict(id="blue-3", role="infantry", targetable=False, alive=True)]
        fields = self.team.weapon(bot, ctx)
        self.assertFalse(fields["fire"])
        self.assertTrue(math.isfinite(fields["aim"]))

    def test_indexed_surface_matches_public_geometry_at_boundaries_and_interiors(self):
        arena = self.openings["red"]["arena"]
        points = {(v[0], v[1]) for tile in arena["terrain"] for v in tile["polygon"]}
        points.update((i * 0.375, j * 0.375) for i in range(75) for j in range(41))
        for x, y in points:
            self.assertAlmostEqual(self.team._FIELD.ground(x, y), sdk.terrain_height(arena, x, y), places=9)

    def test_leaving_the_last_waypoint_for_the_socket_never_restarts_the_route(self):
        for side in ("red", "blue"):
            ctx = self.team.Context(self.obs(side, time=52.0), {})
            heavy = ctx.allies[1]
            memo = {"waypoint": 11, "leg_started": 51.0}
            heavy["x"], heavy["y"] = self.team.world_point(ctx, (12.6, 6.4))
            self.assertIsNone(self.team.tech_route(heavy, ctx, memo))
            heavy["x"], heavy["y"] = sdk.assembly_work_point(heavy, ctx.arena)
            for now in (52.2, 60.0, 120.0):
                ctx.time = now
                self.assertIsNone(self.team.tech_route(heavy, ctx, memo))
                self.assertFalse(memo.get("returning"))

    def test_resource_grip_and_timed_core_orders(self):
        for side in ("red", "blue"):
            o = self.obs(side, time=28.0)
            heavy = next(r for r in o["robots"] if r["slot"] == 1)
            heavy.update(carried_units=2, unit_pickup={"stage": "carrying"}, last_raw_zones=[])
            state = {}
            command = self.team.production(heavy, self.team.Context(o, state))
            self.assertFalse(command.get("pick_unit"))
            self.assertTrue(state["production"]["payload"])
            state["production"]["waypoint"] = 12
            x, y = sdk.assembly_work_point(heavy, o["arena"])
            heavy.update(x=x, y=y, unit_pickup=None, carried_units=1)
            o["teams"][side]["completed_difficulties"] = [1, 2]
            o["assemblies"][side].update(stage="complete", repeat_cooldown_s=0)
            for time in (119.9, 120.0):
                o["time"] = time
                order = self.team.production(heavy, self.team.Context(o, state))
                self.assertEqual(order.get("assembly"), 3 if time >= 120 else None)

    def test_breached_base_or_stalled_assembly_releases_the_heavy(self):
        for scenario in ("breach", "blocked"):
            o = self.obs(time=92.0)
            o["assemblies"]["red"].update(stage="inserting", difficulty=2, progress=0.3)
            heavy = next(r for r in o["robots"] if r["slot"] == 1)
            heavy.update(x=13.55, y=7.04, last_raw_zones=["red_assembly"])
            memory = {"core": 2, "best": 0.3, "changed": 92.0}
            if scenario == "breach":
                o["positions"]["red_base"]["active"] = ["blue"]
                memory["breach_since"] = 87.0
            else:
                memory["changed"] = 82.0
            state = {"production": memory}
            command = self.team.production(heavy, self.team.Context(o, state))
            self.assertTrue(command["assembly_cancel"])
            self.assertTrue(memory["returning"])
            self.assertGreater(math.hypot(*command["move"]), 0)

    def test_speed_based_takeoff_is_mirrored_and_does_not_repeat_in_flight(self):
        for side in ("red", "blue"):
            ctx = self.team.Context(self.obs(side, 1.9), {})
            r = ctx.allies[3]
            x, y = self.team.world_point(ctx, (7.95, 6.03))
            r.update(x=x, y=y, vx=4.1 if side == "red" else -4.1, grounded=True)
            first = self.team.launch_corridor(r, ctx)
            self.assertEqual(first["jump"], 1.0)
            self.assertGreater(first["move"][0] * r["vx"], 0.0)
            r.update(grounded=False)
            ctx.time += 0.1
            self.assertNotIn("jump", self.team.launch_corridor(r, ctx))

    def test_referee_strength_and_invasion_history_change_the_attack(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            o = self.obs(side, 29)
            o["positions"][side + "_outpost"]["active"] = [side]
            o["positions"][enemy + "_outpost"].update(controller=side, control="temporary", active=[side])
            memory = {}
            x, y = self.team.local_point(side, (10, 7.5))
            o["enemies"] = [dict(id=enemy + "-7", role="sentry", x=x, y=y, vx=0, vy=0, hp=400, alive=True)]
            self.assertFalse(self.team.Context(o, memory).commit)
            o.update(time=31, enemies=[])
            fog = self.team.Context(o, memory)
            self.assertFalse(fog.depleted)
            self.assertFalse(fog.commit)
            # No incursion on either card for 12 seconds.
            o.update(time=42)
            press = self.team.Context(o, memory)
            self.assertTrue(press.contained and press.commit)
            rifle = press.allies[4]
            x, y = self.team.world_point(press, (10.85, 9.28))
            rifle.update(x=x, y=y, ammo=60)
            with patch.object(self.team, "go_to", return_value={}) as goto:
                self.team.siege_station(rifle, press)
                self.assertGreater(self.team.local_point(side, goto.call_args.args[1])[0], 13)
            # An active base incursion overrides the recent commitment immediately.
            o["positions"][side + "_base"]["active"] = [enemy]
            self.assertFalse(self.team.Context(o, memory).commit)
            o["positions"][side + "_base"]["active"] = [side]
            for report in o["referee"]["robots"]:
                if report["team"] == enemy and report["role"] == "infantry":
                    report.update(alive=False, hp=0)
            early = self.team.Context(o, memory)
            self.assertTrue(early.depleted and early.commit)

    def test_race_defaults_to_attack_and_releases_the_guard_after_a_recovery(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            obs = self.obs(side, 9)
            obs["positions"][enemy + "_outpost"].update(controller=side, control="temporary")
            state = {}
            early = self.team.Context(obs, state)
            self.assertTrue(early.commit)
            self.assertFalse(early.contained)
            obs["bases"][side]["hp"] -= 2000
            losing = self.team.Context(obs, state)
            self.assertTrue(losing.defend)
            self.assertFalse(losing.commit)
            obs["bases"][enemy]["hp"] -= 3500
            obs["time"] += 1
            self.assertFalse(self.team.Context(obs, state).commit)
            obs["time"] += 3
            self.assertTrue(self.team.Context(obs, state).commit)

    def test_long_range_barrage_redirects_rifles_without_recalling_the_sentry(self):
        for side in ("red", "blue"):
            enemy = self.team.other(side)
            obs = self.obs(side, 14)
            obs["positions"][enemy + "_outpost"].update(controller=side, control="temporary")
            memory = {}
            self.team.Context(obs, memory)
            base = obs["bases"][side]
            sign = 1 if side == "red" else -1
            shooter = enemy + "-4"
            x, y = self.team.local_point(side, (15, 7.5))
            obs["enemies"] = [
                dict(id=shooter, role="infantry", x=x, y=y, vx=0, vy=0, alive=True, hp=180),
                dict(id=enemy + "-7", role="sentry", x=x, y=y + 1, vx=0, vy=0, alive=True, hp=60),
            ]
            obs["projectiles"] = [
                dict(id=i, source=shooter, team=enemy, damage=20, x=x - i * sign, y=y, vx=-20 * sign, vy=0)
                for i in range(1, 5)
            ]
            obs["projectiles"].append(dict(obs["projectiles"][0], id=5, source=enemy + "-7", vx=20 * sign))
            obs["time"] = 14.6
            base["hp"] -= 240
            ctx = self.team.Context(obs, memory)
            self.assertFalse(ctx.counter)
            self.assertTrue(ctx.barrage)
            self.assertEqual(ctx.gunner, shooter)
            self.assertIsNone(ctx.guard)
            for slot in (3, 4):
                rifle = ctx.allies[slot]
                rifle["x"], rifle["y"] = self.team.world_point(ctx, (11.4, 9.0))
                rifle.update(ammo=50, grounded=True)
                self.assertEqual(self.team.priorities(rifle, ctx, 10)[0][1]["id"], shooter)
                self.assertIsNone(self.team.base_fire(rifle, ctx))
            sentry = ctx.allies[7]
            sentry["x"], sentry["y"] = self.team.world_point(ctx, (14.7, 6.0))
            sentry.update(grounded=True, ammo=200, z=0.55)
            self.assertIsNotNone(self.team.base_fire(sentry, ctx))
            # Keep the bearing for a scan, never fire on the extrapolated source.
            obs.update(time=14.7, enemies=[])
            fog = self.team.Context(obs, memory)
            self.assertEqual(len(memory["pressure"]["incoming"]), 4)
            self.assertIsNone(fog.gunner)
            self.assertIsNotNone(fog.scan)
            self.assertFalse(self.team.weapon(rifle, fog)["fire"])
            obs.update(time=16, projectiles=[])
            quiet = self.team.Context(obs, memory)
            self.assertIsNone(quiet.scan)
            self.assertFalse(quiet.under_fire)

    def test_drone_damage_does_not_send_the_rifles_after_an_unrelated_target(self):
        obs = self.obs(time=21)
        memory = {}
        self.team.Context(obs, memory)
        obs["time"] = 21.5
        obs["bases"]["red"]["hp"] -= 200
        obs["referee"]["events"] = [
            dict(id="423:1", type="drone_strike", time=21.2, team="blue", target="base", damage=200)
        ]
        obs["enemies"] = [
            dict(id="blue-3", role="infantry", x=16, y=7.5, vx=0, vy=0, aim=math.pi, alive=True, hp=150)
        ]
        ctx = self.team.Context(obs, memory)
        self.assertEqual(ctx.base_loss, 0)
        self.assertIsNone(ctx.gunner)
        self.assertFalse(ctx.under_fire)
        obs["time"] = 21.6
        obs["bases"]["red"]["hp"] -= 180
        self.assertTrue(self.team.Context(obs, memory).barrage)

    def test_confirmed_casualties_open_a_push_even_after_a_recent_setback(self):
        obs = self.obs(time=26)
        obs["bases"]["red"]["hp"] -= 2400
        state = {}
        self.assertTrue(self.team.Context(obs, state).defend)
        for report in obs["referee"]["robots"]:
            if report["team"] == "blue" and report["role"] == "infantry":
                report.update(alive=False, hp=0)
        obs["time"] += 0.1
        ctx = self.team.Context(obs, state)
        self.assertTrue(ctx.surge and ctx.commit)
        self.assertEqual(ctx.assignments[4], "support")
        rifle = ctx.allies[4]
        rifle.update(x=10.8, y=9.25, ammo=60)
        with patch.object(self.team, "go_to", return_value={}) as goto:
            self.team.siege_station(rifle, ctx)
        self.assertGreater(goto.call_args.args[1][0], 13)
        obs["positions"]["red_base"]["active"] = ["blue"]
        self.assertNotEqual(self.team.Context(obs, state).assignments[4], "support")

    def test_hangar_breaks_a_rotating_outpost_without_ground_fire(self):
        # Both teams use the same three-drone hardware. No training
        # overrides or extra fire from the ground can lift the shield.
        with Match(42, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as game:
            states = {side: {} for side in ("red", "blue")}
            hits = {side: [] for side in states}
            while game.time < 14:
                if game.tick % 2 == 0:
                    orders = {}
                    for side in states:
                        obs = game.observation(side)
                        obs["controlled_ids"] = ["6"]
                        orders[side], states[side] = self.team.act(obs, states[side])
                        self.assertEqual(set(orders[side]), {"6"})
                for event in game.step(orders)["events"]:
                    self.assertNotEqual(event["type"], "invalid_action")
                    if event["type"] == "drone_strike" and event["damage"] > 0:
                        hits[event["team"]].append(event)
            for side, strikes in hits.items():
                with self.subTest(side=side):
                    opening = [e for e in strikes if e["target"] == "outpost" and e["time"] < 5]
                    self.assertEqual(len({e["drone"] for e in opening}), 3)
                    self.assertEqual(sum(e["damage"] for e in opening), 1000)
                    self.assertGreaterEqual(sum(e["damage"] for e in strikes if e["target"] == "base"), 1200)

    def test_separate_firing_lanes_before_immunity_lifts(self):
        for side in ("red", "blue"):
            obs = self.obs(side, 5.6)
            ctx = self.team.Context(obs, {})
            self.assertFalse(ctx.open)
            goals = []
            for slot, start in ((3, (17.1, 6.0)), (7, (15.4, 5.6))):
                r = ctx.allies[slot]
                r["x"], r["y"] = self.team.world_point(ctx, start)
                r["ammo"] = 60
                with patch.object(self.team, "go_to", return_value={}) as goto:
                    self.team.siege_station(r, ctx)
                    goals.append(self.team.local_point(side, goto.call_args.args[1]))
                self.assertIsNone(self.team.base_fire(r, ctx))
            self.assertGreater(math.dist(*goals), 1.5)
            self.assertGreater(goals[0][1], goals[1][1])
            self.team.leg_memory(ctx.allies[7], obs, ctx.memory)["entry_done"] = True
            fields = {"pitch": 0.05, "move": (0, 0)}
            self.team.posture(ctx.allies[7], ctx, fields)
            self.assertNotIn("posture", fields)
            obs["positions"][ctx.front].update(controller=side, control="temporary")
            self.team.posture(ctx.allies[7], self.team.Context(obs, ctx.state), fields)
            self.assertEqual(fields["posture"], "attack")
            self.assertTrue(fields["posture_enhanced"])

    def test_preloaded_42mm_waits_for_permission_and_respects_the_shield(self):
        for side in ("red", "blue"):
            o = self.obs(side, 125)
            enemy = self.team.other(side)
            front = o["positions"][enemy + "_outpost"]
            front.update(controller=side, control="temporary")
            ctx = self.team.Context(o, {})
            h = ctx.allies[1]
            h.update(launcher="fitted", ammo=28, hp=600, max_hp=600)
            h["x"], h["y"] = self.team.world_point(ctx, (11.45, 5.86))
            self.assertIsNone(self.team.artillery(h, ctx, {}))
            o["teams"][side]["completed_difficulties"] = [1, 2, 3]
            self.assertIsNotNone(self.team.artillery(h, self.team.Context(o, {}), {}))
            h["launcher_interlock"] = True
            self.assertFalse(self.team.artillery(h, self.team.Context(o, {}), {})["fire"])
            front.update(controller=enemy, control="full")
            self.assertIsNone(self.team.artillery(h, self.team.Context(o, {}), {}))

    def test_heavy_carries_on_work_when_a_teammate_can_answer_a_raid(self):
        o = self.obs(time=92)
        o["teams"]["red"]["completed_difficulties"] = [1, 2]
        h = next(r for r in o["robots"] if r["slot"] == 1)
        h.update(x=13.55, y=7.04, carried_units=1, launcher="fitted")
        for r in o["robots"]:
            if r["slot"] in (3, 4, 7):
                r["ammo"] = 90
        o["positions"]["red_base"]["active"] = ["red", "blue"]
        memory = {"production": {"breach_since": 82.0, "waypoint": 12, "payload": True}}
        ctx = self.team.Context(o, memory)
        self.assertIsNotNone(ctx.guard)
        order = self.team.production(h, ctx)
        self.assertFalse(order.get("assembly_cancel"))
        self.assertFalse(memory["production"].get("returning"))
        self.assertNotIn("assembly", order)
        o.update(time=120.1, tick=2402)
        self.assertEqual(self.team.production(h, self.team.Context(o, memory))["assembly"], 3)

    def test_sentry_burst_checks_remaining_quota_and_human_seats(self):
        o = self.obs(time=2.1)
        o["teams"]["red"].update(resources=600, purchased_17=990)
        ctx = self.team.Context(o, {})
        sentry = ctx.allies[7]
        sentry.update(ammo=300, last_raw_zones=["red_base"])
        buy = self.team.allocate_resources(sentry, ctx).get("buy_ammo", {})
        self.assertLessEqual(buy.get("amount", 0), 10)
        self.assertGreaterEqual(ctx.ammo_remaining, 0)
        o["controlled_ids"] = ["3", "7"]
        commands, state = self.team.act(o, None)
        self.assertEqual(set(commands), {"3", "7"})
        self.assertLess(len(json.dumps(state, allow_nan=False)), 256 * 1024)

    def test_road_reverses_after_a_stall_and_resets_on_progress(self):
        for side in ("red", "blue"):
            obs = self.obs(side, 50.0)
            ctx = self.team.Context(obs, {})
            h = ctx.allies[1]
            h["x"], h["y"] = self.team.world_point(ctx, (6.4, 14.6))
            route = {"waypoint": 7, "leg_started": 47.0}
            direction = 1 if side == "red" else -1
            forward = self.team.tech_route(h, ctx, route)
            self.assertGreater(direction * forward["move"][0], 0)
            ctx.time += 1.7
            reverse = self.team.tech_route(h, ctx, route)
            self.assertLess(direction * reverse["move"][0], 0)
            h["x"], h["y"] = self.team.world_point(ctx, (4.58, 13.8))
            ctx.time += 2
            self.assertGreater(direction * self.team.tech_route(h, ctx, route)["move"][0], 0)
            self.assertNotIn("reversing", route)
            self.assertNotIn("returning", route)

    def test_front_does_not_spend_shells_on_a_friendly_rebuild(self):
        o = self.obs(time=220)
        o["teams"]["red"].update(completed_difficulties=[1, 2, 3])
        h = next(r for r in o["robots"] if r["slot"] == 1)
        h.update(x=13.5, y=6.98, launcher="installed", ammo=21)
        o["outposts"]["blue"].update(rotation_stopped=True, owner="red")
        self.assertIsNone(self.team.breach_shot(h, self.team.Context(o, {})))
        o["outposts"]["blue"]["owner"] = "blue"
        self.assertIsNotNone(self.team.breach_shot(h, self.team.Context(o, {})))

    def test_refill_after_a_dropped_gripper_preserves_the_stored_pair(self):
        obs = self.obs(time=78)
        h = next(r for r in obs["robots"] if r["slot"] == 1)
        h.update(x=4.5, y=12.18, carried_units=2, launcher="fitted", weak=True, hp=40)
        mem = {"payload": True, "waypoint": 6, "lost": True}
        ctx = self.team.Context(obs, {"production": mem})
        self.assertIsNotNone(self.team.production(h, ctx))
        self.assertIn("reload", mem)
        self.assertGreater(mem["reload"][0][0], 5.6)
        h.update(x=1.45, y=12.92, weak=False, hp=400)
        mem["reload"] = [(1.45, 12.92)]
        self.team.production(h, ctx)
        self.assertNotIn("payload", mem)
        self.assertNotIn("waypoint", mem)
        self.assertGreater(mem["load_until"], ctx.time)

    def test_heavy_does_not_wait_behind_base_at_sixty_percent_hp(self):
        for team in ("red", "blue"):
            o = self.obs(team, 250)
            h = next(r for r in o["robots"] if r["slot"] == 1)
            h["x"], h["y"] = self.team.local_point(team, (1.05, 7.5))
            h.update(launcher="installed", max_hp=400, hp=240, ammo=0)
            o["teams"][team].update(launcher_unlock_s=220, resources=330)
            c = {"production": {"back": True}, "guard_recover": True}
            ctx = self.team.Context(o, c)
            depart = self.team.heavy_orders(h, ctx)
            sign = 1 if team == "red" else -1
            self.assertGreater(depart["move"][1] * sign, 0.1)
            self.assertIn("service", c)
            h.update(hp=400, last_raw_zones=[team + "_supply"])
            h["x"], h["y"] = self.team.local_point(team, (1.45, 12.84))
            depart = self.team.heavy_orders(h, ctx)
            self.assertNotIn("service", c)
            self.assertFalse(depart["buy_ammo"]["remote"])
            self.assertGreaterEqual(depart["buy_ammo"]["amount"], 10)
            self.assertLess(depart["move"][1] * sign, -0.1)

    def test_42mm_can_engage_from_a_clear_road_without_touching_home(self):
        for team in ("red", "blue"):
            o = self.obs(team, 270)
            enemy = self.team.other(team)
            h = next(r for r in o["robots"] if r["slot"] == 1)
            h["x"], h["y"] = self.team.local_point(team, (8.55, 5.65))
            h.update(launcher="installed", max_heat=300, heat=0, ammo=10, grounded=True)
            o["teams"][team].update(launcher_unlock_s=219)
            o["positions"][enemy + "_outpost"].update(controller=team, control="temporary")
            ctx = self.team.Context(o, {"production": {"back": True}})
            shot = self.team.fire_from_transit(h, ctx)
            self.assertIsNotNone(shot)
            self.assertTrue(shot["brake"])
            self.assertFalse(shot["fire"])
            h.update(aim=shot["aim"], pitch=shot["pitch"])
            self.assertTrue(self.team.fire_from_transit(h, ctx)["fire"])
            h["weak"] = True
            self.assertIsNone(self.team.fire_from_transit(h, ctx))
            h["weak"] = False
            # Keep tracking continuously, with no confirmed damage. A gap
            # of several seconds would be a new sighting, not a failed salvo.
            for _ in range(46):
                ctx.time += 0.1
                order = self.team.fire_from_transit(h, ctx)
            self.assertIsNone(order)

    def test_real_42mm_unlock_rotating_outpost_and_base_salvo(self):
        # No drones, escort or artificial unlocking. The heavy must actually
        # lift protection before it can earn any of the measured base damage.
        with Match(42, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as game:
            state = None
            fitted = unlock = first = None
            damage = outpost = 0
            while game.time < 154 and damage < 600:
                if game.tick % 2 == 0:
                    obs = game.observation("red")
                    obs["controlled_ids"] = ["1"]
                    actions, state = self.team.act(obs, state)
                    self.assertEqual(set(actions), {"1"})
                    if 3 in obs["teams"]["red"]["completed_difficulties"] and unlock is None:
                        unlock = game.time
                    if unlock is None:
                        self.assertFalse(actions["1"].get("fire"))
                frame = game.step({"red": actions, "blue": {}})
                for event in frame["events"]:
                    self.assertNotIn(event["type"], ("invalid_action", "overheat"))
                    if event.get("robot") != "red-1":
                        continue
                    if event["type"] == "launcher_fitted":
                        fitted = event["time"]
                    if event["type"] == "outpost_hit" and event["target_team"] == "blue":
                        outpost += event["damage"]
                    if event["type"] == "base_hit" and event["target_team"] == "blue" and event["damage"] > 0:
                        first = first or event["time"]
                        damage += event["damage"]
            self.assertIsNotNone(fitted)
            self.assertLess(fitted, 17)
            self.assertIsNotNone(unlock)
            self.assertGreaterEqual(unlock, 120)
            self.assertGreaterEqual(outpost, 1000)
            self.assertGreaterEqual(damage, 600)
            self.assertLess(first - unlock, 10)


class AstraBenchmarkTests(unittest.TestCase):
    def test_siege_results_require_both_sides_and_keep_early_finishes(self):
        from scripts.benchmark_astra_siege import summarize

        row = dict(
            seed=15,
            side="red",
            outcome="win",
            reason="base_destroyed",
            time_s=48,
            first={"ground_s": 10},
            kills=2,
            base_damage={slot: 0 for slot in LINEUP},
        )
        other = dict(
            row, side="blue", time_s=146, first={"ground_s": 12, "permission_s": 130, "heavy_s": 132}
        )
        for rows in ([row], [row, row], [row, other, other]):
            with self.assertRaises(ValueError):
                summarize(rows, [15])
        summary = summarize([row, other], [15])
        self.assertEqual(summary["median_time_s"], 97)
        self.assertEqual(summary["permission_games"], 1)
        self.assertEqual(summary["heavy_hit_games"], 1)
        self.assertEqual(summary["median_first_heavy_s"], 132)
        self.assertEqual(summary["median_first_ground_s"], 11)

    def test_crossplay_cannot_count_an_errored_attempt_as_a_win(self):
        from scripts.benchmark_astra_2027 import CROSSPLAY_JOBS, summarize_crossplay

        candidate, _ = load_submission(ASTRA_PATH)
        pairs = json.loads(CROSSPLAY_JOBS.read_text())
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            run = {
                "jobs": [{} for _ in range(2 * len(pairs))],
                "sources": [{"name": ASTRA_KEY, "version": candidate["version"]}],
            }
            (folder / "run.json").write_text(json.dumps(run))
            row = dict(index=0, swapped=False, seed=42, status="policy_error", outcome="win", policy_errors=1)
            (folder / "results.jsonl").write_text(json.dumps(row) + "\n")
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                summarize_crossplay(folder, candidate)
            with self.assertRaisesRegex(ValueError, "version"):
                summarize_crossplay(folder, dict(candidate, version="other"))

    def test_different_seed_sets_do_not_overwrite_the_default_journal(self):
        from scripts.benchmark_astra_2027 import SEEDS, run_directory

        original = run_directory("test", SEEDS, "reference-a")
        self.assertEqual(original, run_directory("test", list(reversed(SEEDS)), "reference-a"))
        self.assertNotEqual(original, run_directory("test", SEEDS, "reference-b"))
        custom = run_directory("test", [122, 509], "reference-a")
        self.assertEqual(custom, run_directory("test", [509, 122], "reference-a"))
        self.assertNotEqual(custom, original)
        self.assertNotEqual(custom, run_directory("test", [122, 884], "reference-a"))

    def test_comparison_requires_both_sides_and_a_single_valid_run_per_side(self):
        from scripts.benchmark_astra_2027 import summarize

        candidate, _ = load_submission(ASTRA_PATH)
        reference = {"name": "selected", "version": "baseline", "hashes": {}}
        team = {"control": 50, "attack_damage": 10, "completed_difficulties": []}
        red = dict(
            seed=17,
            side="red",
            outcome="win",
            time=420,
            reason="timeout",
            valid=True,
            versions={"red": candidate["version"], "blue": "baseline"},
            lineup=LINEUP,
            engine_hash="engine",
            rules_hash="rules",
            sdk_hash="sdk",
            digest="digest",
            native_hardware=False,
            policy_errors=0,
            action_errors=[],
            diagnostics=[],
            events=[],
            decision_ms={},
            candidate=team,
            opponent_final=dict(team, control=12),
        )
        blue = dict(red, side="blue", versions={"blue": candidate["version"], "red": "baseline"})

        def report(*matches):
            data = dict(matches=matches, duration=420, evaluation_host_sha256="host", sandbox="docker")
            return summarize(data, candidate, reference, [17])

        retry = dict(blue, valid=False, policy_errors=1)
        with self.assertRaises(ValueError):
            report(red, retry)
        with self.assertRaises(ValueError):
            report(red, blue, blue)
        with self.assertRaises(ValueError):
            report(red, dict(blue, lineup={**LINEUP, "3": 2731}))
        complete = report(red, retry, blue)
        self.assertEqual(complete["reference"]["submission"], "selected")
        self.assertEqual(complete["protocol"]["sandbox"], "docker")
        self.assertEqual(complete["summary"]["valid_games"], 2)
        self.assertEqual(complete["summary"]["mean_control_margin"], 38)
        self.assertEqual(complete["excluded_attempts"][0]["side"], "blue")


if __name__ == "__main__":
    unittest.main()
