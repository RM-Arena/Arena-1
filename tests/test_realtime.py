"""Check protocol isolation, real-time scheduling and execution without a model account."""
import asyncio
import base64
from contextlib import asynccontextmanager
from copy import deepcopy
import json
import math
import unittest
from unittest.mock import patch
import zlib

from rmuc_arena.astra_controller import AstraController
from rmuc_arena.combat import Harness
from rmuc_arena.combat_vision import FieldCamera
from rmuc_arena.commander_api import PlannerError
from rmuc_arena.engine import Match
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.realtime import realtime_commander, ROSTER
from rmuc_arena.realtime_codec import CompactState, Lines, decode, prompt_for
from rmuc_arena.runner import Battle
from tests.test_commander import Session


class CodecTests(unittest.TestCase):
    def test_fragmented_rows_apply_once_and_reject_unknown_slots_or_partial_input(self):
        parser = Lines(("3", "4"), "red", ())
        self.assertFalse(list(parser.feed("3 0 9 90")))
        first, = parser.feed(" 0 fj push\n4 -")
        self.assertEqual(first[0], "3")
        self.assertEqual(first[1]["move"], [0, 1])
        self.assertEqual(first[1]["jump"], 1)
        self.assertTrue(first[1]["fire"])
        self.assertEqual(first[2], "push")
        other, = parser.feed("9 0 -90 0 - -\n3 9 9 90 0 - -\n7 0 9 0 0 - help\n")
        self.assertEqual(other[0], "4")
        self.assertEqual(parser.rejected, ["duplicate_slot", "invalid_action"])
        self.assertFalse(list(parser.feed("4 9", final=True)))
        self.assertEqual(parser.rejected[-1], "invalid_action")

    def test_coordinates_drones_and_fixed_control_vocabulary(self):
        drone_ids = ("1", "2", "3")
        for team, sign in (("red", 1), ("blue", -1)):
            slot, action, signal = decode("3 9 0 0 2 b", ("3",), team, ())
            self.assertEqual(slot, "3")
            self.assertIsNone(signal)
            self.assertEqual(action["move"], [sign, 0])
            self.assertEqual(math.copysign(1, action["move"][1]), 1)
            self.assertAlmostEqual(math.cos(action["aim"]), sign)
            self.assertEqual(action["buy_ammo"]["amount"], 50)
            _, action, _ = decode("6 170 36 16 hold", ("6",), team, drone_ids)
            self.assertEqual(tuple(action["drones"]), drone_ids)
            xyz = action["drones"]["2"]["goto"]
            self.assertEqual(xyz, [17, 3.6, 1.6] if sign == 1 else [11, 11.4, 1.6])
        for line in ("3 9 0 0 56 f -", "3 10 0 0 0 f -", "3 nan 0 0 0 - -", "1 1 0 0 0 j -",
                     "3 9 0 0 0 i -", "3 0 0 181 0 f -", "3 9 1 90 0 - arbitrary_text",
                     "6 181 25 23 push", "8 1 0 0 0 - -", "6 1 25 1 hold", "6 dock extra push"):
            with self.subTest(line=line), self.assertRaises(PlannerError):
                decode(line, ROSTER, "red", drone_ids)
        self.assertNotIn("6 170", prompt_for(("1",), "multi", False))

    def test_vision_is_a_real_png_with_rotated_team_view_and_no_hidden_contacts(self):
        with Match(map_name="rmuc2027") as game:
            obs = game.observation("red", [3])
        obs["arena"]["obstacles"] = [dict(x=1, y=2, w=4, h=1, rotation=0)]
        camera = FieldCamera(obs)
        # Wall coordinates are minimum corners, not centres.
        self.assertEqual(camera.background[(269 - 2*18)*505 + 18 + 1], 2)
        self.assertEqual(camera.background[(269 - 2*18)*505 + 90 + 1], 2)
        original = camera.render(obs, ["3"])
        image = base64.b64decode(original.split(",")[1])
        self.assertEqual(image[:8], b"\x89PNG\r\n\x1a\n")
        start = image.index(b"IDAT") + 4
        self.assertEqual(len(zlib.decompress(image[start:])), 505 * 270)
        obs["referee"]["unpublished"] = {"enemies": [{"x": 14}]}
        self.assertEqual(camera.render(obs, ["3"]), original)
        obs["enemy_drones"] = [{"x": 6, "y": 6, "z": 1}]
        self.assertNotEqual(camera.render(obs, ["3"]), original)
        self.assertEqual(camera.xy({"x": 5, "y": 5}), FieldCamera(dict(obs, team="blue")).xy({"x": 23, "y": 10}))

    def test_compaction_strips_geometry_logs_and_arbitrary_teammate_content(self):
        with Match(map_name="rmuc2027") as game:
            obs = game.observation("red", [3])
        state = CompactState()
        obs["messages"] = [dict(data=data, tick=0, **{"from":"red-4"})
                           for data in ("hold", {"private-chat": "x"}, "private-chat")]
        state.update(obs)
        plain = state.scene(obs, ("3",), False)
        vision = state.scene(obs, ("3",), True)
        self.assertEqual(plain["radio"], [["4", "hold", 0]])
        self.assertNotIn("private-chat", json.dumps(plain))
        self.assertNotIn("arena", plain)
        self.assertLess(len(json.dumps(plain)), len(json.dumps(obs)) // 10)
        self.assertTrue(all(len(row) == 5 for row in vision["own"]))
        self.assertTrue(all(len(row) == 2 for row in vision["foes"]))
        state.update(dict(obs, messages=[], tick=130))
        self.assertNotIn("radio",state.scene(obs,("3",),False))


class Stream:
    def __init__(self, generator):
        self.generate = generator
        self.scenes = []

    @asynccontextmanager
    async def stream_client(self):
        yield self

    async def stream_actions(self, client, prompt, scene, image=None):
        self.scenes.append(scene)
        async for part in self.generate(scene):
            yield part


class StreamingTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = AstraController()
        with Match(map_name="rmuc2027", lineups=mirrored_lineups(cls.template.lineup, "2027")) as game:
            cls.opening = game.observation("red")
            cls.private = {s: game.observation("red", [int(s)]) for s in ROSTER}

    async def play(self, gen, ticks, hook=None, slot=None, **options):
        session = Session(self.private[slot] if slot else self.opening, ticks, hook)
        planner = Stream(gen)
        events = []
        with patch("rmuc_arena.realtime.AstraController", return_value=self.template) as script:
            agent = realtime_commander(planner, on_event=events.append, **options)
            await agent.run(session)
            self.assertEqual(script.called,options.get("mode")=="hybrid")
        self.assertEqual(list(session.actions),list(ticks))
        return session.actions, events, planner.scenes

    async def test_incremental_emission_before_eof_and_no_repeated_impulses(self):
        gate = asyncio.Event()
        async def gen(scene):
            yield "3 9 0 0 4 fb push\n4 0"
            await gate.wait()
            yield " 0 0 0 - hold"

        async def hook(obs):
            if obs["tick"] == 4:
                gate.set()
        actions, events, scenes = await self.play(gen,[0,2,4,6,8,42,48],hook,max_calls=1)
        self.assertTrue(actions[0]["3"]["brake"])
        self.assertTrue(actions[2]["3"]["fire"])
        self.assertIn("buy_ammo",actions[2]["3"])
        self.assertNotIn("buy_ammo",actions[4]["3"])
        self.assertNotIn("fire",actions[4]["3"])
        self.assertEqual(actions[4]["3"]["move"],[1,0])
        self.assertTrue(actions[42]["3"]["brake"])
        self.assertEqual([e["tick"] for e in events if e["type"]=="applied"],[2,6])
        self.assertEqual(next(e["commands"] for e in events if e["type"]=="completed"),2)
        self.assertEqual(len(scenes),1)

    async def test_overlapping_requests_drop_old_motion_even_after_newer_command_expired(self):
        gate = asyncio.Event()
        async def gen(scene):
            if not scene["tick"]:
                await gate.wait()
                yield "3 -9 0 0 2 f -\n"
            else:
                yield "3 9 0 0 2 - hold\n"
        async def hook(obs):
            if obs["tick"] == 16:
                gate.set()
        a,events,scenes = await self.play(gen,[0,2,4,14,16,18,20],hook,interval_s=.1,max_calls=2)
        self.assertEqual([s["tick"] for s in scenes],[0,2])
        self.assertEqual(a[4]["3"]["move"],[1,0])
        self.assertTrue(a[18]["3"]["brake"])
        self.assertEqual([e["reason"] for e in events if e["type"]=="stale"],["superseded"])

    async def test_obsolete_jobs_release_both_slots_and_cancel_on_close(self):
        stopped=[]
        async def gen(scene):
            try:
                await asyncio.Event().wait()
                yield ""
            finally:
                stopped.append(scene["tick"])
        _,events,scenes=await self.play(gen,[0,2,4,8,80,84,86,88,90,92],interval_s=.1,max_calls=4,timeout_s=30)
        self.assertEqual(len(scenes),4)
        self.assertCountEqual(stopped,[s["tick"] for s in scenes])
        self.assertEqual(sum(e["type"]=="cancelled" for e in events),4)

    async def test_private_agent_control_and_budget_split(self):
        async def gen(scene):
            slot=scene["slots"][0]
            yield "6 dock push\n" if slot=="6" else f"{slot} 9 0 0 0 - help\n"
        calls=[]
        for slot in ROSTER:
            a,_,scenes=await self.play(gen,[0,2,4,6,8],slot=slot,mode="multi",interval_s=.1,max_calls=7)
            calls.append(len(scenes))
            self.assertEqual(list(a[2]),[slot])
            self.assertEqual(scenes[0]["slots"],[slot])
            self.assertEqual(scenes[0]["last"],[])
            self.assertTrue(a[2][slot]["messages"])
            self.assertNotIn("messages",a[6][slot])
        self.assertEqual(calls,[2,2,1,1,1])

    async def test_hybrid_late_revision_does_not_overwrite_script_and_expiry_hands_back(self):
        async def plan(scene):
            return {"objective":"control","risk":"balanced","plan":"保住前哨"}
        async def gen(scene):
            yield "3 9 0 90 5 - push\n4 0 0 0 0 f -\n"
        ticks=[0,2,4,6,8,16,18]
        actions,events,scenes=await self.play(gen,ticks,mode="hybrid",model_slots=[3],
                                               interval_s=.1,max_calls=2,strategy_planner=plan)
        self.assertEqual(scenes[1]["global_plan"]["revision"],1)
        self.assertTrue(any(e["type"]=="stale" and e["reason"]=="strategy_updated" for e in events))
        self.assertEqual([e["slot"] for e in events if e["type"]=="applied" and e.get("layer")!="strategy"],["3"])
        self.assertAlmostEqual(actions[4]["3"]["aim"],math.pi/2)
        baseline=self.template.fresh()
        for tick in ticks:
            o=deepcopy(self.opening)
            o.update(tick=tick,time=tick*.05,remaining=420-tick*.05)
            expected=baseline.act(o)
            for s in set(ROSTER)-{"3"}:
                self.assertEqual(actions[tick][s],expected[s])
        self.assertEqual(actions[18]["3"],expected["3"])

    async def test_pilot_suppresses_outgoing_model_radio(self):
        async def gen(scene):
            yield "3 9 0 0 0 f push\n"
        agent=realtime_commander(Stream(gen),mode="multi",max_calls=5)
        async def idle(session):
            async for _ in session.observations():
                pass
        def run():
            with Battle(agent,Harness(idle),duration=1,sandbox="trusted-local") as b:
                b.set_manual("red",3,{"brake":True})
                b.run()
                self.assertFalse(any("communication" in step for step in b.actions))
                self.assertTrue(all(step["red"]["3"]["brake"] for step in b.actions))
        await asyncio.to_thread(run)
