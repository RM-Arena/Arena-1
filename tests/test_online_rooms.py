"""WebSocket contracts for the standalone server, with one event loop per test."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from threading import Event
import unittest
from unittest.mock import patch

from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient

from rmuc_arena.online import GRACE_SECONDS
from rmuc_arena.online_server import accepts_gzip, create_online_app
from rmuc_arena.strategy_sources import ASTRA_KEY, BLITZ_KEY, NEON_KEY


WS = "/api/online/ws"


def seat(room, team, slot):
    return next(s for s in room["seats"] if s["team"] == team and s["slot"] == slot)


class AssetEncodingTests(unittest.TestCase):
    def test_packed_responses_respect_quality_and_explicit_exclusion(self):
        for header in ("br, gzip;q=0.6", "gzip", "*;q=1", "GZIP; q = 0.4"):
            self.assertTrue(accepts_gzip(header), header)
        for header in ("", "br", "gzip;q=0.0, *;q=1", "gzip;q=bad", "gzip;q=-1"):
            self.assertFalse(accepts_gzip(header), header)


class Driver:
    """Deterministic match clock and visibility. Real workers run in test_online_battle."""

    def __init__(self, seats, *, duration, team_strategies=None):
        self.team_strategies = team_strategies
        self.inputs = []
        self.pilots = set()
        self.finish = Event()
        self.closed = Event()
        robots = [dict(id=f"{s['team']}-{s['slot']}", team=s["team"], role="infantry") for s in seats]
        self.frame = dict(status="ready", tick=0, arena={}, robots=robots, events=[], teams={},
                          projectiles=[], runes={})

    def step(self):
        self.frame = {**self.frame, "tick": self.frame["tick"] + 1,
                      "status": "finished" if self.finish.is_set() else "running",
                      "events": [{"type": "shot", "robot": "blue-3"},
                                 {"type": "policy_error", "logs": ["private"]}]}
        return self.frame

    def views(self, teams):
        return {t: dict(enemies=[], enemy_drones=[], projectiles=[], teams={}, runes={}) for t in teams}

    def input(self, team, slot, action, assist):
        self.inputs.append((team, slot, action, assist))
        key = f"{team}-{slot}"
        if action is None:
            self.pilots.discard(key)
        else:
            self.pilots.add(key)

    def manual(self):
        return self.pilots.copy()

    def close(self):
        self.closed.set()


class OnlineRoomTests(unittest.TestCase):
    def setUp(self):
        stack = self.stack = ExitStack()
        self.addCleanup(stack.close)
        self.reader = stack.enter_context(ThreadPoolExecutor(max_workers=1))
        app = create_online_app(capacity=1, countdown=0)
        self.hub = app.state.online
        self.hub.factory = Driver
        self.client = stack.enter_context(TestClient(app))

    def connect(self, **hello):
        ws = self.stack.enter_context(self.client.websocket_connect(WS))
        ws.send_json(hello)
        return ws

    def receive(self, ws):
        # Bound blocking reads so a missing broadcast fails the test instead of hanging CI.
        return self.reader.submit(ws.receive_json).result(timeout=3)

    def until(self, ws, kind, predicate=lambda msg: True):
        for _ in range(50):
            msg = self.receive(ws)
            if msg["type"] == kind and predicate(msg):
                return msg
            self.assertNotEqual(msg["type"], "error", msg)
        self.fail(f"No matching {kind} message")

    def room(self, ws, predicate=lambda room: True):
        return self.until(ws, "room", lambda m: predicate(m["room"]))["room"]

    def join(self, **hello):
        ws = self.connect(**hello)
        welcome = self.until(ws, "welcome")
        room = self.room(ws)
        self.assertEqual(room["code"], welcome["code"])
        self.assertTrue(all("token" not in p for p in room["players"]))
        return ws, welcome

    def rejected(self, ws, **command):
        ws.send_json(command)
        error = self.until(ws, "error")
        self.assertFalse(error.get("fatal"))

    def denied(self, **hello):
        ws = self.connect(**hello)
        self.assertTrue(self.until(ws, "error")["fatal"])

    def claim(self, ws, me, team, slot):
        ws.send_json(dict(type="claim", team=team, slot=slot))
        return self.room(ws, lambda r: seat(r, team, slot)["owner"] == me)

    def start(self, host, *guests):
        for ws in (host, *guests):
            ws.send_json({"type": "ready"})
            # Order the start after the other sockets' ready messages.
            ws.send_json({"type": "ping"})
            self.until(ws, "pong")
        host.send_json({"type": "start"})
        self.until(host, "init")
        return self.room(host, lambda r: r["phase"] == "playing")

    def test_standalone_routes_and_handshake(self):
        self.assertTrue(self.client.get("/api/health").json()["online"])
        for path in ("/api/start", "/api/submissions", "/api/player", "/api/referee"):
            self.assertIn(self.client.post(path, json={}).status_code, (404, 405))
        with self.assertRaises(WebSocketDisconnect) as error:
            with self.client.websocket_connect(WS, headers={"origin": "https://elsewhere.invalid"}):
                self.fail("Accepted a cross-origin connection")
        self.assertEqual(error.exception.code, 1008)
        self.denied(type="create", name="  ")
        self.denied(type="join", code="missing", name="guest")
        _, host = self.join(type="create", name="A")
        self.denied(type="join", code=host["code"], name=" A ")
        self.denied(type="resume", code=host["code"], token="unknown")

    def test_contested_seat_is_exclusive_and_moving_releases_the_old_seat(self):
        a, first = self.join(type="create", name="A")
        b, second = self.join(type="join", code=first["code"].lower(), name="B")
        self.room(a, lambda r: len(r["players"]) == 2)
        for ws in (a, b):
            ws.send_json(dict(type="claim", team="red", slot=2))
        for ws in (a, b):
            ws.send_json({"type": "ping"})
        errors, owners = [], set()
        for ws in (a, b):
            while (packet := self.receive(ws))["type"] != "pong":
                if packet["type"] == "error":
                    errors.append(ws)
                elif packet["type"] == "room":
                    owners.add(seat(packet["room"], "red", 2)["owner"])
        self.assertEqual(len(errors), 1)
        winner, me = (a, first["me"]) if errors[0] is b else (b, second["me"])
        self.assertEqual(owners, {me})
        moved = self.claim(winner, me, "blue", 1)
        self.assertIsNone(seat(moved, "red", 2)["owner"])
        winner.send_json({"type": "release"})
        self.assertTrue(all(not s["owner"] for s in self.room(winner)["seats"]))

    def test_host_permissions_cards_and_readiness(self):
        a, host = self.join(type="create", name="A")
        b, guest = self.join(type="join", code=host["code"], name="B")
        self.rejected(a, type="start")
        self.rejected(b, type="ready")
        self.rejected(b, type="start")
        self.rejected(b, type="configure", team="red", slot=1, tactic="guard")
        self.rejected(a, type="configure", team="red", slot=1, model=2762)
        self.rejected(a, type="configure", team="red", slot=1, tactic="custom")
        self.rejected(a, type="claim", team="red", slot=4)
        a.send_json(dict(type="configure", team="red", slot=1, tactic="guard", open=False))
        configured = self.room(a, lambda r: not seat(r, "red", 1)["open"])
        self.assertEqual(seat(configured, "red", 1)["tactic"], "guard")
        self.rejected(b, type="claim", team="red", slot=1)
        self.claim(b, guest["me"], "blue", 2)
        self.rejected(a, type="configure", team="blue", slot=2, model=2732)
        self.rejected(a, type="start")
        b.send_json({"type": "ready"})
        self.room(b, lambda r: any(p["ready"] for p in r["players"]))
        b.send_json(dict(type="configure", team="blue", slot=2, tactic="assault"))
        updated = self.room(b, lambda r: seat(r, "blue", 2)["tactic"] == "assault")
        self.assertFalse(any(p["ready"] for p in updated["players"]))

    def test_team_selection_keeps_pilots_resets_readiness_and_restores_cards(self):
        a, host = self.join(type="create", name="A")
        b, guest = self.join(type="join", code=host["code"], name="B")
        self.room(a, lambda r: len(r["players"]) == 2)
        selection = dict(type="team_strategy", team="blue", strategy=ASTRA_KEY)
        self.rejected(b, **selection)
        for invalid in (dict(team=[]), dict(team="other"), dict(strategy=["cards"]), dict(strategy="../unsafe")):
            self.rejected(a, **{**selection, **invalid})
        a.send_json(dict(type="configure", team="blue", slot=1, open=False, tactic="guard"))
        self.room(a, lambda r: not seat(r, "blue", 1)["open"])
        self.claim(b, guest["me"], "blue", 2)
        b.send_json(dict(type="configure", team="blue", slot=2, model=2732, tactic="assault"))
        b.send_json(dict(type="ready"))
        self.room(a, lambda r: any(p["ready"] for p in r["players"]))
        a.send_json(selection)
        updated = self.room(a, lambda r: r["teamStrategies"]["blue"] == ASTRA_KEY)
        self.assertEqual(updated["teamStrategies"]["red"], "cards")
        self.assertEqual([(s["slot"], s["model"]) for s in updated["seats"] if s["team"] == "blue"],
                         [(1, 2712), (3, 305), (4, 305), (6, 2763), (7, 2772)])
        self.assertEqual(seat(updated, "blue", 3)["owner"], guest["me"])
        self.assertFalse(any(p["ready"] for p in updated["players"]))
        self.assertTrue(seat(updated, "blue", 1)["open"])
        self.rejected(a, type="start")
        self.rejected(a, type="configure", team="blue", slot=7, model=2731)
        self.rejected(b, type="configure", team="blue", slot=3, tactic="balanced")
        self.rejected(b, type="claim", team="blue", slot=6)
        a.send_json(dict(type="configure", team="blue", slot=7, open=False))
        self.room(a, lambda r: not seat(r, "blue", 7)["open"])
        self.rejected(b, type="claim", team="blue", slot=7)
        self.claim(a, host["me"], "blue", 1)
        a.send_json({**selection, "strategy": "cards"})
        restored = self.room(a, lambda r: r["teamStrategies"]["blue"] == "cards")
        self.assertEqual(seat(restored, "blue", 1)["owner"], host["me"])
        self.assertTrue(seat(restored, "blue", 1)["open"])
        self.assertEqual(seat(restored, "blue", 1)["tactic"], "guard")
        self.assertEqual(seat(restored, "blue", 2)["owner"], guest["me"])
        self.assertEqual(seat(restored, "blue", 2)["model"], 2732)
        self.assertEqual(seat(restored, "blue", 2)["tactic"], "assault")
        self.assertTrue(seat(restored, "blue", 5)["open"])

    def test_switching_between_whole_teams_restores_the_original_cards(self):
        a, _ = self.join(type="create", name="A")
        a.send_json(dict(type="configure", team="red", slot=2, tactic="guard"))
        self.room(a, lambda r: seat(r, "red", 2)["tactic"] == "guard")
        for key, hangar in ((NEON_KEY, 2761), (BLITZ_KEY, 2761), (ASTRA_KEY, 2763)):
            a.send_json(dict(type="team_strategy", team="red", strategy=key))
            room = self.room(a, lambda r: r["teamStrategies"]["red"] == key)
            self.assertEqual([(s["slot"], s["model"]) for s in room["seats"] if s["team"] == "red"],
                             [(1, 2712), (3, 305), (4, 305), (6, hangar), (7, 2772)])
        a.send_json(dict(type="team_strategy", team="red", strategy="cards"))
        restored = self.room(a, lambda r: r["teamStrategies"]["red"] == "cards")
        self.assertEqual([s["slot"] for s in restored["seats"] if s["team"] == "red"], [1, 2, 3, 4, 5])
        self.assertEqual(seat(restored, "red", 2)["tactic"], "guard")

    def test_cannot_replace_a_human_with_an_aircraft_in_either_direction(self):
        a, host = self.join(type="create", name="A")
        a.send_json(dict(type="configure", team="red", slot=4, model=2731, open=True))
        a.send_json(dict(type="configure", team="red", slot=2, model=2762))
        self.room(a, lambda r: seat(r, "red", 2)["model"] == 2762)
        self.claim(a, host["me"], "red", 4)
        change = dict(type="team_strategy", team="red", strategy=ASTRA_KEY)
        self.rejected(a, **change)
        self.claim(a, host["me"], "red", 1)
        a.send_json(change)
        self.room(a, lambda r: r["teamStrategies"]["red"] == ASTRA_KEY)
        self.claim(a, host["me"], "red", 3)
        self.rejected(a, **{**change, "strategy": "cards"})
        self.claim(a, host["me"], "red", 7)
        a.send_json({**change, "strategy": "cards"})
        restored = self.room(a, lambda r: r["teamStrategies"]["red"] == "cards")
        self.assertEqual(seat(restored, "red", 2)["model"], 2762)
        self.assertEqual(seat(restored, "red", 5)["owner"], host["me"])

    def test_spectator_host_can_start_both_team_strategies_and_reset(self):
        a, host = self.join(type="create", name="A")
        for team in ("red", "blue"):
            a.send_json(dict(type="team_strategy", team=team, strategy=ASTRA_KEY))
        self.room(a, lambda r: all(v == ASTRA_KEY for v in r["teamStrategies"].values()))
        a.send_json(dict(type="start"))
        self.room(a, lambda r: r["phase"] == "playing")
        driver = self.hub.rooms[host["code"]].battle
        self.assertEqual(driver.team_strategies, {"red": ASTRA_KEY, "blue": ASTRA_KEY})
        self.rejected(a, type="team_strategy", team="red", strategy="cards")
        driver.finish.set()
        self.room(a, lambda r: r["phase"] == "finished")
        a.send_json(dict(type="reset"))
        lobby = self.room(a, lambda r: r["phase"] == "lobby")
        self.assertEqual(lobby["teamStrategies"], driver.team_strategies)

    def test_mixed_exhibition_does_not_require_a_pilot(self):
        a, host = self.join(type="create", name="A")
        a.send_json(dict(type="team_strategy", team="red", strategy=ASTRA_KEY))
        self.room(a, lambda r: r["teamStrategies"]["red"] == ASTRA_KEY)
        a.send_json(dict(type="start"))
        room = self.room(a, lambda r: r["phase"] == "playing")
        self.assertEqual(room["teamStrategies"], {"red": ASTRA_KEY, "blue": "cards"})
        self.assertEqual({r["id"] for r in self.until(a, "frame")["frame"]["robots"]},
                         {f"{s['team']}-{s['slot']}" for s in room["seats"]})
        self.rejected(a, type="input", round=room["round"], seq=1, action={"fire": True})
        self.hub.rooms[host["code"]].battle.finish.set()
        self.room(a, lambda r: r["phase"] == "finished")

    def test_disconnect_transfers_host_and_resume_replaces_only_the_old_connection(self):
        a, host = self.join(type="create", name="A")
        b, guest = self.join(type="join", code=host["code"], name="B")
        self.claim(a, host["me"], "red", 2)
        a.close()
        offline = self.room(b, lambda r: r["host"] == guest["me"])
        self.assertFalse(next(p for p in offline["players"] if p["id"] == host["me"])["connected"])
        self.rejected(b, type="claim", team="red", slot=2)
        resume = dict(type="resume", code=host["code"], token=host["token"])
        old, identity = self.join(**resume)
        self.assertEqual(identity["me"], host["me"])
        current, restored = self.join(**{**resume, "token": identity["token"]})
        with self.assertRaises(WebSocketDisconnect) as replaced:
            self.receive(old)
        self.assertEqual(replaced.exception.code, 4001)
        self.rejected(current, type="start")
        current.send_json({"type": "leave"})
        released = self.room(b, lambda r: len(r["players"]) == 1)
        self.assertIsNone(seat(released, "red", 2)["owner"])
        self.denied(**{**resume, "token": restored["token"]})
        self.claim(b, guest["me"], "red", 2)

    def test_expired_lobby_reservation_drops_its_token_and_seat(self):
        a, host = self.join(type="create", name="A")
        b, guest = self.join(type="join", code=host["code"], name="B")
        self.claim(b, guest["me"], "blue", 3)
        b.close()
        self.room(a, lambda r: any(not p["connected"] for p in r["players"]))

        def sweep_reservation():
            room = self.hub.rooms[host["code"]]
            player = room.players[guest["me"]]
            deadline = player.disconnected + GRACE_SECONDS
            # Disconnect and sweep can share a monotonic tick on Windows.
            # Advance only the room clock, leaving asyncio's timeouts intact.
            with patch("rmuc_arena.online.time") as clock:
                clock.monotonic.return_value = deadline - 1
                self.hub.expire()
                self.assertIn(player.id, room.players)
                self.assertIsNotNone(room.seat_of(player))
                clock.monotonic.return_value = deadline + 1
                self.hub.expire()

        self.client.portal.call(sweep_reservation)
        expired = self.room(a, lambda r: len(r["players"]) == 1)
        self.assertIsNone(seat(expired, "blue", 3)["owner"])
        self.denied(type="resume", code=host["code"], token=guest["token"])

    def test_live_inputs_use_bound_seat_ignore_stale_packets_and_resume_mid_game(self):
        a, host = self.join(type="create", name="A")
        b, guest = self.join(type="join", code=host["code"], name="B")
        observer, _ = self.join(type="join", code=host["code"], name="Observer")
        self.claim(a, host["me"], "red", 2)
        self.claim(b, guest["me"], "blue", 3)
        room = self.start(a, b)
        driver = self.hub.rooms[host["code"]].battle
        red, blue, full = [self.until(ws, "frame")["frame"] for ws in (a, b, observer)]
        self.assertEqual({r["team"] for r in red["robots"]}, {"red"})
        self.assertEqual({r["team"] for r in blue["robots"]}, {"blue"})
        self.assertEqual(len(full["robots"]), 10)
        self.assertEqual(red["events"], [])
        self.assertEqual(full["events"], [{"type": "shot", "robot": "blue-3"}])
        self.denied(type="join", code=host["code"], name="Late")
        self.rejected(a, type="release")
        cmd = dict(type="input", round=room["round"], seq=2, action={"move": [1, 0]})
        self.rejected(observer, **cmd)
        self.rejected(b, **cmd, team="red", slot=2)
        for msg in (cmd, {**cmd, "seq": 1}, cmd, {**cmd, "round": 0, "seq": 3}):
            b.send_json(msg)
        b.send_json({"type": "ping"})
        self.until(b, "pong")
        self.assertEqual(driver.inputs, [("blue", 3, cmd["action"], None)])
        self.room(a, lambda r: seat(r, "blue", 3)["manual"])
        b.close()
        self.room(a, lambda r: any(not p["connected"] for p in r["players"]))
        new, _ = self.join(type="resume", code=host["code"], token=guest["token"])
        self.until(new, "init")
        restored = self.until(new, "frame")["frame"]
        self.assertEqual({r["team"] for r in restored["robots"]}, {"blue"})
        new.send_json({**cmd, "seq": 0})
        new.send_json({"type": "leave"})
        self.room(a, lambda r: seat(r, "blue", 3)["owner"] is None)
        self.assertEqual(driver.inputs[1:], [("blue", 3, cmd["action"], None), ("blue", 3, None, None)])
        driver.finish.set()
        self.room(a, lambda r: r["phase"] == "finished")
        self.assertTrue(driver.closed.wait(2))
        self.rejected(observer, type="reset")
        a.send_json({"type": "reset"})
        lobby = self.room(a, lambda r: r["phase"] == "lobby")
        self.assertFalse(any(p["ready"] for p in lobby["players"]))

    def test_rooms_are_isolated_and_share_the_server_game_limit(self):
        a, first = self.join(type="create", name="A")
        b, second = self.join(type="create", name="A")
        self.assertNotEqual(first["code"], second["code"])
        self.denied(type="resume", code=first["code"], token=second["token"])
        self.claim(a, first["me"], "red", 1)
        self.claim(b, second["me"], "red", 1)
        self.start(a)
        b.send_json({"type": "ready"})
        self.room(b, lambda r: r["players"][0]["ready"])
        self.rejected(b, type="start")
        self.assertEqual(self.hub.rooms[second["code"]].phase, "lobby")
