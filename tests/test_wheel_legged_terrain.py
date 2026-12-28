"""Wheel-legged robots climbing a complete flight under normal pilot commands."""

import math
import unittest

from rmuc_arena.engine import Match


class HighPointAccess(unittest.TestCase):
    def climb(self, model, start, speed):
        # Each side starts on its own trapezoid and turns towards the stairway.
        # Stop driving each robot separately once both wheel centres clear the top.
        slot = 7 if model == 2772 else 3
        headings = {"red": math.pi, "blue": 0.0}
        poses = {
            f"red-{slot}": {"x": start, "y": 2.9, "heading": headings["red"]},
            f"blue-{slot}": {"x": 28 - start, "y": 15 - 2.9, "heading": headings["blue"]},
        }
        lineups = {team: [{"slot": slot, "model": model}] for team in headings}
        with Match(42, 20, "rmuc2027", lineups=lineups, training_scenario={"robots": poses}) as match:
            for _ in range(30):
                match.step({})
            floor = {r["id"]: r["z"] for r in match.robots}
            climbing = set(headings)
            for _ in range(140):
                commands = {}
                for team, heading in headings.items():
                    action = {"heading": heading}
                    if team in climbing:
                        action.update(move=[-speed if team == "red" else speed, 0], climb=1.0)
                    commands[team] = {str(slot): action}
                frame = match.step(commands)
                self.assertFalse(any(e["type"] == "jump" for e in frame["events"]))
                for r in match.robots:
                    self.assertGreater(r["upright"], 0.7, r["id"])
                    if (r["x"] if r["team"] == "red" else 28 - r["x"]) < 2.38:
                        climbing.discard(r["team"])
                if not climbing:
                    break
            self.assertFalse(climbing, "did not reach the top")
            for _ in range(40):
                match.step({t: {str(slot): {"heading": h}} for t, h in headings.items()})
            for r in match.robots:
                self.assertLess(r["x"] if r["team"] == "red" else 28 - r["x"], 2.5)
                self.assertGreater(r["z"] - floor[r["id"]], 0.55)
                self.assertGreater(r["upright"], 0.90)
                self.assertTrue(r["grounded"])

    def test_both_flights_finish_on_the_landing_without_jumping(self):
        for model in (3, 304, 305, 2731, 2772):
            for start in (3.50, 3.55, 3.62, 3.70, 3.78, 3.85):
                for speed in (0.4, 0.8):
                    with self.subTest(model=model, start=start, speed=speed):
                        self.climb(model, start, speed)
