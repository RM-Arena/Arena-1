"""Bounded debriefs from a single pilot's public observations and accepted inputs."""
import asyncio
import math
import re

from .realtime_codec import local_xy


REVIEW_PROMPT = """Review one Arena simulation. The report is limited to your own slots. Compare opening vs last observed state, movement, damage and targets. Controls, bases and posts list our side first. A tick is 50 ms. Yaw and pitch are degrees, 0 yaw points toward the enemy base. Commands are accepted inputs, not proof that a move, hit or purchase succeeded. Team scores can reflect allies. Use previous experience only if consistent with new measurements.
Return JSON only: {"lessons":[1,2],"adjustment":{"slot":3,"when":"blocked","x":78,"y":46}}.
Choose 1 to 3 distinct 1-based indices from choices, most useful measured lesson first. Optionally devise ONE specific waypoint for a future match based on the observed effects. Use only an active numeric slot; when is opening, blocked, hurt, resupply, defend or push. All x,y are integer team-relative decimetres (0..280,0..150); our base 24,75 and post 110,114; theirs 256,75 and 170,36. Omit adjustment if unsupported. No free text or extra fields."""

# Only strings made from these templates can cross the boundary between games.
_TIPS = {
    "empty": "{} 号有 {} 次开火指令发出时无弹，离开补给区前先核对弹量。",
    "stall": "{} 号在（{}，{}）分米附近发出移动指令，半秒后仍在原位附近，可换方向绕行。",
    "hurt": "{} 号相邻两次观测间最多损失 {} 点生命，接近（{}，{}）分米时注意掩护。",
    "damage": "{} 号累计造成 {} 点伤害，复用打法时注意核对目标位置和剩余弹量。",
    "drone": "6 号最近的无人机航点为（{}，{}，{}）分米，累计撞击 {} 次，下次核对目标高度和电量。",
    "advance": "{} 号最远推进到横坐标 {} 分米，可用作下次比较推进进度的基准。",
    "latency": "本轮指令平均等待 {} 毫秒，转向和制动时预留响应时间。",
}
_CONDITIONS = {"opening": "开局", "blocked": "遇阻", "hurt": "受损", "resupply": "补给",
               "defend": "防守", "push": "推进"}
_PATTERNS = [re.compile(re.escape(t).replace(r"\{\}", r"[0-9]{1,6}")) for t in _TIPS.values()]
_WAYPOINT = re.compile(r"([13467]) 号(" + "|".join(_CONDITIONS.values()) +
                       r")时可尝试途经（([0-9]{1,3})，([0-9]{1,3})）分米。")


def valid_lesson(text):
    if not isinstance(text, str) or len(text) > 100:
        return False
    match = _WAYPOINT.fullmatch(text)
    if match:
        return int(match[3]) <= 280 and int(match[4]) <= 150
    return any(pattern.fullmatch(text) for pattern in _PATTERNS)


def _waypoint(data, slots):
    if type(data) is dict and data.keys() == {"slot", "when", "x", "y"}:
        slot, when, x, y = (data[k] for k in ("slot", "when", "x", "y"))
        if (all(type(n) is int for n in (slot, x, y)) and str(slot) in slots
                and isinstance(when, str) and when in _CONDITIONS and 0 <= x <= 280 and 0 <= y <= 150):
            return f"{slot} 号{_CONDITIONS[when]}时可尝试途经（{x}，{y}）分米。"
    raise ValueError("Invalid adjustment")


class Trace:
    """Retain fixed-size aggregates and at most two input examples per controlled slot."""

    def __init__(self, team: str, slots: tuple[str, ...]):
        self.team = team
        self.slots = slots
        self.count = self._latency = 0
        self._opening = self._last = None
        self._stats = {}
        self._moves = {}

    def observe(self, obs):
        if obs["team"] != self.team:
            return
        tick = obs["tick"]
        sides = (self.team, "blue" if self.team == "red" else "red")
        state = dict(tick=tick,
                     control=[round(obs["teams"][s]["control"]) for s in sides],
                     bases=[round(obs["bases"][s]["hp"]) for s in sides],
                     posts=[round(obs["outposts"][s]["hp"]) for s in sides])
        self._opening = self._opening or state
        self._last = state
        for robot in obs["robots"]:
            slot = str(robot["slot"])
            if slot not in self.slots or robot.get("team", self.team) != self.team:
                continue
            x, y = local_xy(self.team, robot["x"], robot["y"])
            sample = dict(x=x, y=y, hp=round(robot["hp"]), ammo=round(robot["ammo"]),
                          damage=round(robot["damage"]))
            if slot == "6":
                drones = robot.get("drones", ())
                sample["strikes"] = sum(int(d["strikes"]) for d in drones)
                sample["airborne"] = sum(d["state"] == "flying" for d in drones)
            if slot not in self._stats:
                self._stats[slot] = dict(opening=sample, last=sample, max_x=x, inputs=0,
                                         peak_loss=0, fires=0, empty_fires=0)
            stats = self._stats[slot]
            loss = stats["last"]["hp"] - sample["hp"]
            if loss > stats["peak_loss"]:
                stats.update(peak_loss=loss, loss_pos=[x, y])
            stats["last"] = sample
            stats["max_x"] = max(x, stats["max_x"])
            if slot in self._moves:
                start, x0, y0 = self._moves[slot]
                if not robot["alive"]:
                    del self._moves[slot]
                elif (tick - start) * obs["dt"] >= .5:
                    if x == x0 and y == y0:
                        stats["stalled_at"] = [x, y]
                    del self._moves[slot]

    def applied(self, tick: int, slot: str, action: dict, latency_ms: int):
        if slot not in self._stats:
            return
        self.count += 1
        self._latency += latency_ms
        stats = self._stats[slot]
        stats["inputs"] += 1
        last = stats["last"]
        sample = dict(tick=tick, x=last["x"], y=last["y"], latency_ms=latency_ms)
        if slot == "6":
            # Every drone gets the same destination in the realtime codec.
            command = next(iter(action.get("drones", {}).values()), {})
            if "goto" in command:
                x, y, z = command["goto"]
                stats["waypoint"] = sample["goto"] = [*local_xy(self.team, x, y), round(z*10)]
            else:
                sample["dock"] = bool(command.get("dock"))
        else:
            scale = 9 if self.team == "red" else -9
            dx, dy = (round(scale * v) for v in action.get("move", (0, 0)))
            sample.update(move=[dx, dy], fire=bool(action.get("fire")), buy=bool(action.get("buy_ammo")))
            if "aim" in action:
                yaw = round(math.degrees(action["aim"])) + (180 if self.team == "blue" else 0)
                sample.update(yaw=(yaw + 180) % 360 - 180, pitch=round(math.degrees(action.get("pitch", 0))))
            if sample["fire"]:
                stats["fires"] += 1
                stats["empty_fires"] += last["ammo"] == 0
            if last["hp"] and math.hypot(dx, dy) >= 5:
                self._moves.setdefault(slot, (tick, last["x"], last["y"]))
            else:
                self._moves.pop(slot, None)
        stats.setdefault("first_input", sample)
        stats["last_input"] = sample

    def report(self):
        return dict(opening=self._opening, last=self._last, inputs=self.count,
                    mean_latency_ms=round(self._latency / max(1, self.count)), slots=self._stats)

    def choices(self):
        """Prioritize observed problems over generic progress markers on review failure."""
        issues, results = [], []
        for slot, stats in self._stats.items():
            if not stats["inputs"]:
                continue
            if stats["empty_fires"]:
                issues.append(_TIPS["empty"].format(slot, stats["empty_fires"]))
            if "stalled_at" in stats:
                issues.append(_TIPS["stall"].format(slot, *stats["stalled_at"]))
            if stats["peak_loss"]:
                issues.append(_TIPS["hurt"].format(slot, stats["peak_loss"], *stats["loss_pos"]))
            damage = stats["last"]["damage"] - stats["opening"]["damage"]
            if damage > 0:
                results.append(_TIPS["damage"].format(slot, damage))
            if "waypoint" in stats:
                results.append(_TIPS["drone"].format(*stats["waypoint"], stats["last"]["strikes"]))
            if slot != "6" and stats["max_x"] > stats["opening"]["x"]:
                results.append(_TIPS["advance"].format(slot, stats["max_x"]))
        if self.count:
            results.append(_TIPS["latency"].format(round(self._latency / self.count)))
        return [text for text in issues + results if valid_lesson(text)]


async def review(planner, trace: Trace, previous: list[str], phase: str, timeout_s: float) -> tuple[list[str], bool]:
    """Ask once for analysis. Never pass raw model text to the next match."""
    choices = trace.choices()
    if not choices:
        return [], False
    scene = dict(phase=phase, previous=[t for t in previous[:6] if valid_lesson(t)],
                 report=trace.report(), choices=choices)
    try:
        reply = await asyncio.wait_for(planner.review(scene), timeout_s)
        if type(reply) is not dict or set(reply) - {"lessons", "adjustment"}:
            raise ValueError("Unexpected response")
        indices = reply.get("lessons")
        if not (type(indices) is list and 1 <= len(indices) <= 3
                and all(type(i) is int and 1 <= i <= len(choices) for i in indices)
                and len(indices) == len(set(indices))):
            raise ValueError("Invalid lesson selection")
        selected = [choices[i-1] for i in indices]
        if "adjustment" in reply:
            active = {s for s, row in trace.report()["slots"].items() if row["inputs"]}
            selected = selected[:2] + [_waypoint(reply["adjustment"], active)]
        return selected, True
    except Exception:
        # Timeout, network error or schema mismatch. Do not log model text or headers.
        return choices[:3], False
