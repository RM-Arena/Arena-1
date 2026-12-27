import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from rmuc_arena.diagnostics import RuntimeMonitor, diagnostic_summary, replay_logs
from rmuc_arena.replays import replay_items
from rmuc_arena.server import create_app, StartRequest


def frame(t, **updates):
    robot = dict(id="red-3", team="red", slot=3, role="infantry", x=2., y=3., alive=True, powered=True, tipped=False)
    robot.update(updates)
    return {"time": t, "tick": round(t * 20), "robots": [robot], "events": []}


class RuntimeMonitorTests(unittest.TestCase):
    def test_tipped_warning_and_recovery_are_emitted_once(self):
        monitor = RuntimeMonitor()
        self.assertEqual(monitor.update(frame(1, tipped=True), {}), [])
        warning = monitor.update(frame(9, tipped=True), {})
        self.assertEqual([e["kind"] for e in warning], ["tipped"])
        self.assertEqual(monitor.update(frame(20, tipped=True), {}), [])
        self.assertEqual(monitor.update(frame(21), {})[0]["type"], "runtime_recovered")

    def test_stuck_movement_is_distinct_from_long_idle_and_progress(self):
        commands = {"red": {"3": {"move": [.8, 0]}}}
        monitor = RuntimeMonitor()
        monitor.update(frame(0), commands)
        self.assertEqual(monitor.update(frame(11), commands), [])
        self.assertEqual(monitor.update(frame(12, x=2.1), commands)[0]["kind"], "no_progress")
        self.assertEqual(monitor.update(frame(13, x=3.), commands)[0]["type"], "runtime_recovered")
        monitor.update(frame(14, x=3.), {})
        warning = monitor.update(frame(44, x=3.), {})
        self.assertEqual(warning[0]["kind"], "idle")
        self.assertIn("可能在驻守", warning[0]["message"])

    def test_hangars_dead_unpowered_and_working_robots_are_not_idle_bugs(self):
        for updates in ({"role": "aerial"}, {"alive": False}, {"powered": False}):
            monitor = RuntimeMonitor()
            self.assertEqual(monitor.update(frame(0, **updates), {}), [])
            self.assertEqual(monitor.update(frame(90, **updates), {}), [])
        for operation in ("fire", "assembly_confirm", "install_launcher", "rescue"):
            monitor = RuntimeMonitor()
            command = {"red": {"3": {operation: True}}}
            monitor.update(frame(0), command)
            self.assertEqual(monitor.update(frame(90), command), [])


class MatchLogApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.app = create_app("trusted-local", self.root / "submissions", self.root / "data", test_mode=True)
        self.addCleanup(self.app.state.arena.shutdown)
        self.client = TestClient(self.app)
        self.service = self.app.state.arena
        self.store = self.service.store
        self.metadata = {"teams": {team: {"name": team, "version": "v1", "mode": "team"} for team in ("red", "blue")}}

    def test_historical_replay_scans_and_caches_without_loading_the_full_file(self):
        mid = "legacy"
        self.store.create(mid, self.metadata)
        replay = self.store.directory / "replays" / "legacy.json"
        replay.parent.mkdir()
        lag = {"type": "policy_lag", "tick": 0, "time": 0, "team": "red", "slots": None}
        payload = {"format": "rmuc-replay-v4", "metadata": self.metadata,
                   "frames": [frame(t) for t in (0, 1, 13, 14, 45)],
                   "actions": [{"red": {"3": {"move": [1, 0]}}}] * 2 + [{}, {}],
                   "diagnostics": [lag], "result": {"policy_errors": 1, "winner": None}}
        # Unicode and braces in strings, plus an item spanning several read chunks.
        payload["frames"][1]["events"] = [{"type": "note", "tick": 20, "message": '机器人 { \\" } ' + "文" * 300000}]
        replay.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        self.store.finish(mid, {"policy_errors": 1, "winner": None}, replay)
        with patch.object(Path, "read_text", side_effect=AssertionError("replay must stream")):
            logs = replay_logs(replay, self.store.match(mid))
        self.assertEqual(logs["summary"], {"policy_errors": 0, "policy_lags": 1, "runtime_warnings": 2})
        response = self.client.get(f"/api/matches/{mid}/logs")
        self.assertEqual(response.status_code, 200, response.text)
        with patch("rmuc_arena.server.replay_logs", side_effect=AssertionError("cache must be reused")):
            self.assertEqual(self.client.get(f"/api/matches/{mid}/logs").json(), response.json())
        record = self.client.get(f"/api/matches/{mid}").json()
        self.assertEqual(record["result"]["policy_errors"], 0)
        self.assertEqual(record["result"]["policy_lags"], 1)
        self.assertNotIn(str(replay), response.text)
        log_path = self.store.directory / "logs" / "legacy.json"
        self.assertTrue(log_path.is_file())
        self.assertEqual(self.client.delete(f"/api/matches/{mid}").status_code, 200)
        self.assertFalse(log_path.exists())

    def test_logs_work_without_a_replay_and_unknown_matches_are_404(self):
        self.assertEqual(self.client.get("/api/matches/unknown/logs").status_code, 404)
        self.store.create("broken", self.metadata)
        self.store.finish("broken", {}, error="初始化失败")
        logs = self.client.get("/api/matches/broken/logs").json()
        self.assertEqual(logs["error"], "初始化失败")
        self.assertEqual(logs["entries"], [])

    def test_initialization_failure_preserves_traceback_and_publishes_error(self):
        self.store.create("failure", self.metadata)
        self.service.match_id, self.service.busy = "failure", True
        with patch("rmuc_arena.server.Battle", side_effect=RuntimeError("bad policy import")):
            self.service._run("failure", None, None, StartRequest())
        logs = self.client.get("/api/matches/failure/logs").json()
        failure = logs["entries"][-1]
        self.assertEqual(failure["type"], "match_error")
        self.assertIn("Traceback", failure["logs"][0])
        self.assertEqual(self.service.state()["error"], "bad policy import")
        self.assertFalse(self.service.busy)

    def test_incomplete_replay_returns_an_error_instead_of_looping(self):
        path = self.root / "truncated.json"
        path.write_text('{"frames":[{"tick":1')
        with self.assertRaises(ValueError):
            list(replay_items(path))

    def test_recorded_monitor_events_are_authoritative_when_old_frames_roll_off(self):
        warning = {"type": "runtime_warning", "id": "original", "tick": 1, "time": .05, "kind": "idle"}
        path = self.root / "bounded.json"
        path.write_text(json.dumps({"frames": [{**frame(0), "events": [warning]},
            {**frame(1), "events": [{"type": "shot", "tick": n} for n in range(20001)]}],
            "actions": [{}], "diagnostics": [warning]}))
        logs = replay_logs(path, {"id": "bounded", "status": "finished", "metadata": self.metadata})
        self.assertEqual(logs["summary"]["runtime_warnings"], 1)
        self.assertEqual(len([e for e in logs["entries"] if e["type"] == "runtime_warning"]), 1)

    def test_lag_and_symptom_warnings_do_not_count_as_policy_errors(self):
        self.assertEqual(diagnostic_summary([{"type": "policy_lag"}, {"type": "runtime_warning"},
            {"type": "policy_error"}]), {"policy_errors": 1, "policy_lags": 1, "runtime_warnings": 1})
