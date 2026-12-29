"""Isolated desktop practice, per-pilot reviews and local, opt-in experience."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
import time

from .engine import DT, LiveClock
from .realtime import ROSTER
from .reflection import Trace, review, valid_lesson
from .runner import Battle
from .strategy_sources import ASTRA_PATH


MAX_LESSONS = 6  # per pilot, newest first


def memory_path(directory, team, settings):
    # The endpoint distinguishes deployments of the same model name. Never
    # store its URL, API key or the raw model response in a profile.
    profile = ["rmuc2027", team, settings.base_url.rstrip("/"), settings.model,
               settings.mode, settings.sensor, sorted(settings.model_slots or [])]
    key = hashlib.sha256(json.dumps(profile, ensure_ascii=True).encode()).hexdigest()
    return Path(directory) / "commander-memory" / (key + ".json")


def _read(path, groups):
    with path.open("rb") as source:
        raw = source.read(65537)
    if len(raw) > 65536:
        raise ValueError("Oversized memory")
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get("version") != 1:
        raise ValueError("Unexpected memory version")
    notes = data.get("lessons")
    if not isinstance(notes, dict) or notes.keys() != groups.keys():
        raise ValueError("Wrong pilot groups")
    for values in notes.values():
        if (not isinstance(values, list) or len(values) > MAX_LESSONS
                or not all(isinstance(s, str) and valid_lesson(s) for s in values)):
            raise ValueError("Invalid memory")
    return notes


def _save(path, notes):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    output = tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8", delete=False)
    try:
        with output:
            json.dump({"version": 1, "lessons": notes}, output, ensure_ascii=False)
        os.replace(output.name, path)
    finally:
        Path(output.name).unlink(missing_ok=True)


class Learning:
    """Single match owner. Only the progress counters are shared with live readers."""

    def __init__(self, settings, team, directory):
        self.team = team
        self.seconds = settings.practice_seconds
        self.limit = settings.practice_max_calls
        self.timeout = settings.plan_timeout
        self.path = memory_path(directory, team, settings) if settings.persistent_memory else None
        controlled = tuple(map(str, settings.model_slots)) if settings.model_slots else ROSTER
        self.groups = ({s: (s,) for s in ROSTER} if settings.mode == "multi" else {"team": controlled})
        self.notes = {key: [] for key in self.groups}
        self.lock = threading.Lock()
        self.active = 0
        self.last_activity = 0
        self.exhausted = set()
        self.status = dict(phase="waiting", practice_seconds=self.seconds, practice_max_calls=self.limit,
                           persistent_memory=self.path is not None, elapsed=0, calls=0, applied=0,
                           review_calls=0, loaded=0, saved=0, lessons=[])

    def snapshot(self):
        with self.lock:
            return self.status.copy()

    def update(self, **values):
        with self.lock:
            self.status.update(values)

    def warn(self, text):
        with self.lock:
            previous = self.status.get("warning", "")
            if text not in previous:
                self.status["warning"] = previous + text

    def load(self):
        if self.path is not None:
            try:
                self.notes = _read(self.path, self.groups)
                self.update(loaded=sum(map(len, self.notes.values())))
            except FileNotFoundError:
                pass
            except (OSError, ValueError, RecursionError):
                self.warn("本地记忆无法读取，已跳过。")
        self.show_lessons()

    def show_lessons(self):
        self.update(lessons=self._display(self.notes))

    @staticmethod
    def _display(notes):
        return [s if key == "team" else f"{key} 号 · {s}"
                for key, items in notes.items() for s in items]

    def experience(self, practice):
        # Every combat port owns a different trace. Reviews run only after
        # Battle has closed the ports, never concurrently with their writers.
        self.traces = {key: Trace(self.team, slots) if practice or self.path else None
                       for key, slots in self.groups.items()}
        return {key: (self.notes[key], trace) for key, trace in self.traces.items()}

    def record(self, event):
        # Do not mix a single training tick or call with the replay journal.
        with self.lock:
            kind = event["type"]
            if kind == "requested":
                self.status["calls"] += 1
                self.active += 1
                if event.get("last_request"):
                    self.exhausted.add(event.get("slot", "team"))
            elif kind == "applied":
                self.status["applied"] += 1
            elif kind in ("completed", "failed", "cancelled"):
                self.active -= 1
                if kind == "failed" and not event["retryable"]:
                    self.exhausted.add(event.get("slot", "team"))
                    if event["error"] == "http_401":
                        self.status["warning"] = "练习请求未通过认证，请检查 API 密钥。"
            else:
                return
            self.last_activity = event["tick"]

    def drained(self, tick):
        # After the last turn leave time to see the effect of held motion.
        with self.lock:
            if self.active or len(self.exhausted) != len(self.groups):
                return False
            # Rejected credentials can exhaust every pilot before anyone
            # moves. With no action to observe, go straight to the next stage.
            return not self.status["applied"] or tick - self.last_activity >= round(2.5 / DT)

    def simulate(self, commander, args, paused, stopped):
        self.update(phase="practice")
        while paused() and not stopped():
            time.sleep(.05)
        if stopped():
            return
        agent = commander.practice_harness()
        sides = {"red": ASTRA_PATH, "blue": ASTRA_PATH, self.team: agent}
        # Different seed and Rust process, same arena settings. No opponent
        # submission, user controls, recording, Elo, or formal RNG state.
        with Battle(**sides, seed=args.seed ^ 0x5A17, duration=self.seconds, map_name=args.map,
                    sandbox="trusted-local", battle_settings=args.battle_settings, record=False) as battle:
            clock = LiveClock()
            due = time.monotonic() + DT
            while battle.match.status != "finished" and not stopped():
                if paused():
                    time.sleep(.05)
                    clock = LiveClock()
                    due = time.monotonic() + DT
                    continue
                delay = due - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                    continue
                frame = battle.step(budget=clock.begin(time.monotonic(), 1))
                due = clock.due
                self.update(elapsed=round(frame["tick"] * DT, 2))
                if self.drained(frame["tick"]):
                    break
            battle.finish_diagnostics()
            if any(d.get("type") == "policy_error" for d in battle.diagnostics):
                self.warn("练习中有控制器异常。")

    async def reflect(self, planner, practice, stopped):
        active = {k: t for k, t in self.traces.items() if t is not None and t.count}
        if not active:
            if practice:
                self.warn("练习未产生有效动作，未生成新经验。")
            return
        self.update(phase="review" if practice else "saving",
                    review_calls=self.snapshot()["review_calls"] + len(active))
        phase = "practice" if practice else "match"
        pending = asyncio.gather(*(review(planner, t, self.notes[k], phase, self.timeout)
                                   for k, t in active.items()))
        while not pending.done():
            if stopped():
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
                return
            await asyncio.wait([pending], timeout=.05)
        if stopped():
            return
        reviewed = {}
        for key, (new, success) in zip(active, pending.result()):
            if not success:
                self.warn("部分模型复盘不可用，已采用本地统计。")
            self.notes[key] = list(dict.fromkeys(new + self.notes[key]))[:MAX_LESSONS]
            reviewed[key] = new
        if practice:
            self.show_lessons()
        else:
            # Never rewrite the knowledge the agent had at tick zero.
            self.update(post_match=self._display(reviewed))
        if self.path is not None:
            try:
                _save(self.path, self.notes)
                self.update(saved=sum(map(len, self.notes.values())))
            except OSError:
                self.warn("跨局记忆未能写入本机。")

    async def stage(self, commander, practice, args, paused, stopped):
        try:
            if practice:
                self.load()
                if self.seconds:
                    await asyncio.to_thread(self.simulate, commander, args, paused, stopped)
            if (not practice or self.seconds) and not stopped():
                while practice and paused() and not stopped():
                    await asyncio.sleep(.05)
                if not stopped():
                    await self.reflect(commander.planner, practice, stopped)
            self.update(phase="stopped" if stopped() else "ready" if practice else "done")
        except Exception:
            # A learning failure may never discard the real game or expose
            # an endpoint, provider error, or local path in the journal.
            self.warn("练习或复盘中断，保留已有经验。")
            self.update(phase="failed")


def run_stage(commanders, practice, args, paused, stopped, publish):
    """Run both sides concurrently. The caller still owns the desktop clock."""
    participants = [c for c in commanders.values() if c.learning and (practice or c.learning.path)]

    async def run():
        pending = {asyncio.create_task(c.learning.stage(c, practice, args, paused, stopped))
                   for c in participants}
        while pending:
            done, pending = await asyncio.wait(pending, timeout=.1)
            for task in done:
                task.result()
            publish()
    if participants:
        asyncio.run(run())
