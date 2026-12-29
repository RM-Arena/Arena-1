"""Local desktop configuration and per-side Astra Commander match journals."""
import asyncio
from collections import Counter
from concurrent.futures import Future
from dataclasses import replace
import threading
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StrictBool, StrictInt, field_validator, model_validator

from .commander import astra_commander
from .commander_api import ChatPlanner, OPENAI_BASE_URL
from .showcase import detect_provider
from .strategy_sources import ASTRA_KEY


_DISPLAY_NAMES = {None: "Astra Commander", "realtime": "端到端实时", "multi": "多智能体", "hybrid": "混合控制"}


class _LayerSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, hide_input_in_errors=True)
    model: str = Field(min_length=1, max_length=160)
    max_calls: int = Field(strict=True, ge=1, le=1000)

    @field_validator("model", "base_url", check_fields=False)
    @classmethod
    def printable(cls, value):
        if not value.isprintable():
            raise ValueError("Expected printable text")
        return value


class StrategySettings(_LayerSettings):
    plan_interval: float = Field(strict=True, ge=1, le=120)


class CommanderSettings(_LayerSettings):
    base_url: str = Field(min_length=1, max_length=2048)
    api_key: SecretStr | None = Field(default=None, repr=False, exclude=True, max_length=4096)
    plan_interval: float = Field(strict=True, ge=.1, le=60)
    plan_timeout: float = Field(strict=True, ge=.1, le=30)
    strategy: StrategySettings | None = None
    mode: Literal["realtime", "multi", "hybrid"] | None = None
    sensor: Literal["state", "vision"] = "state"
    model_slots: list[StrictInt] | None = Field(default=None, min_length=1, max_length=3)
    practice_seconds: StrictInt = Field(default=0, ge=0, le=300)
    practice_max_calls: StrictInt = Field(default=60, ge=1, le=1000)
    persistent_memory: StrictBool = False

    @model_validator(mode="after")
    def validate_mode(self):
        if self.mode is None and (self.practice_seconds or self.persistent_memory):
            raise ValueError("Practice and memory require direct control")
        if self.mode == "multi" and self.practice_seconds and self.practice_max_calls < 5:
            raise ValueError("Multi-agent practice needs at least one request per slot")
        if self.mode is None and (self.plan_interval < .5 or self.sensor != "state"):
            raise ValueError("Astra Commander requires state input and intervals of at least 0.5 seconds")
        if self.mode == "multi" and self.max_calls < 5:
            raise ValueError("Multi-agent mode needs at least one request per slot")
        if self.mode == "hybrid":
            if self.strategy is None:
                raise ValueError("Hybrid mode requires a strategy planner")
            if self.model_slots is None:
                self.model_slots = [3, 4, 7]
            if len(set(self.model_slots)) != len(self.model_slots) or not set(self.model_slots) <= {3, 4, 7}:
                raise ValueError("Hybrid model slots must be distinct fighters")
        elif self.model_slots is not None:
            raise ValueError("Only hybrid mode selects model slots")
        elif self.mode is not None and self.strategy is not None:
            raise ValueError("Only hybrid or Astra Commander can use a strategy planner")
        if self.strategy is not None and self.strategy.plan_interval <= self.plan_interval:
            raise ValueError("Strategy interval must exceed the tactical interval")
        return self


class CommanderJournal:
    """One planning layer. Callers lock both layers together for consistent snapshots."""

    def __init__(self, *, model, plan_interval, max_calls, mode=None, sensor="state", model_slots=None,
                 strategic=False):
        self._config = dict(model=model, plan_interval=plan_interval, max_calls=max_calls)
        if mode:
            slots = (model_slots or (3, 4, 7)) if mode == "hybrid" else (1, 3, 4, 6, 7)
            self._config.update(mode=mode, sensor=sensor, model_slots=list(map(int, slots)))
        self._events = []
        self._counts = Counter()
        self._requested = {}
        self._pending = {}
        self._finished = {}
        self._latest = {}
        self._applied = []
        self._changes = None if strategic or mode else 0
        self._cache = {}

    def _order(self, index):
        # Independent robot loops can report different ticks out of order.
        return self._events[index]["tick"], index

    def record(self, event):
        # The commander emits fresh records and never edits past assignments.
        index = len(self._events)
        kind = event["type"]
        slot = event.get("slot")
        self._events.append(event)
        if kind == "applied":
            if self._changes is not None and self._applied:
                if self._events[self._applied[-1]]["orders"] != event["orders"]:
                    self._changes += 1
            self._applied.append(index)
            self._applied.sort(key=self._order)
            del self._applied[:-5]
        elif kind == "requested":
            self._requested[slot, event["basis_tick"]] = index
            if "mode" in self._config:
                self._pending[slot, event["basis_tick"]] = index
                if event.get("radio"):
                    self._latest["radio", slot] = index
        elif kind in ("completed", "failed", "cancelled") and "mode" in self._config:
            key = slot, event["basis_tick"]
            self._pending.pop(key, None)
            self._finished[key] = index
        # A tasks record may contain one slot or all five. A newer update for
        # one robot must not erase another robot's last known task.
        slots = event.get("assignments", (slot,)) if kind == "tasks" else (slot,)
        for robot in slots:
            previous = self._latest.get((kind, robot))
            if previous is None or self._order(previous) < self._order(index):
                self._latest[kind, robot] = index
        self._counts[kind] += 1
        self._cache.clear()

    def snapshot(self, full=False):
        if full in self._cache:
            return self._cache[full]
        counts = self._counts
        summary = dict(self._config, calls=counts["requested"], applied=counts["applied"],
                       failed=counts["failed"])
        if self._changes is not None:
            summary["changes"] = self._changes
        if "mode" in self._config:
            # One stream can yield many actions, even if it eventually fails.
            summary.update(completed=counts["completed"], cancelled=counts["cancelled"])
        if full:
            # Sort the archive only on export. The 20 Hz path never copies it.
            events = sorted(self._events, key=lambda event: event["tick"])
        else:
            # A team stream can overlap its predecessor. Keep all in-flight
            # sources, and pair historical requests with their terminal event
            # so a compact snapshot cannot resurrect a completed request.
            keep = set(self._latest.values()) | set(self._applied) | set(self._pending.values())
            for index in tuple(keep):
                event = self._events[index]
                basis = event.get("basis_tick")
                key = event.get("slot"), basis
                if key not in self._requested:
                    key = None, basis  # A single team request may yield one action per robot.
                if key in self._requested:
                    keep.add(self._requested[key])
                    if key in self._finished:
                        keep.add(self._finished[key])
            events = [self._events[i] for i in sorted(keep, key=self._order)]
        self._cache[full] = {**summary, "events": events}
        return self._cache[full]


class DesktopCommander:
    """Keep credentials in the planner. Publish immutable snapshots to the arena thread."""

    def __init__(self, settings: CommanderSettings, *, team=None, directory=None):
        key = settings.api_key.get_secret_value().strip() if settings.api_key else None
        endpoint = dict(base_url=settings.base_url, api_key=key or None)
        self.options = dict(interval_s=settings.plan_interval, timeout_s=settings.plan_timeout,
                            max_calls=settings.max_calls)
        self.mode = settings.mode
        if self.mode:
            self.options.update(mode=self.mode, sensor=settings.sensor, model_slots=settings.model_slots)
        try:
            self.planner = ChatPlanner(settings.model, **endpoint)
            if settings.strategy is not None:
                strategy = settings.strategy
                self.options.update(strategy_planner=ChatPlanner(strategy.model, strategic=True, **endpoint),
                                    strategy_interval_s=strategy.plan_interval, strategy_max_calls=strategy.max_calls)
        except ValueError:
            if settings.base_url.rstrip("/") == OPENAI_BASE_URL:
                raise ValueError("请填写有效的 OpenAI 密钥，或在启动桌面端前设置 OPENAI_API_KEY。") from None
            raise ValueError("请检查指挥官 API 地址和密钥。仅 OpenAI 和 DeepSeek 默认地址可使用环境密钥，本机服务可免密钥。") from None
        self.agent = dict(provider=detect_provider(settings.model) or "unknown", model=settings.model)
        self._opening = Future()
        self._lock = threading.Lock()
        self._tactics = CommanderJournal(model=settings.model, plan_interval=settings.plan_interval,
                                         max_calls=settings.max_calls, mode=settings.mode,
                                         sensor=settings.sensor, model_slots=settings.model_slots)
        self._strategy = (CommanderJournal(**settings.strategy.model_dump(), strategic=True)
                          if settings.strategy is not None else None)
        self._pilots = ()
        self.learning = None
        if settings.practice_seconds or settings.persistent_memory:
            from .learning import Learning
            if team not in ("red", "blue") or directory is None:
                raise ValueError("Learning needs a side and a local data directory")
            self.learning = Learning(settings, team, directory)

    def practice_harness(self):
        from .realtime import realtime_commander
        options = dict(self.options, max_calls=self.learning.limit)
        return realtime_commander(self.planner, practice=True, on_event=self.learning.record,
                                  experience=self.learning.experience(True), **options)

    def harness(self):
        if self.mode:
            from .realtime import realtime_commander
            experience = self.learning.experience(False) if self.learning else None
            agent = realtime_commander(self.planner, on_event=self.record, experience=experience, **self.options)
        else:
            agent = astra_commander(self.planner, on_event=self.record, **self.options)

        async def run(session):
            # Battle publishes tick 0 before the desktop intro. Even the first
            # paid request must wait for the countdown and any pause to end.
            # One cancelled robot cannot cancel the shared countdown gate.
            if await asyncio.shield(asyncio.wrap_future(self._opening)):
                await agent.run(session)
            else:
                # A stop during the walk-on closes the stream without planning.
                async for _ in session.observations():
                    pass

        return replace(agent, run=run)

    def open(self, play):
        self._opening.set_result(play)

    def pilots(self, team, tick, slots):
        """Record actual handoffs, including automatic return after an input timeout."""
        with self._lock:
            if self._pilots != slots:
                self._pilots = slots
                self._tactics.record(dict(type="pilots", team=team, tick=tick, basis_tick=tick, slots=list(slots)))

    def record(self, event):
        with self._lock:
            if event.get("layer") == "strategy":
                if self._strategy is None:
                    raise ValueError("Strategy event without a strategy planner")
                self._strategy.record(event)
            else:
                self._tactics.record(event)

    def _snapshot(self, full):
        data = self._tactics.snapshot(full)
        if self.learning:
            data = {**data, "learning": self.learning.snapshot()}
        if self._strategy is not None:
            data = {**data, "strategy": self._strategy.snapshot(full)}
        return data

    def snapshot(self, *, full=False):
        with self._lock:
            return self._snapshot(full)

    def snapshots(self):
        """Return complete replay data and a bounded live view at the same instant."""
        with self._lock:
            return self._snapshot(True), self._snapshot(False)


def publish_commanders(metadata, commanders, *, archive=False):
    """Publish compact snapshots, optionally saving the complete journal for replay."""
    if not commanders:
        return metadata
    full, live = {}, {}
    for team, commander in commanders.items():
        if "commanders" not in metadata:
            entry = metadata["teams"][team]
            entry.update(name=ASTRA_KEY, display_name=_DISPLAY_NAMES[commander.mode], agent=commander.agent,
                         mode="distributed" if commander.mode == "multi" else "team")
            for slot in metadata.get("agents", {}).get(team, {}).values():
                slot.update(commander.agent)
        if archive:
            full[team], live[team] = commander.snapshots()
        else:
            live[team] = commander.snapshot()
    metadata.update(test_match=True, commanders=full if archive else live)
    result = {**metadata, "commanders": live}
    if "combat" in metadata:
        result["combat"] = metadata["combat"].copy()
    return result
