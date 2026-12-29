"""Streaming direct, distributed, and mixed agents over Arena's duplex combat port."""
import asyncio
from dataclasses import dataclass, field
import json
import math
import time

from .astra_controller import AstraController
from .combat import CombatSession, Harness
from .combat_vision import FieldCamera
from .commander import _Layer, _Situation, _scene, _trend
from .commander_api import PlannerError
from .realtime_codec import CompactState, Lines, prompt_for
from .strategy_sources import ASTRA_PATH
from .submissions import load_submission


ROSTER = ("1", "3", "4", "6", "7")
NAMES = {"realtime": "Realtime", "multi": "Multi-Agent", "hybrid": "Hybrid"}
_CONTINUOUS = {"move", "aim", "pitch", "brake", "drones", "pick_unit", "install_launcher"}
MAX_AGE_S = 4.


@dataclass
class _Turn:
    tick: int
    revision: int | None
    started: float = field(default_factory=time.monotonic)
    lines: list = field(default_factory=list)
    first_ms: int | None = None
    total_ms: int = 0
    commands: int = 0
    rejected: list = field(default_factory=list)
    error: PlannerError | None = None
    cancelled: str | None = None

    def collect(self, decoded):
        for slot, action, signal, wire in decoded:
            elapsed = round((time.monotonic() - self.started)*1000)
            if self.first_ms is None:
                self.first_ms = elapsed
            self.commands += 1
            self.lines.append((slot, action, signal, wire, elapsed))


async def _read(turn, planner, client, prompt, scene, image, parser, timeout):
    async def receive():
        async for fragment in planner.stream_actions(client, prompt, scene, image):
            turn.collect(parser.feed(fragment))
        turn.collect(parser.feed("", final=True))
        if not turn.commands:
            raise PlannerError(parser.rejected[0] if parser.rejected else "empty_stream")
    try:
        await asyncio.wait_for(receive(), timeout)
    except asyncio.TimeoutError:
        turn.error = PlannerError("timeout")
    except PlannerError as exc:
        turn.error = exc
    except Exception:
        turn.error = PlannerError("stream_error")
    finally:
        turn.rejected = parser.rejected
        turn.total_ms = round((time.monotonic() - turn.started)*1000)


def _brake(slot):
    return {"drones": {}} if slot == "6" else {"move": [0, 0], "brake": True, "fire": False}


class _Pilot:
    """One consumer loop; a distributed match constructs five disjoint instances."""

    def __init__(self, session, planner, mode, sensor, slots, period, budget, timeout, sink,
                 *, experience=None, practice=False):
        self.session = session
        self.planner = planner
        self.sink = sink
        self.slots = slots
        self.period = period
        self.timeout = timeout
        self.multi = mode == "multi"
        self.vision = sensor == "vision"
        # At most two overlapping captures on a team. Independent per-robot
        # sessions already overlap each other, so each needs just one turn.
        self.capacity = 1 if self.multi else 2
        self.remaining = budget
        self.next_tick = self.tick = self.failures = 0
        self.age_limit = round(MAX_AGE_S / session.dt)
        self.hold = min(round(2.5 / session.dt), max(round(.5 / session.dt), period * 2))
        self.prompt = prompt_for(slots, mode, self.vision)
        self.practice = practice
        self.lessons, self.trace = experience if experience else ((), None)
        if practice:
            self.prompt += ("\nThis is a separate practice match. Freely test movement, aim and teamwork, "
                            "observe results and adapt. A review follows. Keep the same command format.")
        if self.lessons:
            self.prompt += ("\nlessons are historical observations and suggestions, newest first. "
                            "Use relevant ones only. Current telemetry and the command format take priority.")
        self.memory = CompactState()
        self.camera = None
        self.inflight = {}
        self.held = {}
        self.last_basis = {}
        self.last_tasks = None

    def event(self, kind, basis, **data):
        if self.sink:
            if self.practice and kind == "requested":
                data["last_request"] = self.remaining == 1
            if self.multi:
                data.setdefault("slot", self.slots[0])
            self.sink(dict(type=kind, team=self.session.team, tick=self.tick, basis_tick=basis, **data))

    def launch(self, client, obs, guide, script):
        if not self.remaining or self.tick < self.next_tick or len(self.inflight) >= self.capacity:
            return
        scene = self.memory.scene(obs, self.slots, self.vision)
        if self.practice:
            scene["phase"] = "practice"
        if self.lessons:
            scene["lessons"] = self.lessons
        if script:
            scene.update(global_plan=dict(guide) if guide else None, script=dict(script.tasks))
        image = None
        if self.vision:
            if not self.camera:
                self.camera = FieldCamera(obs)
            image = self.camera.render(obs, self.slots)
        drones = [str(d["index"]) for r in obs["robots"] for d in r.get("drones", [])]
        parser = Lines(self.slots, self.session.team, drones)
        turn = _Turn(self.tick, guide["revision"] if guide else None)
        self.event("requested", self.tick, strategy_revision=turn.revision,
                   input_bytes=len(json.dumps(scene, ensure_ascii=False, separators=(",", ":")).encode()) + len(image or ""),
                   radio=scene.get("radio", []))
        self.inflight[asyncio.create_task(_read(turn, self.planner, client, self.prompt, scene,
                                                 image, parser, self.timeout))] = turn
        self.next_tick = self.tick + self.period
        self.remaining -= 1

    def _finish(self, turn):
        if turn.cancelled:
            self.event("cancelled", turn.tick, strategy_revision=turn.revision, reason=turn.cancelled)
            return
        stats = dict(commands=turn.commands, rejected=turn.rejected, first_ms=turn.first_ms,
                     latency_ms=turn.total_ms, strategy_revision=turn.revision)
        if not turn.error:
            self.failures = 0
            self.event("completed", turn.tick, **stats)
            return
        self.failures += 1
        if not turn.error.retryable:
            self.remaining = 0
        delay = min(round(30/self.session.dt), self.period * 2**min(self.failures-1, 3))
        self.next_tick = max(self.next_tick, self.tick+delay)
        self.event("failed", turn.tick, error=turn.error.code, retryable=turn.error.retryable, **stats)

    def sample(self, obs, script, revision):
        # Completed lines are immediately eligible, even while the rest of the
        # same response is still being generated. Newest source wins per robot.
        fresh = {}
        for task, turn in list(self.inflight.items()):
            if not task.done() and not turn.cancelled:
                if turn.revision != revision:
                    turn.cancelled = "strategy_updated"
                elif self.tick - turn.tick > self.age_limit:
                    turn.cancelled = "age"
                if turn.cancelled:
                    # No future line of this stream can pass the admission check.
                    task.cancel()
            if turn.cancelled:
                turn.lines.clear()
                if task.done():
                    self.inflight.pop(task)
                    self._finish(turn)
                continue
            for slot, action, signal, wire, ms in turn.lines:
                last_tick = self.last_basis.get(slot, -1)
                reason = ("strategy_updated" if turn.revision != revision else
                          "age" if self.tick-turn.tick > self.age_limit else
                          "superseded" if turn.tick <= last_tick or slot in fresh and turn.tick < fresh[slot][0].tick
                          else None)
                if reason:
                    self.event("stale", turn.tick, slot=slot, reason=reason)
                else:
                    fresh[slot] = (turn, action, signal, wire, ms)
            turn.lines.clear()
            if task.done():
                self.inflight.pop(task)
                task.result()
                self._finish(turn)

        actions = script.act(obs) if script else {}
        assignments = dict(script.tasks) if script else {}
        for slot in self.slots:
            if slot in fresh:
                turn, action, signal, wire, latency = fresh[slot]
                self.last_basis[slot] = turn.tick
                self.memory.last[slot] = self.tick, wire
                if self.trace is not None:
                    self.trace.applied(self.tick, slot, action, latency)
                self.held[slot] = turn.tick, self.tick, {k: v for k,v in action.items() if k in _CONTINUOUS}
                self.event("applied", turn.tick, slot=slot, action=action, latency_ms=latency,
                           strategy_revision=turn.revision, signal=signal if self.multi else None)
                actions[slot] = dict(action)
                if self.multi and signal:
                    actions[slot]["messages"] = [{"to": "all", "data": signal}]
            elif slot in self.held:
                basis, applied, continuous = self.held[slot]
                if self.tick - applied < self.hold:
                    actions[slot] = continuous
                else:
                    del self.held[slot]
                    self.event("expired", basis, slot=slot, reason="lifetime")
            if slot in self.held:
                assignments[slot] = "manual_model"
            elif not script:
                actions[slot] = _brake(slot)
                assignments[slot] = "safe_stop"
        if assignments != self.last_tasks:
            self.last_tasks = assignments
            self.event("tasks", self.tick, assignments=assignments)
        return actions

    async def close(self):
        for task, turn in self.inflight.items():
            if task.done():
                if not turn.cancelled:
                    task.result()
                self._finish(turn)
                continue
            task.cancel()
            self.event("cancelled", turn.tick, strategy_revision=turn.revision)
        if self.inflight:
            await asyncio.gather(*self.inflight, return_exceptions=True)


def realtime_commander(planner, *, mode="realtime", sensor="state", model_slots=None,
                       interval_s=1., timeout_s=5., max_calls=120, strategy_planner=None,
                       strategy_interval_s=12., strategy_max_calls=40, on_event=None,
                       experience=None, practice=False):
    """Build a 2027 streaming harness. Direct and multi-agent modes never run Astra."""
    if mode not in NAMES or sensor not in ("state", "vision"):
        raise ValueError("Invalid real-time agent mode or sensor")
    for value, lo, hi in ((interval_s, .1, 60), (timeout_s, .1, 30), (strategy_interval_s, 1, 120)):
        if type(value) not in (float, int) or not lo <= value <= hi:
            raise ValueError("Invalid real-time interval or timeout")
    for n in (max_calls, strategy_max_calls):
        if type(n) is not int or not 1 <= n <= 1000:
            raise ValueError("Invalid model call limit")
    if mode == "multi" and max_calls < len(ROSTER):
        raise ValueError("Multi-agent requires a call for every robot")
    if mode == "hybrid":
        if not callable(strategy_planner) or strategy_interval_s <= interval_s:
            raise ValueError("Hybrid needs a slower global planner")
        selected = (3, 4, 7) if model_slots is None else model_slots
        if (not selected or not all(type(n) is int and n in (3, 4, 7) for n in selected)
                or len(set(selected)) != len(selected)):
            raise ValueError("Choose distinct hybrid slots from 3, 4, 7")
        selected = tuple(map(str, selected))
        template = AstraController()
        lineup = template.lineup.copy()
    else:
        if strategy_planner is not None or model_slots is not None:
            raise ValueError("Only hybrid accepts a global planner or slot selection")
        template = None
        lineup = load_submission(ASTRA_PATH)[0]["team_lineup"].copy()

    async def run(session: CombatSession):
        ids = session.controlled_ids
        if (session.season != "2027" or
                not (len(ids) == 1 and ids[0] in ROSTER if mode == "multi" else set(ids) == set(ROSTER))):
            raise ValueError("Expected the 2027 roster and matching control mode")
        budget = max_calls
        if mode == "multi":
            share, extra = divmod(max_calls, len(ROSTER))
            budget = share + (ROSTER.index(ids[0]) < extra)
        script = template.fresh() if template else None
        strategy = (_Layer(strategy_planner, strategy_interval_s, strategy_max_calls, session,
                           timeout_s, on_event, strategic=True) if script and not practice else None)
        memory = experience[ids[0] if mode == "multi" else "team"] if experience else None
        pilot = _Pilot(session, planner, mode, sensor, selected if script else ids,
                       math.ceil(interval_s / session.dt), budget, timeout_s, on_event,
                       experience=memory, practice=practice)
        previous = None
        async with planner.stream_client() as client:
            try:
                async for obs in session.observations():
                    pilot.tick = obs["tick"]
                    if pilot.trace is not None:
                        pilot.trace.observe(obs)
                    pilot.memory.update(obs)
                    if strategy:
                        situation = _Situation.read(obs)
                        strategy.poll(pilot.tick, situation)
                    guide = strategy.active if strategy else None
                    actions = pilot.sample(obs, script, guide["revision"] if guide else None)
                    await session.send(actions, based_on_tick=pilot.tick, seq=pilot.tick)
                    if strategy and pilot.remaining and (trigger := strategy.due(pilot.tick, situation)):
                        report = _scene(obs, trigger, None, script.tasks)
                        report.update(global_plan=dict(guide) if guide else None,
                                      strategy_interval_s=strategy_interval_s,
                                      trend=_trend(previous, report))
                        previous = report
                        strategy.start(report, situation)
                    pilot.launch(client, obs, guide, script)
            finally:
                if strategy:
                    await asyncio.gather(pilot.close(), strategy.close(pilot.tick))
                else:
                    await pilot.close()

    return Harness(run, name=NAMES[mode], mode="distributed" if mode == "multi" else "team", team_lineup=lineup)
