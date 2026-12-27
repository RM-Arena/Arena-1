"""Replay inspection stays available independently of numerical verification."""

import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from rmuc_arena.cli import main
from rmuc_arena.engine import STATIC_FRAME_KEYS, Match
from rmuc_arena.replays import replay_items, verify_replay


class ReplayTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "match.json"

    def test_older_snapshots_are_readable_but_never_run_on_the_current_engine(self):
        for version in ("rmuc-replay-v1", "rmuc-replay-v2"):
            with self.subTest(version=version), patch("rmuc_arena.replays.Match") as engine:
                frame = {"tick": 0, "robots": [], "events": []}
                data = {"format": version, "metadata": {"seed": 42}, "frames": [frame]}
                self.path.write_text(json.dumps(data), encoding="utf-8")
                self.assertIn(("frames", frame), list(replay_items(self.path)))
                with redirect_stdout(StringIO()) as output:
                    self.assertEqual(main(["replay", "info", str(self.path)]), 0)
                self.assertEqual(json.loads(output.getvalue())["metadata"], data["metadata"])
                for command in (["replay", "verify"], ["verify-replay"]):
                    with redirect_stderr(StringIO()) as error:
                        self.assertEqual(main([*command, str(self.path)]), 1)
                    self.assertIn(version, error.getvalue())
                    self.assertIn("original Arena version", error.getvalue())
                engine.assert_not_called()

    def test_full_and_compact_replays_recheck_every_frame(self):
        for arena in ("rmuc2026", "rmuc2027"):
            actions = [{"red": {"3": {"move": [1, 0]}}}, {}]
            with Match(seed=42, duration=1, map_name=arena) as match:
                frames = [match.snapshot(), *(match.step(cmd) for cmd in actions)]
                digest = match.digest()
            metadata = {"seed": 42, "duration": 1, "map": arena, "engine_hash": frames[0]["engine_hash"]}
            for version in ("rmuc-replay-v3", "rmuc-replay-v4"):
                with self.subTest(arena=arena, version=version):
                    replay = {
                        "format": version,
                        "metadata": metadata,
                        "actions": actions,
                        "frames": [dict(frame) for frame in frames],
                        "result": {"digest": digest, "reason": None},
                    }
                    if version == "rmuc-replay-v4":
                        replay["static"] = {k: frames[0][k] for k in STATIC_FRAME_KEYS}
                        for frame in replay["frames"]:
                            for key in STATIC_FRAME_KEYS:
                                del frame[key]
                    self.path.write_text(json.dumps(replay), encoding="utf-8")
                    self.assertEqual(verify_replay(self.path)["digest"], digest)
                    replay["frames"][1]["time"] = 123
                    self.path.write_text(json.dumps(replay), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "diverges at tick 1"):
                        verify_replay(self.path)
