"""Desktop match lifecycle with real Astra, real Rust, and no model traffic."""
import asyncio
import json
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from rmuc_arena.commander_api import ChatPlanner
from rmuc_arena.desktop_commander import CommanderSettings, DesktopCommander, publish_commanders
from rmuc_arena.replays import verify_replay
from rmuc_arena.server import create_app
from rmuc_arena.strategy_sources import ASTRA_KEY, ASTRA_PATH
from rmuc_arena.submissions import load_submission


def config(**changes):
    return {**dict(model="deepseek-flash", base_url="https://api.deepseek.com",
                   plan_interval=.5, plan_timeout=1, max_calls=1), **changes}


class DesktopCommanderTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        app = create_app("trusted-local", self.root / "submissions", self.root / "data",
                         test_mode=True, workspace_registry=self.root / "workspaces.json")
        self.service = app.state.arena
        self.client = TestClient(app)
        self.calls = []
        self.streams = []
        self.tactical_scenes = []
        self.started = threading.Event()
        self.cancelled = threading.Event()

        async def respond(planner, scene):
            self.calls.append((scene["team"], planner.model, planner._headers.get("authorization")))
            self.started.set()
            if planner.model == "unavailable":
                raise RuntimeError("sensitive-provider-error")
            if planner.model == "slow":
                try:
                    await asyncio.Event().wait()
                finally:
                    self.cancelled.set()
            if planner.strategic:
                return {"plan": "稳住据点", "objective": "control", "risk": "balanced"}
            self.tactical_scenes.append(scene)
            return {"plan": scene["team"] + " advance", "orders": {"3": "raid", "4": "outpost", "7": "home"}}

        async def stream(planner, client, prompt, scene, image=None):
            slots = tuple(sorted(map(str, scene["slots"])))
            self.streams.append((planner.model, slots, image is not None))
            self.started.set()
            for slot in slots:
                yield slot + " "
                yield "170 36 20 push\n" if slot == "6" else "9 0 0 2 - push\n"

        environment = SimpleNamespace(environ={"DEEPSEEK_API_KEY": "private-environment-key"})
        for mock in (patch.object(ChatPlanner, "__call__", respond),
                     patch.object(ChatPlanner, "stream_actions", stream),
                     patch("rmuc_arena.commander_api.os", environment)):
            mock.start()
            self.addCleanup(mock.stop)
        self.addCleanup(self.service.shutdown)

    def start(self, **values):
        response = self.client.post("/api/start", json={"duration": 1, **values})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["match_id"]

    def finish(self, match_id):
        self.service.thread.join(20)
        self.assertFalse(self.service.busy)
        self.assertIsNone(self.service.error)
        replay = self.service.store.replay_path(match_id)
        data = json.loads(replay.read_text(encoding="utf-8"))
        self.assertEqual(verify_replay(replay)["digest"], data["result"]["digest"])
        self.assertEqual(data["result"]["policy_errors"], 0)
        self.assertTrue(data["metadata"]["test_match"])
        self.assertEqual(self.service.store.leaderboard(), [])
        for path in ("/api/state", "/api/matches", f"/api/matches/{match_id}/logs", "/api/replay"):
            result = self.client.get(path)
            self.assertEqual(result.status_code, 200)
            self.assert_private(result.content)
        for path in self.root.rglob("*"):
            if path.is_file():
                self.assert_private(path.read_bytes())
        return data

    def assert_private(self, data):
        for value in (b"private-environment-key", b"private-desktop-key", b"sensitive-provider-error",
                      b"private-endpoint.example"):
            self.assertFalse(value in data, "A private API setting reached public match data")

    def test_two_teams_live_tasks_credentials_and_verified_replay(self):
        blue = config(model="local-mock", base_url="https://private-endpoint.example/v1",
                      api_key="private-desktop-key", max_calls=2)
        self.service.speed = 8
        match_id = self.start(red=ASTRA_KEY, blue=ASTRA_KEY, red_lineup={"3": -1},
                              commanders={"red": config(), "blue": blue})
        with self.client.websocket_connect("/api/ws") as ws:
            while True:
                item = ws.receive_json()
                if item["type"] != "snapshot":
                    continue
                state = item["state"]
                self.assert_private(json.dumps(state).encode())
                live = state["metadata"]["commanders"]
                if all(j["applied"] for j in live.values()) or not state["busy"]:
                    break
        self.assertEqual(state["speed"], 1)
        for team, journal in live.items():
            self.assertGreater(journal["applied"], 0)
            tasks = [e for e in journal["events"] if e["type"] == "tasks"]
            self.assertEqual(set(tasks[-1]["assignments"]), {"1", "3", "4", "6", "7"})
            self.assertEqual(tasks[-1]["assignments"]["3"], "raid")
            self.assertEqual(state["metadata"]["teams"][team]["agent"]["model"], journal["model"])
        data = self.finish(match_id)
        self.assertCountEqual(self.calls, [("red", "deepseek-flash", "Bearer private-environment-key"),
                                           ("blue", "local-mock", "Bearer private-desktop-key"),
                                           ("blue", "local-mock", "Bearer private-desktop-key")])
        meta = data["metadata"]
        self.assertEqual(meta["team_lineup"], load_submission(ASTRA_PATH)[0]["team_lineup"])
        self.assertEqual(meta["teams"]["red"]["agent"]["provider"], "deepseek")
        self.assertEqual(meta["commanders"]["blue"]["applied"], 2)
        self.assertEqual(meta["commanders"]["red"]["calls"], 1)
        self.assertEqual(meta["commanders"]["red"]["events"][0]["type"], "tasks")
        for team, journal in meta["commanders"].items():
            self.assertNotIn("strategy", journal)
            self.assertTrue(all(e["team"] == team for e in journal["events"]))
            self.assertEqual([e["plan"] for e in journal["events"] if e["type"] == "applied"],
                             [team + " advance"] * journal["calls"])
        history = self.service.store.match(match_id)["metadata"]["commanders"]
        self.assertEqual(history["blue"]["calls"], 2)

    def test_strategy_and_tactics_share_credentials_and_keep_independent_budgets(self):
        red = config(model="quick", api_key="private-desktop-key", max_calls=2,
                     strategy=dict(model="coach", plan_interval=1, max_calls=1))
        blue = config(strategy=dict(model="unavailable", plan_interval=30, max_calls=1))
        match_id = self.start(duration=2, commanders={"red": red, "blue": blue})
        replay = self.finish(match_id)
        self.assertCountEqual(self.calls, [("red", "quick", "Bearer private-desktop-key")] * 2 + [
            ("red", "coach", "Bearer private-desktop-key"),
            ("blue", "deepseek-flash", "Bearer private-environment-key"),
            ("blue", "unavailable", "Bearer private-environment-key")])
        red_scenes = [scene for scene in self.tactical_scenes if scene["team"] == "red"]
        self.assertIsNone(red_scenes[0]["global_plan"])
        self.assertEqual(red_scenes[-1]["global_plan"]["objective"], "control")
        for metadata in (replay["metadata"], self.service.state()["metadata"],
                         self.service.store.match(match_id)["metadata"]):
            red, blue = (metadata["commanders"][side] for side in ("red", "blue"))
            strategy = red["strategy"]
            self.assertEqual((red["model"], red["plan_interval"], red["max_calls"]), ("quick", .5, 2))
            self.assertEqual((strategy["model"], strategy["plan_interval"], strategy["max_calls"]),
                             ("coach", 1, 1))
            self.assertEqual((strategy["calls"], strategy["applied"], strategy["failed"]), (1, 1, 0))
            self.assertTrue(all(e["layer"] == "strategy" for e in strategy["events"]))
            self.assertFalse(any(e.get("layer") == "strategy" for e in red["events"]))
            applied = next(e for e in strategy["events"] if e["type"] == "applied")
            self.assertEqual(applied["plan"], "稳住据点")
            self.assertTrue(any(e["type"] == "applied" and e["strategy_revision"] == applied["revision"]
                                for e in red["events"]))
            self.assertEqual(blue["strategy"]["failed"], 1)
            self.assertEqual((blue["applied"], blue["failed"]), (1, 0))

    def test_strategy_configuration_requires_a_slower_interval_and_no_extra_credentials(self):
        for override in ({"model": ""}, {"plan_interval": .9}, {"plan_interval": 121},
                         {"plan_interval": 4}, {"plan_interval": 3}, {"max_calls": False},
                         {"max_calls": 0}, {"max_calls": 1001}, {"api_key": "private-desktop-key"},
                         {"api_key_env": "OTHER"}, {"base_url": "http://localhost"}, {"plan_timeout": 1}):
            strategy = dict(model="coach", plan_interval=30, max_calls=5)
            strategy.update(override)
            values = config(plan_interval=4, api_key="private-desktop-key", strategy=strategy)
            response = self.client.post("/api/start", json={"commanders": {"red": values}})
            self.assertEqual(response.status_code, 422)
            self.assert_private(response.content)
        self.assertIsNone(self.service.thread)
        self.assertFalse(self.calls)

    def test_layered_live_history_keeps_decisions_and_their_own_context(self):
        cfg = config(max_calls=100, strategy=dict(model="coach", plan_interval=120, max_calls=1000))
        commander = DesktopCommander(CommanderSettings(**cfg))
        for tick in range(10):
            strategy = dict(layer="strategy", tick=tick, basis_tick=tick)
            commander.record(dict(type="requested", **strategy))
            commander.record(dict(type="requested", tick=tick, basis_tick=tick))
            commander.record(dict(type="applied", plan="稳住据点", revision=tick + 1, **strategy))
            commander.record(dict(type="applied", tick=tick, basis_tick=tick,
                                  orders={"3": "raid"}, strategy_revision=tick + 1))
        commander.record(dict(type="expired", layer="strategy", tick=10, basis_tick=9))
        commander.record(dict(type="tasks", tick=10, basis_tick=9, assignments={"3": "home"}))
        full, live = commander.snapshots()
        for history, compact in ((full["strategy"], live["strategy"]), (full, live)):
            self.assertEqual((history["calls"], history["applied"], len(history["events"])), (10, 10, 21))
            self.assertEqual([e["type"] for e in compact["events"][:-1]], ["requested", "applied"] * 5)
            self.assertEqual([e["basis_tick"] for e in compact["events"] if e["type"] == "requested"],
                             [5, 6, 7, 8, 9])
        self.assertEqual(live["strategy"]["events"][-1]["type"], "expired")
        self.assertEqual(live["events"][-1]["type"], "tasks")
        self.assertNotIn("changes", full["strategy"])
        self.assertEqual(full["changes"], 0)

    def test_direct_control_configuration_and_hybrid_slot_limits(self):
        strategy = dict(model="coach", plan_interval=3, max_calls=10)
        hybrid = config(mode="hybrid", strategy=strategy, plan_interval=.1)
        self.assertEqual(CommanderSettings(**hybrid).model_slots, [3, 4, 7])
        for invalid in (
            config(mode="multi", max_calls=4), config(mode="realtime", sensor="screen"),
            config(mode="realtime", plan_interval=.09), config(plan_interval=.1),
            config(mode="hybrid"), config(mode="realtime", strategy=strategy),
            config(mode="multi", max_calls=5, strategy=strategy),
            config(mode="realtime", model_slots=[3]), config(model_slots=[4]),
            *({**hybrid, "model_slots": slots} for slots in ([], [1], [6], [3, 3], [7, "4"], [3.0], [True])),
        ):
            with self.subTest(invalid=invalid):
                response = self.client.post("/api/start", json={"commanders": {"red": invalid}})
                self.assertEqual(response.status_code, 422)
        self.assertFalse(self.calls or self.streams)

    def test_multi_and_realtime_streams_share_opening_and_record_slot_actions(self):
        self.service.prematch_stages = (("self_check", 20),)
        red = config(mode="multi", model="robots", plan_interval=.1, max_calls=5)
        blue = config(mode="realtime", model="squad", sensor="vision", plan_interval=.1)
        match_id = self.start(duration=2, commanders={"red": red, "blue": blue})
        deadline = time.monotonic() + 15
        while self.service.busy and not self.service.state()["prematch"] and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(self.service.state()["prematch"], self.service.error)
        self.assertFalse(self.started.wait(.1))
        self.service.control({"command": "skip_prematch"})
        data = self.finish(match_id)
        roster = ("1", "3", "4", "6", "7")
        self.assertEqual(data["metadata"]["teams"]["blue"]["display_name"], "端到端实时")
        self.assertNotIn("data:image/png", json.dumps(data["metadata"]["commanders"]))
        self.assertCountEqual(self.streams, [("robots", (slot,), False) for slot in roster]
                             + [("squad", roster, True)])
        self.assertFalse(self.calls)
        self.assertEqual(data["metadata"]["teams"]["red"]["mode"], "distributed")
        for team, mode, count in (("red", "multi", 5), ("blue", "realtime", 1)):
            journal = data["metadata"]["commanders"][team]
            self.assertEqual((journal["mode"], journal["model_slots"]), (mode, [1, 3, 4, 6, 7]))
            self.assertEqual((journal["calls"], journal["completed"], journal["failed"]), (count, count, 0))
            self.assertEqual(journal["applied"], 5)
            events = journal["events"]
            self.assertEqual([e["tick"] for e in events], sorted(e["tick"] for e in events))
            self.assertCountEqual([e["slot"] for e in events if e["type"] == "applied"], roster)

    def test_hybrid_model_controls_only_selected_fighters(self):
        strategy = dict(model="coach", plan_interval=3, max_calls=1)
        red = config(mode="hybrid", model="pilot", model_slots=[4, 7], strategy=strategy, max_calls=2)
        data = self.finish(self.start(duration=2, commanders={"red": red}))
        self.assertEqual(data["metadata"]["teams"]["red"]["display_name"], "混合控制")
        self.assertEqual(self.calls, [("red", "coach", "Bearer private-environment-key")])
        self.assertEqual(self.streams, [("pilot", ("4", "7"), False)] * 2)
        journal = data["metadata"]["commanders"]["red"]
        self.assertEqual(journal["strategy"]["applied"], 1)
        self.assertEqual(journal["model_slots"], [4, 7])
        self.assertEqual({e["slot"] for e in journal["events"] if e["type"] == "applied"}, {"4", "7"})
        self.assertTrue(any(frame["red"].get("3") for frame in data["actions"]))

    def test_active_export_has_full_history_without_expanding_live_snapshots(self):
        red = config(mode="realtime", max_calls=16, plan_interval=.1,
                     api_key="private-desktop-key", base_url="https://private-endpoint.example")
        match_id = self.start(duration=20, commanders={"red": red})
        deadline = time.monotonic() + 12
        while self.service.state()["metadata"]["commanders"]["red"]["completed"] < 8:
            if not self.service.busy or time.monotonic() > deadline:
                self.fail("Streaming agent did not complete eight requests")
            time.sleep(.02)
        self.service.control({"command": "pause"})
        time.sleep(.15)  # Let a tick already in progress publish before comparing exports.
        live = self.service.state()["metadata"]["commanders"]["red"]
        history = self.client.get(f"/api/matches/{match_id}/logs").json()["metadata"]["commanders"]["red"]
        exported = self.client.get("/api/replay").json()["metadata"]["commanders"]["red"]
        self.assertEqual(history, exported)
        self.assertGreater(len(history["events"]), len(live["events"]))
        self.assertEqual(self.service.state()["metadata"]["commanders"]["red"], live)
        self.service.control({"command": "stop"})
        replay = self.finish(match_id)
        downloaded = self.client.get(f"/api/replays/{match_id}")
        self.assert_private(downloaded.content)
        self.assertEqual(downloaded.json()["metadata"]["commanders"], replay["metadata"]["commanders"])
        self.assertEqual(replay["metadata"]["commanders"]["red"]["events"][:len(history["events"])],
                         history["events"])

    def test_bounded_slot_history_preserves_reordered_events_and_partial_failures(self):
        commander = DesktopCommander(CommanderSettings(**config(mode="multi", max_calls=1000)))
        metadata = {"teams": {"red": {}}}
        teams = {"red": commander}

        def emit(slot, tick, finish="completed"):
            base = dict(team="red", slot=slot, tick=tick, basis_tick=tick)
            commander.record(dict(base, type="requested"))
            commander.record(dict(base, type="applied", action={"aim": tick / 1000}))
            commander.record(dict(base, type="tasks", assignments={slot: "manual_model"}))
            commander.record(dict(base, type=finish))

        # No per-tick publication should have to construct a replay-sized list.
        with patch.object(commander, "snapshots", side_effect=AssertionError("live poll copied archive")):
            for slot in ("1", "3", "4", "6"):
                emit(slot, 0)
            for tick in range(1, 401):
                emit("3", tick)
                live = publish_commanders(metadata, teams)["commanders"]["red"]
                self.assertLess(len(live["events"]), 40)
            emit("7", 0, "failed")  # A late callback from a different event loop.
            commander.record(dict(type="requested", slot="1", tick=401, basis_tick=401))
            commander.record(dict(type="expired", slot="4", tick=402, basis_tick=0))
            commander.record(dict(type="cancelled", slot="1", tick=403, basis_tick=401))
        live = publish_commanders(metadata, teams, archive=True)["commanders"]["red"]
        self.assertEqual((live["calls"], live["completed"], live["applied"], live["failed"], live["cancelled"]),
                         (406, 404, 405, 1, 1))
        full = metadata["commanders"]["red"]["events"]
        self.assertEqual(len(full), 1623)
        self.assertEqual([e["tick"] for e in full], sorted(e["tick"] for e in full))
        events = live["events"]
        self.assertEqual([e["tick"] for e in events], sorted(e["tick"] for e in events))
        for kind in ("requested", "tasks", "applied"):
            self.assertEqual({e["slot"] for e in events if e["type"] == kind}, set("13467"))
        self.assertEqual([e["type"] for e in events if e["slot"] == "7"],
                         ["requested", "applied", "tasks", "failed"])
        self.assertEqual([e["type"] for e in events[-2:]], ["expired", "cancelled"])

    def test_compact_stream_keeps_both_inflight_requests_and_closes_older_ones(self):
        commander = DesktopCommander(CommanderSettings(**config(mode="realtime", max_calls=100)))

        def pending():
            events = commander.snapshot()["events"]
            requested = {e["basis_tick"] for e in events if e["type"] == "requested"}
            ended = {e["basis_tick"] for e in events if e["type"] in ("completed", "failed", "cancelled")}
            self.assertIn(0, requested)  # First robot's last operation.
            self.assertIn(1, requested)  # Latest nonempty radio context.
            self.assertEqual(ended - requested, set())
            return requested - ended

        for tick in range(20):
            commander.record(dict(type="requested", tick=tick, basis_tick=tick,
                                  radio=[["1", "push", 20]] if tick == 1 else []))
            commander.record(dict(type="applied", slot="1" if not tick else "3",
                                  tick=tick, basis_tick=tick, action={"aim": .1}))
            commander.record(dict(type="completed", tick=tick, basis_tick=tick))
        for tick in (20, 21):
            commander.record(dict(type="requested", tick=tick, basis_tick=tick))
        self.assertEqual(pending(), {20, 21})
        commander.record(dict(type="completed", tick=22, basis_tick=21))
        self.assertEqual(pending(), {20})
        commander.record(dict(type="requested", tick=23, basis_tick=23))
        commander.record(dict(type="failed", tick=24, basis_tick=23))
        self.assertEqual(pending(), {20})
        commander.record(dict(type="cancelled", tick=25, basis_tick=20))
        self.assertFalse(pending())

    def test_timeout_and_provider_errors_leave_astra_playing(self):
        match_id = self.start(commanders={"red": config(model="slow", plan_timeout=.1),
                                          "blue": config(model="unavailable")})
        replay = self.finish(match_id)
        self.assertEqual(replay["result"]["reason"], "timeout")
        self.assertTrue(self.cancelled.is_set())
        for team, error in (("red", "timeout"), ("blue", "planner_error")):
            log = replay["metadata"]["commanders"][team]
            self.assertEqual(log["failed"], 1)
            self.assertEqual([e["error"] for e in log["events"] if e["type"] == "failed"], [error])
            self.assertTrue(any(frame[team].get("3") for frame in replay["actions"][-6:]))

    def test_replay_tracks_pilot_takeover_and_return_to_script(self):
        match_id = self.start(duration=12, commanders={"red": config()})
        self.assertTrue(self.started.wait(10))
        for action, expected in (({"aim": .55}, ["3"]), (None, [])):
            self.service.player_control({"team": "red", "slot": 3, "action": action})
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                events = self.service.state()["metadata"]["commanders"]["red"]["events"]
                pilots = [e for e in events if e["type"] == "pilots"]
                if pilots and pilots[-1]["slots"] == expected:
                    break
                time.sleep(.02)
            else:
                self.fail("Pilot handoff missing from live commander state")
        self.service.control({"command": "stop"})
        replay = self.finish(match_id)
        events = replay["metadata"]["commanders"]["red"]["events"]
        pilots = [e for e in events if e["type"] == "pilots"]
        self.assertEqual([e["slots"] for e in pilots], [["3"], []])
        self.assertEqual(replay["actions"][pilots[0]["tick"] - 1]["red"]["3"]["aim"], .55)

    def test_stop_during_intro_does_not_call_planner(self):
        self.service.prematch_stages = (("self_check", 30),)
        match_id = self.start(commanders={"red": config()})
        deadline = time.monotonic() + 15
        while not self.service.state()["prematch"] and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(self.service.state()["prematch"])
        self.assertFalse(self.started.wait(.1))
        self.service.control({"command": "stop"})
        replay = self.finish(match_id)
        self.assertEqual(replay["result"]["reason"], "stopped")
        self.assertEqual(replay["actions"], [])
        self.assertFalse(self.calls)

    def test_mixed_match_stop_cancels_inflight_request(self):
        match_id = self.start(duration=420, commanders={"blue": config(
            model="slow", base_url="http://127.0.0.1:9999/v1", plan_timeout=30)})
        self.assertTrue(self.started.wait(15))
        self.service.control({"command": "stop"})
        replay = self.finish(match_id)
        self.assertEqual(self.calls, [("blue", "slow", None)])
        self.assertTrue(self.cancelled.is_set())
        self.assertEqual(replay["result"]["reason"], "stopped")
        log = replay["metadata"]["commanders"]["blue"]
        self.assertEqual(log["events"][-1]["type"], "cancelled")

    def test_startup_fault_does_not_export_private_error(self):
        with patch("rmuc_arena.desktop_commander.astra_commander",
                   side_effect=RuntimeError("sensitive-provider-error")):
            match_id = self.start(commanders={"red": config(api_key="private-desktop-key")})
            self.service.thread.join(10)
        self.assertFalse(self.service.busy)
        self.assertEqual(self.service.store.match(match_id)["status"], "error")
        for path in ("/api/state", "/api/matches", f"/api/matches/{match_id}/logs"):
            self.assert_private(self.client.get(path).content)
        self.assertFalse(self.calls)

    def test_bad_inputs_and_request_boundaries_do_not_launch_or_echo_credentials(self):
        secret = "private-desktop-key"
        payload = {"commanders": {"red": config(api_key=secret)}}
        for body, status in (
            ({"commanders": {"pink": config(api_key=secret)}}, 422),
            ({"commanders": {"red": config(api_key=secret, api_key_env="OTHER")}}, 422),
            ({"commanders": {"red": config(api_key=[secret])}}, 422),
            ({"commanders": {"red": config(model="", api_key=secret, max_calls=0)}}, 422),
            ({"commanders": {"red": config(base_url="https://private-endpoint.example")}}, 409),
            ({"commanders": {"red": config(base_url="http://private-endpoint.example", api_key=secret)}}, 409),
            ({**payload, "map": "rmuc2026"}, 409),
            ({**payload, "mode": "deck"}, 409),
            ({**payload, "red": "/tmp/fake"}, 409),
        ):
            response = self.client.post("/api/start", json=body)
            self.assertEqual(response.status_code, status)
            self.assert_private(response.content)
        for headers in ({"Origin": "https://external.example"}, {"Sec-Fetch-Site": "cross-site"},
                        {"Origin": "http://127.0.0.1:5173"}, {"Host": "external.example"}):
            response = self.client.post("/api/start", json=payload, headers=headers)
            self.assertIn(response.status_code, (400, 403))
            self.assert_private(response.content)
        self.service.sandbox = "docker"
        self.assertEqual(self.client.post("/api/start", json=payload).status_code, 409)
        self.assertIsNone(self.service.thread)
        self.assertFalse(self.calls)

    def test_live_history_keeps_five_plans_and_latest_status_in_order(self):
        commander = DesktopCommander(CommanderSettings(**config()))
        for tick in range(12):
            for kind in ("requested", "tasks", "applied"):
                commander.record(dict(type=kind, tick=tick, basis_tick=tick, orders={"3": str(tick)}))
        commander.record(dict(type="expired", tick=12, basis_tick=11))
        for tick in range(13, 1013):
            commander.record(dict(type="tasks", tick=tick, basis_tick=11))
        full, live = commander.snapshots()
        self.assertEqual(len(full["events"]), 1037)
        self.assertEqual(live["changes"], 11)
        self.assertEqual([e["type"] for e in live["events"]],
                         ["requested", "applied"] * 5 + ["expired", "tasks"])
        self.assertEqual(live["events"][-1]["tick"], 1012)
        commander.record(dict(type="failed", tick=1014, basis_tick=11))
        self.assertEqual(len(full["events"]), 1037)
