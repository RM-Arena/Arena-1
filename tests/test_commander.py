"""Deterministic scheduling tests for the Astra commander, independent of API latency."""
import asyncio
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

from rmuc_arena.astra_controller import AstraController
from rmuc_arena.commander import astra_commander
from rmuc_arena.commander_api import PlannerError
from rmuc_arena.engine import Match, DT
from rmuc_arena.models import mirrored_lineups


PUSH = {"plan": "压前哨", "orders": {"3": "raid", "4": "outpost", "7": "support"}}
GUARD = {"plan": "回防", "orders": {"3": "auto", "4": "relief", "7": "home"}}


class Session:
    dt = DT

    def __init__(self, opening, ticks, before):
        self.team = opening["team"]
        self.season = opening["season"]
        self.controlled_ids = tuple(opening["controlled_ids"])
        self.opening = opening
        self.ticks = ticks
        self.before = before
        self.actions = {}

    async def observations(self):
        for tick in self.ticks:
            # Run pending planner tasks without tying these tests to machine speed.
            for _ in range(8):
                await asyncio.sleep(0)
            obs = deepcopy(self.opening)
            obs.update(time=tick * DT, tick=tick, remaining=420 - tick * DT)
            if self.before:
                await self.before(obs)
            yield obs

    async def send(self, actions, *, seq, based_on_tick):
        assert seq == based_on_tick and seq not in self.actions
        self.actions[seq] = actions
        return True


class CommanderTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = AstraController()
        with Match(42, 420, "rmuc2027", lineups=mirrored_lineups(cls.template.lineup, "2027")) as game:
            cls.openings = {t: game.observation(t) for t in ("red", "blue")}

    async def play(self, planner, ticks, *, team="red", before=None, **settings):
        session = Session(self.openings[team], ticks, before)
        events = []
        with patch("rmuc_arena.commander.AstraController", return_value=self.template):
            agent = astra_commander(planner, on_event=events.append, **settings)
        await agent.run(session)
        self.assertEqual(list(session.actions), list(ticks))
        self.assertTrue(all(set(actions) == set(session.controlled_ids) for actions in session.actions.values()))
        snapshots = [e["assignments"] for e in events if e["type"] == "tasks"]
        self.assertTrue(snapshots)
        self.assertTrue(all(set(x) == set(session.controlled_ids) for x in snapshots))
        self.assertTrue(all(a != b for a, b in zip(snapshots, snapshots[1:])))
        return session.actions, [e for e in events if e["type"] != "tasks"]

    async def test_opening_then_base_alarm_replans_early_using_only_team_data(self):
        scenes = []

        async def plan(scene):
            scenes.append(scene)
            return GUARD if scene["trigger"] == "base_incursion" else PUSH

        async def alarm(obs):
            obs["messages"] = [{"data": "private-chat"}]
            obs["referee"]["unrelated"] = "private-chat"
            if obs["tick"] >= 8:
                obs["positions"]["blue_base"]["active"] = ["red", "blue"]

        _, events = await self.play(plan, [0, 2, 8, 28, 30, 32, 40], team="blue", before=alarm)
        self.assertEqual([s["trigger"] for s in scenes], ["opening", "base_incursion"])
        self.assertEqual([e["tick"] for e in events if e["type"] == "requested"], [0, 30])
        self.assertEqual([e["tick"] for e in events if e["type"] == "expired"], [8])
        self.assertEqual([e["assignments"]["4"] for e in events if e["type"] == "applied"],
                         ["outpost", "relief"])
        self.assertTrue(all("arena" not in s and "referee" not in s and "seed" not in s for s in scenes))
        self.assertNotIn("private-chat", json.dumps(scenes))
        self.assertTrue(all(r["x"] < 14 for r in scenes[0]["units"] if r["slot"] != 6))
        visible = self.openings["blue"]["enemies"]
        self.assertEqual([(r["slot"], r["x"], r["y"]) for r in scenes[0]["visible_enemies"]],
                         [(r["slot"], round(28 - r["x"], 1), round(15 - r["y"], 1)) for r in visible])

    async def test_inflight_planning_does_not_block_script_or_spawn_a_backlog(self):
        started, ended = asyncio.Event(), asyncio.Event()

        async def wait(scene):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                ended.set()

        actions, events = await self.play(wait, [0, 2, 4, 60, 120, 240], interval_s=.5)
        self.assertTrue(started.is_set() and ended.is_set())
        self.assertEqual([e["type"] for e in events], ["requested", "cancelled"])
        self.assertEqual(actions[0]["3"]["profile"]["weapon"], "burst")

    async def test_late_or_invalidated_plans_are_not_applied(self):
        async def push(scene):
            return PUSH

        async def shield(obs):
            if obs["tick"]:
                obs["positions"]["red_outpost"]["control"] = "temporary"

        for hook, tick, reason in [(shield, 2, "base_protection_changed"), (None, 122, "age")]:
            with self.subTest(reason=reason):
                _, events = await self.play(push, [0, tick], before=hook, max_calls=1)
                self.assertEqual([e["type"] for e in events], ["requested", "stale"])
                self.assertEqual(events[-1]["reason"], reason)

    async def test_damage_refresh_does_not_starve_orders_and_budget_expires_to_script(self):
        async def damage(obs):
            obs["bases"]["red"]["hp"] -= 700 * min(obs["tick"] // 2, 2)

        async def push(scene):
            return PUSH

        _, events = await self.play(push, [0, 2, 30, 32, 240, 260], before=damage, max_calls=2)
        self.assertEqual([e["trigger"] for e in events if e["type"] == "requested"], ["opening", "base_damage"])
        self.assertEqual([e["tick"] for e in events if e["type"] == "applied"], [2, 32])
        self.assertEqual(events[-1]["type"], "expired")
        self.assertEqual(events[-1]["reason"], "lifetime")

    async def test_malformed_orders_and_auth_failure_restore_script_and_stop_retries(self):
        calls = []

        async def bad(scene):
            calls.append(scene)
            if len(calls) == 1:
                return {"plan": "test", "orders": {"3": {"fire": True}}}
            raise PlannerError("http_401", retryable=False)

        ticks = [0, 2, 10, 12, 14, 100, 200]
        actions, events = await self.play(bad, ticks, interval_s=.5)
        self.assertEqual([s["tick"] for s in calls], [0, 12])
        self.assertEqual([e["error"] for e in events if e["type"] == "failed"], ["invalid_orders", "http_401"])
        script = self.template.fresh()
        for tick in ticks:
            obs = deepcopy(self.openings["red"])
            obs.update(time=tick*DT, tick=tick, remaining=420 - tick*DT)
            self.assertEqual(actions[tick], script.act(obs))

    async def test_timeout_recovery_and_no_provider_details_in_log(self):
        async def wait_once(obs):
            if obs["tick"] == 2:
                await asyncio.sleep(.15)

        async def plan(scene):
            if scene["tick"] == 0:
                await asyncio.sleep(60)
            if scene["tick"] == 12:
                raise RuntimeError("private-token")
            return GUARD

        _, events = await self.play(plan, [0, 2, 12, 14, 34, 36], before=wait_once,
                                    interval_s=.5, timeout_s=.1)
        self.assertEqual([e["error"] for e in events if e["type"] == "failed"], ["timeout", "planner_error"])
        self.assertNotIn("private-token", json.dumps(events))
        self.assertEqual(events[-1]["orders"], GUARD["orders"])

    async def test_two_clocks_with_trends_and_revisions_reject_superseded_orders(self):
        reports, scenes = [], []

        async def strategy(report):
            reports.append(report)
            goal = "control" if not report["global_plan"] else "defend"
            return dict(plan="保护前哨" if goal == "control" else "全队回防", objective=goal, risk="balanced")

        async def tactics(scene):
            scenes.append(scene)
            brief = scene["global_plan"]
            return GUARD if brief and brief["objective"] == "defend" else PUSH

        async def damage(obs):
            obs["bases"]["red"]["hp"] -= obs["tick"]
            obs["teams"]["blue"]["attack_damage"] += obs["tick"]

        _, events = await self.play(tactics, range(0, 72, 2), before=damage, interval_s=.5, max_calls=6,
                                    strategy_planner=strategy, strategy_interval_s=1.5, strategy_max_calls=2)
        self.assertEqual([r["tick"] for r in reports], [0, 30])
        self.assertEqual([s["tick"] for s in scenes], [0, 10, 20, 30, 40, 50])
        self.assertIsNone(reports[0]["trend"])
        self.assertEqual(reports[1]["trend"]["own"]["base_loss"], 30)
        self.assertEqual(reports[1]["trend"]["enemy"]["damage_dealt"], 30)
        self.assertEqual(reports[1]["previous_orders"], PUSH["orders"])
        self.assertEqual([s["global_plan"] and s["global_plan"]["revision"] for s in scenes],
                         [None, 1, 1, 1, 2, 2])
        self.assertEqual(scenes[4]["trigger"], "strategy_updated")
        self.assertEqual([e["reason"] for e in events if e["type"] == "stale"], ["strategy_updated"] * 2)
        orders = [(e["strategy_revision"], e["orders"]) for e in events
                  if e["type"] == "applied" and e.get("layer") != "strategy"]
        self.assertEqual(orders, [(1, PUSH["orders"])] * 2 + [(2, GUARD["orders"])] * 2)

    async def test_slow_strategist_never_blocks_tactical_orders_and_is_cancelled(self):
        stopped = asyncio.Event()

        async def strategy(scene):
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()

        async def tactics(scene):
            self.assertIsNone(scene["global_plan"])
            return PUSH

        _, events = await self.play(tactics, [0, 2, 10, 12, 40, 42], interval_s=.5,
                                    strategy_planner=strategy, strategy_interval_s=1)
        self.assertTrue(stopped.is_set())
        self.assertEqual([e["type"] for e in events if e.get("layer") == "strategy"],
                         ["requested", "cancelled"])
        self.assertEqual(sum(e["type"] == "applied" for e in events), 3)

    async def test_strategy_cannot_submit_slot_actions_and_tactics_recover_from_failure(self):
        async def strategy(scene):
            if scene["tick"] == 0:
                return PUSH
            return dict(plan="转守", objective="recover", risk="cautious")

        async def tactics(scene):
            if scene["tick"] == 0:
                raise PlannerError("timeout")
            return GUARD if scene["global_plan"] else PUSH

        _, events = await self.play(tactics, range(0, 52, 2), interval_s=.5,
                                    strategy_planner=strategy, strategy_interval_s=1)
        self.assertEqual({e["error"] for e in events if e["type"] == "failed"}, {"invalid_plan", "timeout"})
        self.assertTrue(any(e.get("orders") == PUSH["orders"] for e in events))
        self.assertTrue(any(e.get("orders") == GUARD["orders"] and e["strategy_revision"] == 1 for e in events))

    async def test_no_stale_strategy_after_lifetime_or_siege_window_closes(self):
        async def strategy(scene):
            return dict(plan="进攻", objective="siege", risk="aggressive")

        async def tactics(scene):
            return PUSH

        async def restore(obs):
            if not obs["tick"]:
                obs["positions"]["blue_outpost"]["control"] = "temporary"

        _, events = await self.play(tactics, [0, 2, 10], before=restore, interval_s=.5,
                                    strategy_planner=strategy, strategy_interval_s=1)
        self.assertTrue(any(e.get("layer") == "strategy" and e["type"] == "stale" and
                            e["reason"] == "base_protection_changed" for e in events))
        _, events = await self.play(tactics, [0, 2, 10, 12, 150], interval_s=.5,
                                    strategy_planner=strategy, strategy_interval_s=1, strategy_max_calls=1)
        self.assertTrue(any(e.get("layer") == "strategy" and e["type"] == "expired" for e in events))

    def test_invalid_planning_budgets_rejected_before_match(self):
        for invalid in ({"interval_s": float("nan")}, {"timeout_s": 0}, {"max_calls": 0}, {"max_calls": True}):
            with self.subTest(**invalid), self.assertRaises(ValueError):
                astra_commander(lambda scene: None, **invalid)
        for invalid in ({"strategy_interval_s": 4}, {"strategy_interval_s": 121}, {"strategy_max_calls": 0}):
            with self.subTest(**invalid), self.assertRaises(ValueError):
                astra_commander(lambda scene: None, strategy_planner=lambda scene: None, **invalid)
