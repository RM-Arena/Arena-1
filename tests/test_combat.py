"""Exercise native sessions against the real engine, without wall-time races."""
import asyncio
from pathlib import Path
from queue import Queue
import tempfile
import threading
import unittest
from unittest.mock import patch

from rmuc_arena.combat import Harness
from rmuc_arena.replays import verify_replay
from rmuc_arena.runner import Battle
from rmuc_arena.submissions import save_submission


async def idle(session):
    async for _ in session.observations():
        pass


class CombatTests(unittest.TestCase):
    def battle(self, red, blue=Harness(idle), **kwargs):
        battle = Battle(red, blue, duration=1, sandbox="trusted-local", **kwargs)
        self.addCleanup(battle.close)
        return battle

    def verify(self, battle):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "replay.json"
            battle.save(path)
            self.assertEqual(verify_replay(path)["digest"], battle.result()["digest"])

    def test_async_sender_and_reader_are_independent_and_only_latest_action_wins(self):
        seen, sent = Queue(), Queue()
        go = threading.Event()
        end = threading.Event()

        async def agent(session):
            async def sender():
                # No reply to frame 0. Wait for frame 2 and an independent signal.
                await asyncio.to_thread(go.wait, 3)
                a = {"3": {"move": [.5, 0], "fire": True, "buy_ammo": {"amount": 5},
                           "messages": [{"to": "4", "data": {"go": 1}}]}}
                sent.put(await session.send({}, seq=0, based_on_tick=0))
                sent.put(await session.send(a, seq=3, based_on_tick=2, valid_until_tick=2))
                a["3"]["move"][0] = -.9
                a["3"]["messages"][0]["data"]["go"] = 9
                for seq, tick in [(3, 2), (1, 2), (4, 0)]:
                    sent.put(await session.send({}, seq=seq, based_on_tick=tick))

            writer = asyncio.create_task(sender())
            async for obs in session.observations():
                seen.put(obs)
            await writer
            end.set()

        b = self.battle(Harness(agent, name="hybrid"))
        initial = seen.get(timeout=3)
        self.assertEqual(initial, b.observation("red", None))
        self.assertEqual(initial["season"], "2027")
        b.step()
        b.step()
        self.assertEqual(seen.get(timeout=3)["tick"], 2)
        go.set()
        self.assertEqual([sent.get(timeout=3) for _ in range(5)], [True, True, False, False, False])
        b.step()
        b.step()
        fourth = seen.get(timeout=3)
        self.assertEqual(fourth["tick"], 4)
        self.assertEqual(fourth["message_inboxes"]["4"][0]["data"], {"go": 1})
        self.assertEqual(b.actions[2]["red"]["3"]["move"], [.5, 0])
        self.assertEqual(b.actions[2]["red"], b.actions[3]["red"])
        self.assertNotIn("communication", b.actions[3])
        self.assertNotIn("messages", b.actions[2]["red"]["3"])
        while b.match.status != "finished":
            b.step()
        b.finish_diagnostics()
        self.assertTrue(end.is_set())
        self.assertEqual(b.result()["policy_errors"], 0, b.diagnostics)
        self.assertEqual(b.actions[4]["red"]["3"], {"move": [.5, 0]})
        self.assertEqual(b.actions[8]["red"]["3"], {"move": [0, 0], "brake": True})
        self.assertEqual(sum("communication" in a for a in b.actions), 1)
        stats = b.metadata["combat"]["teams"]["red"]
        self.assertEqual((stats["replaced"], stats["stale"], stats["applied"]), (1, 3, 1))
        self.assertEqual(b.metadata["teams"]["red"]["name"], "hybrid")
        self.verify(b)

    def test_blocked_consumer_misses_frames_and_expired_work_cannot_replace_fresh_actions(self):
        gate = threading.Event()
        status = Queue()

        async def slow(session):
            async for obs in session.observations():
                if not obs["tick"]:
                    status.put(0)
                    await asyncio.to_thread(gate.wait, 3)
                else:
                    stale = await session.send({"3": {"fire": True}}, seq=0, based_on_tick=0)
                    fresh = await session.send({"3": {"brake": True}}, seq=1, based_on_tick=obs["tick"])
                    status.put((obs["tick"], stale, fresh, "arena" in obs))

        b = self.battle(Harness(slow))
        self.assertEqual(status.get(timeout=3), 0)
        for _ in range(6):
            b.step()
        gate.set()
        self.assertEqual(status.get(timeout=3), (6, False, True, True))
        b.step()
        self.assertEqual(b.actions[6]["red"], {"3": {"brake": True}})

    def test_validation_cannot_override_a_valid_pending_snapshot(self):
        completed = Queue()

        async def controller(session):
            async for obs in session.observations():
                if obs["tick"] != 0:
                    continue
                await session.send({"1": {"aim": .3}, "6": {"move": [0, 0, .5]}}, based_on_tick=0, seq=0)
                nested = []
                for _ in range(130):
                    nested = [nested]
                for invalid in ({"actions": {"9": {}}}, {"actions": {"3": {"bad": 2}}},
                                {"actions": {"1": {"messages": [{"to": "1", "data": "self"}]}}},
                                {"actions": {"1": {"arm": "x" * 2000}}},
                                {"actions": {"1": {"aim": float("inf")}}},
                                {"actions": {"1": {"arm": nested}}},
                                {"actions": {"3": {"move": [0, 0, .5]}}},
                                {"actions": {"1": {"move": ["a", 0]}}},
                                {"based_on_tick": 2}, {"seq": False}, {"seq": -1},
                                {"valid_until_tick": -1}, {"valid_until_tick": 0.5}):
                    with self.assertRaises(ValueError):
                        await session.send(**{"actions": {}, "based_on_tick": 0, "seq": 1, **invalid})
                completed.put(True)

        b = self.battle(Harness(controller))
        self.assertTrue(completed.get(timeout=3))
        b.step()
        self.assertEqual(b.actions[0]["red"], {"1": {"aim": .3}, "6": {"move": [0, 0, .5]}})

    def test_first_window_and_legacy_work_share_the_realtime_clock(self):
        b = self.battle(Harness(idle))
        step = b.step
        now = 0.

        def advance(seconds):
            nonlocal now
            now += seconds

        def timed_step(budget):
            self.assertEqual(budget, .05)
            if b.match.tick % 2 == 0:
                advance(.05)  # A legacy policy consumes the full decision budget.
            return step(budget=budget)

        with patch("rmuc_arena.runner.time") as clock, patch.object(b, "step", timed_step):
            clock.monotonic.side_effect = lambda: now
            clock.sleep.side_effect = advance
            b.run()
        self.assertAlmostEqual(now, 1.)

    def test_distributed_view_ownership_pilot_priority_and_bandwidth(self):
        seen = Queue()

        async def robot(session):
            slot, = session.controlled_ids
            async for obs in session.observations():
                with self.assertRaises(ValueError):
                    await session.send({"4" if slot == "3" else "3": {}}, seq=0, based_on_tick=obs["tick"])
                action = {"aim": .5}
                if slot == "1":
                    action["messages"] = [{"to": "3", "data": "x"*450}, {"to": "4", "data": "ok"}]
                await session.send({slot: action}, seq=obs["tick"], based_on_tick=obs["tick"])
                seen.put((slot, obs))

        b = self.battle(Harness(robot, mode="distributed"))
        first = dict(seen.get(timeout=3) for _ in range(5))
        self.assertEqual(set(first), {"1", "3", "4", "6", "7"})
        for slot, observation in first.items():
            self.assertEqual(observation, b.observation("red", [int(slot)]))
        b.match._frame["bases"]["red"]["hp"] = 6000
        b.set_manual("red", 3, {"aim": .8})
        b.step()
        b.step()
        self.assertEqual(b.actions[0]["red"]["3"]["aim"], .8)
        self.assertEqual(b.actions[0]["red"]["4"]["aim"], .5)
        second = dict(seen.get(timeout=3) for _ in range(5))
        self.assertEqual(second["4"]["messages"][0]["data"], "ok")
        self.assertEqual(second["3"]["messages"], [])

    def test_legacy_policy_keeps_state_and_season_in_mixed_play(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "strategy.py"
            source.write_text("def act(obs, state):\n"
                              "    n = (state or 0) + 1\n"
                              "    return {'2': {'aim': n / 10}}, n\n")
            old = Path(tmp) / "old"
            save_submission(old, "team", {"team": source}, season="2026")
            b = self.battle(old, Harness(idle))
            self.assertEqual(b.season, "2026")
            self.assertEqual(b.streams[0][2].session.controlled_ids, ("1", "2", "3", "4", "6", "7"))
            for _ in range(20):
                b.step()
            b.finish_diagnostics()
            self.assertEqual([a["red"]["2"]["aim"] for a in b.actions], [(i//2+1)/10 for i in range(20)])
            self.assertFalse(b.diagnostics)
            self.verify(b)

    def test_early_exit_ends_local_match_and_preserves_a_verifiable_replay(self):
        async def fail(session):
            async for obs in session.observations():
                if obs["tick"] >= 2:
                    raise ValueError("inference failed")

        b = self.battle(Harness(fail))
        result = b.run()
        self.assertEqual((result["reason"], result["policy_errors"]), ("stopped", 1))
        self.assertIn("inference failed", b.diagnostics[0]["message"])
        self.assertEqual(b.frames[-1]["events"][-1]["type"], "policy_error")
        self.verify(b)
        b.close()
        b.close()
        self.assertTrue(all(not p._thread.is_alive() for _, _, p in b.streams))

    def test_untrusted_submission_cannot_start_a_harness(self):
        with self.assertRaisesRegex(ValueError, "trusted-local"):
            Battle(Harness(idle), Harness(idle))
        with self.assertRaisesRegex(ValueError, "standard"):
            Battle(Harness(idle), Harness(idle), decks={}, sandbox="trusted-local")
        with self.assertRaises(ValueError):
            Harness(idle, mode="unknown")
        stop = threading.Event()
        stop.set()
        with patch("rmuc_arena.runner.CombatPort") as start, self.assertRaises(TimeoutError):
            self.battle(Harness(idle), stop_event=stop)
        start.assert_not_called()
