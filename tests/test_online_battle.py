"""Online rooms run trusted preset cards with independent live pilots."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import Mock, patch

from rmuc_arena.engine import STATIC_FRAME_KEYS
from rmuc_arena.online_battle import MODELS, OnlineBattle, bundled_lineup
from rmuc_arena.runner import PLAYER_COAST, PLAYER_TIMEOUT
from rmuc_arena.strategy_sources import ASTRA_KEY, ASTRA_PATH, BLITZ_KEY, BUNDLED_TEAMS, NEON_KEY
from rmuc_arena.submissions import load_submission


def seats():
    return [
        dict(team=team, slot=slot, model=model, tactic=tactic)
        for team in ("red", "blue")
        for slot, (model, tactic) in enumerate((
            (2711, "balanced"), (2731, "assault"), (2732, "guard"),
            (2761, "balanced"), (2771, "guard"),
        ), 1)
    ]


def with_astra(*teams, key=ASTRA_KEY):
    roster = list(bundled_lineup(key).items())
    lineup = seats()
    for seat in lineup:
        if seat["team"] in teams:
            seat["slot"], seat["model"] = roster[seat["slot"] - 1]
    return lineup


class OnlineBattleTests(unittest.TestCase):
    def test_only_allowlisted_team_controllers_with_registered_slots(self):
        for invalid in ([], {"red": ASTRA_PATH}, {"blue": ["cards"]}, {"red": "../submission"},
                        {"green": ASTRA_KEY}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                OnlineBattle(seats(), team_strategies=invalid)
        for invalid in ({"slot": 2}, {"model": 2711}):
            lineup = with_astra("blue")
            lineup[5].update(invalid)
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                OnlineBattle(lineup, team_strategies={"blue": ASTRA_KEY})

    def test_mixed_deck_and_astra_share_the_field_and_pilot_handoff(self):
        lineup = with_astra("blue")
        room = OnlineBattle(lineup[::-1], duration=2, team_strategies={"red": "cards", "blue": ASTRA_KEY})
        self.addCleanup(room.close)
        battle = room.battle
        self.assertEqual([(t, s) for t, s, _ in battle.policies],
                         [("red", [n]) for n in range(1, 6)] + [("blue", None)])
        self.assertEqual(battle.metadata["teams"]["blue"]["version"], load_submission(ASTRA_PATH)[0]["version"])
        self.assertEqual({r["id"]: r["model_slot"] for r in room.frame["robots"]},
                         {f"{s['team']}-{s['slot']}": s["model"] for s in lineup})
        with self.assertRaises(ValueError):
            room.input("blue", 6, {"move": [1, 0]})
        with self.assertRaises(ValueError):
            room.input("red", 2, {"aim": 0, "pitch": 0}, "blue-2")
        for _ in range(12):
            room.step()
            if set(battle.held_commands["blue"]) == {"1", "3", "4", "6", "7"}:
                break
        self.assertEqual(set(battle.held_commands["blue"]), {"1", "3", "4", "6", "7"})
        room.input("red", 2, {"aim": 0, "pitch": 0}, "blue-7")
        room.input("blue", 7, {"move": [-1, 0], "fire": False})
        obs = battle.encoded_observations(battle.policies)
        self.assertEqual(obs[1].controlled_ids, ["2"])  # Red single card remains a live backup.
        self.assertEqual(set(obs[-1].controlled_ids), {"1", "3", "4", "6"})
        team_input = json.loads(obs[-1].payload)
        self.assertEqual(team_input["controlled_ids"], obs[-1].controlled_ids)
        self.assertEqual({r["slot"] for r in team_input["robots"]}, {1, 3, 4, 6, 7})
        self.assertEqual(room.manual(), {"red-2", "blue-7"})
        with patch.object(battle.match, "step", wraps=battle.match.step) as step:
            room.step()
            commands = step.call_args.args[0]
            self.assertEqual(commands["blue"]["7"]["move"], [-1, 0])
            self.assertTrue(all(commands["blue"][s] == battle.held_commands["blue"][s]
                                for s in ("1", "3", "4", "6")))
            room.step()
            self.assertNotIn("7", battle.held_commands["blue"])
            with patch("rmuc_arena.runner.time", wraps=time) as clock:
                clock.monotonic.return_value = time.monotonic() - PLAYER_TIMEOUT - 0.2
                room.input("blue", 7, {"move": [-1, 0]})
            room.step()
            room.step()
            self.assertIn("7", battle.held_commands["blue"])
            self.assertEqual(step.call_args.args[0]["blue"], battle.held_commands["blue"])
            self.assertEqual(room.manual(), {"red-2"})
            room.input("blue", 7, {"move": [1, 0]})
            room.step()
            self.assertEqual(step.call_args.args[0]["blue"]["7"]["move"], [1, 0])
            room.input("blue", 7, None)
            room.step()
            room.step()
            self.assertIn("7", battle.held_commands["blue"])
            self.assertEqual(step.call_args.args[0]["blue"], battle.held_commands["blue"])
        self.assertEqual(battle.result()["policy_errors"], 0, battle.diagnostics)

    def test_two_astras_have_independent_team_workers(self):
        room = OnlineBattle(with_astra("red", "blue"), duration=1,
                            team_strategies={"red": ASTRA_KEY, "blue": ASTRA_KEY})
        self.addCleanup(room.close)
        policies = room.battle.policies
        self.assertEqual([(team, slots) for team, slots, _ in policies], [("red", None), ("blue", None)])
        self.assertNotEqual(policies[0][2].process.pid, policies[1][2].process.pid)
        while room.frame["status"] != "finished":
            room.step()
        self.assertEqual(room.battle.result()["policy_errors"], 0, room.battle.diagnostics)
        for team in ("red", "blue"):
            self.assertEqual(set(room.battle.held_commands[team]), {"1", "3", "4", "6", "7"})

    def test_the_bundled_teams_can_face_each_other(self):
        for red_key, blue_key in ((NEON_KEY, BLITZ_KEY), (BLITZ_KEY, ASTRA_KEY)):
            with self.subTest(red=red_key, blue=blue_key):
                lineup = [s for s in with_astra("red", key=red_key) if s["team"] == "red"]
                lineup += [s for s in with_astra("blue", key=blue_key) if s["team"] == "blue"]
                room = OnlineBattle(lineup, duration=1, team_strategies={"red": red_key, "blue": blue_key})
                self.addCleanup(room.close)
                while room.frame["status"] != "finished":
                    room.step()
                self.assertEqual(room.battle.result()["policy_errors"], 0, room.battle.diagnostics)
                for team, key in (("red", red_key), ("blue", blue_key)):
                    self.assertEqual(room.battle.metadata["teams"][team]["version"],
                                     load_submission(BUNDLED_TEAMS[key])[0]["version"])
        with self.assertRaises(ValueError):  # Each team is bound to its own registered hangar.
            OnlineBattle(with_astra("red"), team_strategies={"red": BLITZ_KEY})
        with self.assertRaises(ValueError):
            OnlineBattle(with_astra("red"), team_strategies={"red": NEON_KEY})

    def test_only_builtin_cards_and_valid_five_robot_lineups(self):
        catalog = {item["id"]: item for item in json.loads(json.dumps(MODELS))}
        for seat in seats():
            self.assertEqual(set(catalog[seat["model"]]["tactics"]), {"balanced", "assault", "guard"})
        self.assertEqual(catalog[2761]["role"], "aerial")
        for invalid in ({"slot": 2}, {"team": "green"}, {"model": True}, {"model": 1},
                        {"model": 2762}, {"tactic": "../local"}, {"tactic": ["balanced"]}):
            lineup = seats()
            lineup[0].update(invalid)
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                OnlineBattle(lineup)
        with self.assertRaises(ValueError):
            OnlineBattle(seats()[:-1])

    def test_templates_come_only_from_the_server_and_are_removed_after_staging(self):
        lineup = seats()
        for seat in lineup:
            seat.update(path="../submitted", source="untrusted", strategy="downloaded")
        staged = []

        def check_decks(*args, decks, **kwargs):
            for seat in lineup:
                directory = decks[seat["team"]][seat["slot"] - 1]
                staged.append(directory)
                manifest, entries = load_submission(directory)
                self.assertEqual(manifest["robot"], seat["model"])
                code = entries[str(seat["model"])].read_text(encoding="utf-8")
                self.assertIn(f'TACTIC = "{seat["tactic"]}"', code)
                self.assertNotIn("untrusted", code)

        with patch("rmuc_arena.online_battle.Battle", side_effect=check_decks):
            OnlineBattle(lineup)
        self.assertEqual(len(staged), 10)
        self.assertTrue(all(not path.exists() for path in staged))

    def test_malformed_input_never_reaches_the_engine(self):
        with patch("rmuc_arena.online_battle.Battle") as constructor:
            room = OnlineBattle(seats())
        manual = constructor.return_value.set_manual
        for bad in ([], {"aim": True}, {"aim": float("nan")}, {"pitch": "0"},
                    {"move": [0, 1, 2]}, {"move": [0, 2]}, {"aim_point": [1, 2]},
                    {"aim_point": [1, 2, float("inf")]}, {"fire": 1}, {"posture": "invalid"},
                    {"messages": []}, {"drones": {}}, {"buy_ammo": {"remote": "yes"}},
                    {"buy_ammo": {"remote": True, "amount": -1}}, {"assembly": 5}):
            with self.subTest(action=bad), self.assertRaises(ValueError):
                room.input("red", 2, bad)
        for target in ("blue-99", "red-2-extra", ["blue-2"], "x" * 100):
            with self.subTest(target=target), self.assertRaises(ValueError):
                room.input("red", 2, {"aim": 0, "pitch": 0}, target)
        with self.assertRaises(ValueError):
            room.input("red", 2, {"fire": True}, "blue-3")
        manual.assert_not_called()
        action = {"aim": 0, "pitch": 0.1, "buy_ammo": {"remote": False, "amount": 10}}
        room.input("red", 2, action, "blue_outpost")
        manual.assert_called_once_with("red", 2, action, "blue_outpost")

    def test_parallel_start_failure_releases_successful_workers(self):
        workers = []

        def start(path, seed, *args, **kwargs):
            if seed == 4202:
                raise RuntimeError("startup failed")
            worker = Mock()
            workers.append(worker)
            return worker

        with patch("rmuc_arena.runner.Policy", side_effect=start), self.assertRaisesRegex(RuntimeError, "startup failed"):
            OnlineBattle(seats(), duration=1)
        self.assertTrue(workers)
        for worker in workers:
            worker.close.assert_called_once()

    def test_two_teams_three_pilots_and_independent_handoff_without_recording(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"RMUC_USER_DATA": tmp}):
            room = OnlineBattle(seats()[::-1], duration=1)
            self.addCleanup(room.close)
            battle = room.battle
            self.assertFalse(battle.record)
            self.assertEqual([(t, s[0]) for t, s, _ in battle.policies],
                             [(s["team"], s["slot"]) for s in seats()])
            self.assertEqual({r["id"]: r["model_slot"] for r in room.frame["robots"]},
                             {f"{s['team']}-{s['slot']}": s["model"] for s in seats()})
            for _, _, policy in battle.policies:
                self.assertIsNone(policy.process.poll())
            self.assertTrue(set(STATIC_FRAME_KEYS) <= room.frame.keys())
            with self.assertRaises(ValueError):
                room.input("red", 4, {"move": [0, 1]})  # aerial

            # Single-use purchases and recovery commands survive a later movement packet.
            room.step()
            self.assertEqual(room.frame["tick"], 1)
            room.input("red", 2, {"remote_heal": True})
            room.input("blue", 2, {"revive": True})
            room.input("red", 2, {"move": [0, 1]})
            room.input("blue", 2, {"move": [1, 0]})
            with patch.object(battle.match, "step", wraps=battle.match.step) as once:
                room.step()
                self.assertNotIn("remote_heal", once.call_args.args[0]["red"]["2"])
                room.step()
                self.assertTrue(once.call_args.args[0]["red"]["2"]["remote_heal"])
                self.assertTrue(once.call_args.args[0]["blue"]["2"]["revive"])
                room.step()
                self.assertNotIn("revive", once.call_args.args[0]["blue"]["2"])
            room.input("red", 2, None)
            room.input("blue", 2, None)

            # A slow first decision may legitimately miss the real-time budget.
            for _ in range(6):
                room.step()
                if all(len(values) == 5 for values in battle.held_commands.values()):
                    break
            self.assertTrue(all(len(values) == 5 for values in battle.held_commands.values()))
            moves = {("red", 2): [1, 0], ("red", 3): [0, 1], ("blue", 2): [-1, 0]}
            for (team, slot), move in moves.items():
                room.input(team, slot, {"move": move, "fire": False})
            with patch.object(battle.match, "step", wraps=battle.match.step) as step:
                self.assertIs(room.step(), room.frame)
                commands = step.call_args.args[0]
                self.assertEqual(room.manual(), {"red-2", "red-3", "blue-2"})
                for (team, slot), move in moves.items():
                    self.assertEqual(commands[team][str(slot)]["move"], move)
                    self.assertEqual(commands[team]["5"], battle.held_commands[team]["5"])

                # Backdate the two pilots separately, leaving the match clock and deadlines live.
                with patch("rmuc_arena.runner.time", wraps=time) as clock:
                    clock.monotonic.return_value = time.monotonic() - PLAYER_COAST - 0.1
                    room.input("red", 2, {"move": [1, 0], "fire": True})
                    clock.monotonic.return_value = time.monotonic() - PLAYER_TIMEOUT - 0.1
                    room.input("blue", 2, {"move": [-1, 0]})
                room.input("red", 3, None)
                room.step()
                commands = step.call_args.args[0]
                self.assertEqual(room.manual(), {"red-2"})
                self.assertTrue(commands["red"]["2"]["brake"])
                self.assertFalse(commands["red"]["2"]["fire"])
                self.assertEqual(commands["blue"]["2"], battle.held_commands["blue"]["2"])
                self.assertEqual(commands["red"]["3"], battle.held_commands["red"]["3"])

            views = room.views(["blue", "red"])
            for team in ("red", "blue"):
                self.assertEqual(views[team]["team"], team)
                self.assertEqual(views[team]["tick"], room.frame["tick"])
                self.assertNotIn("arena", views[team])
            while room.frame["tick"] < 20:
                frame = room.step()
                self.assertIsInstance(frame["events"], list)
                self.assertTrue(set(STATIC_FRAME_KEYS) <= frame.keys())
            self.assertEqual(room.frame["status"], "finished")
            self.assertEqual(len(battle.frames), 1)
            self.assertEqual(battle.actions, [])
            self.assertEqual(battle.result()["policy_errors"], 0, battle.diagnostics)
            room.close()
            self.assertTrue(all(policy.process.poll() is not None for _, _, policy in battle.policies))
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_engine_failure_still_closes_workers(self):
        with patch("rmuc_arena.runner.Policy", side_effect=lambda *a, **kw: Mock()):
            room = OnlineBattle(seats(), duration=1)
        room.battle.match.close()
        with self.assertRaises(RuntimeError):
            room.close()
        room.close()
        for _, _, policy in room.battle.policies:
            policy.close.assert_called_once()
