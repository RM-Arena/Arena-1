"""Live tactical planning over Astra Persistent's scripted controller, RMUC 2027."""
import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
import math
import time

from .astra_controller import AstraController, validate_orders
from .combat import CombatSession, Harness
from .commander_api import PlannerError


def _shielded(obs, side):
    point = obs["positions"][side + "_outpost"]
    return point["controller"] == side and point["control"] == "full"


def _unit(robot, team):
    x, y = robot["x"], robot["y"]
    if team == "blue":
        x, y = 28 - x, 15 - y
    return dict(slot=robot["slot"], role=robot["role"], alive=robot["alive"],
                hp=round(robot["hp"]), max_hp=round(robot["max_hp"]),
                x=round(x, 1), y=round(y, 1))


def _side(obs, side):
    team = obs["teams"][side]
    base, post = obs["bases"][side], obs["outposts"][side]
    return dict(control=round(team["control"], 1), damage=round(team["attack_damage"]),
                base_hp=round(base["hp"]), base_shielded=_shielded(obs, side),
                armor_open=base["armor_open"], outpost_hp=round(post["hp"]), outpost_owner=post["owner"])


def _scene(obs, trigger, orders, assignments):
    """Allow-list SDK fields. Never include map geometry, logs or player messages."""
    team = obs["team"]
    other = "blue" if team == "red" else "red"
    units = []
    for robot in obs["robots"]:
        unit = _unit(robot, team)
        if robot["role"] == "aerial":
            unit = dict(slot=6, role="hangar", drones=[d["state"] for d in robot.get("drones", [])])
        else:
            unit.update(ammo=robot["ammo"], weak=robot.get("weak", False), tipped=robot.get("tipped", False))
            if robot["role"] == "heavy":
                unit["launcher"] = robot.get("launcher")
        units.append(unit)
    return dict(tick=obs["tick"], time_s=round(obs["time"], 2), remaining_s=round(obs["remaining"], 2),
                team=team, trigger=trigger, own=_side(obs, team), enemy=_side(obs, other),
                resources=obs["teams"][team]["resources"], rune=obs["runes"][team]["status"],
                positions={key: {k: v[k] for k in ("controller", "control", "active")}
                           for key, v in obs["positions"].items()},
                units=units, visible_enemies=[_unit(r, team) for r in obs["enemies"]],
                previous_orders=dict(orders or {}), assignments=dict(assignments))


@dataclass(frozen=True)
class _Situation:
    shields: tuple[bool, bool]
    incursion: bool
    fighters: tuple[int, ...]
    points: tuple
    base_hp: float

    @classmethod
    def read(cls, obs):
        team = obs["team"]
        enemy = "blue" if team == "red" else "red"
        base = obs["bases"][team]
        breach = (enemy in obs["positions"][team + "_base"]["active"] or
                  any(r["alive"] and math.hypot(r["x"] - base["x"], r["y"] - base["y"]) < 6
                      for r in obs["enemies"] if r["role"] != "aerial"))
        return cls((_shielded(obs, team), _shielded(obs, enemy)), breach,
                   tuple(r["slot"] for r in obs["robots"] if r["alive"] and r["slot"] in (3, 4, 7)),
                   tuple((key, v["controller"]) for key, v in sorted(obs["positions"].items())),
                   base["hp"])

    def change(self, old):
        if self.incursion and not old.incursion:
            return "base_incursion"
        if self.shields != old.shields:
            return "base_protection_changed"
        if self.points != old.points:
            return "control_changed"
        if self.fighters != old.fighters:
            return "fighter_status_changed"
        if old.base_hp - self.base_hp >= 500:
            return "base_damage"
        return None


async def _request(planner, scene, timeout, *, strategic=False):
    """A strategy is guidance, never an action packet or a set of robot orders."""
    started = time.monotonic()
    try:
        answer = await asyncio.wait_for(planner(scene), timeout)
    except asyncio.TimeoutError:
        raise PlannerError("timeout") from None
    except PlannerError:
        raise
    except Exception:
        raise PlannerError("planner_error") from None
    fields = {"plan", "objective", "risk"} if strategic else {"plan", "orders"}
    if not isinstance(answer, dict) or set(answer) != fields:
        raise PlannerError("invalid_plan")
    plan = answer["plan"]
    if not isinstance(plan, str) or not plan.strip() or len(plan) > 120 or not plan.isprintable():
        raise PlannerError("invalid_plan")
    if strategic:
        if (answer["objective"] not in ("balanced", "control", "siege", "recover", "defend")
                or answer["risk"] not in ("cautious", "balanced", "aggressive")):
            raise PlannerError("invalid_strategy")
        decision = dict(objective=answer["objective"], risk=answer["risk"])
    else:
        try:
            decision = validate_orders(answer["orders"])
        except ValueError:
            raise PlannerError("invalid_orders") from None
    return plan.strip(), decision, round((time.monotonic() - started) * 1000)


Planner = Callable[[dict], Awaitable[dict]]


class _Layer:
    """One single-flight scheduler per layer and per match. All dates are engine ticks."""

    def __init__(self, planner, interval, budget, session, timeout, sink, *, strategic=False):
        self.planner, self.timeout, self.sink = planner, timeout, sink
        self.team, self.strategic = session.team, strategic
        self.period = round(interval / session.dt)
        self.debounce = min(self.period, round(1.5 / session.dt))
        self.max_age = round(6 / session.dt)
        if strategic:
            self.max_age = max(self.max_age, min(self.period, round(30 / session.dt)))
        self.lifetime = max(2 * self.period, self.period + self.max_age)
        self.backoff_limit = round(30 / session.dt)
        self.remaining = budget
        self.requested = self.applied = self.active_source = self.retry_at = self.failures = 0
        self.task = self.basis = self.active = None
        self.revision = 0
        self.based_on = self.active_revision = None

    def event(self, tick, kind, **data):
        if self.sink is None:
            return
        source = self.active_source if kind == "expired" else self.requested
        if self.strategic:
            data["layer"] = "strategy"
        else:
            data["strategy_revision"] = self.active_revision if kind in ("expired", "tasks") else self.based_on
        self.sink(dict(type=kind, team=self.team, tick=tick, basis_tick=source, **data))

    def due(self, tick, now, revision=None):
        if self.task is not None or not self.remaining or tick < self.retry_at:
            return None
        if self.basis is None:
            return "opening"
        elapsed = tick - self.requested
        if self.strategic:
            return "periodic" if elapsed >= self.period else None
        if elapsed >= self.debounce:
            if revision != self.based_on:
                return "strategy_updated"
            change = now.change(self.basis)
            if change:
                return change
        return "periodic" if elapsed >= self.period else None

    def start(self, scene, now, revision=None):
        self.basis, self.based_on, self.requested = now, revision, scene["tick"]
        self.remaining -= 1
        self.event(self.requested, "requested", trigger=scene["trigger"], own=scene["own"], enemy=scene["enemy"])
        self.task = asyncio.create_task(_request(self.planner, scene, self.timeout, strategic=self.strategic))

    def poll(self, tick, now, revision=None):
        """Commit only completed replies still valid for this field and strategy."""
        change = now.change(self.basis) if self.basis else None
        danger = not self.strategic and change in ("base_incursion", "base_protection_changed")
        if self.active and (tick - self.applied >= self.lifetime or danger):
            self.event(tick, "expired", reason=change if danger else "lifetime")
            self.active = self.active_revision = None
        if self.task is None or not self.task.done():
            return None
        task, self.task = self.task, None
        try:
            plan, decision, latency = task.result()
        except PlannerError as error:
            self.active = self.active_revision = None
            self.failures += 1
            if not error.retryable:
                self.remaining = 0
            self.retry_at = tick + min(self.period * 2 ** min(3, self.failures - 1), self.backoff_limit)
            self.event(tick, "failed", error=error.code, retryable=error.retryable)
            return None

        self.failures = 0
        stale = None
        if tick - self.requested > self.max_age:
            stale = "age"
        elif self.strategic:
            # Local casualties are Luna's concern. A new incursion or restored
            # base immunity can, however, invalidate a proposed siege.
            if decision["objective"] == "siege":
                if now.incursion and not self.basis.incursion:
                    stale = "base_incursion"
                elif now.shields[1] and not self.basis.shields[1]:
                    stale = "base_protection_changed"
        elif self.based_on != revision:
            stale = "strategy_updated"
        elif change and change != "base_damage":
            stale = change
        if stale:
            self.event(tick, "stale", reason=stale, latency_ms=latency)
            return None

        self.applied, self.active_source = tick, self.requested
        if self.strategic:
            self.revision += 1
            self.active = dict(plan=plan, revision=self.revision, **decision)
            self.event(tick, "applied", **self.active, latency_ms=latency)
        else:
            self.active, self.active_revision = decision, revision
            return dict(plan=plan, orders=dict(decision), latency_ms=latency)

    async def close(self, tick):
        if self.task is not None:
            self.task.cancel()
            with suppress(asyncio.CancelledError, PlannerError):
                await self.task
            self.event(tick, "cancelled")


def _trend(before, scene):
    """Bound the global model's memory to score and damage deltas since its last request."""
    if not before:
        return None
    return dict(seconds=round(scene["time_s"] - before["time_s"], 2), **{
        side: dict(base_loss=before[side]["base_hp"] - scene[side]["base_hp"],
                   control_gain=round(scene[side]["control"] - before[side]["control"], 1),
                   damage_dealt=scene[side]["damage"] - before[side]["damage"])
        for side in ("own", "enemy")
    })


def astra_commander(planner: Planner, *, interval_s: float = 4., timeout_s: float = 5.,
                    max_calls: int = 100, on_event: Callable[[dict], None] | None = None,
                    strategy_planner: Planner | None = None, strategy_interval_s: float = 12.,
                    strategy_max_calls: int = 40) -> Harness:
    """Optionally guide the tactical planner with a slower, independent strategist.

    Only the tactical planner assigns robots. Neither model gates the 10 Hz script.
    """
    if not callable(planner) or (strategy_planner is not None and not callable(strategy_planner)):
        raise TypeError("A commander requires an async planner")
    for name, value, lo, hi in (("plan interval", interval_s, .5, 60), ("plan timeout", timeout_s, .1, 30),
                                ("strategy interval", strategy_interval_s, 1, 120)):
        if type(value) not in (int, float) or not lo <= value <= hi:
            raise ValueError(f"{name} must be between {lo} and {hi} seconds")
    if strategy_planner is not None and strategy_interval_s <= interval_s:
        raise ValueError("The strategy interval must be longer than the tactical interval")
    for limit in (max_calls, strategy_max_calls):
        if type(limit) is not int or not 1 <= limit <= 1000:
            raise ValueError("max_calls must be an integer in [1, 1000]")
    template = AstraController()

    async def run(session: CombatSession):
        if session.season != "2027" or set(session.controlled_ids) != set(template.lineup):
            raise ValueError("Astra Commander requires a complete 2027 team")
        controller = template.fresh()
        tactical = _Layer(planner, interval_s, max_calls, session, timeout_s, on_event)
        strategy = (_Layer(strategy_planner, strategy_interval_s, strategy_max_calls, session,
                           timeout_s, on_event, strategic=True) if strategy_planner is not None else None)
        tick = 0
        last_tasks = last_report = None
        try:
            async for obs in session.observations():
                tick = obs["tick"]
                if tactical.basis is None and {str(r["slot"]): r["model_slot"] for r in obs["robots"]} != template.lineup:
                    raise ValueError("Astra Commander requires the bundled Astra lineup")
                now = _Situation.read(obs)
                if strategy:
                    strategy.poll(tick, now)
                brief = strategy.active if strategy else None
                revision = brief["revision"] if brief else None
                update = tactical.poll(tick, now, revision)

                actions = controller.act(obs, tactical.active)
                await session.send(actions, based_on_tick=tick, seq=tick)
                if last_tasks != controller.tasks:
                    last_tasks = dict(controller.tasks)
                    tactical.event(tick, "tasks", assignments=dict(last_tasks))
                if update:
                    tactical.event(tick, "applied", **update, assignments=dict(controller.assignments))

                # Each model gets a separate observation snapshot. A result can
                # only influence the other layer through a validated brief.
                for layer in (tactical, strategy):
                    if not layer:
                        continue
                    trigger = layer.due(tick, now, revision)
                    if not trigger:
                        continue
                    scene = _scene(obs, trigger, tactical.active, controller.assignments)
                    if strategy:
                        scene["global_plan"] = dict(brief) if brief else None
                        scene["strategy_interval_s"] = strategy_interval_s
                    if layer.strategic:
                        scene["trend"] = _trend(last_report, scene)
                        last_report = dict(time_s=scene["time_s"], own=dict(scene["own"]), enemy=dict(scene["enemy"]))
                    layer.start(scene, now, revision)
        finally:
            await asyncio.gather(*(layer.close(tick) for layer in (tactical, strategy) if layer))

    return Harness(run, name="Astra Commander", team_lineup=dict(template.lineup))
