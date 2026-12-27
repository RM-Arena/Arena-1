"""Bounded match logs and conservative, observation-based runtime warnings."""
from collections import Counter, defaultdict, deque
import json
import math
import tempfile

from .engine import DT


class RuntimeMonitor:
    """Report symptoms without treating a stationary guard as a strategy crash."""
    def __init__(self):
        self.robots = {}

    def update(self, frame, commands):
        events, now = [], frame["time"]
        for robot in frame["robots"]:
            if robot["role"] == "aerial":  # A 2027 hangar is a fixed structure.
                continue
            rid = robot["id"]
            state = self.robots.setdefault(rid, {"conditions": {}, "active": set()})
            action = commands.get(robot["team"], {}).get(str(robot["slot"]), {})
            move = action.get("move", (0, 0))
            moving = math.hypot(*move) > .2
            available = robot.get("alive", False) and robot.get("powered", True) and not robot.get("red_card")
            working = any(action.get(k) for k in ("install_launcher", "pick_unit", "assembly", "assembly_insert",
                       "assembly_translate", "assembly_rotate", "assembly_confirm", "rescue", "arm", "arm2", "transform"))
            busy = working or action.get("fire")
            conditions = {
                "tipped": (available and robot.get("tipped", False), 8., "翻倒持续 8 秒，尚未恢复；需要自扶正或队友救援"),
                "idle": (available and not robot.get("tipped") and not moving and not busy, 30.,
                         "连续 30 秒没有移动、开火或作业指令；可能在驻守或等待，请检查策略目标与视野"),
                "no_progress": (available and not robot.get("tipped") and moving and not working, 12.,
                                "持续发送移动指令但 12 秒内仍未离开 0.6 米区域，疑似移动受阻或反复绕行"),
            }
            for kind, (condition, threshold, message) in conditions.items():
                since, x, y = state["conditions"].get(kind, (now, robot["x"], robot["y"]))
                if kind == "no_progress" and math.hypot(robot["x"] - x, robot["y"] - y) > .6:
                    condition = False
                if not condition:
                    state["conditions"].pop(kind, None)
                    if kind in state["active"]:
                        state["active"].remove(kind)
                        events.append(self.event(frame, robot, kind, "runtime_recovered", "此前的运行提醒条件已解除"))
                    continue
                state["conditions"][kind] = (since, x, y)
                if now - since >= threshold and kind not in state["active"]:
                    state["active"].add(kind)
                    if kind == "idle" and action.get("brake"):
                        for zone in robot.get("last_raw_zones", ()):
                            side, _, place = zone.partition("_")
                            label = {"base": "基地", "central": "中区", "outpost": "前哨",
                                     "assembly": "装配区", "fortress": "堡垒"}.get(place)
                            if label and side in ("red", "blue"):
                                where = ("己方" if side == robot["team"] else "对方") + label
                                message = f"已在{where}刹车，连续 30 秒没有移动、开火或作业指令，可能在驻守或等待"
                                break
                    events.append(self.event(frame, robot, kind, "runtime_warning", message))
        return events

    @staticmethod
    def event(frame, robot, kind, event_type, message):
        return {"type": event_type, "id": f"{event_type}:{robot['id']}:{kind}:{frame['tick']}",
                "tick": frame["tick"], "time": frame["time"], "team": robot["team"], "robot": robot["id"],
                "kind": kind, "message": message}


def diagnostic_summary(diagnostics):
    # Frames and the replay journal both carry the same diagnostic. Counts
    # describe actual requests, not how often a renderer received a snapshot.
    names = {"policy_error": "policy_errors", "policy_lag": "policy_lags", "runtime_warning": "runtime_warnings"}
    totals = dict.fromkeys(names.values(), 0)
    seen = set()
    for d in diagnostics:
        name = names.get(d["type"])
        if name:
            if d.get("id") or "tick" in d:
                key = event_key(d)
                if key in seen:
                    continue
                seen.add(key)
            totals[name] += 1
    return totals


def event_key(event):
    if event["type"] in ("policy_error", "policy_lag", "runtime_warning", "runtime_recovered"):
        # Old events without ids may differ only in the attached stderr tail.
        identity = event.get("id") or (event.get("tick"), event.get("requested_tick"),
                                       event.get("kind"), event.get("message"))
        return (event["type"], identity, event.get("team"), tuple(event.get("slots") or ()), event.get("robot"))
    return event.get("id") or json.dumps(event, sort_keys=True, ensure_ascii=False)


def _output_entry(team, slots, logs, tick):
    return {"type": "policy_output", "id": f"output:{team}:{slots}:{tick}", "team": team,
            "slots": slots, "tick": tick, "time": round(tick * DT, 6),
            "message": "截至此时的策略输出（最近内容）", "logs": list(logs)[-32:]}


def normalize_log(payload, *, tick=None):
    """Collapse cumulative diagnostic tails in old journals without editing saved replays."""
    if payload.get("log_revision") == 2:
        return payload
    source = payload["entries"]
    if tick is None:
        duration = (payload.get("result") or {}).get("time", 0)
        tick = max(round(duration / DT), max((e.get("tick", 0) for e in source), default=0))
    entries, history, messages = {}, defaultdict(Counter), defaultdict(set)

    def legacy_output(team, logs):
        # Remove previous snapshot copies while retaining actual repetitions
        # within a single stderr tail, including repeated traceback lines.
        counts, fresh = Counter(), []
        for line in logs:
            if line in messages[team]:
                continue
            counts[line] += 1
            if counts[line] > history[team][line]:
                fresh.append(line)
                history[team][line] = counts[line]
        return fresh

    # Exports used to put a copy of all recent stderr at 00:00. Handle
    # those snapshots last so lines already attached to an error stay there.
    output = []
    for event in source:
        kind = event["type"]
        if kind == "policy_output":
            output.append(event)
            continue
        key = event_key(event)
        if key in entries:
            continue
        if kind == "policy_error":
            team = (event.get("team"), tuple(event.get("slots") or ()))
            messages[team].add(event.get("message"))
            logs = event.get("logs") or []
            if event.get("message") in logs:
                # Earlier workers appended each synthetic error to a rolling
                # deque. Keep real worker output attached to the first event.
                fresh = legacy_output(team, logs)
                event = {k: v for k, v in event.items() if k != "logs"}
                if fresh:
                    event["logs"] = fresh
        entries[key] = event
    for event in output:
        if not event.get("id"):
            team = (event.get("team"), tuple(event.get("slots") or ()))
            fresh = legacy_output(team, event.get("logs", []))
            if not fresh:
                continue
            event = _output_entry(event["team"], event.get("slots"), fresh, tick)
        entries[event_key(event)] = event
    ordered = sorted(entries.values(), key=lambda e: (e.get("time", e.get("tick", 0) * DT), e.get("tick", 0)))
    summary = diagnostic_summary(ordered)
    result = {**payload["result"], **summary} if payload.get("result") else None
    return {**payload, "entries": ordered, "summary": summary, "result": result, "log_revision": 2}


def log_payload(record, events, diagnostics, policy_logs=(), *, tick=None):
    # Bound old or very noisy replays, retaining diagnostics even if ordinary events roll off.
    entries = [*diagnostics, *events]
    for team, slots, logs in policy_logs:
        if logs:
            if tick is None:
                entries.append(dict(type="policy_output", team=team, slots=slots, logs=logs))
            else:
                entries.append(_output_entry(team, slots, logs, tick))
    return normalize_log({"format": "rmuc-match-log-v1", "match_id": record["id"], "status": record["status"],
                          "metadata": record["metadata"], "result": record.get("result"), "error": record.get("error"),
                          "entries": entries}, tick=tick)


def replay_logs(path, record):
    """Read legacy replays a frame at a time; never build a match-sized JSON heap."""
    from .replays import replay_items
    events, inferred, recorded, monitor = deque(maxlen=20000), [], [], RuntimeMonitor()
    fields = ("id", "team", "slot", "role", "x", "y", "alive", "powered", "red_card", "tipped", "last_raw_zones")
    # Frames precede actions in the replay. Spool only the fields needed by the monitor,
    # then pair each command with the frame it produced.
    with tempfile.TemporaryFile(mode="w+t", encoding="utf-8") as frames:
        for key, value in replay_items(path):
            if key == "frames":
                events.extend(value.get("events", []))
                if value["tick"] > 0:
                    frames.write(json.dumps({"time": value["time"], "tick": value["tick"],
                        "robots": [{k: r[k] for k in fields if k in r} for r in value["robots"]]}) + "\n")
            elif key == "actions":
                if frames.tell() and not getattr(monitor, "reading", False):
                    frames.seek(0)
                    monitor.reading = True
                line = frames.readline()
                if line:
                    inferred.extend(monitor.update(json.loads(line), value))
            elif key == "diagnostics":
                recorded.append(value)
    # New replays already contain monitor events; use their original ids and thresholds.
    native = [e for e in recorded if e["type"].startswith("runtime_")]
    if not native:
        native = [e for e in events if e["type"].startswith("runtime_")]
    diagnostics = [e for e in recorded if not e["type"].startswith("runtime_")] + (native or inferred)
    diagnostics = list({event_key(e): e for e in diagnostics}.values())
    return log_payload(record, events, diagnostics)
