"""Deterministic tests for live scheduling, snapshot transport and log de-duplication."""

import asyncio
from concurrent.futures import Future
import copy
import json
from pathlib import Path
import queue
import tempfile
import threading
import unittest
from unittest.mock import patch

from fastapi import WebSocket
from fastapi.testclient import TestClient

from rmuc_arena.diagnostics import RuntimeMonitor, diagnostic_summary, log_payload, normalize_log
from rmuc_arena.engine import DT
from rmuc_arena.runner import Battle
from rmuc_arena.server import LiveClock, create_app
from rmuc_arena.submissions import save_submission


def done(actions):
    completed = Future()
    completed.set_result((actions, None))
    return completed


class LiveSchedulingTests(unittest.TestCase):
    def folder(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        return Path(folder.name)

    def battle(self):
        folder = self.folder()
        source = folder / "strategy.py"
        source.write_text("def act(obs, state):\n return {}, state\n")
        team = folder / "team"
        save_submission(team, "team", {"team": source})
        battle = Battle(team, team, duration=2, sandbox="trusted-local")
        self.addCleanup(battle.close)
        return battle

    def app(self):
        folder = self.folder()
        app = create_app("trusted-local", folder / "submissions", folder / "data", test_mode=True)
        self.addCleanup(app.state.arena.shutdown)
        return app

    def test_clock_absorbs_jitter_but_never_queues_wall_clock_debt(self):
        clock = LiveClock()
        self.assertEqual(clock.begin(100.0, 1), DT)
        self.assertAlmostEqual(clock.due, 100 + DT)
        clock.begin(100 + DT + 0.002, 1)
        self.assertAlmostEqual(clock.due, 100 + 2 * DT)
        clock.begin(120.0, 1)
        self.assertGreaterEqual(clock.due - 120, DT * 0.74)
        self.assertLessEqual(clock.due - 120, DT)
        self.assertEqual(clock.begin(122, 8), DT)
        self.assertAlmostEqual(clock.due, 122 + DT / 8)
        self.assertAlmostEqual(clock.begin(123, .5), 2 * DT)
        self.assertAlmostEqual(clock.due, 123 + 2 * DT)

    def test_slow_policy_drops_one_shot_orders_then_brakes_without_corrupting_history(self):
        battle = self.battle()
        first = {"1": {"move": [.5, 0], "aim": .4, "fire": True, "jump": 1.0,
                       "buy_ammo": {"amount": 10, "remote": False}, "revive": True, "remote_heal": True}}
        pending, second = Future(), Future()
        other = {"1": {"aim": -.2, "move": [.3, 0], "fire": True}}
        responses = [done(first), done(other), pending, done(other), second, done(other), done(other)]
        with patch.object(battle.pool, "submit", side_effect=responses):
            battle.step(budget=0)
            battle.step(budget=0)
            self.assertEqual(battle.actions[0]["red"], first)
            self.assertEqual(battle.actions[1]["red"], first)
            battle.step(budget=0)
            self.assertEqual(battle.actions[2]["red"]["1"], {"move": [.5, 0], "aim": .4})
            self.assertEqual(battle.actions[2]["blue"], other)
            self.assertIsNone(battle.raw_frame, "a frame carrying Python diagnostics must be re-encoded")
            pending.set_result(({"1": {"fire": True, "aim": .7}}, None))
            for _ in range(4):
                battle.step(budget=0)
            self.assertEqual(battle.actions[6]["red"]["1"], {"move": [0, 0], "aim": .4, "brake": True})
            self.assertEqual(battle.actions[6]["blue"], other)
            self.assertEqual(battle.actions[0]["red"], first)
            self.assertEqual(battle.result()["policy_lags"], 1)
            second.set_result(({}, None))

    def test_compact_wire_matches_snapshot_and_never_includes_unpublished_events(self):
        service = self.app().state.arena
        battle = self.battle()
        service.battle = battle
        service._publish(battle.step(), battle.raw_frame)
        first = service.state(slim=True)
        self.assertIsNotNone(battle.raw_frame)
        self.assertEqual(json.loads(service.snapshot_text(first)), {"state": first, "type": "snapshot"})
        with patch.object(battle.frames, "events_since", side_effect=AssertionError("unchanged revision")):
            self.assertIsNone(service.state(slim=True, known_revision=first["revision"]))
        next_frame = battle.step()
        battle.frames.events[-1].append({"type": "note", "tick": 2})
        self.assertEqual(service.state(since=1)["events"], [])
        service._publish(next_frame, battle.raw_frame)
        self.assertEqual(service.state(since=1)["events"], [{"type": "note", "tick": 2}])
        self.assertEqual(json.loads(service.snapshot_text(first))["state"], first)

    def test_revision_wakes_all_clients_and_releases_cancelled_waiters(self):
        service = self.app().state.arena

        async def exercise():
            revision = service.revision
            watching = [asyncio.create_task(service.wait_for_revision(revision)) for _ in range(3)]
            await asyncio.sleep(0)
            self.assertEqual(len(service._revision_waiters), 3)
            watching[0].cancel()
            with self.assertRaises(asyncio.CancelledError):
                await watching[0]
            self.assertEqual(len(service._revision_waiters), 2)
            await asyncio.to_thread(service.control, {"command": "pause"})
            await asyncio.wait_for(asyncio.gather(*watching[1:]), timeout=2)
            self.assertFalse(service._revision_waiters)
            # An update during a send must not wait for the *next* publication.
            await asyncio.wait_for(service.wait_for_revision(revision), timeout=2)
            await service.wait_for_revision(service.revision, timeout=0)
            self.assertFalse(service._revision_waiters)

        asyncio.run(exercise())

    def test_idle_timeout_sends_heartbeat_then_resumes_on_control(self):
        app = self.app()
        service = app.state.arena
        wait = service.wait_for_revision
        timeouts = iter([0])

        async def expire_first_wait(revision):
            await wait(revision, timeout=next(timeouts, 10))

        with (
            patch.object(service, "wait_for_revision", expire_first_wait),
            TestClient(app).websocket_connect("/api/ws") as socket,
        ):
            self.assertEqual(socket.receive_json()["type"], "static")
            self.assertEqual(socket.receive_json()["type"], "snapshot")
            self.assertEqual(socket.receive_json(), {"type": "heartbeat"})
            service.control({"command": "pause"})
            self.assertTrue(socket.receive_json()["state"]["paused"])
        self.assertFalse(service._revision_waiters)

    def test_slow_socket_gets_latest_snapshot_and_all_intervening_events(self):
        app = self.app()
        service = app.state.arena
        battle = self.battle()
        resume = threading.Event()
        send = WebSocket.send_text

        async def delay_first_tick(socket, text):
            await send(socket, text)
            if json.loads(text)["state"]["frame"]["tick"] == 1:
                await asyncio.to_thread(resume.wait, 5)

        def publish_tick():
            frame = battle.step()
            battle.frames.events[-1].append({"type": "note", "tick": frame["tick"]})
            with service.lock:
                service.battle = battle
                service.match_id = "new-match"
                service._publish(frame, battle.raw_frame)
                service._changed()

        with (
            patch.object(WebSocket, "send_text", delay_first_tick),
            TestClient(app).websocket_connect("/api/ws") as socket,
        ):
            self.assertEqual(socket.receive_json()["type"], "static")
            self.assertIsNone(socket.receive_json()["state"]["match_id"])
            publish_tick()
            static = socket.receive_json()
            self.assertEqual((static["type"], static["state"]["match_id"]), ("static", "new-match"))
            self.assertEqual(socket.receive_json()["state"]["frame"]["tick"], 1)
            try:
                publish_tick()
                publish_tick()
            finally:
                resume.set()
            latest = socket.receive_json()["state"]
            self.assertEqual(latest["frame"]["tick"], 3)
            self.assertNotIn("arena", latest["frame"])
            self.assertEqual([e["tick"] for e in latest["events"] if e["type"] == "note"], [2, 3])
        self.assertFalse(service._revision_waiters)

    def test_timeout_does_not_invent_stderr_or_repeat_previous_worker_output(self):
        battle = self.battle()
        red = battle.policies[0][2]
        red._output("initial trace\n")
        with patch.object(red.lines, "get", side_effect=queue.Empty):
            battle.step()
            battle.step()
            battle.step()
        errors = [e for e in battle.diagnostics if e["type"] == "policy_error"]
        self.assertEqual(len(errors), 2)
        self.assertEqual(errors[0]["logs"], ["initial trace\n"])
        self.assertNotIn("logs", errors[1])
        self.assertEqual(red.recent_output(), [])
        self.assertEqual(list(red.logs), ["initial trace\n"])
        red._output("next trace\n")
        payload = log_payload(dict(id="test", status="running", metadata={}, result=None),
                              errors, errors, [("red", None, red.recent_output())], tick=battle.match.tick)
        self.assertEqual(payload["summary"]["policy_errors"], 2)
        self.assertEqual(payload["entries"][-1]["tick"], 3)
        self.assertEqual(payload["entries"][-1]["logs"], ["next trace\n"])
        self.assertEqual(json.dumps(payload).count("decision exceeded deadline"), 2)

    def test_old_cumulative_logs_collapse_without_losing_paired_failures_or_tracebacks(self):
        message = "decision exceeded deadline"
        events = []
        for team, count in (("red", 6), ("blue", 7)):
            for i in range(count):
                events.append(dict(type="policy_error", team=team, tick=6100 + i, slots=None,
                                   message=message, logs=[message] * (i + 1)))
            events.append(dict(type="policy_output", tick=0, time=0, team=team, slots=None, logs=[message] * count))
        raw = {"entries": events, "result": {"time": 420}, "format": "rmuc-match-log-v1"}
        self.assertEqual(json.dumps(raw).count(message), 75)
        original = copy.deepcopy(raw)
        log = normalize_log(raw)
        self.assertEqual(log["summary"]["policy_errors"], 13)
        self.assertEqual(json.dumps(log).count(message), 13)
        self.assertEqual(len(log["entries"]), 13)
        self.assertEqual(normalize_log(log), log)
        self.assertEqual(raw, original)
        events[0]["logs"].insert(0, "Traceback")
        events[1]["logs"].insert(0, "Traceback")
        events[6]["logs"].extend(["Traceback", "later output"])
        events.append(dict(events[1], logs=[]))
        log = normalize_log(raw)
        self.assertEqual(log["summary"]["policy_errors"], 13)
        self.assertEqual(json.dumps(log).count("Traceback"), 1)
        self.assertEqual(log["entries"][-1]["tick"], 8400)
        self.assertEqual(log["entries"][-1]["logs"], ["later output"])

    def test_legacy_and_slot_specific_error_identity(self):
        error = dict(type="policy_error", team="red", tick=12, slots=["3"], message="deadline")
        events = [error, dict(error, logs=["deadline"]), dict(error, slots=["4"]),
                  dict(error, team="blue"), dict(error, requested_tick=10)]
        self.assertEqual(diagnostic_summary(events)["policy_errors"], 4)

    def test_stationary_defender_is_labelled_but_not_hidden(self):
        robot = dict(id="red-1", team="red", slot=1, role="heavy", alive=True,
                     last_raw_zones=["red_base"], x=2, y=5)
        monitor = RuntimeMonitor()
        for now in (0, 30):
            events = monitor.update(dict(time=now, tick=now * 20, robots=[robot]), {"red": {"1": {"brake": True}}})
        self.assertEqual(events[0]["kind"], "idle")
        self.assertIn("己方基地", events[0]["message"])
