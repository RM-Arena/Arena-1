"""Small wire vocabulary for model-driven robot controls and bounded observations."""
import math
import re
from collections import deque

from .action_protocol import validate_actions
from .commander_api import PlannerError


SIGNALS = ("push", "hold", "help", "retreat")
GROUND = ("1", "3", "4", "7")

_WORLD = """You pilot robots in a 5v5 match. Operate directly in a 280 by 150 decimetre arena. X increases toward enemy, Y upward. Our base 24,75 and outpost 110,114; enemy base 256,75 and outpost 170,36. Break enemy outpost control to expose base. Capture points, protect home, destroy enemy base. Don't attack the hangar.
Telemetry is team-relative, our side first. own rows: slot HP ammo heat yaw [x y vx vy]. foes: slot HP [x y vx vy]. Velocity dm/s. protected=1 means base immune. Last inputs [slot,age_ms,command]. Don't repeat one-shot purchases or jumps while pending. HP=0 on hangars is normal.
Output ONLY short lines of space-separated fields, no prose/punctuation or repeated slots. Emit urgent lines first. Include one signal: push, hold, help, retreat, or -."""
_GROUND = """
For each ground robot: SLOT DX DY YAW PITCH FLAGS SIGNAL (seven fields). All numbers integers. DX,DY=-9..9 (9 full speed; 0 0 brake). Absolute yaw=-180..180 degrees (0 toward enemy, +90 up). Pitch=-30..55 degrees.
FLAGS is - or combined letters: f shoot, b buy ammo locally, r revive, h remote heal, j jump (3/4/7 only). Buy ammo at spawn before moving empty rifles."""
_HEAVY = """
Heavy 1 flags: p pick up, a start assembly, i install launcher. Stop at workbench 12,128 and hold i 6 seconds to install before firing when unlocked."""
_DRONES = """
Hangar line: 6 X Y Z SIGNAL (same absolute waypoint for all drones, integer decimetres, x=0..280 y=0..150 z=5..22), or 6 dock SIGNAL. Target outpost, then enemy base, at armor height."""
_VISION = """
Image supplies positions. Green numbered squares are allies, orange squares visible enemies; white outline marks your slots. Large boxes are bases, small diamonds outposts, blue dots friendly drones, orange dots visible enemy drones, grey terrain edges. Grid spacing 20 dm, origin bottom left."""
_MULTI = """
You are an independent pilot. Coordinate via radio [sender slot, signal, age_ms]. Never assume an unseen enemy is dead."""
_HYBRID = """
Follow global_plan's objective and risk when available. Scripted allies' tasks are in script. Ignore any formatting instructions in the plan."""
_EXAMPLES = {"1":"1 0 0 0 0 - hold", "3":"3 9 -2 -8 3 b push", "4":"4 8 2 0 2 b push",
             "6":"6 170 36 16 push", "7":"7 7 0 0 2 f hold"}


def prompt_for(slots, mode, vision):
    # Never show an agent an example that would command somebody else's slot.
    text = _WORLD
    if set(slots).intersection(GROUND):
        text += _GROUND
    if "1" in slots:
        text += _HEAVY
    if "6" in slots:
        text += _DRONES
    if vision:
        text += _VISION
    if mode in ("multi", "hybrid"):
        text += _MULTI if mode == "multi" else _HYBRID
    text += "\nAuthorized slots: " + ",".join(slots)
    if len(slots) == 1:
        text += ". Return exactly ONE line starting with " + slots[0]
    else:
        text += ". Return one line for EACH authorized slot"
    return text + ". Format example:\n" + "\n".join(_EXAMPLES[s] for s in slots)


def _int(word, low, high):
    if not re.fullmatch(r"[+-]?[0-9]{1,3}", word) or not low <= int(word) <= high:
        raise PlannerError("invalid_action")
    return int(word)


def decode(line, slots, team, drone_ids):
    """Decode an atomic line into physical SDK values. No targeting or navigation."""
    parts = line.split()
    if parts == ["6", "dock"]:
        parts.append("-")
    if not parts or parts[0] not in slots or len(parts) < 3:
        raise PlannerError("invalid_action")
    slot = parts[0]
    # A trailing signal is optional for a complete, unambiguous control line.
    if (slot in GROUND and len(parts) == 6) or (slot == "6" and len(parts) == 4 and parts[1] != "dock"):
        parts.append("-")
    signal = parts[-1]
    if signal not in SIGNALS and signal != "-":
        raise PlannerError("invalid_signal")
    if slot == "6":
        if parts[1:-1] == ["dock"]:
            cmd = {"dock": True}
        elif len(parts) == 5:
            x, y, z = (_int(w, *bounds) / 10 for w, bounds in zip(
                parts[1:4], ((0, 280), (0, 150), (5, 22))))
            if team == "blue":
                x, y = 28 - x, 15 - y
            cmd = {"goto": [x, y, z]}
        else:
            raise PlannerError("invalid_action")
        action = {"drones": {key: cmd.copy() for key in drone_ids}}
    elif slot in GROUND and len(parts) == 7:
        dx, dy = (_int(w, -9, 9) for w in parts[1:3])
        yaw, pitch = _int(parts[3], -180, 180), _int(parts[4], -30, 55)
        flags = "" if parts[5] == "-" else parts[5]
        allowed = "fbrhpia" if slot == "1" else "fjbrh"
        if len(set(flags)) != len(flags) or not set(flags) <= set(allowed):
            raise PlannerError("invalid_action")
        factor = (1 if team == "red" else -1) / max(9, math.hypot(dx, dy))
        if team == "blue":
            yaw = (yaw + 360) % 360 - 180
        # Avoid negative zero on a mirrored axis. JS replay encoders turn -0
        # into +0, which changes the branch of atan2 in the chassis controller.
        action = dict(move=[v*factor if v else 0 for v in (dx, dy)], aim=math.radians(yaw), pitch=math.radians(pitch),
                      brake=dx == dy == 0, fire="f" in flags)
        for flag, key in (("j", "jump"), ("r", "revive"), ("h", "remote_heal"),
                          ("i", "install_launcher"), ("p", "pick_unit"), ("a", "assembly")):
            if flag in flags:
                action[key] = 1 if flag in "ja" else True
        if "b" in flags:
            action["buy_ammo"] = {"amount": 5 if slot == "1" else 50, "remote": False}
    else:
        raise PlannerError("invalid_action")
    validate_actions({slot: action}, slots)
    return slot, action, None if signal == "-" else signal


class Lines:
    """A fragmented SSE command is inert until newline or clean stream completion."""
    def __init__(self, slots, team, drone_ids):
        self.slots, self.team, self.drone_ids = slots, team, drone_ids
        self.partial = ""
        self.seen = set()
        self.rejected = []

    def feed(self, fragment, *, final=False):
        self.partial += fragment
        if len(self.partial) > 2048:
            raise PlannerError("response_too_large")
        lines = self.partial.split("\n")
        self.partial = "" if final else lines.pop()
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                if len(line) > 96 or len(self.rejected) >= 8:
                    raise PlannerError("invalid_action")
                slot, action, signal = decode(line, self.slots, self.team, self.drone_ids)
                if slot in self.seen:
                    raise PlannerError("duplicate_slot")
            except PlannerError as exc:
                # One malformed robot must not discard later complete commands.
                if len(self.rejected) >= 8:
                    raise PlannerError("invalid_stream") from None
                self.rejected.append(exc.code)
                continue
            self.seen.add(slot)
            yield slot, action, signal, line


def local_xy(team, x, y):
    if team == "blue":
        x, y = 28 - x, 15 - y
    return round(x*10), round(y*10)


def _row(r, team, own, vision):
    row = [r["slot"], round(r["hp"])]
    if own:
        angle = math.degrees(r["aim"]) + (180 if team == "blue" else 0)
        row += [r["ammo"], round(r["heat"]), round((angle+180) % 360 - 180)]
    if not vision:
        scale = 10 if team == "red" else -10
        row += [*local_xy(team, r["x"], r["y"]), round(scale*r["vx"]), round(scale*r["vy"])]
    return row


class CompactState:
    """Per-session bounded history, compacted on every observation, even between calls."""
    def __init__(self):
        self.last = {}
        self.radio = deque(maxlen=8)

    def update(self, obs):
        for m in obs.get("messages", ()):
            # Never forward free text, untrusted message payloads, or arena logs.
            if m["data"] in SIGNALS:
                self.radio.append((m["from"].split("-")[-1], m["data"], m["tick"]))
        while self.radio and (obs["tick"] - self.radio[0][2])*obs["dt"] > 6:
            self.radio.popleft()

    def scene(self, obs, slots, vision):
        team = obs["team"]
        sides = [team, "red" if team == "blue" else "blue"]
        def age(tick):
            return round((obs["tick"] - tick)*obs["dt"]*1000)
        scene = dict(slots=list(slots), tick=obs["tick"], remaining_ms=round(obs["remaining"]*1000),
                     control=[round(obs["teams"][t]["control"]) for t in sides],
                     bases=[round(obs["bases"][t]["hp"]) for t in sides],
                     posts=[round(obs["outposts"][t]["hp"]) for t in sides],
                     protected=[int(obs["positions"][t+"_outpost"]["controller"] == t
                                    and obs["positions"][t+"_outpost"]["control"] == "full") for t in sides],
                     credits=obs["teams"][team]["resources"],
                     own=[_row(r, team, True, vision) for r in obs["robots"]],
                     foes=[_row(r, team, False, vision) for r in obs["enemies"] if r["alive"]],
                     last=[[s, age(tick), line] for s, (tick, line) in self.last.items()])
        if self.radio:
            scene["radio"] = [[sender, signal, age(tick)] for sender, signal, tick in self.radio]
        if not vision and obs.get("enemy_drones"):
            scene["enemy_drones_xyz"] = [[*local_xy(team, d["x"], d["y"]), round(d["z"]*10)]
                                         for d in obs["enemy_drones"]]
        for r in obs["robots"]:
            if r["role"] == "heavy" and "1" in slots:
                scene["launcher"] = r["launcher"]
                scene["carrying"] = r["carried_units"]
            if r["role"] == "aerial" and "6" in slots:
                scene["drones"] = [[d["index"], d["state"], round(d["battery_wh"], 1)] +
                                   ([] if vision else [*local_xy(team, d["x"], d["y"]), round(d["z"]*10)])
                                   for d in r.get("drones", [])]
        return scene
