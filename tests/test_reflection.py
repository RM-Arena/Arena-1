"""Exercise debriefing with real game observations and zero network requests."""
import asyncio
import json
import os
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from rmuc_arena.commander_api import ChatPlanner, OPENAI_BASE_URL
from rmuc_arena.engine import Match
from rmuc_arena.realtime_codec import decode
from rmuc_arena.reflection import REVIEW_PROMPT, Trace, review, valid_lesson


class ReflectionTests(unittest.IsolatedAsyncioTestCase):
    def ground(self):
        with Match(map_name="rmuc2027") as game:
            obs = game.observation("red", [3])
        trace = Trace("red", ("3",))
        obs["messages"] = [{"data": "private-text"}]
        obs["referee"]["unpublished"] = {"x": "private-text"}
        obs["enemies"] = [{"x": "private-text"}]
        mine = next(r for r in obs["robots"] if r["slot"] == 3)
        mine.update(ammo=0, hp=200, x=4, y=5)
        trace.observe(obs)
        trace.applied(0, "3", {"move":[1, 0], "fire":True, "messages":["private-text"]}, 500)
        trace.applied(0, "7", {"move":[0, 0]}, 400)
        obs["tick"] = 10
        mine.update(hp=140, ammo=40)
        trace.observe(obs)
        trace.applied(10, "3", {"move":[0, 1]}, 100)
        obs["tick"] = 20
        mine.update(damage=23, x=7)
        obs["teams"]["red"]["control"] = 5
        trace.observe(obs)
        return trace

    def test_only_controlled_numeric_evidence_is_retained(self):
        trace = self.ground()
        report = trace.report()
        self.assertEqual(trace.count, 2)
        self.assertNotIn("private-text", json.dumps(report))
        self.assertEqual(list(report["slots"]), ["3"])
        self.assertEqual(report["mean_latency_ms"], 300)
        self.assertEqual(report["last"]["control"][0], 5)
        row = report["slots"]["3"]
        self.assertEqual(row["stalled_at"], [40, 50])
        self.assertEqual(row["last"]["damage"], 23)
        self.assertEqual(row["peak_loss"], 60)
        self.assertEqual(row["empty_fires"], 1)
        self.assertEqual(row["max_x"], 70)
        self.assertTrue(all(valid_lesson(t) for t in trace.choices()))
        self.assertTrue(any("300 毫秒" in t for t in trace.choices()))

    def test_blue_drone_waypoints_are_team_relative_and_report_size_is_bounded(self):
        with Match(map_name="rmuc2027") as game:
            obs = game.observation("blue", [6])
        trace = Trace("blue", ("6",))
        _, action, _ = decode("6 170 36 16 push", ("6",), "blue", ("1", "2"))
        for tick in range(0, 8400, 2):
            obs["tick"] = tick
            trace.observe(obs)
            trace.applied(tick, "6", action, 430)
        self.assertEqual(trace.count, 4200)
        self.assertLess(len(json.dumps(trace.report())), 1200)
        self.assertIn("（170，36，16）", trace.choices()[0])
        self.assertTrue(valid_lesson(trace.choices()[0]))

    async def test_review_uses_chat_planner_for_one_selection_and_one_new_waypoint(self):
        requested = []
        def respond(request):
            body = json.loads(request.content)
            requested.append(body)
            answer = {"lessons":[2, 1, 3], "adjustment":{"slot":3, "when":"blocked", "x":78, "y":46}}
            return httpx.Response(200, json={"choices":[{"message":{"content":json.dumps(answer)}}]})

        with patch.dict(os.environ, {"OPENAI_API_KEY":"fixture-key"}, clear=True):
            planner = ChatPlanner("gpt-6-luna", base_url=OPENAI_BASE_URL, transport=httpx.MockTransport(respond))
        trace = self.ground()
        tips, ok = await review(planner, trace, ["private-text", trace.choices()[0]], "practice", 1)
        self.assertTrue(ok)
        self.assertEqual(len(requested), 1)
        body, = requested
        self.assertEqual(body["messages"][0]["content"], REVIEW_PROMPT)
        self.assertEqual(json.loads(body["messages"][1]["content"])["phase"], "practice")
        self.assertNotIn("private-text", json.dumps(body))
        self.assertNotIn("fixture-key", json.dumps(body))
        self.assertEqual(tips[:2], trace.choices()[1::-1])
        self.assertEqual(tips[2], "3 号遇阻时可尝试途经（78，46）分米。")
        self.assertTrue(all(valid_lesson(t) for t in tips))

    async def test_malformed_replies_use_measured_local_tips_only(self):
        trace = self.ground()
        adjustment = dict(slot=3, when="blocked", x=2, y=4)
        bad = [None, [], {}, {"lessons":["private-text"]}, {"lessons":[0]}, {"lessons":[900]},
               {"lessons":[True]}, {"lessons":[1,1]}, {"lessons":[1], "extra":"private-text"}]
        for change in (dict(slot=6), dict(x=281), dict(y=151), dict(when="private-text"),
                       dict(x=-1), dict(x=True), dict(when={}), dict(extra="private-text")):
            bad.append(dict(lessons=[1], adjustment={**adjustment, **change}))
        for reply in bad:
            with self.subTest(reply=reply):
                planner = AsyncMock()
                planner.review.return_value = reply
                self.assertEqual(await review(planner, trace, [], "match", 1), (trace.choices()[:3], False))
                planner.review.assert_awaited_once()
        for unsafe in ("private-text", None, "3 号遇阻时可尝试途经（281，0）分米。", trace.choices()[0]+"\n"):
            self.assertFalse(valid_lesson(unsafe))

    async def test_empty_trace_and_timeout(self):
        planner = AsyncMock()
        self.assertEqual(await review(planner, Trace("red", ("3",)), [], "practice", 1), ([], False))
        planner.review.assert_not_awaited()
        trace = self.ground()
        planner.review.return_value = {"lessons":[1]}
        self.assertEqual(await review(planner, trace, [], "match", 1), (trace.choices()[:1], True))

        async def wait(_):
            await asyncio.Event().wait()
        planner.review.side_effect = wait
        self.assertEqual(await review(planner, trace, [], "match", .01), (trace.choices()[:3], False))
        planner.review.side_effect = asyncio.CancelledError
        with self.assertRaises(asyncio.CancelledError):
            await review(planner, trace, [], "practice", 1)
