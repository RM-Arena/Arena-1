"""A development task either shows its agent the existing strategies or asks for an independent design."""
import json
from pathlib import Path
import tempfile
import time
import unittest

from fastapi.testclient import TestClient
from rmuc_arena import seasons
from rmuc_arena.server import create_app
from rmuc_arena.strategy_sources import ASTRA_PATH, BUNDLED_TEAMS
from rmuc_arena.submissions import refresh_workspace, validate_workspace
from tests.showcase_fixture import write_showcase


class ReferenceStrategyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.registry = self.root / "registry.json"
        self.app = create_app("trusted-local", self.root / "submissions", self.root / "data", test_mode=True, workspace_registry=self.registry)
        self.addCleanup(self.app.state.training.shutdown)
        self.addCleanup(self.app.state.arena.shutdown)
        self.client = TestClient(self.app)

    def create(self, name, **body):
        response = self.client.post("/api/training-workspaces", json={"name": name, "mode": "team", "season": "2027", **body})
        self.assertEqual(response.status_code, 200, response.text)
        return Path(response.json()["workspace"]), response.json()

    def session(self, workspace):
        training = json.loads((workspace / "agent.json").read_text(encoding="utf-8"))["training"]
        return "/api/training/" + training["session_id"], {"Authorization": "Bearer " + training["token"]}

    def test_the_two_choices_are_two_different_instructions(self):
        hidden, response = self.create("alone")
        self.assertEqual(response["references"], "hidden")
        visible, response = self.create("informed", references="visible")
        self.assertEqual(response["references"], "visible")
        alone, informed = ((w / "AGENT_TASK.md").read_text(encoding="utf-8") for w in (hidden, visible))
        self.assertIn("## 参考策略：不可见", alone)
        self.assertIn("## Reference strategies: hidden", alone)
        self.assertNotIn("reference/", alone)
        self.assertFalse((hidden / "reference").exists())
        self.assertIn("## 参考策略：可见", informed)
        self.assertIn("## Reference strategies: visible", informed)
        self.assertEqual({p.name for p in (visible / "reference").iterdir()}, set(BUNDLED_TEAMS))
        for key, source in BUNDLED_TEAMS.items():
            self.assertNotIn(key, alone)
            self.assertIn(f"`reference/{key}/`", informed)
            self.assertEqual((visible / "reference" / key / "strategy.py").read_bytes(), (source / "strategy.py").read_bytes())
        # Both ask the agent for its own name, in both languages.
        for task in (alone, informed):
            self.assertIn("## 填写你的模型名", task)
            self.assertIn("## Sign with your model name", task)

    def test_the_briefing_previews_the_text_the_workspace_receives(self):
        lineup = seasons.default_lineup("2027")
        briefing = self.client.post("/api/team-briefing", json={"team_lineup": lineup, "season": "2027"}).json()
        for choice in ("hidden", "visible"):
            response = self.client.post("/api/team-workspaces", json={"name": "team-" + choice, "team_lineup": lineup, "season": "2027", "references": choice})
            self.assertEqual(response.status_code, 200, response.text)
            task = Path(response.json()["task_file"]).read_text(encoding="utf-8")
            for lang in ("zh", "en"):
                self.assertIn(briefing["references"][choice][lang], task)

    def test_reference_files_are_protected_and_survive_a_refresh(self):
        workspace, _ = self.create("informed", references="visible")
        # Reading or importing a reference may leave caches behind; only its own files are protected.
        (workspace / "reference/gemini4_neon/__pycache__").mkdir()
        validate_workspace(workspace, self.registry)
        refresh_workspace(workspace, self.registry)
        validate_workspace(workspace, self.registry)
        self.assertIn("## 参考策略：可见", (workspace / "AGENT_TASK.md").read_text(encoding="utf-8"))
        source = workspace / "reference/gemini4_neon/strategy.py"
        source.write_text(source.read_text(encoding="utf-8") + "# edited\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "reference/gemini4_neon/strategy.py"):
            validate_workspace(workspace, self.registry)

    def test_only_a_visible_task_may_practise_against_a_reference(self):
        hidden, _ = self.create("alone")
        base, headers = self.session(hidden)
        body = {"opponent": ASTRA_PATH.name, "duration": 1}
        refused = self.client.post(base + "/tests", json=body, headers=headers)
        self.assertEqual(refused.status_code, 403)
        self.assertNotIn("reference", refused.json()["detail"])
        visible, _ = self.create("informed", references="visible")
        write_showcase(visible)
        base, headers = self.session(visible)
        self.assertEqual(self.client.post(base + "/tests", json={**body, "opponent": "claude_opus55_xhigh_2027_team"}, headers=headers).status_code, 403)
        started = self.client.post(base + "/tests", json=body, headers=headers)
        self.assertEqual(started.status_code, 200, started.text)
        deadline = time.monotonic() + 240
        while (job := self.client.get(f"{base}/tests/{started.json()['job_id']}", headers=headers).json())["status"] in ("queued", "running"):
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.05)
        self.assertEqual(job["status"], "finished", job)
        replay = self.client.get(f"{base}/tests/{job['id']}/replays/0", headers=headers).json()
        # Each side plays the hardware it was written for.
        self.assertEqual(replay["metadata"]["teams"]["blue"]["name"], ASTRA_PATH.name)
        self.assertEqual(replay["metadata"]["red_lineup"], seasons.default_lineup("2027"))
        self.assertEqual(replay["metadata"]["blue_lineup"], json.loads((ASTRA_PATH / "manifest.json").read_text())["team_lineup"])

    def test_other_entries_never_become_references(self):
        workspace, _ = self.create("first")
        write_showcase(workspace)
        base, headers = self.session(workspace)
        entry = self.client.post(base + "/submit", json={}, headers=headers).json()["entry"]
        for query in ({"mode": "team", "season": "2027"}, {"mode": "team", "season": "2026"}):
            listed = self.client.get("/api/reference-strategies", params=query).json()
            self.assertTrue(listed)
            self.assertNotIn(entry, {s["key"] for s in listed})
        adaptive = self.client.get("/api/reference-strategies", params={"mode": "adaptive", "robot": 2731, "season": "2027"}).json()
        self.assertTrue(adaptive)
        self.assertEqual({s["mode"] for s in adaptive}, {"adaptive"})


if __name__ == "__main__":
    unittest.main()
