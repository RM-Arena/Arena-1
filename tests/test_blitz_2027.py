"""Claude Opus 5.6 · 闪击: registration, symmetry, the opening rush and its fallbacks."""
import copy
import importlib.util
import json
import math
import sys
import time
import unittest
from unittest.mock import patch

from rmuc_arena import sdk
from rmuc_arena.engine import Match
from rmuc_arena.models import mirrored_lineups
from rmuc_arena.showcase import is_bundled, load_profile, load_showcase
from rmuc_arena.strategy_sources import BLITZ_KEY, BLITZ_PATH, BUNDLED_TEAMS, DEFAULT_PAIRS, NEON_KEY, NEON_PATH
from rmuc_arena.submissions import load_submission

LINEUP = {"1": 2712, "3": 305, "4": 305, "6": 2761, "7": 2772}
ENEMY = {"red": "blue", "blue": "red"}


def load_team(path, name):
    _, entries = load_submission(path)
    spec = importlib.util.spec_from_file_location(name, entries["team"])
    team = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {"sdk": sdk}):
        spec.loader.exec_module(team)
    return team


class BlitzTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.team = load_team(BLITZ_PATH, "blitz_2027")
        with Match(7, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as game:
            cls.openings = {side: game.observation(side) for side in ENEMY}

    def play(self, side, until, *, seed=7, silent=False, watch=None, rival=None):
        """Run the team through the real engine, against an idle side or another team."""
        state, theirs, slowest = None, None, 0.0
        events = []
        shot = (lambda view, r: None) if silent else self.team.structure_shot
        with patch.object(self.team, "structure_shot", shot), \
                Match(seed, 420, "rmuc2027", lineups=mirrored_lineups(LINEUP, "2027")) as game:
            while game.status != "finished" and game.time < until:
                obs = game.observation(side)
                started = time.process_time()
                orders, state = self.team.act(obs, state)
                slowest = max(slowest, time.process_time() - started)
                state = json.loads(json.dumps(state, allow_nan=False))
                commands = {side: orders}
                if rival:
                    commands[ENEMY[side]], theirs = rival.act(game.observation(ENEMY[side]), theirs)
                for _ in range(2):
                    if game.status == "finished":
                        break
                    frame = game.step(commands)
                    events += [(frame["time"], e) for e in frame["events"]]
                    if watch:
                        watch(frame)
            return game.snapshot(), events, state, slowest

    def test_registration_and_public_card(self):
        manifest, _ = load_submission(BLITZ_PATH)
        self.assertEqual((manifest["mode"], manifest["team_lineup"]), ("team", LINEUP))
        self.assertTrue(is_bundled(BLITZ_PATH))
        self.assertIn(BLITZ_KEY, BUNDLED_TEAMS)
        self.assertEqual(DEFAULT_PAIRS["2027"], (NEON_KEY, BLITZ_KEY))
        profile, card = load_profile(BLITZ_PATH), load_showcase(BLITZ_PATH)
        self.assertEqual(profile["agent"], {"provider": "anthropic", "model": "Claude Opus 5.6"})
        self.assertEqual(profile["display_name"], card["title"])
        # The pre-match tactics cut needs one numbered unit with a route per robot.
        self.assertEqual([u["name"].split()[0] for u in card["units"]], ["1", "3", "4", "6", "7"])
        for unit in card["units"]:
            self.assertTrue(unit["role"])
            self.assertGreaterEqual(len(unit["route"]), 2)

    def test_red_and_blue_openings_mirror_each_other(self):
        orders = {side: self.team.act(copy.deepcopy(self.openings[side]), None)[0] for side in ENEMY}
        self.assertEqual(set(orders["red"]), {"1", "3", "4", "6", "7"})
        for slot in ("3", "4", "7"):
            red, blue = orders["red"][slot], orders["blue"][slot]
            for a, b in zip(red["move"], blue["move"]):
                self.assertAlmostEqual(a, -b, places=6)
            # Aim is left out: both outpost rotors start at the same field angle, not mirrored.
            self.assertAlmostEqual(abs(self.team.wrap(red["heading"] - blue["heading"])), math.pi, places=6)
        self.assertEqual(orders["red"]["6"]["drones"], {str(k): {"launch": True} for k in range(1, 5)})

    def test_rush_breaks_the_outpost_and_the_base(self):
        for side in ENEMY:
            with self.subTest(side=side):
                final, events, state, slowest = self.play(side, 40)
                opened = next(t for t, e in events if e["type"] == "outpost_destroyed" and e["team"] == ENEMY[side])
                self.assertLess(opened, 4.5)
                self.assertEqual((final["status"], final["winner"]), ("finished", side))
                self.assertLess(final["time"], 30)
                self.assertNotIn("faults", state)
                self.assertNotIn("race", state["brawl"], "nobody is racing us: every shot belongs to the outpost and the base")
                self.assertFalse([e for _, e in events if e["type"] in ("invalid_action", "overheat")
                                  and str(e.get("robot", side)).startswith(side)])
                friendly = [e for _, e in events if e["type"] == "drone_hit"]
                self.assertFalse(friendly, "our own pellets must not bring our drones down")
                self.assertLess(slowest, 0.1)

    def test_every_ram_waits_its_turn_on_a_plate(self):
        _, events, _, _ = self.play("red", 12)
        strikes = [e for _, e in events if e["type"] == "drone_strike"]
        self.assertGreaterEqual(sum(e["valid"] for e in strikes), 11)
        self.assertLessEqual(sum(not e["valid"] for e in strikes), 1)

    def test_default_pairing_is_won_with_the_energy_mechanism_and_the_fight_on_the_deck(self):
        """The enemy charges the highland too: light every lamp once, stop its sentry, then take the base."""
        final, events, state, _ = self.play("blue", 150, rival=load_team(NEON_PATH, "neon_2027"))
        self.assertTrue(state["brawl"]["race"])
        self.assertNotIn("faults", state)
        self.assertEqual((final["status"], final["winner"], final["reason"]), ("finished", "blue", "base_destroyed"))
        self.assertGreater(final["bases"]["blue"]["hp"], 2000)
        lamps = [(t, e) for t, e in events if e["type"].startswith("rune") and e.get("team") == "blue"]
        lit = next(t for t, e in lamps if e["type"] == "rune_activated")
        self.assertLess(lit, 4.6)
        opening = [e for t, e in lamps if t <= lit and e["type"] == "rune_hit"]
        self.assertEqual([e["valid"] for e in opening], [True] * 5, "a second pellet on a dead lamp resets the sequence")
        self.assertEqual(len({e["arm"] for e in opening}), 5)
        fallen = [e["robot"] for _, e in events if e["type"] == "destroy"]
        self.assertGreater(fallen.count("red-7"), fallen.count("blue-7"))

    def facing(self, **enemy):
        """A view with our sentry on the deck and one hostile sentry in front of it."""
        obs = copy.deepcopy(self.openings["red"])
        mine = next(r for r in obs["robots"] if r["slot"] == 7)
        mine.update(x=14.0, y=4.9, z=0.37, ammo=200)
        foe = dict(copy.deepcopy(mine), id="blue-7", team="blue", x=12.4, y=8.7, heading=0.0, aim=0.0, defense_buff=0.0)
        foe.update(enemy)
        obs["enemies"] = [e for e in obs["enemies"] if e["role"] == "aerial"] + [foe]
        obs["time"], obs["tick"] = 12.0, 240
        return obs, foe

    def test_a_wreck_in_front_of_the_target_holds_fire(self):
        obs, foe = self.facing()
        view = self.team.View(obs, {})
        gunner, target = view.mine[7], next(e for e in view.foes if e["role"] == "sentry")
        self.assertTrue(self.team.robot_shot(view, gunner, target).clear)
        obs["enemies"].append(dict(copy.deepcopy(foe), id="blue-3", slot=3, role="infantry", alive=False, hp=0, x=12.8, y=7.75))
        view = self.team.View(obs, {})
        self.assertFalse(self.team.robot_shot(view, view.mine[7], target).clear)

    def test_the_base_comes_first_once_finishing_it_is_quicker(self):
        obs, _ = self.facing()
        obs["positions"]["red_outpost"].update(controller="red", control="temporary")
        self.assertTrue(self.team.View(copy.deepcopy(obs), {"brawl": {"race": True}}).brawl)
        obs["bases"]["blue"]["hp"] = 1500.0
        self.assertFalse(self.team.View(obs, {"brawl": {"race": True}}).brawl)

    def test_the_deck_sells_ammunition_only_under_full_control(self):
        obs, _ = self.facing()
        obs["positions"]["red_outpost"].update(controller="red", control="temporary")
        view = self.team.View(obs, {})
        self.assertIsNone(self.team.depot(view, view.mine[7]))
        obs["positions"]["blue_outpost"].update(controller="red", control="full")
        view = self.team.View(obs, {})
        card = self.team.depot(view, view.mine[7])
        zone = next(z for z in obs["arena"]["zones"] if z["id"] == "blue_outpost")["polygon"]
        inside = False
        for (ax, ay), (bx, by) in zip(zone, zone[-1:] + zone[:-1]):
            if (ay > card[1]) != (by > card[1]) and card[0] < (bx - ax) * (card[1] - ay) / (by - ay) + ax:
                inside = not inside
        self.assertTrue(inside)

    def test_keeps_deciding_while_the_whole_team_is_down_and_blind(self):
        """With no robot left to see it, the referee stops publishing how the mechanism turns."""
        obs = copy.deepcopy(self.openings["blue"])
        _, state = self.team.act(copy.deepcopy(obs), None)
        for robot in obs["robots"]:
            if robot["role"] != "aerial":
                robot.update(alive=False, hp=0.0)
        obs["runes"]["blue"].update(targets=[], angle=None, angular_velocity=None, angular_acceleration=None)
        obs["enemies"], obs["time"], obs["tick"] = [], 43.1, 862
        obs["teams"]["blue"]["resources"] = 500.0
        for memory in (state, None):
            orders, after = self.team.act(copy.deepcopy(obs), memory)
            self.assertNotIn("faults", after)
            self.assertTrue(orders["7"]["revive"])

    def test_no_orders_for_robots_a_pilot_has_taken(self):
        obs = copy.deepcopy(self.openings["red"])
        obs["controlled_ids"] = ["1", "4", "6"]
        orders, _ = self.team.act(obs, None)
        self.assertEqual(set(orders), {"1", "4", "6"})

    def test_one_failing_robot_does_not_stop_the_others(self):
        obs = copy.deepcopy(self.openings["red"])
        with patch.object(self.team, "porter", side_effect=RuntimeError("boom")):
            orders, state = self.team.act(obs, None)
        self.assertEqual(state["faults"], 1)
        self.assertEqual(orders["1"]["move"], [0.0, 0.0])
        self.assertTrue(orders["6"]["drones"])

    def test_opponents_are_never_recognised_by_name(self):
        """Opponents are judged by role, position and referee data only."""
        source = (BLITZ_PATH / "strategy.py").read_text(encoding="utf-8")
        for word in ("astra", "gpt", "gemini", "deepseek", "dsv4", "step5", "obs[\"seed\"]", "roster"):
            self.assertNotIn(word, source.lower())

    def test_heavy_reserve_assembles_when_the_rush_does_not_finish(self):
        final, _, state, _ = self.play("red", 75, silent=True)
        done = final["teams"]["red"]["completed_difficulties"]
        self.assertIn(1, done)
        self.assertNotIn("faults", state)
        self.assertEqual(final["status"], "running")


if __name__ == "__main__":
    unittest.main()
