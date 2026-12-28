"""Private online rooms. All seat and session changes run on one ASGI event loop."""
from __future__ import annotations

import asyncio
import json
import logging
import secrets
import time
import unicodedata
from collections import deque
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from anyio import CancelScope
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from .engine import DT, STATIC_FRAME_KEYS
from .online_battle import MODELS, OnlineBattle, bundled_lineup
from .strategy_sources import BUNDLED_TEAMS

log = logging.getLogger(__name__)
MODELS_BY_ID = {item["id"]: item for item in MODELS}
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
GRACE_SECONDS = 60
MAX_PLAYERS = 12
MAX_MESSAGE = 4096


def encode(**payload):
    return json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def initial_seats():
    return [
        dict(team=team, slot=slot, model=model, tactic="balanced",
             open=MODELS_BY_ID[model]["role"] != "aerial", owner=None, manual=False)
        for team in ("red", "blue")
        for slot, model in enumerate((2711, 2731, 2732, 2761, 2771), 1)
    ]


class Peer:
    """Keep reliable controls ordered. A slow viewer only needs the newest frame."""
    def __init__(self, ws):
        self.ws = ws
        self.controls = deque()
        self.latest = None
        self.wake = asyncio.Event()
        self.sequence = -1
        self.closed = False

    def send(self, packet, snapshot=False):
        if snapshot:
            self.latest = packet
        elif len(self.controls) < 32:
            self.controls.append(packet)
        else:
            self.closed = True
        self.wake.set()

    async def write(self):
        while not self.closed:
            await self.wake.wait()
            if self.controls:
                payload = self.controls.popleft()
            else:
                payload, self.latest = self.latest, None
                self.wake.clear()
            if payload is not None:
                await asyncio.wait_for(self.ws.send_text(payload), timeout=5)


@dataclass
class Player:
    name: str
    peer: Peer | None
    id: str = field(default_factory=lambda: secrets.token_hex(6))
    token: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    ready: bool = False
    disconnected: float = 0.0

    def public(self):
        return dict(id=self.id, name=self.name, ready=self.ready, connected=self.peer is not None)


def public_frame(frame):
    # Static arena data travels in "init" only. Internal strategy logs never go on the wire.
    public = {k: v for k, v in frame.items() if k not in STATIC_FRAME_KEYS}
    public["events"] = [e for e in frame["events"] if "logs" not in e and
                        e["type"] not in ("policy_error", "policy_lag", "match_error")]
    return public


def team_frame(frame, team, obs):
    """Share team vision. Keep the fixed hangar, but hide unseen drones and enemies."""
    visible = {enemy["id"] for enemy in obs["enemies"]}
    drones = {d["id"] for d in obs.get("enemy_drones", [])}
    robots, hidden = [], set()
    for robot in frame["robots"]:
        if robot["team"] == team:
            robots.append(robot)
        elif robot["role"] == "aerial":
            shown = [d for d in robot.get("drones", []) if d["id"] in drones]
            hidden.update(d["id"] for d in robot.get("drones", []) if d["id"] not in drones)
            robots.append({**robot, "drones": shown})
        elif robot["id"] in visible:
            robots.append(robot)
        else:
            hidden.add(robot["id"])
    events = [e for e in frame["events"] if not any(
        isinstance(v, str) and v in hidden for v in e.values())]
    return {**frame, "robots": robots, "events": events, "projectiles": obs["projectiles"],
            "runes": obs["runes"], "teams": obs["teams"]}


def render_packets(battle, frame, teams, number):
    slim = public_frame(frame)
    packets = {None: encode(type="frame", round=number, frame=slim)}
    if frame["status"] != "finished" and teams:
        for team, obs in battle.views(teams).items():
            packets[team] = encode(type="frame", round=number, frame=team_frame(slim, team, obs))
    return packets


class Room:
    def __init__(self, hub, code):
        self.hub = hub
        self.code = code
        self.players: dict[str, Player] = {}
        self.seats = initial_seats()
        self.team_strategies = {"red": "cards", "blue": "cards"}
        self.saved_cards = {}
        self.host = None
        self.phase = "lobby"
        self.round = 0
        self.countdown = 0
        self.battle = self.task = self.init = None
        self.packets = {}
        self.stopped = False

    def seat_of(self, player):
        return next((s for s in self.seats if s["owner"] == player.id), None)

    def seat_at(self, msg):
        if type(msg.get("slot")) is int:
            for seat in self.seats:
                if seat["slot"] == msg["slot"] and seat["team"] == msg.get("team"):
                    return seat
        raise ValueError("无效席位")

    def broadcast(self, packet):
        for p in self.players.values():
            if p.peer:
                p.peer.send(packet)

    def publish(self):
        self.broadcast(encode(type="room", room=dict(
            code=self.code, phase=self.phase, round=self.round, countdown=self.countdown,
            host=self.host, seats=self.seats, teamStrategies=self.team_strategies,
            players=[p.public() for p in self.players.values()])))

    def unready(self):
        for p in self.players.values():
            p.ready = False

    def push_frame(self, player):
        seat = self.seat_of(player)
        packet = self.packets.get(seat["team"] if seat else None)
        if packet is None and self.phase == "finished":
            packet = self.packets.get(None)
        if packet and player.peer:
            player.peer.send(packet, snapshot=True)

    def join(self, peer, msg):
        if msg["type"] == "resume":
            token = msg.get("token")
            if not isinstance(token, str) or not token.isascii():
                raise ValueError("重连凭据无效")
            player = next((p for p in self.players.values() if secrets.compare_digest(p.token, token)), None)
            if not player:
                raise ValueError("席位已过期，请重新加入")
            if player.peer:
                player.peer.closed = True
                player.peer.wake.set()
            player.peer = peer
        else:
            if self.phase != "lobby":
                raise ValueError("比赛已开始，请等待房主返回房间")
            if len(self.players) >= MAX_PLAYERS:
                raise ValueError("房间已满")
            name = msg.get("name")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 16 or any(
                    unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in name):
                raise ValueError("请输入 1 至 16 个字符的昵称")
            name = name.strip()
            if any(p.name == name for p in self.players.values()):
                raise ValueError("房间内已有同名玩家，请换一个昵称")
            player = Player(name, peer)
            self.players[player.id] = player
        if not self.host:
            self.host = player.id
        peer.send(encode(type="welcome", code=self.code, me=player.id, token=player.token, models=MODELS))
        self.publish()
        if self.init:
            peer.send(self.init)
            self.push_frame(player)
        return player

    def disconnect(self, player, leave=False):
        player.peer = None
        player.disconnected = time.monotonic()
        player.ready = False
        if leave:
            seat = self.seat_of(player)
            if seat:
                if self.phase == "playing":
                    self.battle.input(seat["team"], seat["slot"], None, None)
                seat.update(owner=None, manual=False)
                if self.phase == "lobby":
                    self.unready()
            del self.players[player.id]
        if not self.players:
            self.stopped = True
            self.hub.rooms.pop(self.code, None)
            return
        if self.host == player.id:
            self.host = next((p.id for p in self.players.values() if p.peer), None)
        self.publish()

    def set_team_strategy(self, msg):
        team, strategy = msg.get("team"), msg.get("strategy")
        if team not in ("red", "blue") or type(strategy) is not str or strategy != "cards" and strategy not in BUNDLED_TEAMS:
            raise ValueError("不支持的队伍或整队策略")
        if self.team_strategies[team] == strategy:
            return
        seats = [s for s in self.seats if s["team"] == team]
        if strategy != "cards":
            target = [
                dict(slot=slot, model=model, tactic="balanced", open=MODELS_BY_ID[model]["role"] != "aerial")
                for slot, model in bundled_lineup(strategy).items()
            ]
        else:
            target = self.saved_cards[team]
        # Match rows rather than slot numbers (cards 1..5, whole teams 1,3,4,6,7).
        # Validate every assignment before changing an occupied room.
        if any(s["owner"] and MODELS_BY_ID[config["model"]]["role"] == "aerial"
               for s, config in zip(seats, target)):
            raise ValueError("请先让出将切换为空中机器人的席位")
        if strategy == "cards":
            del self.saved_cards[team]
        elif self.team_strategies[team] == "cards":  # Switching between two whole teams keeps the deck.
            self.saved_cards[team] = [
                {k: s[k] for k in ("slot", "model", "tactic", "open")} for s in seats
            ]
        for seat, config in zip(seats, target):
            seat.update(config)
            if seat["owner"]:
                seat["open"] = True
        self.team_strategies[team] = strategy
        self.unready()

    def configure(self, player, msg):
        seat = self.seat_at(msg)
        if seat["owner"] != player.id and (seat["owner"] or player.id != self.host):
            raise ValueError("只能修改自己的席位，房主还可以配置空位")
        if self.team_strategies[seat["team"]] != "cards" and ("model" in msg or "tactic" in msg):
            raise ValueError("整队策略已锁定机型和指挥方式")
        model = msg.get("model", seat["model"])
        if type(model) is not int or model not in MODELS_BY_ID:
            raise ValueError("机器人型号不可用")
        spec = MODELS_BY_ID[model]
        tactic = msg.get("tactic", seat["tactic"])
        if not isinstance(tactic, str) or tactic not in spec["tactics"]:
            raise ValueError("请选择预置策略")
        opened = msg.get("open", seat["open"])
        if type(opened) is not bool or (seat["owner"] and not opened):
            raise ValueError("请先释放真人席位")
        if spec["role"] == "aerial":
            if seat["owner"] or msg.get("open"):
                raise ValueError("空中机器人只支持自动控制")
            if any(s is not seat and s["team"] == seat["team"] and
                   MODELS_BY_ID[s["model"]]["role"] == "aerial" for s in self.seats):
                raise ValueError("每队最多一套空中机器人系统")
            opened = False
        seat.update(model=model, tactic=tactic, open=opened)
        self.unready()

    def control(self, player, msg):
        kind = msg.get("type")
        if kind == "input":
            if self.round and (self.phase == "finished" or msg.get("round") != self.round):
                return  # In flight at the final whistle or left over from a previous match.
            seat = self.seat_of(player)
            if not seat or self.phase != "playing":
                raise ValueError("当前没有可驾驶的席位")
            if "team" in msg or "slot" in msg:
                raise ValueError("驾驶指令不能指定席位")
            seq = msg.get("seq")
            if type(seq) is not int or seq < 0 or "action" not in msg:
                raise ValueError("驾驶指令无效")
            if msg.get("round") != self.round or seq <= player.peer.sequence:
                return
            self.battle.input(seat["team"], seat["slot"], msg["action"], msg.get("assist"))
            player.peer.sequence = seq
            return
        if kind in ("start", "reset", "team_strategy") and player.id != self.host:
            raise ValueError("仅房主可以操作")
        if kind == "reset" and self.phase == "finished":
            self.phase, self.init, self.packets = "lobby", None, {}
            self.unready()
        elif self.phase != "lobby":
            raise ValueError("本局阵容已锁定")
        elif kind == "team_strategy":
            self.set_team_strategy(msg)
        elif kind == "configure":
            self.configure(player, msg)
        elif kind == "claim":
            target = self.seat_at(msg)
            if target["owner"] or not target["open"]:
                raise ValueError("该席位已有人或指定了策略卡")
            old = self.seat_of(player)
            if old:
                old["owner"] = None
            target["owner"] = player.id
            self.unready()
        elif kind == "release":
            seat = self.seat_of(player)
            if not seat:
                raise ValueError("请先选择席位")
            seat["owner"] = None
            self.unready()
        elif kind == "ready":
            if not self.seat_of(player):
                raise ValueError("请先选择席位")
            player.ready = not player.ready
        elif kind == "start":
            drivers = [self.players[s["owner"]] for s in self.seats if s["owner"]]
            if not drivers and all(key == "cards" for key in self.team_strategies.values()):
                raise ValueError("至少一名真人参赛或选择整队策略")
            if not all(p.peer and p.ready for p in drivers):
                raise ValueError("所有参赛玩家准备后即可开局")
            if len(self.hub.games) >= self.hub.capacity:
                raise ValueError("服务器对局已满，请稍后再试")
            self.round += 1
            self.phase = "loading"
            self.task = asyncio.create_task(self.run())
            self.hub.games.add(self.task)
            self.task.add_done_callback(self.hub.games.discard)
        else:
            raise ValueError("未知房间操作")
        self.publish()

    async def run(self):
        try:
            lineup = [dict(s) for s in self.seats]
            options = {"duration": self.hub.duration}
            if any(key != "cards" for key in self.team_strategies.values()):
                options["team_strategies"] = self.team_strategies.copy()
            self.battle = await asyncio.to_thread(self.hub.factory, lineup, **options)
            if self.stopped:
                return
            self.init = encode(type="init", round=self.round, frame=self.battle.frame)
            self.broadcast(self.init)
            self.phase = "countdown"
            for seconds in range(self.hub.countdown, 0, -1):
                if self.stopped:
                    return
                self.countdown = seconds
                self.publish()
                await asyncio.sleep(1)
            self.phase, self.countdown = "playing", 0
            for p in self.players.values():
                if p.peer:
                    p.peer.sequence = -1
            self.publish()
            deadline = time.monotonic()
            while not self.stopped:
                frame = await asyncio.to_thread(self.battle.step)
                teams = sorted({s["team"] for s in self.seats if s["owner"]})
                self.packets = await asyncio.to_thread(render_packets, self.battle, frame, teams, self.round)
                finished = frame["status"] == "finished"
                pilots = set() if finished else self.battle.manual()
                changed = False
                for s in self.seats:
                    manual = f'{s["team"]}-{s["slot"]}' in pilots
                    if manual != s["manual"]:
                        changed = True
                        s["manual"] = manual
                if finished:
                    self.phase = "finished"
                if changed or finished:
                    self.publish()
                for player in self.players.values():
                    self.push_frame(player)
                if finished:
                    break
                # Recover bounded scheduling jitter, never fast-forward after a long stall.
                deadline = max(deadline + DT, time.monotonic() - DT)
                await asyncio.sleep(max(0, deadline - time.monotonic()))
        except Exception:
            log.exception("Online battle failed")
            self.phase, self.init, self.packets = "lobby", None, {}
            self.unready()
            for s in self.seats:
                s["manual"] = False
            self.publish()
            self.broadcast(encode(type="error", message="对局启动或运行失败，请检查服务器日志后重试"))
        finally:
            battle, self.battle = self.battle, None
            if battle:
                try:
                    await asyncio.to_thread(battle.close)
                except Exception:
                    log.exception("Failed to close online battle")


class OnlineHub:
    def __init__(self, *, capacity=4, duration=420, countdown=3, factory=OnlineBattle):
        self.rooms: dict[str, Room] = {}
        self.games = set()
        self.capacity = capacity
        self.duration = duration
        self.countdown = countdown
        self.factory = factory
        self.sweeper = None

    def open(self, peer, msg):
        if msg.get("type") == "create":
            if len(self.rooms) >= max(16, self.capacity * 8):
                raise ValueError("房间数量已达上限")
            while True:
                code = "".join(secrets.choice(ALPHABET) for _ in range(6))
                if code not in self.rooms:
                    break
            room = Room(self, code)
            player = room.join(peer, msg)
            self.rooms[code] = room
        elif msg.get("type") in ("join", "resume"):
            code = msg.get("code")
            room = self.rooms.get(code.strip().upper()) if isinstance(code, str) else None
            if not room:
                raise ValueError("房间不存在或已关闭，请检查房间码和服务器地址")
            player = room.join(peer, msg)
        else:
            raise ValueError("请创建或加入房间")
        if not self.sweeper or self.sweeper.done():
            self.sweeper = asyncio.create_task(self.cleanup())
        return room, player

    async def cleanup(self):
        while self.rooms:
            await asyncio.sleep(5)
            self.expire()

    def expire(self):
        cutoff = time.monotonic() - GRACE_SECONDS
        for room in list(self.rooms.values()):
            active = room.phase in ("loading", "countdown", "playing")
            if active and any(p.peer or p.disconnected > cutoff for p in room.players.values()):
                continue
            for p in list(room.players.values()):
                if not p.peer and p.disconnected < cutoff:
                    room.disconnect(p, leave=True)

    async def close(self):
        if self.sweeper:
            self.sweeper.cancel()
            await asyncio.gather(self.sweeper, return_exceptions=True)
        for room in self.rooms.values():
            room.stopped = True
        self.rooms.clear()
        await asyncio.gather(*self.games, return_exceptions=True)


async def receive(ws):
    message = await ws.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect()
    raw = message.get("text")
    if not raw or len(raw) > MAX_MESSAGE:
        raise ValueError("消息格式或长度错误")
    try:
        value = json.loads(raw)
    except (ValueError, RecursionError):
        raise ValueError("消息格式错误") from None
    if not isinstance(value, dict):
        raise ValueError("消息格式错误")
    return value


def mount_online(app: FastAPI, hub: OnlineHub):
    app.state.online = hub

    @app.websocket("/api/online/ws")
    async def online(ws: WebSocket):
        origin = ws.headers.get("origin")
        if origin:
            try:
                url = urlsplit(origin)
                allowed = url.scheme in ("http", "https") and (
                    url.netloc == ws.headers.get("host") or url.hostname in ("localhost", "127.0.0.1", "::1"))
            except ValueError:
                allowed = False
            if not allowed:
                await ws.close(code=1008)
                return
        await ws.accept()
        peer = Peer(ws)
        try:
            hello = await asyncio.wait_for(receive(ws), timeout=10)
            room, player = hub.open(peer, hello)
        except ValueError as exc:
            await ws.send_text(encode(type="error", message=str(exc), fatal=True))
            await ws.close(code=1008)
            return
        except (WebSocketDisconnect, asyncio.TimeoutError):
            return

        async def read():
            start, count = time.monotonic(), 0
            while player.peer is peer:
                msg = await receive(ws)
                if player.peer is not peer:
                    return False
                if time.monotonic() - start >= 1:
                    start, count = time.monotonic(), 0
                count += 1
                if count > 120:
                    return False
                if msg.get("type") == "leave":
                    return True
                if msg.get("type") == "ping":
                    peer.send(encode(type="pong"))
                    continue
                try:
                    room.control(player, msg)
                except ValueError as exc:
                    peer.send(encode(type="error", message=str(exc)))

        reader, writer = asyncio.create_task(read()), asyncio.create_task(peer.write())
        leave = False
        try:
            done, _ = await asyncio.wait((reader, writer), return_when=asyncio.FIRST_COMPLETED)
            if reader in done:
                leave = reader.result()
        except (WebSocketDisconnect, ValueError, OSError, RuntimeError):
            pass
        finally:
            replaced = player.peer is not peer
            if not replaced:
                room.disconnect(player, leave=leave)
            for task in (reader, writer):
                task.cancel()
            with CancelScope(shield=True):
                await asyncio.gather(reader, writer, return_exceptions=True)
                try:
                    await ws.close(code=4001 if replaced else 1000)
                except (RuntimeError, OSError, WebSocketDisconnect):
                    pass
