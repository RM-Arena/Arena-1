"""Protocol 1 for trusted, continuously running Arena controllers.

Pass Harness(run) to Battle in place of a submission. Each run receives only
its own SDK observations. The simulation thread never awaits a controller.
"""
import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
import json
import math
import threading
from typing import Literal

from .action_protocol import validate_actions
from .engine import DT, POLICY_INTERVAL
from .seasons import roles

PROTOCOL_VERSION = 1
DEFAULT_VALID_TICKS = 2 * POLICY_INTERVAL


@dataclass(frozen=True)
class CombatSession:
    """One match, one team or slot. Read and write on independent asyncio tasks."""

    team: str
    controlled_ids: tuple[str, ...]
    season: str
    seed: int
    _port: "CombatPort" = field(repr=False)
    dt: float = DT
    policy_interval: int = POLICY_INTERVAL

    async def observations(self) -> AsyncIterator[dict]:
        """Yield fresh v3 observations until EOF. A slow reader skips older frames."""
        while (payload := await self._port.receive()) is not None:
            yield json.loads(payload)

    async def send(self, actions: dict, *, based_on_tick: int, seq: int,
                   valid_until_tick: int | None = None) -> bool:
        """Offer a complete action snapshot. True means queued, not yet applied.

        Sequence numbers increase per session. Expiry is inclusive in physics
        ticks. Superseded, expired or closed offers return False. Invalid input
        raises ValueError. Sending never waits for the next observation.
        """
        accepted = self._port.offer(actions, based_on_tick, seq, valid_until_tick)
        await asyncio.sleep(0)  # A busy sender must yield to its reader and cancellation.
        return accepted


@dataclass(frozen=True)
class Harness:
    """An async controller factory. Distributed mode starts one run per slot."""

    run: Callable[[CombatSession], Awaitable[None]]
    name: str = "custom"
    mode: Literal["team", "distributed"] = "team"
    # An adapter for a shipped strategy may depend on specific robot hardware.
    team_lineup: dict[str, int] | None = field(default=None, hash=False)

    def __post_init__(self):
        if not callable(self.run):
            raise TypeError("Harness.run must be callable")
        if not isinstance(self.name, str) or not self.name.strip() or len(self.name) > 120:
            raise ValueError("Harness.name must contain 1..120 characters")
        if self.mode not in ("team", "distributed"):
            raise ValueError("Harness.mode must be team or distributed")


def _integer(value, field_name):
    if type(value) is not int or not 0 <= value < 2**63:
        raise ValueError(f"{field_name} must be a nonnegative 63-bit integer")
    return value


def _check_json(value, depth=0):
    # Keep headroom for the step envelope below serde_json's recursion limit.
    if depth > 64:
        raise ValueError("Combat action nesting exceeds 64 levels")
    if isinstance(value, (list, dict)):
        for v in value.values() if isinstance(value, dict) else value:
            _check_json(v, depth + 1)
    elif isinstance(value, (float, int)) and not math.isfinite(value):
        raise ValueError("Combat actions must contain finite numbers")


class CombatPort:
    """Host-side adapter with one overwriteable slot in each direction.

    Only the controller thread executes user code or decodes observations.
    The lock protects the two slots and counters, never I/O or inference.
    """

    def __init__(self, harness, team, ids, season, seed):
        self.session = CombatSession(team, tuple(map(str, ids)), season, seed, self)
        self._aerial = {str(slot) for slot, role in roles(season).items() if role == "aerial"}
        self._lock = threading.Lock()
        self._observation = self._pending = None
        self._loop = self._task = None
        self._stopped = False
        self._error = None
        self._reported = False
        self._next_tick = 0
        self._seq = self._basis = -1
        # Only tick numbers, bounded by the match duration. Never retain frames.
        self._delivered = set()
        self._stats = dict(observations=0, delivered=0, accepted=0, replaced=0, stale=0, applied=0)
        self._thread = threading.Thread(target=self._entry, args=(harness.run,),
                                        name=f"combat-{team}-{'-'.join(self.session.controlled_ids)}",
                                        daemon=True)
        self._thread.start()

    def _entry(self, run):
        try:
            asyncio.run(self._serve(run))
        except BaseException as exc:
            self._fail(exc)

    def _fail(self, exc):
        # Never call user-defined exception formatting with the mailbox locked.
        try:
            message = f"{type(exc).__name__}: {exc}"[:512]
        except BaseException:
            message = type(exc).__name__
        with self._lock:
            if not (self._stopped and isinstance(exc, asyncio.CancelledError)):
                self._error = self._error or message
            self._stopped = True
            self._pending = self._observation = None

    async def _serve(self, run):
        with self._lock:
            if self._stopped:
                return
            self._loop = asyncio.get_running_loop()
            self._task = asyncio.current_task()
            self._ready = asyncio.Event()
            if self._observation is not None:
                self._ready.set()
        try:
            await run(self.session)
            with self._lock:
                if not self._stopped:
                    raise RuntimeError("Harness returned before the end of the match")
        except BaseException as exc:
            # asyncio.run may still be draining tasks or executor work.
            self._fail(exc)
        finally:
            with self._lock:
                self._loop = self._task = None

    def publish(self, tick, payload):
        """Publish immutable encoded bytes, coalescing wakeups as well as data."""
        with self._lock:
            if self._stopped:
                return
            self._stats["observations"] += 1
            wake = self._observation is None
            self._observation = tick, payload
            if wake and self._loop:
                self._loop.call_soon_threadsafe(self._ready.set)

    async def receive(self):
        while True:
            await self._ready.wait()
            with self._lock:
                if self._stopped:
                    return None
                self._ready.clear()
                if self._observation is not None:
                    tick, payload = self._observation
                    self._observation = None
                    self._delivered.add(tick)
                    self._stats["delivered"] += 1
                    return payload

    def offer(self, actions, basis, seq, until):
        basis = _integer(basis, "based_on_tick")
        seq = _integer(seq, "seq")
        until = basis + DEFAULT_VALID_TICKS if until is None else _integer(until, "valid_until_tick")
        if until < basis:
            raise ValueError("valid_until_tick precedes based_on_tick")
        # Match the worker's JSON boundary. In particular, a controller may
        # reuse and mutate its own dictionaries immediately after send().
        try:
            snapshot = json.loads(json.dumps(actions, ensure_ascii=False, allow_nan=False).encode())
            validate_actions(snapshot, self.session.controlled_ids)
            _check_json(snapshot)
            for slot, action in snapshot.items():
                move = action.get("move", [0, 0])
                lengths = (2, 3) if slot in self._aerial else (2,)
                if not isinstance(move, list) or len(move) not in lengths or not all(
                        type(v) in (int, float) for v in move):
                    raise ValueError("move requires numeric x/y, plus optional z for aerial robots")
        except (TypeError, OverflowError, RecursionError) as exc:
            raise ValueError("Invalid combat actions") from exc
        with self._lock:
            if self._stopped:
                return False
            if basis not in self._delivered:
                raise ValueError("based_on_tick must reference a received observation")
            if seq <= self._seq or basis < self._basis or until < self._next_tick:
                self._stats["stale"] += 1
                return False
            self._seq, self._basis = seq, basis
            if self._pending is not None:
                self._stats["replaced"] += 1
            self._pending = until, snapshot
            self._stats["accepted"] += 1
            return True

    def sample(self, tick):
        """Consume at most one packet. Empty actions are distinct from silence."""
        with self._lock:
            self._next_tick = tick + POLICY_INTERVAL
            packet, self._pending = self._pending, None
            if packet is None or self._stopped:
                return None
            until, actions = packet
            if until < tick:
                self._stats["stale"] += 1
                return None
            self._stats["applied"] += 1
            return actions

    def status(self):
        with self._lock:
            error = None if self._reported else self._error
            if error:
                self._reported = True
            return self._stats.copy(), error

    def stop(self):
        """Signal EOF without joining from the simulation loop."""
        with self._lock:
            if not self._stopped:
                self._stopped = True
                self._pending = self._observation = None
                if self._loop:
                    self._loop.call_soon_threadsafe(self._ready.set)

    def close(self):
        self.stop()
        self._thread.join(.4)
        with self._lock:
            if self._loop:
                self._loop.call_soon_threadsafe(self._task.cancel)
        self._thread.join(.6)
        if self._thread.is_alive():
            with self._lock:
                self._error = self._error or "Harness did not stop after cancellation"
