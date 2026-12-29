"""Tick-zero practice, review, and next-match isolation. No network traffic."""
import asyncio
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from pydantic import ValidationError

from rmuc_arena.commander_api import ChatPlanner, OPENAI_BASE_URL, PlannerError
from rmuc_arena.desktop_commander import CommanderSettings
from rmuc_arena.learning import Learning, MAX_LESSONS, memory_path
from rmuc_arena.replays import verify_replay
from rmuc_arena.server import create_app
from rmuc_arena.strategy_sources import ASTRA_KEY


def config(**values):
    return {**dict(mode="realtime", base_url=OPENAI_BASE_URL, model="gpt-6-luna",
                   plan_interval=.3, max_calls=1, plan_timeout=2,
                   practice_seconds=1, practice_max_calls=2), **values}


class LearningTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.data = self.root / "data"
        self.scenes, self.reviews, self.strategic = [], [], []

        async def stream(planner, client, prompt, scene, image=None):
            self.scenes.append(scene)
            for slot in scene["slots"]:
                yield slot + (" 170 36 16 push\n" if slot == "6" else " 9 0 0 0 - push\n")

        async def debrief(planner, scene):
            self.reviews.append(scene)
            slot = next(iter(scene["report"]["slots"]))
            return dict(lessons=[1], adjustment=dict(slot=int(slot), when="opening",
                                                    x=36 if scene["phase"]=="practice" else 39, y=42))

        async def strategy(planner, scene):
            self.strategic.append(scene)
            return dict(plan="保持阵型", objective="control", risk="balanced")

        for mock in (patch.dict(os.environ, {"OPENAI_API_KEY": "private-test-token"}),
                     patch.object(ChatPlanner, "stream_actions", stream),
                     patch.object(ChatPlanner, "review", debrief),
                     patch.object(ChatPlanner, "__call__", strategy)):
            mock.start()
            self.addCleanup(mock.stop)
        self.connect()

    def connect(self):
        app = create_app("trusted-local", self.root / "submissions", self.data,
                         test_mode=True, workspace_registry=self.root / "workspaces.json")
        self.service = app.state.arena
        self.addCleanup(self.service.shutdown)
        self.client = TestClient(app)

    def start(self, red, blue=None):
        teams = {"red": red}
        if blue:
            teams["blue"] = blue
        res = self.client.post("/api/start", json=dict(commanders=teams, seed=7,
                                                        duration=1, blue=ASTRA_KEY))
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["match_id"]

    def finish(self, mid):
        # Includes cold startup of two separate simulators and strategy
        # workers. Use simulation ticks, not CI host speed, for timing checks.
        self.service.thread.join(30)
        self.assertFalse(self.service.busy)
        self.assertIsNone(self.service.error)
        path = self.service.store.replay_path(mid)
        replay = json.loads(path.read_text())
        if replay["result"]["reason"] != "stopped":
            self.assertEqual(verify_replay(path)["verified_ticks"], 20)
        self.assertEqual(replay["result"]["policy_errors"], 0)
        self.assertNotIn("private-test-token", json.dumps(replay))
        self.assertEqual(self.service.store.leaderboard(), [])
        return replay["metadata"]["commanders"]

    def test_persistence_and_frozen_replay_across_restart(self):
        cfg = config(persistent_memory=True)
        first = self.finish(self.start(cfg))["red"]
        learn = first["learning"]
        self.assertEqual((learn["calls"], learn["review_calls"], first["calls"]), (2, 2, 1))
        self.assertEqual([s.get("phase") for s in self.scenes], ["practice", "practice", None])
        self.assertEqual(self.scenes[-1]["lessons"], learn["lessons"])
        self.assertTrue(any("36，42" in s for s in learn["lessons"]))
        self.assertFalse(any("39，42" in s for s in learn["lessons"]))
        self.assertTrue(any("39，42" in s for s in learn["post_match"]))
        self.assertEqual([s["phase"] for s in self.reviews], ["practice", "match"])
        self.assertEqual(self.reviews[-1]["previous"], learn["lessons"])
        self.assertEqual(self.reviews[-1]["report"]["opening"]["tick"], 0)
        self.assertGreater(learn["saved"], 0)
        self.assertEqual(learn["loaded"], 0)
        self.service.shutdown()
        self.connect()
        cfg.update(practice_seconds=0)
        second = self.finish(self.start(cfg))["red"]["learning"]
        self.assertEqual((second["loaded"], second["calls"], second["review_calls"]), (learn["saved"], 0, 1))
        self.assertEqual(self.scenes[-1]["lessons"], second["lessons"])
        self.assertTrue(any("39，42" in s for s in second["lessons"]))
        self.assertLessEqual(second["saved"], MAX_LESSONS)
        location = memory_path(self.data, "red", CommanderSettings(**cfg))
        raw = location.read_text()
        for private in ("private-test-token", OPENAI_BASE_URL, "prompt", "report"):
            self.assertNotIn(private, raw)
        off = self.finish(self.start(config(practice_seconds=0)))["red"]
        self.assertNotIn("learning", off)
        self.assertNotIn("lessons", self.scenes[-1])
        self.assertEqual(location.read_text(), raw)
        for team, removed in (("blue", False), ("red", True), ("red", False)):
            res = self.client.post("/api/commander/memory/clear", json={"team":team,"commander":cfg})
            self.assertEqual(res.json(), {"removed":removed})
        self.assertFalse(location.exists())

    def test_both_teams_practice_independently_and_multi_only_sees_own_tips(self):
        multi = config(mode="multi", max_calls=5, practice_max_calls=5)
        hybrid = config(mode="hybrid", model_slots=[4, 7],
                        strategy=dict(model="gpt-6.2-sol", plan_interval=5, max_calls=1))
        teams = self.finish(self.start(multi, hybrid))
        self.assertEqual(len(self.strategic), 1)  # formal match only
        self.assertEqual(teams["red"]["learning"]["review_calls"], 5)
        self.assertEqual(teams["blue"]["learning"]["review_calls"], 1)
        self.assertEqual(len(self.reviews), 6)
        self.assertEqual(teams["red"]["calls"], 5)
        self.assertEqual(teams["blue"]["calls"], 1)
        for scene in self.scenes:
            if "phase" in scene:
                self.assertNotIn("lessons", scene)
                self.assertIsNone(scene.get("global_plan"))
            else:
                tips = scene["lessons"]
                self.assertIn(f'{scene["slots"][0]} 号开局时可尝试途经（36，42）分米。', tips)
                self.assertEqual(len(tips), 2)
        self.assertFalse((self.data / "commander-memory").exists())

    def test_pause_stop_and_bounds(self):
        cfg = config(persistent_memory=True, practice_seconds=60, practice_max_calls=50)
        mid = self.start(cfg)
        deadline = time.monotonic()+6
        while not self.scenes and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(self.scenes)
        self.service.control({"command":"pause"})
        time.sleep(.2)
        state = self.service.state()
        self.assertEqual(state["frame"]["tick"], 0)
        self.assertIsNone(state["prematch"])
        before = state["metadata"]["commanders"]["red"]
        self.assertEqual(before["calls"], 0)
        self.assertEqual(before["learning"]["phase"], "practice")
        time.sleep(.3)
        self.assertEqual(before["learning"]["elapsed"],
                         self.service.state()["metadata"]["commanders"]["red"]["learning"]["elapsed"])
        res = self.client.post("/api/commander/memory/clear", json=dict(team="red", commander=cfg))
        self.assertEqual(res.status_code, 409)
        self.service.control({"command":"stop"})
        self.assertEqual(self.finish(mid)["red"]["learning"]["phase"], "stopped")
        self.assertFalse(self.reviews)
        self.assertFalse((self.data / "commander-memory").exists())

    def test_stop_during_review_and_review_fallback(self):
        started, cancelled = threading.Event(), threading.Event()
        async def slow(planner, scene):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()
        with patch.object(ChatPlanner, "review", slow):
            mid = self.start(config(plan_timeout=30, persistent_memory=True))
            self.assertTrue(started.wait(6))
            self.service.control({"command":"stop"})
            self.assertEqual(self.finish(mid)["red"]["learning"]["phase"], "stopped")
            self.assertTrue(cancelled.is_set())
        self.assertFalse((self.data / "commander-memory").exists())
        with patch.object(ChatPlanner, "review", side_effect=ValueError("private-test-token")):
            data = self.finish(self.start(config()))["red"]["learning"]
        self.assertIn("本地统计", data["warning"])
        self.assertTrue(data["lessons"])
        self.assertEqual(self.scenes[-1]["lessons"], data["lessons"])

    def test_memory_scope_corruption_and_request_validation(self):
        cfg = config(persistent_memory=True)
        profile = Learning(CommanderSettings(**cfg), "red", self.data)
        for changes in (dict(sensor="vision"), dict(mode="multi", max_calls=5, practice_max_calls=5),
                        dict(model="gpt-6.1-terra"), dict(base_url="https://elsewhere.invalid")):
            self.assertNotEqual(profile.path, memory_path(self.data,"red",CommanderSettings(**{**cfg,**changes})))
        self.assertEqual(profile.path, memory_path(self.data, "red", CommanderSettings(**cfg, api_key="other")))
        profile.path.parent.mkdir()
        profile.path.write_text(json.dumps({"version":1,"lessons":{"team":["untrusted response"]}}))
        profile.load()
        self.assertEqual(profile.snapshot()["lessons"], [])
        self.assertIn("warning", profile.snapshot())
        for values in (dict(practice_seconds=301), dict(practice_seconds=-1), dict(practice_seconds=True),
                       dict(mode=None), dict(practice_max_calls=0), dict(persistent_memory="false"),
                       dict(mode="multi", max_calls=5, practice_max_calls=4)):
            with self.assertRaises(ValidationError):
                CommanderSettings(**config(**values))
        path = "/api/commander/memory/clear"
        payload = dict(team="red", commander=cfg)
        for headers in ({"origin":"http://127.0.0.1:5173"}, {"sec-fetch-site":"cross-site"}):
            self.assertEqual(self.client.post(path, json=payload, headers=headers).status_code, 403)
        cfg.update(practice_seconds=-5, api_key="private-test-token")
        result = self.client.post(path, json=payload)
        self.assertEqual(result.status_code, 422)
        self.assertNotIn("private-test-token", result.text)
        self.assertTrue(profile.path.exists())

    def test_drain_grace_only_for_applied_actions(self):
        for moved in (False, True):
            session = Learning(CommanderSettings(**config()), "red", self.data)
            session.record(dict(type="requested", tick=0, last_request=True))
            self.assertFalse(session.drained(1))
            if moved:
                session.record(dict(type="applied", tick=2))
            session.record(dict(type="completed", tick=2))
            self.assertEqual(session.drained(2), not moved)
            self.assertTrue(session.drained(52))

    def test_failed_practice_does_not_replace_memory_or_charge_reviews(self):
        async def invalid(planner, *args):
            raise PlannerError("http_401", retryable=False)
            yield  # async generator

        with patch.object(ChatPlanner, "stream_actions", invalid):
            red = self.finish(self.start(config(practice_seconds=60, persistent_memory=True)))["red"]
        learning = red["learning"]
        self.assertLess(learning["elapsed"], 60)
        self.assertEqual((learning["calls"], red["calls"]), (1, 1))
        self.assertEqual(learning["review_calls"], 0)
        self.assertFalse(learning["lessons"])
        self.assertIn("认证", learning["warning"])
        self.assertFalse((self.data / "commander-memory").exists())
