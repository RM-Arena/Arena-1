"""The desktop app shows the release notes once after an upgrade, never after a first installation."""
import json
from pathlib import Path
import tempfile
import unittest

from fastapi.testclient import TestClient

from rmuc_arena import __version__
from rmuc_arena.release_notes import ReleaseNotes
from rmuc_arena.server import create_app


class ReleaseNotesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.data = self.root / "user"
        (self.root / "docs/releases").mkdir(parents=True)
        for version in ("0.8.2-beta.1", "0.8.2", "0.8.10"):
            (self.root / f"docs/releases/v{version}.md").write_text(f"# {version}\n", encoding="utf-8")

    def notes(self, version):
        return ReleaseNotes(self.data, version, self.root)

    def test_first_installation_shows_nothing_until_the_next_version(self):
        self.assertIsNone(self.notes("0.8.2").pending)
        self.assertIsNone(self.notes("0.8.2").pending)
        self.assertEqual(self.notes("0.8.10").pending, {"version": "0.8.10", "markdown": "# 0.8.10\n"})

    def test_upgrade_from_a_release_without_a_record_shows_until_closed(self):
        (self.data / ".arena_data").mkdir(parents=True)
        self.assertEqual(self.notes("0.8.2").pending["version"], "0.8.2")
        notes = self.notes("0.8.2")
        self.assertIsNotNone(notes.pending)
        notes.mark_seen()
        self.assertIsNone(notes.pending)
        self.assertIsNone(self.notes("0.8.2").pending)

    def test_beta_to_final_is_an_upgrade_and_a_downgrade_is_not(self):
        self.notes("0.8.2-beta.1")
        self.assertIsNotNone(self.notes("0.8.2").pending)
        self.notes("0.8.2").mark_seen()
        self.assertIsNone(self.notes("0.8.2-beta.1").pending)
        self.assertIsNone(self.notes("0.8.2").pending)

    def test_damaged_record_and_missing_notes_do_not_stop_the_app(self):
        (self.data / ".arena_data").mkdir(parents=True)
        record = self.data / ".arena_data/release-notes.json"
        for damaged in ("", "[]", '{"seen": null}', '{"seen": "latest"}'):
            with self.subTest(damaged=damaged):
                record.write_text(damaged, encoding="utf-8")
                self.assertIsNotNone(self.notes("0.8.2").pending)
        self.assertIsNone(self.notes("0.8.3").pending)

    def test_the_repository_has_notes_for_the_current_version(self):
        (self.data / ".arena_data").mkdir(parents=True)
        self.assertEqual(ReleaseNotes(self.data).pending["version"], __version__)

    def test_api_serves_pending_notes_until_they_are_closed(self):
        (self.data / ".arena_data").mkdir(parents=True)
        for index, notes in enumerate((self.notes("0.8.2"), None)):
            app = create_app("trusted-local", self.root / "submissions", self.root / f"data{index}",
                             test_mode=True, release_notes=notes)
            self.addCleanup(app.state.arena.shutdown)
            client = TestClient(app)
            self.assertEqual(client.get("/api/release-notes").json(), {"notes": notes and notes.pending})
            self.assertEqual(client.post("/api/release-notes/seen", json={}).status_code, 200)
            self.assertEqual(client.get("/api/release-notes").json(), {"notes": None})
        self.assertEqual(json.loads((self.data / ".arena_data/release-notes.json").read_text(encoding="utf-8")),
                         {"seen": "0.8.2"})


if __name__ == "__main__":
    unittest.main()
