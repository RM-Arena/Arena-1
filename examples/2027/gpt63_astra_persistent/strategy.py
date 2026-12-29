"""Astra Persistent | Arena-1 2027 | 2712, 305, 305, 2763, 2772.

This is a single-file team submission. The plan is recomputed from the public
observation; only short histories, assignments and route progress persist.
All geometry in the navigation graph is derived from the public season arena.
"""

import heapq
import math
from sdk import (
    action,
    can_fire,
    drones,
    instant_revive_cost,
    navigate,
    point_in_polygon,
    resource_pickup_point,
    assembly_work_point,
    terrain_height,
    workbench_point,
    zone_center,
    muzzle_speed,
    ARENAS_BY_SEASON,
    _terrain_surface,
    _aim_target,
    _rotate,
)


def wrap(angle):
    return (angle + math.pi) % math.tau - math.pi


def distance(robot, point):
    return math.hypot(robot["x"] - point[0], robot["y"] - point[1])


def other(team):
    return "blue" if team == "red" else "red"


def local_point(team, point):
    return point if team == "red" else (28 - point[0], 15 - point[1])


def world_point(ctx, point):
    return local_point(ctx.team, point)


def serial_leg(robot, obs):
    model = obs["robot_models"].get(str(robot.get("model_slot")), {})
    return model.get("leg_type") == "serial"


def leg_memory(robot, obs, memory):
    return memory.setdefault("serial", {}).setdefault(str(robot["slot"]), {"last_jump": -10.0})


def outpost_card_spot(ctx, owner, side=0):
    """A standing point on an outpost buff card, on the deck side away from the kerb."""
    x, y = ctx.obs["outposts"][owner]["x"], ctx.obs["outposts"][owner]["y"]
    toward = (14 - x, 7.5 - y)
    length = math.hypot(*toward) or 1
    ux, uy = toward[0] / length, toward[1] / length
    card = next(z for z in ctx.arena["zones"] if z["id"] == f"{owner}_outpost")
    # Inset the real card's corners. The old 0.62 m ring could intersect the
    # physical outpost pedestal even when the target centre lay inside the card.
    polygon = card.get("polygon")
    if polygon:
        points = [(px * 0.75 + x * 0.25, py * 0.75 + y * 0.25) for px, py in polygon]
        points = [p for p in points if point_in_polygon(*p, polygon)]
        points.sort(key=lambda p: (p[0] - x) * ux + (p[1] - y) * uy, reverse=True)
        if points:
            return points[min(2 if side > 0 else 0, len(points) - 1)]
    return (x + ux * 0.8, y + uy * 0.8)


def on_outpost_card(robot, owner, ctx=None):
    """Count occupied, eligible cards; a mutually blocked central card is not cover."""
    if robot.get("tipped"):
        return False
    contacts = set(robot.get("last_raw_zones", [])) & {f"{owner}_central", f"{owner}_outpost"}
    if ctx is None:
        return bool(contacts)
    for card in contacts:
        zone = ctx.obs.get("zones", {}).get(card, {})
        if robot["id"] not in zone.get("occupants", []):
            continue
        if card.endswith("_central") and zone.get("owner") != robot["team"]:
            continue
        return True
    return False


def disengaged(robot, now):
    return now - max(robot.get("last_shot_time", -99), robot.get("last_damage_time", -99)) >= 6.2


# Team decisions and threat tracking


class Context:
    """One shared view of the two clocks, observed contacts and spendable funds."""

    def __init__(self, obs, state):
        self.state, self.time = state, obs["time"]
        self.arena = obs["arena"]
        self.team = obs["team"]
        self.enemy = other(self.team)
        self.positions = obs["positions"]
        self.memory = state.setdefault("movement", {})
        self.economy = obs["teams"][self.team]
        self.coins = self.budget = self.economy["resources"]
        self.ammo_remaining = max(0, 1000 - self.economy.get("purchased_17", 0))
        self.gap = self.economy["control"] - obs["teams"][self.enemy]["control"]
        self.hold_lead = self.gap > 15.0
        self.remaining = obs.get("remaining", 420.0 - self.time)
        self.allies = {r["slot"]: r for r in obs["robots"]}
        self.obs = dict(obs, enemies=self.track(obs["enemies"]))
        self.targets = {}
        self.assignments = {}
        self.home = self.team + "_outpost"
        self.front = self.enemy + "_outpost"
        self.base = self.team + "_base"
        self.foe_base = self.enemy + "_base"
        self.active = {key: set(pos.get("active", ())) for key, pos in self.positions.items()}
        self.ready = {
            r["slot"]: r
            for r in self.allies.values()
            if r["alive"] and not r.get("weak") and not r.get("tipped") and r["slot"] in (3, 4, 7)
        }
        self.cards = {name: set(z.get("occupants", ())) for name, z in obs["zones"].items()}
        self.divers = [
            e
            for e in self.obs["enemies"]
            if e["alive"]
            and not e.get("invulnerable")
            and e["role"] != "aerial"
            and local_point(self.team, (e["x"], e["y"]))[0] < 9.7
            and distance(e, self.zone(self.team, "base")) < 8.5
        ]
        self.assess()
        target = obs["outposts"][self.enemy]
        self.spin = 0.0
        if not self.open and target.get("hp", 0) > 0:
            track_spin(state.setdefault("sight", {}), self.enemy, target, self.time)
            if not target.get("rotation_stopped"):
                self.spin = state["sight"].get("spin", {}).get(self.enemy, 0.0)
        self.guard = self.base_relief()
        self.plan()

    def read_pressure(self):
        """Identify likely attackers using the public view, never hidden poses.
        An air strike can cost hundreds of HP without a ground gun firing."""
        now = self.time
        base = self.obs["bases"][self.team]
        book = self.state.setdefault("pressure", {})
        # A short window picks up sustained 17 mm fire, as well as 42 mm hits.
        samples = book.setdefault("hp", [])
        samples.append((now, base["hp"]))
        while len(samples) > 1 and now - samples[0][0] > 1.2 + 1e-8:
            samples.pop(0)
        # Public drone impacts can account for a large instantaneous loss.
        # Their event times use the same clock as the HP samples.
        air = book.setdefault("air", {})
        for e in self.obs.get("referee", {}).get("events", ()):
            if e["type"] == "drone_strike" and e.get("team") == self.enemy and e.get("target") == "base":
                air[e["id"]] = (e["time"], e["damage"])
        for key in list(air):
            if air[key][0] <= samples[0][0]:
                del air[key]
        self.base_loss = max(0, samples[0][1] - base["hp"] - sum(amount for _, amount in air.values()))
        # Count each round once as it crosses the cameras. Require a
        # forward course passing within half a metre of the base centre.
        shots = book.setdefault("incoming", {})
        for key in list(shots):
            if now - shots[key][0] > 1.1:
                del shots[key]
        for p in self.obs.get("projectiles", ()):
            if p["team"] != self.enemy:
                continue
            vx, vy = p["vx"], p["vy"]
            dx, dy = base["x"] - p["x"], base["y"] - p["y"]
            speed = math.hypot(vx, vy)
            if speed < 1 or dx * vx + dy * vy <= 0 or abs(dx * vy - dy * vx) > 0.5 * speed:
                continue
            shots.setdefault(str(p["id"]), (now, p["source"], p["damage"], -vx / speed, -vy / speed))
        identified = {}
        for _, source, damage, _, _ in shots.values():
            identified[source] = identified.get(source, 0) + damage

        visible = {}
        for e in self.obs["enemies"]:
            if not e["alive"] or e.get("invulnerable") or e["role"] == "aerial" or e.get("tipped"):
                continue
            dx, dy = base["x"] - e["x"], base["y"] - e["y"]
            heading = math.atan2(dy, dx)
            facing = "aim" in e and abs(wrap(heading - e["aim"])) < 0.075
            power = identified.get(e["id"], 0)
            if power >= 40 or (facing and self.base_loss >= 60):
                visible[e["id"]] = power + 60 * facing
        self.gunner = max(visible, key=visible.get, default=None)
        # A camera may see a stream of rounds but not the gun. Search
        # along the reverse bearing; never use that estimate to fire.
        self.scan = None
        if self.gunner is None and self.base_loss >= 160 and identified:
            source = max(identified, key=identified.get)
            if identified[source] >= 40 and not any(e["id"] == source for e in self.obs["enemies"]):
                _, _, _, ux, uy = max(entry for entry in shots.values() if entry[1] == source)
                self.scan = (base["x"] + 11 * ux, base["y"] + 11 * uy)
        self.barrage = self.base_loss >= 160 and self.gunner is not None
        if self.barrage:
            book["alert_until"] = now + 1.2
        self.under_fire = now < book.get("alert_until", 0) and self.gunner is not None

    def assess(self):
        """Keep a short memory of incursions. Never count an unseen gun as dead."""
        book = self.state.setdefault("command", {})
        now = self.time
        # Referee HP is public even when the enemy is behind cover. Only the
        # current visual feed is allowed to supply positions or firing targets.
        reports = [
            r
            for r in self.obs.get("referee", {}).get("robots", ())
            if r["team"] == self.enemy and r["role"] in ("infantry", "sentry")
        ]
        strength = sum(
            min(1.0, r["hp"] / max(1, r["max_hp"])) for r in reports if r["alive"] and not r.get("red_card")
        )
        self.read_pressure()
        self.surge = sum(not r["alive"] or r.get("red_card", False) for r in reports) >= 2
        self.depleted = bool(reports) and strength <= 1.25
        self.home_breach = self.enemy in self.active[self.base] or not self.controls(self.base)
        self.breakthrough = self.surge and not self.under_fire and not self.home_breach
        self.retake = self.enemy in self.active[self.home]
        self.counter = self.home_breach or self.retake
        if self.counter:
            book["crossed"] = now
        for enemy in self.obs["enemies"]:
            if not enemy["alive"] or enemy["role"] == "aerial":
                continue
            x, _ = local_point(self.team, (enemy["x"], enemy["y"]))
            # A supplier at its own socket is not a raid. A heavy already
            # through the gate counts as pressure, just like any other gun.
            if x < 11.8:
                self.counter = True
            if x < 11.8 or x < 13.9 and enemy["role"] != "heavy":
                book["crossed"] = now
            if now < 6 and 28 - x > max(7, 3.45 * now) and enemy["role"] in ("infantry", "sentry"):
                book["rush"] = True

        self.contained = now - book.get("crossed", 0) >= 12 and (
            self.controls(self.home) or self.team in self.active[self.home]
        )
        self.open = self.enemy_base_vulnerable()
        # A fast crossing forces a contested landing. Pause on the deck
        # for the first burst before driving to the far central card.
        self.race = (book.get("rush", False) and now < 30) or self.under_fire
        self.finish = self.open and self.obs["bases"][self.enemy]["hp"] <= 1800
        # A single crossing should not pull every gun off a vulnerable base.
        # Hold one defender back when losing the damage race or outnumbered
        # on our side. Reassess after a short lull instead of chasing ghosts.
        self.base_lead = self.obs["bases"][self.team]["hp"] - self.obs["bases"][self.enemy]["hp"]
        firepower = sum(r["hp"] / r["max_hp"] for r in self.ready.values() if r["ammo"])
        losing = self.base_lead < -1200 or (
            now > 6 and self.counter and strength > firepower + 0.9 and self.base_lead < 600
        )
        if self.breakthrough:
            book.pop("defend_until", None)
        elif self.home_breach or losing:
            book["defend_until"] = now + 3.0
        elif self.depleted and not self.counter:
            book.pop("defend_until", None)
        self.defend = self.home_breach or (now < book.get("defend_until", 0) and not self.finish)
        self.resist = self.defend and self.counter and not self.finish and not self.depleted
        heavy = self.allies[1]
        self.cannon = (
            heavy.get("launcher") in ("fitted", "installed")
            and heavy["alive"]
            and (
                3 in self.economy.get("completed_difficulties", ())
                or now >= self.economy.get("launcher_unlock_s", 300) - 5
            )
        )
        self.press = (
            self.contained
            or self.depleted
            or self.finish
            or self.cannon
            or (self.open and now - book.get("crossed", -10) >= 3.0 and self.base_lead >= 0)
        )
        if self.press and not self.home_breach and not self.retake:
            book["commit_until"] = now + 4.0
        self.commit = (
            (self.press or now < book.get("commit_until", 0))
            and not self.defend
            and (not self.retake or self.surge)
        )
        self.covered = any(on_outpost_card(r, self.enemy, self) for r in self.ready.values())

    def zone(self, team, kind):
        if kind == "supply":
            return local_point(team, (2.5, 12.4))
        return zone_center(self.arena, team + "_" + kind)

    def controls(self, name, team=None, full=False):
        pos = self.positions.get(name)
        return (
            bool(pos) and pos["controller"] == (team or self.team) and (not full or pos["control"] == "full")
        )

    def enemy_base_vulnerable(self):
        return (
            not self.controls(self.front, self.enemy, full=True) and self.obs["bases"][self.enemy]["hp"] > 0
        )

    def hostile_outpost(self):
        for site in (self.enemy, self.team):
            o = self.obs["outposts"][site]
            if o["hp"] > 0 and o.get("owner", site) != self.team:
                return dict(o, kind="outpost", site=site)
        return None

    def track(self, contacts):
        memory = self.state.setdefault("motion", {})
        seen = []
        for enemy in contacts:
            e = dict(enemy)
            old = memory.get(e["id"])
            accel = (0.0, 0.0)
            if old and 0 < self.time - old["time"] < 0.4 and e["alive"] and old["alive"]:
                dt = self.time - old["time"]
                raw = ((e["vx"] - old["vx"]) / dt, (e["vy"] - old["vy"]) / dt)
                scale = min(1.0, 6.0 / max(0.01, math.hypot(*raw)))
                accel = tuple(0.65 * x * scale + 0.35 * a for x, a in zip(raw, old["accel"]))
            e["_accel"] = accel
            memory[e["id"]] = {
                "time": self.time,
                "vx": e["vx"],
                "vy": e["vy"],
                "alive": e["alive"],
                "x": e["x"],
                "y": e["y"],
                "accel": accel,
            }
            seen.append(e)
        for k in list(memory):
            if self.time - memory[k]["time"] > 3.0:
                del memory[k]
        return seen

    def base_relief(self):
        """Reserve just one mobile gun for a serious threat, never all three."""
        anchor = self.allies[1]
        memo = self.state.setdefault("alert", {})
        # Shoot back from the highland when the source is distant.
        if self.breakthrough or (self.under_fire and not self.divers and not self.home_breach):
            memo.clear()
            return None
        if not self.defend and (self.time < 15 or self.open and not self.divers):
            memo.clear()
            return None
        contacted = anchor["id"] in self.cards.get(self.base, ())
        healthy = anchor["alive"] and not anchor.get("weak") and anchor["hp"] > 0.55 * anchor["max_hp"]
        recent = self.time - anchor.get("last_damage_time", -99) < 4.0
        alarm = (
            len(self.divers) >= 2
            or (self.divers and (not healthy or not contacted or recent))
            or self.enemy in self.active[self.base]
            or not self.controls(self.base)
        )
        if alarm or not healthy and not contacted and self.counter:
            memo["until"] = self.time + 8.0
        if self.time >= memo.get("until", -1.0) or (
            contacted and healthy and not alarm and not self.divers and not recent
        ):
            memo.clear()
            return None
        choices = [
            r
            for r in self.ready.values()
            if str(r["slot"]) in self.obs["controlled_ids"] and r["hp"] > 0.3 * r["max_hp"] and r["ammo"] > 0
        ]
        if not choices:
            return None
        support = min(
            choices,
            key=lambda r: (
                distance(r, self.zone(self.team, "base"))
                + 4 * (r["slot"] == 3)
                + (12 if self.open else 3) * (r["slot"] == 7)
                - 4 * (r["slot"] == memo.get("slot"))
            ),
        )
        memo["slot"] = support["slot"]
        return support["slot"]

    def plan(self):
        """One reserve can reverse a dangerous loss without abandoning the front."""
        self.assignments = {3: "outpost", 4: "home", 7: "attack"}
        if self.guard:
            self.assignments[self.guard] = "relief"
        if self.breakthrough:
            self.assignments[4] = "support"
            return
        flex = self.ready.get(3)
        guard = self.ready.get(4)
        # The rear central card and its outpost form a single position. A robot
        # on a central card already claimed by an opponent cannot activate it.
        if not self.controls(self.home) and self.controls(self.front) and self.guard != 7:
            if flex and on_outpost_card(flex, self.enemy, self):
                self.assignments[7] = "reinforce"
            elif self.guard != 3:
                self.assignments[3] = "reinforce"
        if self.time > 12 and self.enemy not in self.active[self.foe_base] and self.guard != 3:
            self.assignments[3] = "raid"
        elif self.time >= 30 and self.team not in self.active[self.home] and (not guard or self.guard == 4):
            defenders = [
                r
                for k, r in self.ready.items()
                if k != self.guard and not on_outpost_card(r, self.enemy, self)
            ]
            if defenders:
                self.assignments[
                    min(defenders, key=lambda r: distance(r, world_point(self, (10.8, 7.6))))["slot"]
                ] = "reinforce"
        for slot, role in self.assignments.items():
            if role == "reinforce" and self.enemy in self.active[self.home]:
                self.assignments[slot] = "retake"


# Serial-leg approaches, lip crossings and obstacle recovery.
def unstick(robot, move, memory, now):
    """Action fields for `move`; a robot that pushes on without moving or turning for 1.5 s
    backs off at an angle for 0.7 s, keeping its heading (a chassis cannot turn on bumps)."""
    m = memory.setdefault(str(robot["slot"]), {"trail": [], "tries": 0})
    if now < m.get("until", -1):
        return {"move": m["escape"], "heading": m["heading"]}
    trail = m["trail"]
    if math.hypot(*move) < 0.01:
        trail.clear()
        return {"move": move}
    trail.append([now, robot["x"], robot["y"], robot["heading"]])
    while now - trail[0][0] > 1.5:
        trail.pop(0)
    turned = abs(wrap(robot["heading"] - trail[0][3]))
    if now - trail[0][0] < 1.4 or distance(robot, trail[0][1:3]) > 0.1 or turned > 0.15:
        return {"move": move}
    m["tries"] += 1
    angle = math.atan2(move[1], move[0]) + math.pi + (0.9 if (robot["slot"] + m["tries"]) % 2 else -0.9)
    m.update(escape=[0.7 * math.cos(angle), 0.7 * math.sin(angle)], until=now + 0.7, heading=robot["heading"])
    trail.clear()
    return {"move": m["escape"], "heading": m["heading"]}


def navigate_around(robot, goal, obs, memory, tolerance=0.35):
    """Navigate to `goal`. The chassis draws on its supercap (`power`) while it is slow
    under a move order: the 2027 heavy robot has only 50 W for slopes and steps."""
    if goal is None or distance(robot, goal) <= tolerance:
        return {"move": (0, 0)}
    fields = unstick(robot, navigate(robot, goal, obs["arena"]), memory, obs["time"])
    # Spend the supercap only when stalled (a slope or step); the referee firmware already
    # backs the drive on the road bumps, and a drained cap would strand the robot there.
    if math.hypot(robot["vx"], robot["vy"]) < 0.3 and math.hypot(*fields["move"]) > 0.2:
        fields["power"] = 200
    return fields


def steer_axle(robot, goal, speed):
    dx, dy = goal[0] - robot["x"], goal[1] - robot["y"]
    d = math.hypot(dx, dy)
    if d < 0.12:
        return {"move": (0, 0), "brake": True}
    course = math.atan2(dy, dx)
    heading = course
    if abs(wrap(course + math.pi - robot["heading"])) < abs(wrap(course - robot["heading"])):
        heading += math.pi
    error = abs(wrap(heading - robot["heading"]))
    pace = min(speed, d * 2) / robot["speed_reference_mps"]
    pace *= max(0.08, math.cos(min(error, math.pi / 2)) ** 2)
    return {"move": (dx / d * pace, dy / d * pace), "heading": heading, "brake": True}


def pointed_move(robot, goal, speed, obs, memory):
    fields = steer_axle(robot, goal, speed)
    now = obs["time"]
    turns = memory.setdefault("turn_settle", {})
    model = obs["robot_models"].get(str(robot.get("model_slot")), {})
    if model.get("leg_type") != "serial" or "heading" not in fields:
        return fields
    key = robot["id"]
    heading = fields["heading"]
    turn = turns.get(key)
    if turn is None or abs(wrap(heading - turn["heading"])) > 0.3:
        turn = {"heading": heading, "since": now}
        turns[key] = turn
    if abs(wrap(heading - robot["heading"])) > 0.18 and now - turn["since"] < 0.7:
        fields["move"] = (0, 0)
    return fields


def road_exit(robot, obs):
    """Leave a bump band along the current axle before attempting any turn.

    Heading toward the field boundary is rejected; reverse is valid for these
    serial legs. This also avoids indefinite spinning at the far corner.
    """
    band = next(
        (
            t
            for t in obs["arena"].get("terrain", [])
            if t.get("kind") == "bumps"
            and t["x"] - 0.20 < robot["x"] < t["x"] + t["w"] + 0.20
            and t["y"] - 0.20 < robot["y"] < t["y"] + t["h"] + 0.20
        ),
        None,
    )
    if band is None:
        return None
    owner = "red" if band["id"].startswith("red_") else "blue"
    x, y = local_point(owner, (robot["x"], robot["y"]))
    # Normalize either side's public 2027 road band, including the enemy side
    # encountered on a fortress assault. Its north edge is the field boundary.
    if not (5.05 < x < 7.85 and 12.71 < y < 15.0):
        return None
    sign = 1 if owner == "red" else -1
    hx, hy = math.cos(robot["heading"]) * sign, math.sin(robot["heading"]) * sign
    candidates = []
    for direction in (1, -1):
        dx, dy = hx * direction, hy * direction
        hits = []
        if dx > 1e-5:
            hits.append(((7.95 - x) / dx, "exit"))
        if dx < -1e-5:
            hits.append(((4.95 - x) / dx, "exit"))
        if dy < -1e-5:
            hits.append(((12.60 - y) / dy, "exit"))
        if dy > 1e-5:
            hits.append(((14.70 - y) / dy, "boundary"))
        hits = [(max(0.0, d), kind) for d, kind in hits if d > -0.3]
        if hits:
            d, kind = min(hits)
            if kind == "exit":
                candidates.append((d, direction))
    if not candidates:
        return None
    _, direction = min(candidates)
    # Bumps require full command; creeping at a waypoint can strand the wheels.
    pace = 1.0
    return {
        "move": (
            direction * math.cos(robot["heading"]) * pace,
            direction * math.sin(robot["heading"]) * pace,
        ),
        "heading": robot["heading"],
        "brake": True,
        "leg_height": 0.245,
    }


def terrain_route(robot, goal, obs, memory, tolerance=0.25):
    fields = navigate_around(robot, goal, obs, memory, tolerance)
    if not serial_leg(robot, obs):
        return fields
    fields.update(leg_height=0.245, brake=True)
    escape = road_exit(robot, obs)
    if escape is not None and goal is not None and distance(robot, goal) > tolerance:
        return escape
    move = fields["move"]
    length = math.hypot(*move)
    if length < 0.01 or robot.get("tipped"):
        return fields
    # Explicit bump escape headings supplied by the SDK must survive this layer.
    heading = fields.get("heading", getattr(move, "heading", None))
    course = math.atan2(move[1], move[0])
    if heading is None:
        heading = min((course, course + math.pi), key=lambda h: abs(wrap(h - robot["heading"])))
        error = abs(wrap(heading - robot["heading"]))
        pace = min(length, 2.65 / robot["speed_reference_mps"]) * max(
            0.08, math.cos(min(error, math.pi / 2)) ** 2
        )
        fields["move"] = (move[0] / length * pace, move[1] / length * pace)
    fields["heading"] = heading
    ux, uy = move[0] / length, move[1] / length
    ground = terrain_height(obs["arena"], robot["x"], robot["y"])
    ahead = terrain_height(obs["arena"], robot["x"] + ux * 0.55, robot["y"] + uy * 0.55)
    m = leg_memory(robot, obs, memory)
    rise = ahead - ground
    if abs(rise) > 0.10:
        fields["leg_height"] = 0.18
        pace = min(math.hypot(*fields["move"]), 1.5 / robot["speed_reference_mps"])
        fields["move"] = (ux * pace, uy * pace)
    aligned = abs(wrap(fields["heading"] - robot["heading"])) < 0.20
    healthy = not robot.get("weak") and robot["hp"] >= robot["max_hp"] * 0.55
    if (
        0.12 <= rise <= 0.31
        and healthy
        and aligned
        and robot.get("grounded")
        and math.hypot(robot["vx"], robot["vy"]) > 0.45
        and obs["time"] - m["last_jump"] > 1.15
        and goal is not None
        and distance(robot, goal) > 0.8
    ):
        fields.update(jump=1.0, power=180)
        m["last_jump"] = obs["time"]
    return fields


def direct_clear(start, goal, arena, team):
    """Fast segment checks against public solid geometry, with downhill access.

    The generic router rejects a 30 cm drop as well as a 30 cm climb. Serial
    legs can step off the deck safely; sending them around the road instead
    strands them in its humps. Uphill edges still require the jump controller.
    """
    dx, dy = goal[0] - start[0], goal[1] - start[1]
    walls = [w for w in arena["obstacles"] if "roof" not in w.get("id", "") or "_tunnel_roof" in w["id"]]
    walls += [
        w
        for w in arena["forbidden"]
        if w["kind"] in ("base", "dart_station") or w.get("owner") not in (None, team)
    ]
    for wall in walls:
        angle = wall.get("rotation", 0)
        c, s = math.cos(angle), math.sin(angle)
        cx, cy = wall["x"] + wall["w"] / 2, wall["y"] + wall["h"] / 2
        ax, ay = (start[0] - cx) * c + (start[1] - cy) * s, -(start[0] - cx) * s + (start[1] - cy) * c
        vx, vy = dx * c + dy * s, -dx * s + dy * c
        hw, hh = wall["w"] / 2 + 0.29, wall["h"] / 2 + 0.29
        # A robot pushed into the clearance margin must be able to leave it.
        if abs(ax) < hw and abs(ay) < hh:
            if max(abs(ax + vx) - hw, abs(ay + vy) - hh) > max(abs(ax) - hw, abs(ay) - hh):
                continue
        lo, hi = 0.0, 1.0
        for p, d, half in ((ax, vx, hw), (ay, vy, hh)):
            if abs(d) < 1e-9:
                if not -half < p < half:
                    lo = 2.0
                    break
            else:
                a, b = sorted(((-half - p) / d, (half - p) / d))
                lo, hi = max(lo, a), min(hi, b)
        if lo < hi and hi > 0 and lo < 1:
            return False
    count = max(1, math.ceil(math.hypot(dx, dy) / 0.2))
    previous = terrain_height(arena, *start)
    for i in range(1, count + 1):
        height = terrain_height(arena, start[0] + dx * i / count, start[1] + dy * i / count)
        if height - previous > 0.13 or previous - height > 0.45:
            return False
        previous = height
    return True


def direct_route(robot, goal, obs, memory, tolerance=0.25):
    if serial_leg(robot, obs) and goal is not None and distance(robot, goal) > tolerance:
        escape = road_exit(robot, obs)
        if escape is not None:
            return escape
    if (
        serial_leg(robot, obs)
        and goal is not None
        and direct_clear((robot["x"], robot["y"]), goal, obs["arena"], robot["team"])
    ):
        fields = pointed_move(robot, goal, 2.6, obs, memory)
        fields.update(leg_height=0.245, brake=True)
        return fields
    return terrain_route(robot, goal, obs, memory, tolerance)


# Exact terrain queries and route planning


class Terrain:
    """Index flat interiors separately from uncertain polygon edges.

    A cell is wholly inside or outside whenever no polygon edge can cross it.
    Cells touching an edge, ramps and bumps retain the exact SDK calculations.
    The index is built from public geometry once, before the first decision.
    """

    def __init__(self, arena):
        self.cells = {}
        self.slope = math.tan(math.radians(arena.get("floor_slope_deg", 0)))
        self.height = arena["height"]
        for tile in arena["terrain"]:
            points = tile.get("polygon", [])
            left = tile["x"]
            right = left + tile["w"]
            bottom = tile["y"]
            top = bottom + tile["h"]
            edges = [
                (min(a[0], b[0]), max(a[0], b[0]), min(a[1], b[1]), max(a[1], b[1]))
                for a, b in zip(points, points[1:] + points[:1])
            ]
            flat = tile["kind"] not in ("ramp", "bumps") and not tile.get("edge_ramp_m")
            for i in range(math.floor(left * 4), math.floor(right * 4) + 1):
                for j in range(math.floor(bottom * 4), math.floor(top * 4) + 1):
                    x = i * 0.25
                    y = j * 0.25
                    edge = (
                        x < left
                        or y < bottom
                        or x + 0.25 > right
                        or y + 0.25 > top
                        or any(
                            x <= x2 + 1e-7
                            and x + 0.25 >= x1 - 1e-7
                            and y <= y2 + 1e-7
                            and y + 0.25 >= y1 - 1e-7
                            for x1, x2, y1, y2 in edges
                        )
                    )
                    if not edge and points and not point_in_polygon(x + 0.125, y + 0.125, points):
                        continue
                    cell = self.cells.setdefault((i, j), [0.0, []])
                    if not edge and flat:
                        cell[0] = max(cell[0], tile["elevation"])
                    else:
                        cell[1].append((tile, left, right, bottom, top, points if edge else None))

    def surface(self, x, y):
        cell = self.cells.get((math.floor(x * 4), math.floor(y * 4)))
        datum = min(y, self.height - y) * self.slope
        if cell is None:
            return datum
        h, tests = cell
        for tile, x0, x1, y0, y1, points in tests:
            if x0 <= x <= x1 and y0 <= y <= y1 and (not points or point_in_polygon(x, y, points)):
                h = max(h, _terrain_surface(tile, x, y))
        return h + datum

    def ground(self, x, y):
        return self.surface(x, y) if 0 <= y <= self.height else 0.0


_FIELD = Terrain(ARENAS_BY_SEASON["2027"])


class SerialRoadmap:
    def __init__(self, arena, team):
        self.arena, self.team = arena, team
        margin = 0.29
        self.boxes = []
        walls = [w for w in arena["obstacles"] if "roof" not in w.get("id", "") or "_tunnel_roof" in w["id"]]
        walls += [
            w
            for w in arena["forbidden"]
            if w["kind"] in ("base", "dart_station", "highway") or w.get("owner") not in (None, team)
        ]
        self.circles = [(x, y, 0.62) for x, y in arena["outposts"].values()]
        walls += [
            dict(x=t["x"], y=t["y"], w=t["w"], h=t["h"]) for t in arena["terrain"] if t["kind"] == "bumps"
        ]
        for w in walls:
            angle = w.get("rotation", 0)
            self.boxes.append(
                (
                    w["x"] + w["w"] / 2,
                    w["y"] + w["h"] / 2,
                    w["w"] / 2 + margin,
                    w["h"] / 2 + margin,
                    math.cos(angle),
                    math.sin(angle),
                )
            )
        # Floor corridors, end ramps and both sides of the base body. No node
        # lies on the road humps or under a tunnel roof.
        red = [
            (1.1, 7.5),
            (1.1, 10.0),
            (2.9, 10.0),
            (3.0, 5.5),
            (3.0, 10.4),
            (3.8, 8.15),
            (4.4, 10.0),
            (4.5, 11.5),
            (4.5, 13.5),
            (5.0, 5.4),
            (7.9, 5.9),
            (7.95, 9.25),
            (8.0, 7.5),
            (8.3, 10.0),
            (8.3, 11.5),
            (8.3, 13.55),
            (10.8, 13.55),
            (12.0, 13.5),
            (12.0, 12.2),
            (11.8, 10.0),
            (11.4, 10.55),
            (10.8, 9.25),
            (11.5, 9.7),
            (11.5, 7.5),
            (11.8, 5.3),
            (12.0, 5.0),
            (16.2, 3.0),
            (16.2, 1.0),
            (19.7, 1.0),
            (19.7, 3.4),
            (20.0, 4.85),
            (23.7, 4.85),
            (26.9, 4.4),
            (27.0, 7.5),
        ]
        self.nodes = list(dict.fromkeys(red + [(28 - x, 15 - y) for x, y in red]))
        self.edges = [[] for _ in self.nodes]
        for i, a in enumerate(self.nodes):
            for j, b in enumerate(self.nodes):
                length = math.dist(a, b)
                if i != j and length < 7 and self.clear(a, b):
                    self.edges[i].append((j, length))
        self.special = {}
        for a, b, kind in [
            ((8.0, 7.5), (11.5, 7.5), "highland"),
            ((11.5, 7.5), (8.0, 7.5), "highland"),
            ((8.3, 11.5), (8.3, 13.55), "road"),
            ((8.3, 13.55), (8.3, 11.5), "road"),
        ]:
            for start, end in ((a, b), ((28 - a[0], 15 - a[1]), (28 - b[0], 15 - b[1]))):
                for point in (start, end):
                    if point in self.nodes:
                        continue
                    n = len(self.nodes)
                    self.nodes.append(point)
                    self.edges.append([])
                    for old, other in enumerate(self.nodes[:-1]):
                        length = math.dist(point, other)
                        if length >= 7:
                            continue
                        if self.clear(point, other):
                            self.edges[n].append((old, length))
                        if self.clear(other, point):
                            self.edges[old].append((n, length))
                i, j = self.nodes.index(start), self.nodes.index(end)
                self.edges[i].append((j, math.dist(start, end) + 1.8))
                self.special[i, j] = kind
        self.reverse = [[] for _ in self.nodes]
        for i, edges in enumerate(self.edges):
            for j, d in edges:
                self.reverse[j].append((i, d))
        self.costs = {}

    def height(self, x, y):
        return _FIELD.surface(x, y)

    def clear(self, a, b, escape=False):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length2 = dx * dx + dy * dy
        for x, y, radius in self.circles:
            if escape and math.dist(a, (x, y)) < radius and (a[0] - x) * dx + (a[1] - y) * dy >= 0:
                continue
            u = max(0.0, min(1.0, ((x - a[0]) * dx + (y - a[1]) * dy) / max(1e-9, length2)))
            if math.hypot(a[0] + dx * u - x, a[1] + dy * u - y) < radius:
                return False
        for cx, cy, hw, hh, c, s in self.boxes:
            ax, ay = (a[0] - cx) * c + (a[1] - cy) * s, -(a[0] - cx) * s + (a[1] - cy) * c
            vx, vy = dx * c + dy * s, -dx * s + dy * c
            if escape and abs(ax) < hw and abs(ay) < hh:
                horizontal = abs(ax) - hw >= abs(ay) - hh
                outward = ax * vx >= 0 if horizontal else ay * vy >= 0
                if (
                    outward
                    and max(abs(ax + vx) - hw, abs(ay + vy) - hh) > max(abs(ax) - hw, abs(ay) - hh) + 0.03
                ):
                    continue
            lo, hi = 0.0, 1.0
            for p, v, half in ((ax, vx, hw), (ay, vy, hh)):
                if abs(v) < 1e-9:
                    if not -half < p < half:
                        lo = 2.0
                        break
                else:
                    low, high = sorted(((-half - p) / v, (half - p) / v))
                    lo, hi = max(lo, low), min(hi, high)
            if lo < hi and hi > 0 and lo < 1:
                return False
        count = max(1, math.ceil(math.hypot(dx, dy) / 0.08))
        length = math.hypot(dx, dy)
        side = (-dy / max(1e-9, length) * 0.25, dx / max(1e-9, length) * 0.25)
        offsets = ((0.0, 0.0), side, (-side[0], -side[1]))
        previous = [self.height(a[0] + ox, a[1] + oy) for ox, oy in offsets]
        for i in range(1, count + 1):
            h = [self.height(a[0] + dx * i / count + ox, a[1] + dy * i / count + oy) for ox, oy in offsets]
            spread_limit = 0.45 if escape and i <= 4 else 0.17
            if (
                any(n - p > 0.075 or p - n > (0.45 if escape else 0.15) for n, p in zip(h, previous))
                or max(h) - min(h) > spread_limit
            ):
                return False
            previous = h
        return True

    def waypoint(self, start, goal, banned=()):
        if self.clear(start, goal, True):
            return goal
        blocked = set(banned)
        key = (tuple(round(v, 3) for v in goal), tuple(sorted(blocked)))
        if key not in self.costs:
            costs = {i: math.dist(p, goal) for i, p in enumerate(self.nodes) if self.clear(p, goal, True)}
            queue = [(d, i) for i, d in costs.items()]
            heapq.heapify(queue)
            while queue:
                d, i = heapq.heappop(queue)
                if d != costs[i]:
                    continue
                for j, edge in self.reverse[i]:
                    if (j, i) in self.special and f"{self.nodes[j]}:{self.nodes[i]}" in blocked:
                        continue
                    if d + edge < costs.get(j, float("inf")):
                        costs[j] = d + edge
                        heapq.heappush(queue, (d + edge, j))
            if len(self.costs) >= 160:
                self.costs.pop(next(iter(self.costs)))
            self.costs[key] = costs
        distances = self.costs[key]
        for (i, j), kind in self.special.items():
            if f"{self.nodes[i]}:{self.nodes[j]}" in blocked:
                continue
            if i in distances and j in distances and math.dist(start, self.nodes[i]) < 1.0:
                edge = next(v for k, v in self.edges[i] if k == j)
                if distances[j] + edge <= distances[i] + 0.02:
                    return ("jump", self.nodes[i], self.nodes[j], kind)
        choices = sorted(
            (math.dist(start, self.nodes[i]) + v, i)
            for i, v in distances.items()
            if math.dist(start, self.nodes[i]) > 0.32
        )
        for _, i in choices:
            if self.clear(start, self.nodes[i], True):
                return self.nodes[i]
        return None


_SERIAL_ROADMAPS = {team: SerialRoadmap(ARENAS_BY_SEASON["2027"], team) for team in ("red", "blue")}


# Highland entry, return traffic and recovery


_RETURN_STAGE = (7.1, 9.15)


def highland_takeoff(robot):
    # Cross the 10 m kerb while the wheels are still tucked. Include half
    # a decision period in the lead time and clamp to the clear run-up.
    return max(7.7, min(8.75, 10.0 - 0.56 * abs(robot["vx"])))


def staged_jump(robot, ctx):
    """Use the long approach beside the fortress after visiting supply."""
    m = leg_memory(robot, ctx.obs, ctx.memory)
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    # A paid respawn keeps the chassis where it fell. Already on the
    # highland, it must not drive backwards into the launch kerb.
    already_up = (
        not m.get("entry")
        and x > 10.0
        and (
            robot.get("z", 0) - min(y, 15.0 - y) * _FIELD.slope > 0.19
            or ctx.team + "_central" in robot.get("last_raw_zones", ())
        )
    )
    if m.get("entry_done") or x > 10.75 or already_up:
        m["entry_done"] = True
        return None
    q = m.setdefault("entry", {"phase": "approach", "since": ctx.time, "began": ctx.time})
    if ctx.time - q["began"] > 12 or (q["phase"] == "run" and ctx.time - q["since"] > 3.5):
        # Let the terrain router recover from contact and free the queue.
        m["entry_done"] = True
        return None
    row = q.setdefault("row", _RETURN_STAGE[1] if y > 8.6 else 5.85)
    heading = 0 if ctx.team == "red" else math.pi
    if robot["slot"] == 7 and ctx.time < 2.2:
        return {"move": (0, 0), "brake": True, "leg_height": 0.12}
    if robot["slot"] == 7 and q["phase"] == "approach" and 6.5 < x < 8.4 and ctx.time < 10.0:
        lead = ctx.allies[3 if row < 7.5 else 4]
        lx, ly = local_point(ctx.team, (lead["x"], lead["y"]))
        if lead["alive"] and 7.2 < lx < 9.15 and abs(ly - y) < 1.05:
            return {"move": (0, 0), "brake": True, "leg_height": 0.12}
    if q["phase"] == "approach":
        if x < 4.2 and y > 10.5:
            fields = pointed_move(robot, world_point(ctx, (3.0, 10.0)), 1.8, ctx.obs, ctx.memory)
            fields.update(leg_height=0.245, brake=True)
            return fields
        goal = (_RETURN_STAGE[0], row)
        if math.hypot(x - goal[0], y - goal[1]) < 0.20:
            q.update(phase="align", since=ctx.time)
    elif q["phase"] == "align":
        if ctx.time - q["since"] >= 0.58 and abs(wrap(heading - robot["heading"])) < 0.11:
            q.update(phase="run", since=ctx.time)
        return {"move": (0, 0), "heading": heading, "brake": True, "leg_height": 0.12}
    else:
        goal = (11.55, row)
    fields = pointed_move(
        robot, world_point(ctx, goal), 3.2 if q["phase"] == "run" else 2.45, ctx.obs, ctx.memory
    )
    fields.update(leg_height=0.12, power=180, brake=True)
    if q["phase"] == "run":
        fields["heading"] = heading
        if robot.get("grounded") and highland_takeoff(robot) <= x < 9.75 and ctx.time - m["last_jump"] > 1.1:
            fields["jump"] = 1.0
            m["last_jump"] = ctx.time
    return fields


def launch_corridor(robot, ctx):
    """The spawn rows skirt the hexagonal fortress. Keep the wheels aligned
    on the long run-up and budget the jump for the measured approach speed."""
    slot = robot["slot"]
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    m = leg_memory(robot, ctx.obs, ctx.memory)
    if m.get("entry_done") or m.get("entry") or ctx.time > 6.3 or robot.get("weak"):
        return None
    # A restart on the deck is not a fresh run-up.
    if x > 10.0 and "sprint" not in m:
        return None
    m["sprint"] = True
    # Stage a second wave behind the opening drone strike. Keep the
    # sentry on level ground for its first shots at the energy mechanism.
    if ctx.time < (1.2 if slot == 7 else 0.9):
        return {"move": (0, 0), "brake": True, "leg_height": 0.12}
    # Let the lead rifle cross the deck. The other two brake just over
    # the lip, leaving the width of the highland between the riflemen.
    if x >= (13.35 if slot == 3 else 10.35) or (x > 10.35 and ctx.time > 5.8):
        m["entry_done"] = True
        return None
    if x < 9.18 and ctx.time > 5.4:
        return None
    sign = 1.0 if ctx.team == "red" else -1.0
    pace = {3: 1.0, 4: 0.70, 7: 0.72}[slot]
    cmd = {
        "heading": 0.0 if sign == 1 else math.pi,
        "move": (sign * pace, 0.0),
        "brake": True,
        "power": 200,
        "leg_height": 0.12 if x < 10.6 else 0.245,
    }
    if x > 10.35 and slot == 3:
        cmd["move"] = (sign * 0.93, 0.0)
    if robot.get("grounded") and ctx.time - m["last_jump"] > 1.1 and highland_takeoff(robot) <= x < 9.85:
        cmd["jump"] = 1.0
        m["last_jump"] = ctx.time
    return cmd


def highland_entry(robot, ctx):
    if ctx.time < 25:
        launch = launch_corridor(robot, ctx)
        if launch is not None:
            return launch
        return staged_jump(robot, ctx)
    memory = leg_memory(robot, ctx.obs, ctx.memory)
    x, _ = local_point(ctx.team, (robot["x"], robot["y"]))
    anchor = next((r for r in ctx.obs["robots"] if r["slot"] == 1), None)
    covering = robot["slot"] == 4 and (
        not ctx.controls(f"{ctx.team}_base")
        or anchor is None
        or not anchor["alive"]
        or anchor.get("weak")
        or anchor["hp"] < anchor["max_hp"] * 0.5
        or ctx.state.get("guard_recover")
    )
    if robot.get("weak") or memory.get("entry_done") or covering:
        memory.pop("entry_wait", None)
        return None
    if not memory.get("entry") and x >= 8.4:
        return None
    queue = ctx.state.setdefault("sortie_queue", {"pending": {}, "since": ctx.time})
    queue["pending"][str(robot["slot"])] = ctx.time
    eligible = [
        r
        for r in ctx.obs["robots"]
        if r["alive"]
        and not r.get("weak")
        and r["role"] in ("infantry", "sentry")
        and ctx.time - queue["pending"].get(str(r["slot"]), -99) < 0.4
    ]
    owner = next((r for r in eligible if r["slot"] == queue.get("owner")), None)
    if owner is None and ctx.time - queue["since"] >= 0.15:
        owner = min(eligible, key=lambda r: distance(r, world_point(ctx, _RETURN_STAGE)), default=None)
        if owner is not None:
            queue.update(owner=owner["slot"], owner_since=ctx.time)
    memory["entry_wait"] = True
    if owner is None or owner["slot"] != robot["slot"]:
        return {"move": (0, 0), "leg_height": 0.245, "brake": True}
    if ctx.time - queue.get("owner_since", ctx.time) > 15.0:
        memory["entry_done"] = True
        memory.pop("entry_wait", None)
        queue["pending"].pop(str(robot["slot"]), None)
        queue.pop("owner", None)
        return None
    if memory.get("sortie_ticket") != queue.get("owner_since"):
        sx, sy = local_point(ctx.team, (robot["x"], robot["y"]))
        memory.update(sortie_ticket=queue.get("owner_since"), sortie_from_supply=sx < 4.2 and sy > 10.5)
    if not memory.get("entry") and not memory.get("sortie_from_supply"):
        staging = world_point(ctx, _RETURN_STAGE)
        if distance(robot, staging) > 0.22:
            return drive(robot, staging, ctx.obs, ctx.memory, tolerance=0.15)
        memory["entry"] = {"phase": "align", "since": ctx.time, "began": ctx.time, "row": _RETURN_STAGE[1]}
    fields = staged_jump(robot, ctx)
    if fields is None:
        queue["pending"].pop(str(robot["slot"]), None)
        queue.pop("owner", None)
        memory.pop("entry_wait", None)
    return fields


def serial_escape(robot, obs, memory):
    """Latch an axial escape until the complete chassis has cleared a hump band."""
    m = leg_memory(robot, obs, memory)
    active = m.get("road_escape")
    if active:
        t = active["band"]
        x, y = robot["x"], robot["y"]
        if (
            not (t[0] - 0.55 < x < t[2] + 0.55 and t[1] - 0.55 < y < t[3] + 0.55)
            or obs["time"] - active["began"] > 6.0
        ):
            m.pop("road_escape", None)
        else:
            return {
                "move": active["move"],
                "heading": active["heading"],
                "leg_height": 0.245,
                "brake": True,
                "power": 200,
            }
    escape = road_exit(robot, obs)
    if escape is None:
        return None
    band = next(
        t
        for t in obs["arena"]["terrain"]
        if t["kind"] == "bumps"
        and t["x"] - 0.3 < robot["x"] < t["x"] + t["w"] + 0.3
        and t["y"] - 0.3 < robot["y"] < t["y"] + t["h"] + 0.3
    )
    m["road_escape"] = {
        "band": [band["x"], band["y"], band["x"] + band["w"], band["y"] + band["h"]],
        "began": obs["time"],
        "move": escape["move"],
        "heading": escape["heading"],
    }
    return escape


def graph_route(robot, goal, obs, memory, tolerance=0.25):
    if not serial_leg(robot, obs):
        return direct_route(robot, goal, obs, memory, tolerance)
    if goal is None or distance(robot, goal) < tolerance:
        return {"move": (0, 0), "brake": True, "leg_height": 0.245}
    escape = serial_escape(robot, obs, memory)
    if escape is not None:
        return escape
    start = (robot["x"], robot["y"])
    graph = _SERIAL_ROADMAPS[robot["team"]]
    m = leg_memory(robot, obs, memory)
    locks = memory.setdefault("nav_locks", {})
    if m.get("nav_jump"):
        jump = m["nav_jump"]
        end = jump["end"]
        dx, dy = end[0] - jump["start"][0], end[1] - jump["start"][1]
        progress = ((start[0] - jump["start"][0]) * dx + (start[1] - jump["start"][1]) * dy) / (
            dx * dx + dy * dy
        )
        rising = graph.height(*end) > graph.height(*jump["start"]) + 0.1
        complete = (0.82 if rising else 0.72) if jump["kind"] == "highland" else 0.92
        if jump["kind"] == "road" and progress > 0.83 and obs["time"] - jump["began"] < 12.0:
            jump.setdefault("landing", obs["time"])
            if (
                obs["time"] - jump["landing"] < 0.7
                or not robot.get("grounded")
                or math.hypot(robot["vx"], robot["vy"]) > 0.2
            ):
                return {
                    "move": (0, 0),
                    "heading": jump.get("heading", robot["heading"]),
                    "leg_height": 0.245,
                    "brake": True,
                }
            progress = complete + 1.0
        if progress > complete or obs["time"] - jump["began"] > 12.0:
            if progress <= complete:
                m.setdefault("banned_jumps", {})[jump["lock"]] = obs["time"] + 30.0
            locks.pop(jump["lock"], None)
            m.pop("nav_jump", None)
        else:
            locks[jump["lock"]] = {"slot": robot["slot"], "until": obs["time"] + 3.0}
            course = math.atan2(dy, dx)
            heading = jump.setdefault(
                "heading",
                min((course, wrap(course + math.pi)), key=lambda h: abs(wrap(h - robot["heading"]))),
            )
            if jump["phase"] == -1:
                fields = pointed_move(robot, jump["prep"], 1.6, obs, memory)
                fields.update(leg_height=0.245, brake=True)
                if distance(robot, jump["prep"]) < 0.18:
                    jump.update(phase=0, settled=obs["time"])
                return fields
            if jump["phase"] == 0:
                if (
                    abs(wrap(heading - robot["heading"])) < 0.12
                    and obs["time"] - jump.get("settled", jump["began"]) > 0.7
                ):
                    jump["phase"] = 1
                return {"move": (0, 0), "heading": heading, "leg_height": 0.12, "brake": True}
            fields = pointed_move(robot, end, 2.2, obs, memory)
            fields.update(heading=heading, leg_height=0.12, brake=True, power=180)
            rising = graph.height(*end) > graph.height(*jump["start"]) + 0.1
            takeoff = (0.13 if rising else 0.23) if jump["kind"] == "highland" else (0.35 if rising else 0.15)
            if (
                progress > takeoff
                and robot.get("grounded")
                and obs["time"] - m["last_jump"] > 1.1
                and (jump["kind"] != "road" or not jump.get("launched"))
            ):
                fields["jump"] = 1.0
                m["last_jump"] = obs["time"]
                jump["launched"] = True
            return fields
    banned = m.setdefault("banned_jumps", {})
    for key in list(banned):
        if banned[key] <= obs["time"]:
            del banned[key]
    blocked = set(banned)
    local_goal = local_point(robot["team"], goal)
    if obs["time"] >= 25 or local_goal[0] < 9.2:
        # The fast opening is a controlled jump from a known pose. Later
        # sorties use end ramps instead of repeatedly attacking the tall rim.
        blocked.update(
            f"{graph.nodes[i]}:{graph.nodes[j]}"
            for (i, j), kind in graph.special.items()
            if kind == "highland"
        )
    waypoint = graph.waypoint(start, goal, blocked)
    if waypoint is not None and waypoint[0] == "jump":
        _, a, b, kind = waypoint
        lock = f"{a}:{b}"
        held = locks.get(lock, {})
        if held.get("slot") not in (None, robot["slot"]) and held.get("until", 0) > obs["time"]:
            return {"move": (0, 0), "leg_height": 0.245, "brake": True}
        owner = "red" if (a[0] if a[0] < 9.0 else b[0]) < 14 else "blue"
        offset = {3: -0.6, 4: 0.6, 7: 0.0}.get(robot["slot"], 0.0) * (1 if owner == "red" else -1)
        if kind == "highland":
            a = (a[0], a[1] + offset)
            b = (b[0], b[1] + offset)
        descending = graph.height(*a) > graph.height(*b) + 0.1
        length = math.dist(a, b)
        prep = (
            (a[0] - (b[0] - a[0]) / length * 0.65, a[1] - (b[1] - a[1]) / length * 0.65)
            if descending and kind == "highland"
            else a
        )
        locks[lock] = {"slot": robot["slot"], "until": obs["time"] + 3.0}
        m["nav_jump"] = {
            "start": a,
            "end": b,
            "prep": prep,
            "kind": kind,
            "phase": -1,
            "began": obs["time"],
            "lock": lock,
        }
        fields = pointed_move(robot, prep, 1.6, obs, memory)
        fields.update(leg_height=0.245, brake=True)
        return fields
    if waypoint is None:
        # A step up to the road has no continuous ramp from this side. The
        # controller uses the same bounded crouch/run-up as the highland entry.
        return direct_route(robot, goal, obs, memory, tolerance)
    fields = pointed_move(robot, waypoint, 2.5, obs, memory)
    fields.update(leg_height=0.245, brake=True)
    if math.hypot(robot["vx"], robot["vy"]) < 0.4 and math.hypot(*fields["move"]) > 0.2:
        fields["power"] = 180
    return fields


def axial_backoff(robot, goal, obs, memory, tolerance=0.25):
    """A bounded axial backoff also recovers a chassis already touching a rim."""
    if not serial_leg(robot, obs):
        fields = graph_route(robot, goal, obs, memory, tolerance)
        design = obs["robot_models"].get(str(robot.get("model_slot")), {})
        if design.get("chassis_type") == "swerve":
            fields.setdefault("heading", robot["heading"])
        return fields
    m = memory.setdefault("nav_stall", {}).setdefault(str(robot["slot"]), {"trail": []})
    if obs["time"] < m.get("until", -1):
        return {"move": m["move"], "heading": m["heading"], "leg_height": 0.245, "brake": True, "power": 200}
    fields = graph_route(robot, goal, obs, memory, tolerance)
    if goal is None or distance(robot, goal) < 0.6:
        m["trail"] = []
        return fields
    trail = m["trail"]
    trail.append((obs["time"], robot["x"], robot["y"], robot["heading"]))
    while trail and obs["time"] - trail[0][0] > 2.5:
        trail.pop(0)
    if (
        trail
        and obs["time"] - trail[0][0] > 2.3
        and distance(robot, trail[0][1:3]) < 0.10
        and abs(wrap(robot["heading"] - trail[0][3])) < 0.12
    ):
        h = robot["heading"]
        graph = _SERIAL_ROADMAPS[robot["team"]]
        start = (robot["x"], robot["y"])
        move = fields.get("move", (0, 0))
        dot = move[0] * math.cos(h) + move[1] * math.sin(h)
        preferred = -1 if dot >= 0 else 1

        def escape_score(sign):
            end = (start[0] + sign * 0.9 * math.cos(h), start[1] + sign * 0.9 * math.sin(h))
            bounded = 0.3 < end[0] < 27.7 and 0.3 < end[1] < 14.7
            reverse_bonus = 0.5 * (sign == preferred) if abs(dot) > 0.12 else 0.0
            return (
                4.0 * (bounded and graph.clear(start, end, True))
                + reverse_bonus
                + 0.2 * (math.dist(start, goal) - math.dist(end, goal))
            )

        sign = max((-1, 1), key=escape_score)
        pace = 1.4 / robot["speed_reference_mps"]
        m.update(
            move=(sign * pace * math.cos(h), sign * pace * math.sin(h)),
            heading=h,
            until=obs["time"] + 0.65,
            trail=[],
        )
        jump = leg_memory(robot, obs, memory).pop("nav_jump", None)
        if jump:
            memory.get("nav_locks", {}).pop(jump["lock"], None)
            leg_memory(robot, obs, memory).setdefault("banned_jumps", {})[jump["lock"]] = obs["time"] + 20.0
        return {"move": m["move"], "heading": h, "leg_height": 0.245, "brake": True, "power": 200}
    return fields


def drive(robot, goal, obs, memory, tolerance=0.25):
    if not serial_leg(robot, obs) or goal is None:
        return axial_backoff(robot, goal, obs, memory, tolerance)
    m = leg_memory(robot, obs, memory)
    now = obs["time"]
    release = m.get("rim_release")
    if release:
        if now < release["until"] and abs(robot["x"] - release["x"]) < 0.42:
            order = dict(release["order"])
            if now >= release["launch"] - 1e-8:
                order["move"] = (release["pace"], 0.0)
                if robot.get("grounded") and now - m["last_jump"] > 1.15:
                    order["jump"] = release["strength"]
                    m["last_jump"] = now
            return order
        m.pop("rim_release")
    slide = m.get("kerb_slide")
    if slide:
        if now < slide["until"] and distance(robot, slide["start"]) < 0.9:
            # On the continuous rim a weak chassis can hang on one wheel.
            # Let it tuck first, then give the downhill slide a short hop.
            order = dict(slide["order"])
            if (
                robot.get("weak")
                and robot.get("grounded")
                and now - m["slide_last"] >= 0.2
                and now - m["last_jump"] > 1.15
            ):
                order["jump"] = 0.6
                m["last_jump"] = now
            return order
        m.pop("kerb_slide")
    jump = m.get("rim_hop")
    g = _SERIAL_ROADMAPS[robot["team"]]
    if jump and now - jump["since"] > 2.7:
        m.pop("rim_hop", None)
        jump = None
    if not jump:
        fields = axial_backoff(robot, goal, obs, memory, tolerance)
        stall = memory.get("nav_stall", {}).get(str(robot["slot"]), {})
        if stall.get("until", 0) <= now:
            return fields
        # With a wheel on either side of a kerb, a vertical jump can
        # simply land astride it again. Tuck and run along the strip to
        # the outside corner first, even after a weak respawn on the rim.
        start = (robot["x"], robot["y"])
        owner = "red" if start[0] < 14 else "blue"
        x, y = local_point(owner, start)
        if (
            abs(x - 10.06) < 0.21
            and (5.45 < y < 6.0 or 9.45 < y < 9.95)
            and now - m.get("slide_last", -99) > 7
        ):
            sign = 1 if owner == "red" else -1
            side = 1 if y > 7.5 else -1
            heading = side * 2.0
            if math.cos(heading - robot["heading"]) < 0:
                heading += math.pi
            order = {
                "move": (-0.6 * sign, 0.8 * side * sign),
                "heading": wrap(heading),
                "leg_height": 0.12,
                "brake": True,
                "power": 200,
            }
            m.update(kerb_slide={"order": order, "start": start, "until": now + 2.4}, slide_last=now)
            return order
        if robot.get("weak"):
            # A chassis astride the continuous middle rim has no lateral
            # traction. Turn downhill, tuck and pulse the legs until clear.
            previous = m.get("released", -99)
            if abs(x - 10.06) < 0.21 and 6.0 <= y <= 9.45 and now - previous > 6:
                # At the bend, give the wheels longer to settle and limit
                # the second jump so a diagonal landing clears the edge.
                bend = y > 9.0
                order = {
                    "heading": math.pi if owner == "red" else 0.0,
                    "move": (0.0, 0.0),
                    "leg_height": 0.12,
                    "brake": True,
                    "power": 200,
                }
                m["released"] = now
                m["rim_release"] = {
                    "x": robot["x"],
                    "launch": now + (0.4 if bend else 0.2),
                    "until": now + 3.7,
                    "pace": -0.55 if owner == "red" else 0.55,
                    "strength": 0.6 if now - previous > 15 else 0.9 if bend else 1.0,
                    "order": order,
                }
                return order
            return fields
        heights = [
            g.height(robot["x"] + dx, robot["y"] + dy)
            for dx, dy in ((0, 0), (0.3, 0), (-0.3, 0), (0, 0.3), (0, -0.3))
        ]
        # Road ramps have their own jump state. This escape is only for a
        # chassis touching a central-highland kerb, including its diagonal
        # end sections, where an axial backoff may not clear the edge.
        near_side = False
        for wall in obs["arena"]["obstacles"]:
            if not wall["id"].startswith("central_") or "kerb" not in wall["id"]:
                continue
            angle = wall.get("rotation", 0)
            c, q = math.cos(angle), math.sin(angle)
            dx, dy = robot["x"] - wall["x"] - wall["w"] / 2, robot["y"] - wall["y"] - wall["h"] / 2
            ax, ay = dx * c + dy * q, -dx * q + dy * c
            if math.hypot(max(0.0, abs(ax) - wall["w"] / 2), max(0.0, abs(ay) - wall["h"] / 2)) < 0.45:
                near_side = True
                break
        # A hull resting on an end ramp can be grounded while both wheel probes carry
        # no load. Axial backoffs then have no traction; crouch and hop to put the wheels
        # back down, using the same bounded recovery as a kerb.
        unloaded = (
            robot.get("grounded")
            and not robot.get("tipped")
            and sum(robot.get("wheel_loads_n", (1.0,))) < 1.0
        )
        if now - m.get("rim_hop_last", -99) > 20 and (
            unloaded or near_side and max(heights) - min(heights) > 0.18
        ):
            m["rim_hop"] = jump = {"since": now, "goal": goal}
            m["rim_hop_last"] = now
        else:
            return fields
    fields = pointed_move(robot, jump["goal"], 2.2, obs, memory)
    fields.update(leg_height=0.12, brake=True, power=200)
    if now - jump["since"] < 0.7:
        fields["move"] = (0, 0)
    elif robot.get("grounded") and now - m["last_jump"] > 1.1:
        fields["jump"] = 1.0
        m["last_jump"] = now
    return fields


def go_to(robot, goal, ctx, tolerance=0.18):
    if distance(robot, goal) < tolerance:
        fields = {"move": (0, 0), "brake": True}
        if serial_leg(robot, ctx.obs):
            fields["leg_height"] = 0.245
        return fields
    return drive(robot, goal, ctx.obs, ctx.memory, tolerance)


def take_position(robot, goal, ctx, tolerance=0.18):
    if robot["role"] not in ("infantry", "sentry") or robot.get("weak") or goal is None:
        return go_to(robot, goal, ctx, tolerance)
    contacts = set(robot.get("last_raw_zones", []))
    card = next(
        (
            z
            for z in ctx.arena["zones"]
            if z["kind"] == "central"
            and z["id"] in contacts
            and point_in_polygon(goal[0], goal[1], z["polygon"])
        ),
        None,
    )
    enemies = [
        e
        for e in ctx.obs["enemies"]
        if e["alive"] and not e.get("invulnerable") and distance(e, (robot["x"], robot["y"])) < 5.0
    ]
    close = any(distance(e, (robot["x"], robot["y"])) < 1.35 for e in enemies)
    spacing = ctx.state.setdefault("spacing", {})
    memory = spacing.setdefault(str(robot["slot"]), {})
    if card and close and (ctx.time >= memory.get("until", 0) or memory.get("card") != card["id"]):
        owner = card["owner"]
        points = [local_point(owner, (x, y)) for x in (10.6, 11.0) for y in (6.0, 7.7, 9.25)]
        friends = []
        for r in ctx.obs["robots"]:
            if r["id"] == robot["id"] or not r["alive"] or r["role"] == "aerial":
                continue
            intent = spacing.get(str(r["slot"]), {})
            friends.append(intent["goal"] if intent.get("card") == card["id"] else (r["x"], r["y"]))

        def shadow(p, e, f):
            dx, dy = e["x"] - p[0], e["y"] - p[1]
            square = dx * dx + dy * dy
            u = ((f[0] - p[0]) * dx + (f[1] - p[1]) * dy) / max(0.01, square)
            return 0.03 < u < 0.97 and math.hypot(p[0] + u * dx - f[0], p[1] + u * dy - f[1]) < 0.27

        def score(p):
            return (
                sum(1 / max(0.5, distance(e, p)) for e in enemies)
                + sum(max(0.0, 1.0 - math.dist(f, p)) * 2 for f in friends)
                + sum(1.5 * shadow(p, e, f) for f in friends for e in enemies)
                + 0.025 * distance(robot, p)
            )

        memory.update(goal=min(points, key=score), until=ctx.time + 3.0, card=card["id"])
    if card and memory.get("card") == card["id"] and (enemies or ctx.time < memory.get("until", 0)):
        goal = memory["goal"]
    if card and robot["slot"] == 4 and (enemies or ctx.time - robot.get("last_damage_time", -99) < 2.0):
        # Move along the card rather than offering a stationary armor plate.
        # Two frequencies change acceleration without reading the match seed.
        side = -1 if ctx.team == "red" else 1
        candidate = (
            goal[0],
            goal[1] + side * (0.35 * math.sin(ctx.time * 3.7) + 0.15 * math.sin(ctx.time * 7.1)),
        )
        if point_in_polygon(candidate[0], candidate[1] + side * 0.21, card["polygon"]):
            goal = candidate
    fields = go_to(robot, goal, ctx, tolerance)
    if card and distance(robot, goal) < 0.25 and not leg_memory(robot, ctx.obs, ctx.memory).get("nav_jump"):
        # The receiver stays inside the narrow card while the gimbal remains
        # free to aim in world coordinates.
        fields["heading"] = -math.pi / 2 if ctx.team == "red" and robot["slot"] == 4 else math.pi / 2
    return fields


def flank_route(robot, ctx, points):
    memory = ctx.state.setdefault("raids", {}).setdefault(str(robot["slot"]), {})
    route = [world_point(ctx, p) for p in points]
    index = memory.get("i", 0)
    while index + 1 < len(route) and distance(robot, route[index]) < 0.55:
        index += 1
    memory["i"] = index
    return take_position(robot, route[index], ctx)


def support_goal(robot, ctx, threats):
    points = [
        world_point(ctx, p)
        for p in ((3.8, 8.15), (3.85, 6.95), (2.4, 9.0), (2.4, 6.0), (1.05, 6.4), (1.05, 8.6))
    ]
    previous = ctx.state.setdefault("base_support_goal", {})
    if ctx.time < previous.get("until", -1):
        return previous["point"]

    def score(p):
        proxy = dict(
            robot,
            x=p[0],
            y=p[1],
            z=robot.get("z", 0)
            + terrain_height(ctx.arena, *p)
            - terrain_height(ctx.arena, robot["x"], robot["y"]),
        )
        shots = sum(clear_shot(proxy, e, ctx) and distance(e, p) > 1.3 for e in threats)
        crowd = sum(
            max(0.0, 0.9 - distance(r, p))
            for r in ctx.obs["robots"]
            if r["id"] != robot["id"] and r["alive"] and r["role"] != "aerial"
        )
        close = sum(max(0.0, 1.3 - distance(e, p)) for e in threats)
        return -3 * shots + close * 2 + crowd + distance(robot, p) * 0.04

    point = min(points, key=score) if threats else points[0]
    previous.update(point=point, until=ctx.time + 2.0)
    return point


# Armour interception and line of fire


def barrel_angles(robot):
    """Observation gimbal angles are relative to the moving chassis, commands are world angles."""
    yaw, pitch = robot["aim"] - robot["heading"], robot.get("pitch", 0)
    v = _rotate(
        robot.get("quaternion", (0, 0, 0, 1)),
        (math.cos(yaw) * math.cos(pitch), math.sin(yaw) * math.cos(pitch), math.sin(pitch)),
    )
    return math.atan2(v[1], v[0]), math.atan2(v[2], math.hypot(v[0], v[1]))


def trajectory_solution(robot, target):
    """Solve flight time and lead together, including drag and inherited chassis velocity.

    Uses the same public pellet masses, drag model and integration step as the SDK.
    Iterating flight time avoids the linear d/v approximation at moving armor plates.
    """
    point = _aim_target(robot, target)
    speed = muzzle_speed(robot)
    mass, radius = (0.0445, 0.02125) if robot["role"] == "heavy" else (0.0032, 0.0084)
    drag = 0.5 * 1.225 * 0.47 * math.pi * radius * radius / mass
    pivot = _rotate(robot.get("quaternion", (0, 0, 0, 1)), (0, 0, robot.get("muzzle_height_m", 0.45)))
    ox, oy, oz = robot["x"] + pivot[0], robot["y"] + pivot[1], robot.get("z", 0) + pivot[2]
    reach = robot.get("muzzle_reach_m", 0.22)
    flight = math.hypot(point[0] - ox, point[1] - oy) / speed
    yaw, pitch = 0.0, 0.0
    for iteration in range(1 if not any(target.get(k) for k in ("vx", "vy", "vz")) else 2):
        lead = flight + 0.025
        tx, ty = point[0] + target.get("vx", 0) * lead, point[1] + target.get("vy", 0) * lead
        tz = point[2] + target.get("vz", 0) * lead
        dx, dy = tx - ox, ty - oy
        gap = max(0.05, math.hypot(dx, dy))
        ux, uy = dx / gap, dy / gap
        along = robot.get("vx", 0) * ux + robot.get("vy", 0) * uy
        across = -robot.get("vx", 0) * uy + robot.get("vy", 0) * ux

        def trajectory(angle):
            horizontal = speed * math.cos(angle)
            if horizontal <= abs(across):
                return -100.0, 0.0
            vx = math.sqrt(horizontal * horizontal - across * across) + along
            vz = speed * math.sin(angle) + robot.get("vz", 0)
            x, z, elapsed = reach * math.cos(angle), oz + reach * math.sin(angle), 0.0
            dt = 1 / 120
            for _ in range(420):
                velocity = math.hypot(vx, vz)
                ax, az = -drag * velocity * vx, -9.81 - drag * velocity * vz
                xn, zn = x + vx * dt + 0.5 * ax * dt * dt, z + vz * dt + 0.5 * az * dt * dt
                if xn >= gap:
                    fraction = (gap - x) / max(1e-8, xn - x)
                    return z + (zn - z) * fraction, elapsed + dt * fraction
                x, z, elapsed = xn, zn, elapsed + dt
                vx, vz = vx + ax * dt, vz + az * dt
                if vx <= 0 or z < oz - 8:
                    break
            return -100.0, elapsed

        low, high = -math.pi / 12, math.pi / 4
        if trajectory(high)[0] < tz:
            return None
        for _ in range(11):
            middle = (low + high) / 2
            if trajectory(middle)[0] < tz:
                low = middle
            else:
                high = middle
        pitch = (low + high) / 2
        _, flight = trajectory(pitch)
        yaw = math.atan2(dy, dx) - math.asin(max(-0.99, min(0.99, across / (speed * math.cos(pitch)))))
    return yaw, pitch


def firing_solution(robot, target):
    if "_accel" not in target:
        return trajectory_solution(robot, target)
    lead = distance(robot, (target["x"], target["y"])) / (muzzle_speed(robot) * 0.88) + 0.025
    proxy = dict(target)
    q = target.get("quaternion")
    omega = target.get("angular_velocity", (0.0, 0.0, 0.0))[2]
    if q:
        # A rotating chassis can expose the next plate before impact.
        # Allow for the muzzle reach when estimating the plate's phase.
        angle = omega * max(0.0, lead - 0.02) / 2
        c, s = math.cos(angle), math.sin(angle)
        x, y, z, w = q
        proxy["quaternion"] = (c * x - s * y, s * x + c * y, c * z + s * w, c * w - s * z)
    point = _aim_target(robot, proxy)
    ax, ay = target["_accel"]
    proxy.update(x=point[0] + 0.5 * ax * lead * lead, y=point[1] + 0.5 * ay * lead * lead, aim_z=point[2])
    return trajectory_solution(robot, proxy)


def clear_shot(robot, target, ctx, *, base_plate=False):
    """Reject shots into terrain, solid cover and teammates before spending ammo."""
    tx, ty, tz = _aim_target(robot, target)
    ox, oy = robot["x"], robot["y"]
    oz = (
        robot.get("z", 0)
        + _rotate(robot.get("quaternion", (0, 0, 0, 1)), (0, 0, robot.get("muzzle_height_m", 0.47)))[2]
    )
    length = math.hypot(tx - ox, ty - oy)
    if length < 0.35:
        return True
    flight = length / (muzzle_speed(robot) * 0.88)
    arc = 0.5 * 9.81 * flight * flight

    def height(u):
        return oz + (tz - oz) * u + arc * u * (1 - u)

    walls = list(ctx.arena["obstacles"])
    # The base pad is a driving exclusion. It is larger than the
    # physical shell. Keep checking the full firing line for intervening
    # robots, terrain and cover when aiming at its exposed armor.
    walls += [
        dict(w, bottom=0, height=1.1)
        for w in ctx.arena["forbidden"]
        if w["kind"] == "base"
        and not (base_plate and w["x"] <= tx <= w["x"] + w["w"] and w["y"] <= ty <= w["y"] + w["h"])
    ]
    dx, dy = tx - ox, ty - oy
    for w in walls:
        c, s = math.cos(w.get("rotation", 0)), math.sin(w.get("rotation", 0))
        cx, cy = w["x"] + w["w"] / 2, w["y"] + w["h"] / 2
        ax, ay = (ox - cx) * c + (oy - cy) * s, -(ox - cx) * s + (oy - cy) * c
        vx, vy = dx * c + dy * s, -dx * s + dy * c
        lo, hi = 0.22 / length, 1.0 - 0.05 / length
        for p, v, half in ((ax, vx, w["w"] / 2 + 0.012), (ay, vy, w["h"] / 2 + 0.012)):
            if abs(v) < 1e-9:
                if abs(p) > half:
                    lo = 2
                    break
            else:
                a, b = sorted(((-half - p) / v, (half - p) / v))
                lo, hi = max(lo, a), min(hi, b)
        if lo < hi:
            bottom, top = w.get("bottom", 0), w.get("bottom", 0) + w.get("height", 0)
            if any(bottom - 0.015 <= height(u) <= top + 0.015 for u in (lo, (lo + hi) / 2, hi)):
                return False
    for i in range(1, max(2, math.ceil(length / 0.3))):
        u = i / max(2, math.ceil(length / 0.3))
        if height(u) < _FIELD.ground(ox + dx * u, oy + dy * u) + 0.015:
            return False
    for friend in ctx.obs["robots"]:
        if friend["id"] == robot["id"] or friend["role"] == "aerial" or not friend["alive"]:
            continue
        u = ((friend["x"] - ox) * dx + (friend["y"] - oy) * dy) / (length * length)
        if (
            0.04 < u < 0.96
            and math.hypot(ox + dx * u - friend["x"], oy + dy * u - friend["y"]) < 0.25
            and friend.get("z", 0) <= height(u) <= friend.get("z", 0) + 0.53
        ):
            return False
    return True


def search_bearing(robot, ctx):
    if robot["slot"] == 4 and ctx.scan:
        return math.atan2(ctx.scan[1] - robot["y"], ctx.scan[0] - robot["x"])
    if ctx.time < 8 and robot["slot"] in (3, 4, 7):
        return wrap(
            (math.pi if ctx.team == "blue" else 0.0) + 0.24 * math.sin(ctx.time * 2.6 + robot["slot"])
        )
    phase = {1: 1.0, 3: 0.0, 4: 2.1, 7: 4.2}.get(robot["slot"], 0.0)
    return wrap(ctx.time * 2.2 + phase + (math.pi if ctx.team == "blue" else 0.0))


def priorities(robot, ctx, reach):
    """Only current visual contacts may be targeted. Pool fire on a card holder
    or an exposed damaged unit, and avoid chasing a target through a teammate."""
    locks = ctx.state.setdefault("locks", {})
    last = locks.get(robot["id"], {})
    options = []
    for e in ctx.obs["enemies"]:
        if e["role"] == "aerial" or not e["alive"] or e.get("invulnerable") or not e.get("targetable", True):
            continue
        gap = distance(e, (robot["x"], robot["y"]))
        # Skip a point-blank plate below the pitch stop and try the next gun.
        if gap > reach or (robot["role"] != "heavy" and gap < 1.15):
            continue
        key = e["id"]
        home = any(key in ctx.cards.get(ctx.team + suffix, ()) for suffix in ("_central", "_outpost"))
        front = any(key in ctx.cards.get(ctx.enemy + suffix, ()) for suffix in ("_central", "_outpost"))
        alarm = key in ctx.cards.get(ctx.base, ()) or key in ctx.cards.get(ctx.team + "_fortress", ())
        priority = 235 if alarm else 150 if home else 115 if front else 0
        if key == ctx.gunner and robot["role"] == "infantry":
            priority += 850 if ctx.under_fire else 300
        # A sentry with an uninterrupted burst can take most of a base in
        # one posture cycle. Screen it before chasing a damaged rifle.
        urgency = 300 if e["role"] == "sentry" else -95 if e["role"] == "heavy" and not alarm else 0
        heading = math.atan2(e["y"] - robot["y"], e["x"] - robot["x"])
        slew = abs(wrap(heading - robot["aim"]))
        view_bonus = 70 if last.get("id") == key and ctx.time - last["since"] < 0.55 else 0
        focus = min(ctx.targets.get(key, 0), 1) * 60 if e["hp"] > 50 else 0
        score = e["hp"] * 0.76 + gap * 27 + slew * 33 - priority - urgency - view_bonus - focus
        # An extremely close opponent can fall below the minimum barrel pitch.
        if gap < 1.2:
            score += 80
        options.append((score, e))
    return sorted(options, key=lambda item: item[0])


def weapon(robot, ctx, reach=10.0):
    if not robot["alive"] or robot.get("weak") or robot.get("tipped"):
        return {"fire": False, "aim": search_bearing(robot, ctx)}
    yaw, elevation = barrel_angles(robot)
    speed = math.sqrt(sum(x * x for x in robot.get("angular_velocity", (0.0, 0.0, 0.0))))
    design = ctx.obs["robot_models"].get(str(robot.get("model_slot")), {})
    yaw_step = design.get("turret_yaw_rate_rad_s", 6.5) / 120
    pitch_step = design.get("turret_pitch_rate_rad_s", 2.5) / 120
    for _, enemy in priorities(robot, ctx, reach):
        if not clear_shot(robot, enemy, ctx):
            continue
        solution = firing_solution(robot, enemy)
        if not solution or (robot["role"] != "heavy" and solution[1] < -0.26):
            continue
        aim, pitch = solution
        gap = distance(enemy, (robot["x"], robot["y"]))
        dyaw = abs(wrap(aim - yaw))
        dpitch = abs(pitch - elevation)
        cone = max(0.004, min(0.05, 0.055 / max(0.5, gap)))
        aligned = dyaw < cone and dpitch < cone
        if speed < 0.45 or robot["role"] != "heavy":
            aligned |= dyaw < yaw_step + 0.004 and dpitch < pitch_step + 0.004
        if robot["role"] == "infantry" and (enemy["role"] == "sentry" or enemy["id"] == ctx.gunner):
            aligned = dyaw < yaw_step + min(0.13, 0.21 / max(0.1, gap)) and dpitch < pitch_step + 0.04
        heavy = robot["role"] == "heavy"
        heat = 100 if heavy else 20
        if (
            robot.get("posture") == "attack"
            and robot.get("posture_enhanced")
            and robot.get("posture_enhanced_time", [15])[0] < 14.8
        ):
            heat = 0
        ok = aligned and can_fire(robot) and robot["heat"] + heat <= robot["max_heat"]
        if heavy and robot.get("launcher") == "fitted":
            ok = aligned and robot["ammo"] > 0 and not robot.get("launcher_interlock")
        locks = ctx.state["locks"]
        locks[robot["id"]] = {"since": ctx.time, "id": enemy["id"], "aim": aim, "pitch": pitch}
        ctx.targets[enemy["id"]] = ctx.targets.get(enemy["id"], 0) + 1
        return {"aim": wrap(aim), "pitch": pitch, "fire": ok}
    old = ctx.state.get("locks", {}).get(robot["id"])
    if old and ctx.time - old["since"] < 0.25:
        return {"aim": wrap(old["aim"]), "pitch": old["pitch"], "fire": False}
    return {"fire": False, "aim": search_bearing(robot, ctx)}


# Shared resources and revival


def can_buy_here(robot, ctx):
    """Only the referee's contacts count, including the 2 s release window."""
    contacts = set(robot.get("last_raw_zones", ()))
    contacts.update(name for name, stamp in robot.get("zone_contacts", {}).items() if ctx.time - stamp <= 1.9)
    if any(ctx.team + suffix in contacts for suffix in ("_base", "_supply", "_high_point")):
        return True
    return any(key in contacts and ctx.controls(key, full=True) for key in (ctx.home, ctx.front))


def hospital(robot, ctx):
    zones = robot.get("last_raw_zones", ())
    return ctx.team + "_supply" in zones or any(
        p in zones and ctx.controls(p, full=True) for p in (ctx.home, ctx.front)
    )


def at_anchor(robot, ctx):
    return ctx.base in robot.get("last_raw_zones", ())


def allocate_resources(robot, ctx):
    """Do not spend a whole grant remotely when already returning for supply."""
    fields = {}
    heavy = robot["role"] == "heavy"
    stock = robot["ammo"]
    local = can_buy_here(robot, ctx)
    recovering = ctx.state.get("healing", {}).get(str(robot["slot"]))
    reserve = 0 if ctx.remaining < 50 or heavy and robot["hp"] < robot["max_hp"] * 0.55 else 60
    if not heavy and ctx.counter and 20 < ctx.time < 65:
        reserve = 120
    quiet = disengaged(robot, ctx.time)
    if not heavy and not robot.get("weak") and not robot.get("pending_ammo") and ctx.time >= 1.05:
        sentry = robot["role"] == "sentry"
        grants = int(ctx.time // 60) - robot.get("supply_grants_taken", 0) if sentry else 0
        low = 45 if local else 26
        if sentry and 2.05 < ctx.time < 2.6 and local and stock <= 300 and ctx.budget >= 350:
            # Carry enough rounds for the opening burst and its follow-up,
            # leaving coins for paid revivals after both infantry purchases.
            amount = min(250, ctx.ammo_remaining // 10 * 10)
            if amount:
                fields["buy_ammo"] = {"amount": amount, "remote": False}
                ctx.ammo_remaining -= amount
                ctx.budget -= amount
        elif stock < low and (not sentry or grants <= 0 or not recovering):
            if local:
                allowance = ctx.budget - (0 if stock == 0 else reserve)
                wanted = 80 if ctx.remaining > 65 else 50
                amount = min(wanted, ctx.ammo_remaining // 10 * 10, int(allowance // 10) * 10)
            else:
                amount = (
                    100
                    if quiet
                    and not recovering
                    and not robot.get("weak")
                    and ctx.budget >= 150 + reserve
                    and ctx.ammo_remaining >= 100
                    and ctx.remaining > 9
                    else 0
                )
            if amount > 0:
                fields["buy_ammo"] = {"amount": amount, "remote": not local}
                ctx.ammo_remaining -= amount
                ctx.budget -= amount if local else 150
    hp = robot["hp"] / robot["max_hp"]
    cost = 50 + math.ceil(ctx.time / 3)
    if (
        quiet
        and hp < (0.72 if heavy else 0.60)
        and not hospital(robot, ctx)
        and not robot.get("pending_heal")
        and ctx.budget >= cost + reserve
        and ctx.remaining > 7
        and not robot.get("weak")
        and not recovering
    ):
        fields["remote_heal"] = True
        ctx.budget -= cost
    return fields


def revive_fields(robot, ctx):
    cost = instant_revive_cost(robot, ctx.time)
    slot = robot["slot"]
    key = str(slot)
    ctx.state.get("raids", {}).pop(key, None)
    ctx.state.get("siege", {}).pop(key, None)
    if slot == 1:
        for role in ("heavy_sortie", "battery", "stage", "refit", "service", "road_fire"):
            ctx.state.pop(role, None)
        if not ctx.state.get("production", {}).get("back"):
            ctx.state.setdefault("production", {})["lost"] = True
    ctx.state.get("healing", {}).pop(key, None)
    ctx.memory.get("serial", {}).pop(key, None)
    ctx.memory.get("nav_stall", {}).pop(key, None)
    ctx.state.get("spacing", {}).pop(key, None)
    if slot == 4:
        ctx.state.pop("wing", None)
    for name, lock in list(ctx.memory.get("nav_locks", {}).items()):
        if lock.get("slot") == slot:
            ctx.memory["nav_locks"].pop(name)
    # Paid revives also extend future respawn timers. Reserve funds for
    # an immediate breach or a late return while the point is still in play.
    need_home = ctx.team not in ctx.active[ctx.home]
    urgent = slot == 1 or slot == 7 and need_home or len(ctx.ready) < 2
    left = robot.get("respawn_required", 30) - robot.get("respawn_progress", 0)
    reserve = (
        (0 if slot == 7 else 125) if ctx.enemy_base_vulnerable() and slot in (3, 7) else 60 if urgent else 190
    )
    if (
        17 < ctx.time < 62
        and not ctx.contained
        and not ctx.resist
        and slot != 1
        and not (slot == 7 and robot["ammo"] > 75)
    ):
        reserve = max(reserve, 120)
    if 19 < ctx.time < 65 and ctx.counter:
        reserve = max(reserve, 120)
    if slot == 1 or ctx.remaining < 60 or (slot == 7 and robot["ammo"] > 50 and ctx.open):
        reserve = 0
    # Keep immediate returns available for the gun carrying the burst.
    if (
        slot in (3, 4)
        and ctx.time < 55
        and not ctx.home_breach
        and "7" in ctx.obs["controlled_ids"]
        and ctx.allies[7]["ammo"] > 100
    ):
        reserve = max(reserve, 2 * instant_revive_cost(ctx.allies[7], ctx.time))
    buy = (
        ctx.budget >= cost + reserve
        and ctx.remaining > 6
        and left > 4
        and (
            ctx.remaining < 60
            or urgent
            or slot == 7
            and robot["ammo"] >= 75
            and (ctx.open or not ctx.resist)
            or robot.get("instant_revives", 0) < 1
        )
    )
    if buy:
        ctx.budget -= cost
    return {"revive": buy}


# Heavy transport, launcher fitting and siege


def chassis_line(robot, ctx, goal, cap=1.85):
    """Straight-line motion with a fixed heading, also used to settle at the bench."""
    dx, dy = goal[0] - robot["x"], goal[1] - robot["y"]
    d = math.hypot(dx, dy)
    yaw = 0 if ctx.team == "red" else math.pi
    speed = min(cap, d * 2.25) / robot["speed_reference_mps"] if d > 0.08 else 0.0
    return {
        "move": (dx * speed / max(0.01, d), dy * speed / max(0.01, d)),
        "heading": yaw,
        "power": 180,
        "brake": True,
        "aim": yaw,
        "pitch": 0.1,
        "fire": False,
    }


def anchor(robot, ctx):
    if ctx.time < 8:
        points = [world_point(ctx, p) for p in ((3.85, 5.8), (1.05, 5.8), (1.05, 7.5))]
        opening = ctx.state.setdefault("opening_base", {"i": 0, "heading": robot["heading"]})
        while opening["i"] < 2 and distance(robot, points[opening["i"]]) < 0.2:
            opening["i"] += 1
        goal = points[opening["i"]]
        dx, dy = goal[0] - robot["x"], goal[1] - robot["y"]
        gap = math.hypot(dx, dy)
        pace = min(1.8, gap * 3) / robot["speed_reference_mps"]
        return {
            "move": (dx / max(0.01, gap) * pace, dy / max(0.01, gap) * pace),
            "heading": opening["heading"],
            "power": 200,
            "brake": True,
        }
    fields = allocate_resources(robot, ctx)
    relief = any(r["slot"] != 1 and r["id"] in ctx.cards[ctx.base] for r in ctx.ready.values())
    recovering = ctx.state.get("guard_recover", False)
    if robot.get("weak") or robot["hp"] < robot["max_hp"] * 0.28:
        recovering = True
    if robot["hp"] >= robot["max_hp"] * 0.85 and not robot.get("weak"):
        recovering = False
    ctx.state["guard_recover"] = recovering
    goal = ctx.zone(ctx.team, "supply") if recovering and relief else world_point(ctx, (1.05, 7.5))
    unlocked = ctx.time >= ctx.economy.get("launcher_unlock_s", 300.0) or 3 in ctx.economy.get(
        "completed_difficulties", ()
    )
    if robot.get("launcher") in ("installed", "fitted") and unlocked and not robot.get("weak"):
        if robot["ammo"] < 16 and can_buy_here(robot, ctx):
            fields.update(shells(robot, ctx, 30))
        if not recovering and not ctx.divers:
            # The base itself blocks the backstop's shot. Step onto the forward
            # edge of the same card using a route around the south side.
            x, y = local_point(ctx.team, (robot["x"], robot["y"]))
            if x < 3.55:
                goal = world_point(ctx, (1.05, 5.85) if x < 1.8 and y > 6.13 else (3.85, 5.85))
            else:
                goal = world_point(ctx, (3.86, 7.7))
        fields.update(weapon(robot, ctx, reach=10.5))
    fields.update(go_to(robot, goal, ctx, 0.2))
    return fields


def base_body_blocks(a, b, body):
    lo, hi = 0.0, 1.0
    for p, d, low, high in (
        (a[0], b[0] - a[0], body["x"], body["x"] + body["w"]),
        (a[1], b[1] - a[1], body["y"], body["y"] + body["h"]),
    ):
        if abs(d) < 1e-9:
            if not low < p < high:
                return False
        else:
            left, right = sorted(((low - p) / d, (high - p) / d))
            lo, hi = max(lo, left), min(hi, right)
    return lo < hi and hi > 0 and lo < 1


def pick(robot, ctx):
    """Take an energy unit at the own resource hub.

    A two-arm heavy parks square to the dispenser: its arms sit at ±0.21 m off the centreline,
    so a chassis that arrives at an angle leaves the second arm outside the unit's reach and
    the grab stalls until the engine times it out. The heading is squared up during the
    approach (not only at the station), and the grabbing arm is named explicitly so the two
    arms take turns instead of both reaching for the same unit.

    The grab request must stay asserted for the whole sequence: releasing `pick_unit` reads as
    an abandoned grab and cancels it mid-way. Recovery therefore keys off the engine dropping
    the pickup itself (its own stall timeout), never off a frozen progress number.
    """
    goal = resource_pickup_point(robot, ctx.arena)
    station = next(
        f
        for f in ctx.arena["field_geometry"]["fixtures"]
        if f["kind"] == "resource" and f["team"] == ctx.team
    )
    facing = math.atan2(station["pick_dir"][1], station["pick_dir"][0])
    arms = robot["arm_count"]
    arm = robot["carried_units"] % 2 if arms >= 2 else 0
    gap = distance(robot, goal)
    # Use a separate memory key for grasp and navigation progress.
    memory = ctx.memory.setdefault("grab-" + str(robot["slot"]), {})
    state = robot.get("unit_pickup") or {}
    # A grab the engine cancelled (unreachable, wrong side, chassis drifted out of the zone)
    # needs a new pose: back off the dispenser lane once, then drive in again.
    if (
        memory.get("grab_stage")
        and not state
        and robot["carried_units"] <= memory.get("grab_carry", 0)
        and ctx.time >= memory.get("retry_until", -1)
    ):
        memory["retry_until"] = ctx.time + 0.8
    memory["grab_stage"] = state.get("stage")
    memory["grab_carry"] = robot["carried_units"]
    if ctx.time < memory.get("retry_until", -1):
        back = (goal[0] + station["pick_dir"][0] * -0.4, goal[1] + station["pick_dir"][1] * -0.4)
        fields = drive(robot, back, ctx.obs, ctx.memory, 0.1)
        fields["heading"] = facing
        return fields
    # Drift across the dispenser lane: the two arms stand ±0.21 m off the centreline, so a
    # chassis that parks a few centimetres to the side leaves the far arm short of the unit and
    # the grab can only time out. Request the grab from the lane, and keep closing until there.
    lateral = abs((robot["x"] - goal[0]) * math.sin(facing) - (robot["y"] - goal[1]) * math.cos(facing))
    on_lane = lateral <= 0.05
    if gap <= 0.12 and on_lane:
        return {"move": (0, 0), "brake": True, "pick_unit": True, "pickup_arm": arm, "heading": facing}
    fields = drive(robot, goal, ctx.obs, ctx.memory, 0.03)
    # Square up while still approaching: a chassis that only aligns once it has stopped needs a
    # second pass, and a two-arm heavy cannot reach across its own deck.
    fields["heading"] = facing
    fields["pickup_arm"] = arm
    fields["pick_unit"] = gap <= 0.3 and on_lane
    return fields


def dock_heading(ctx):
    origin = ctx.arena["assembly_frames"][ctx.team]["origin"]
    plinth = zone_center(ctx.arena, ctx.team + "_assembly")
    return math.atan2(origin[1] - plinth[1], origin[0] - plinth[0])


def tech_route(robot, ctx, memo):
    # Clear the left side of the hub, climb the ramp from the bottom, then cross
    # the bump strip square to each bump before turning onto the plateau.
    via = [
        (2.4, 11.75),
        (3.02, 10.35),
        (7.65, 10.3),
        (7.63, 11.73),
        (6.23, 12.18),
        (4.57, 12.15),
        (4.55, 13.86),
        (8.25, 13.86),
        (11.95, 13.50),
        (11.9, 10.1),
        (12.34, 8.2),
        (12.6, 6.4),
    ]
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    i = memo.get("waypoint", 0)
    # Don't reverse into traffic after being nudged past the supply exit.
    # Keep the subsequent ramp entry tight to retain the run-up on the ridges.
    if i == 0 and y < via[0][1] and (2.1 < x < 3.25 or memo.get("detour")):
        i += 1
    while i < len(via) and math.dist((x, y), via[i]) < (0.27 if i in (2, 7, 9, 10) else 0.16):
        i += 1
    if i >= len(via):
        # Latch arrival before the socket servo starts. The target lies
        # outside the last waypoint's radius and must not restart the route.
        memo["waypoint"] = len(via)
        return None
    if memo.get("waypoint") != i:
        memo.update(waypoint=i, leg_started=ctx.time)
    elif ctx.time - memo["leg_started"] > 14.0:
        # A blocked entrance must not cost the team its defender all match.
        memo["returning"] = True
        return {"move": (0.0, 0.0), "brake": True}
    if i <= 1 and y > 10.8:
        # A returning or disabled teammate can completely block the usual
        # exit. Use the free lane behind the base, then resume before the ramp.
        if ctx.time - memo["leg_started"] > 2.0 and math.hypot(robot["vx"], robot["vy"]) < 0.2:
            memo.setdefault("detour", ctx.time + 3)
        if ctx.time < memo.get("detour", 0):
            return chassis_line(robot, ctx, world_point(ctx, (1.48, 10.25)))
    destination = world_point(ctx, via[i])
    f = chassis_line(robot, ctx, destination, cap=2.4)
    if i == 7 and x < 7.9:
        # Lost momentum on the ridges. Back up to a flat run-up, then retry.
        # The sliding window ignores the normal speed dips at each crest.
        if memo.get("reversing"):
            if x < 4.65 or ctx.time > memo["reversing"]:
                memo.pop("reversing")
                memo["leg_started"] = ctx.time
                memo.pop("advance", None)
            else:
                return chassis_line(robot, ctx, world_point(ctx, (4.36, 13.8)), cap=3.5)
        high, since = memo.get("advance", (x, ctx.time))
        if x > high + 0.12:
            high, since = x, ctx.time
        memo["advance"] = (high, since)
        if ctx.time - since > 1.55 and memo.get("retries", 0) < 2:
            memo["retries"] = memo.get("retries", 0) + 1
            memo["reversing"] = ctx.time + 3.2
            return chassis_line(robot, ctx, world_point(ctx, (4.36, 13.8)), cap=3.5)
        f["move"] = (1.0 if ctx.team == "red" else -1.0, 0.0)
    return f


def socket_position(robot, ctx, *, recenter=False):
    # The wider flat crown lets the chassis reach the commanded distance.
    # Leave room for the 2712's arm to retract as well as extend into the socket.
    stand_off = 0.41 if recenter else 0.37
    fixture = ctx.arena["assembly_frames"][ctx.team]
    x, y = fixture["origin"]
    nx, ny = fixture["x_axis"]
    goal = (x + nx * stand_off, y + ny * stand_off)
    dx, dy = goal[0] - robot["x"], goal[1] - robot["y"]
    gap = math.hypot(dx, dy)
    angle = wrap(dock_heading(ctx))
    speed = min(1.5, max(0.18, gap * 2.5)) if gap > 0.025 else 0.0
    return {
        "move": (
            dx * speed / (max(0.01, gap) * robot["speed_reference_mps"]),
            dy * speed / (max(0.01, gap) * robot["speed_reference_mps"]),
        ),
        "heading": angle,
        "aim": angle,
        "brake": True,
        "power": 200,
    }


def come_home(robot, ctx, memo):
    """Use the open 1.1 m gap west of the road tunnel when descending.
    Avoid the return trip across the bumps where a damaged chassis cannot
    carry the speed needed to clear the last ridge."""
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    points = [
        (12.58, 6.4),
        (11.98, 9.95),
        (12.0, 13.52),
        (8.18, 13.67),
        (8.16, 11.58),
        (8.05, 9.85),
        (4.08, 9.77),
        (1.08, 9.52),
        (1.05, 7.5),
    ]
    if "return_leg" not in memo:
        if x > 9.9 and y < 10.0:
            i = 0
        elif y > 12.45 and x > 7.95:
            i = 3
        elif 7.65 < x < 9.75:
            i = 5
        elif x < 4 and y > 10.0:
            i = 7
        else:
            i = -1
        memo.update(return_leg=i, leg_since=ctx.time)
    i = memo["return_leg"]
    if i == -1 or ctx.time - memo["leg_since"] > 9.0:
        memo["return_leg"] = -1
        if 7.65 < x < 8.85 and y > 12.9:
            return chassis_line(robot, ctx, world_point(ctx, (8.15, 11.6)))
        return drive(robot, world_point(ctx, (3.8, 7.5)), ctx.obs, ctx.memory, 0.2)
    if i + 1 < len(points) and math.dist((x, y), points[i]) < (0.2 if i in (2, 3, 4) else 0.32):
        i += 1
        memo.update(return_leg=i, leg_since=ctx.time)
    destination = world_point(ctx, points[i])
    fields = chassis_line(robot, ctx, destination, cap=1.6 if i == 4 else 2.35)
    if i == 4 and y > 12.42 and abs(x - 8.16) < 0.24:
        fields["move"] = (0.0, -0.92 if ctx.team == "red" else 0.92)
    return fields


def service_route(x, y):
    # Enter the return lane on the broad part of the highland and drop
    # through the same opening used by the original assembly run.
    path = []
    if x > 9.3:
        if y < 10:
            if x > 12.6:
                path.extend([(14.65, 5.32), (12.4, 5.72)] if y < 7.5 else [(14.36, 9.6), (11.95, 9.87)])
            else:
                path.append((11.96, 9.87))
        if y <= 12.8:
            path.append((12.0, 13.52))
    if x > 7.6 and (y > 11.2 or x > 9.3):
        path.extend([(8.18, 13.67), (8.16, 11.58), (8.05, 9.85)])
    elif 4.1 < x < 7.6 and y >= 11.8:
        if y > 12.85:
            path.append((4.48, 13.83))
        path.extend([(4.5, 12.12), (6.17, 12.15), (7.65, 11.73), (7.65, 10.28)])
    elif x > 5.55 and y < 8.0:
        path.extend([(4.18, 5.42), (3.94, 9.5)])
    if x > 3.45:
        path.extend([(3.96, 9.67), (2.9, 10.48)])
    elif y < 9.25:
        path.append((1.05, 9.85) if x < 2.5 else (3.83, 9.85))
    path.append((1.45, 12.84))
    return path


def recover_payload(robot, ctx, memo):
    """Revisit supply after losing the third unit. A knockout drops the gripped
    unit, not those already stored. Retrace the road via its ramp, not the kerb."""
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if "reload" not in memo:
        if not memo.pop("lost", False) or memo.get("retried") or ctx.time > 145:
            return None
        route = service_route(x, y)
        memo.update(reload=route, deadline=ctx.time + 32, retried=True)
    if ctx.time > memo["deadline"]:
        memo.pop("reload", None)
        return None
    route = memo["reload"]
    while len(route) > 1 and math.dist((x, y), route[0]) < 0.3:
        route.pop(0)
    if len(route) == 1 and not robot.get("weak") and robot["hp"] >= 0.68 * robot["max_hp"]:
        memo.clear()
        memo.update(load_until=ctx.time + 23, retried=True)
        return None
    return chassis_line(robot, ctx, world_point(ctx, route[0]), cap=2.4)


def production(robot, ctx):
    """Fit at the adjacent workbench before pickup. Two bays plus the gripper
    carry enough stock to unlock the 42 mm at level three without another trip."""
    memo = ctx.state.setdefault("production", {})
    if memo.get("back"):
        return None
    if commissioned(robot, ctx) and ctx.obs["assemblies"][ctx.team]["stage"] not in ("moving", "inserting"):
        memo["back"] = True
        return None
    if robot.get("weak") and robot["hp"] >= 0.9 * robot["max_hp"] and robot.get("shield", 0) <= 3.1:
        memo["leg_started"] = ctx.time
        memo["changed"] = ctx.time
        return {"move": (0, 0), "brake": True}
    retry = recover_payload(robot, ctx, memo)
    if retry:
        return retry
    if robot.get("weak"):
        memo["back"] = True
        return None
    if ctx.time < 16 and robot.get("launcher") not in ("fitted", "installed"):
        bench = workbench_point(robot, ctx.arena)
        if ctx.time < 1.75:
            return pick(robot, ctx)
        f = chassis_line(robot, ctx, bench)
        f.update(heading=math.pi if ctx.team == "red" else 0)
        if distance(robot, bench) < 0.22:
            f.update(install_launcher=True, move=(0, 0), brake=True)
        return f
    done = ctx.economy.get("completed_difficulties", [])
    core = ctx.obs["assemblies"][ctx.team]
    active = core["stage"] in ("moving", "inserting")
    held = (robot.get("unit_pickup") or {}).get("stage") == "carrying"
    payload = robot["carried_units"] + int(held)
    breach = ctx.enemy in ctx.active[ctx.base] or not ctx.controls(ctx.base)
    if breach:
        memo.setdefault("breach_since", ctx.time)
    else:
        memo.pop("breach_since", None)
    if active:
        progress = core.get("progress", 0.0)
        # Rotation is binary in the progress bar. Count actual motion toward
        # the mark too, so a turning wrist never trips the stall timer.
        turning = core.get("operation") == "rotating" and core.get("rotation") != memo.get("rotation")
        if memo.get("core") != core["difficulty"] or progress > memo.get("best", -1.0) + 0.01 or turning:
            if memo.get("core") != core["difficulty"]:
                memo.pop("skew", None)
            memo.update(core=core["difficulty"], best=progress, changed=ctx.time)
        memo["rotation"] = core.get("rotation")
    finishing = active and core["difficulty"] == 3
    if finishing and core.get("blocked_reason") == "chassis_unstable":
        # Allow the tool to settle after a collision before timing out the
        # current step. The overall assembly deadline still bounds the wait.
        memo["changed"] = ctx.time
    stalled = active and ctx.time - memo.get("changed", ctx.time) > (15.0 if finishing else 9.0)
    abandon = not done and not payload and ctx.time - memo.get("breach_since", ctx.time) > 4.0
    if (
        ctx.time > (218 if memo.get("retried") else 175 if finishing else 151)
        or 3 in done
        or stalled
        or abandon
        or (ctx.time > memo.get("load_until", 45) and not payload and not active)
        or memo.get("returning")
    ):
        memo["returning"] = True
        if (
            not active
            and (3 in done or ctx.time > 151 and done)
            and robot.get("launcher") in ("fitted", "installed")
            and not robot.get("weak")
        ):
            memo["back"] = True
            return None
        if at_anchor(robot, ctx):
            memo["back"] = True
            return None
        fields = come_home(robot, ctx, memo)
        if active:
            fields["assembly_cancel"] = True
        return fields
    needed = 3 - len(done)
    if (
        (not done or memo.get("retried"))
        and not memo.get("payload")
        and payload < needed
        and ctx.time < memo.get("load_until", 45)
    ):
        p = pick(robot, ctx)
        if (
            not ctx.counter
            and ctx.time >= 30
            and robot.get("launcher") == "fitted"
            and ctx.budget >= 230
            and can_buy_here(robot, ctx)
        ):
            p.update(shells(robot, ctx, 20, 210))
        return p
    # Loading is done at the protected supply station. Do not expose the
    # third core to a live firing line. Bound the delay by the remaining
    # drive and assembly time before level three opens.
    if not memo.get("payload") and ctx.state["command"].get("rush") and ctx.time < 71:
        # Remember a live firing lane briefly after losing the visual contact.
        for foe in ctx.obs["enemies"]:
            if not foe["alive"] or foe["role"] not in ("sentry", "infantry") or foe.get("tipped"):
                continue
            x, y = local_point(ctx.team, (foe["x"], foe["y"]))
            if x < 15.0 and y > 5.0:
                memo["danger"] = ctx.time
                break
        if (
            ctx.time - memo.get("danger", -99) < 2
            or ctx.time < 52
            and not (ctx.depleted and not ctx.counter)
            and (not ctx.contained or not ctx.covered or len(ctx.ready) < 2)
        ):
            return {"brake": True, "move": (0.0, 0.0)}
    memo["payload"] = True
    level = 1 if not done else 2 if 2 not in done else 3
    goal = assembly_work_point(robot, ctx.arena)
    if active:
        # A side impact can wedge the nose against the plinth. Release
        # forward pressure until the chassis slides back onto the normal.
        frame = ctx.arena["assembly_frames"][ctx.team]
        dx, dy = robot["x"] - frame["origin"][0], robot["y"] - frame["origin"][1]
        tx, ty = frame["y_axis"]
        if abs(dx * tx + dy * ty) > 0.14:
            memo["recenter"] = ctx.time + 0.7
        recenter = ctx.time < memo.get("recenter", 0)
        order = socket_position(robot, ctx, recenter=recenter)
        if recenter:
            memo.pop("skew", None)
        elif (
            finishing
            and core.get("blocked_reason") == "arm_out_of_reach"
            and ctx.time - memo["changed"] > 4
            and ctx.time - memo.get("adjusted", -99) > 4
        ):
            # Recheck the pose after each change of operation. In particular
            # a yaw that clears a side-facing socket can bind on the flip.
            memo["skew"] = 0.0 if memo.get("skew") else -0.35
            memo["adjusted"] = ctx.time
        # Keep the gripper engaged. On the 2712 the primary mast sits
        # to the right of centre, so yaw can change the reach without
        # backing off the narrow platform or sliding the core sideways.
        if (
            core["stage"] == "inserting"
            and core.get("blocked_reason") == "arm_out_of_reach"
            and core["difficulty"] >= 2
            and "skew" not in memo
            and not recenter
        ):
            reach, wrist = robot["arm_joints"][2:4]
            settled = ctx.time - max(memo["changed"], core.get("ready_at") or 0.0)
            error = (core.get("alignment") or {}).get("position_error_m", 0.0)
            tolerance = (core.get("requirements") or {}).get("tip_tolerance_m", 0.015)
            if abs(wrist) > 1.68 and ctx.time - memo["changed"] > 3.2:
                # A side-facing socket can exhaust the wrist's yaw range.
                memo["skew"] = math.pi / 2 if wrist < 0 else -math.pi / 3
            elif settled > 1.15 and reach <= 0.181 and abs(wrist) < 1.68 and error > tolerance:
                # The telescope cannot retract past 180 mm. A single
                # clockwise turn gives it clearance to insert or flip the core.
                memo["skew"] = wrap(robot["heading"] - order["heading"] - 0.35)
            if "skew" in memo:
                memo["adjusted"] = ctx.time
        if memo.get("skew"):
            order["heading"] = order["aim"] = wrap(order["heading"] + memo["skew"])
        target = (core.get("cores") or [core])[0].get("target_rotation", 0.0)
        order.update(
            assembly_insert=True,
            assembly_lift=True,
            assembly_flip=True,
            assembly_rotate=target,
            # Asking early locks out confirmation for another second.
            assembly_confirm=not finishing
            or (
                core.get("operation") == "verifying"
                and core.get("confirm_progress_s", 0) + 0.1 >= core["requirements"]["confirm_hold_s"]
            ),
        )
        return order
    if not payload:
        memo["returning"] = True
        return come_home(robot, ctx, memo)
    order = tech_route(robot, ctx, memo)
    if order:
        return order
    if distance(robot, goal) < 0.95:
        order = socket_position(robot, ctx)
        if (
            distance(robot, goal) < 0.2
            and ctx.time >= (level - 1) * 60
            and core.get("repeat_cooldown_s", 0.0) <= 0.01
        ):
            order["assembly"] = level
        return order
    return drive(robot, goal, ctx.obs, ctx.memory, 0.1)


def refit(robot, ctx):
    """Fit early under full cover, or on a later quiet base window.
    Abort immediately on a breach. The loaded round still needs the time unlock."""
    memo = ctx.state.setdefault("refit", {})
    launcher = robot.get("launcher")
    healthy = robot["hp"] > 0.62 * robot["max_hp"] and not robot.get("weak")
    safe = (
        ctx.controls(ctx.base)
        and not ctx.divers
        and ctx.enemy not in ctx.active[ctx.base]
        and (ctx.controls(ctx.home) or ctx.depleted or ctx.time > 145.0)
        and ctx.time - robot.get("last_damage_time", -99) > 8.0
    )
    first_window = 45.0
    if (
        not memo.get("phase")
        and first_window < ctx.time
        and ctx.remaining > 14.0
        and ctx.time >= memo.get("retry", 0)
        and healthy
        and safe
    ):
        if (
            launcher in ("locked", "unlocked")
            and at_anchor(robot, ctx)
            and (ctx.open or ctx.contained or ctx.time > 145.0)
        ):
            memo.update(phase="out", since=ctx.time)
    if not memo.get("phase"):
        return None
    bench = workbench_point(robot, ctx.arena)
    if (
        ctx.divers
        or not healthy
        or ctx.enemy in ctx.active[ctx.base]
        or launcher in ("fitted", "installed")
        or ctx.time - memo["since"] > 19.0
    ):
        memo["phase"] = "back"
    if ctx.time - memo["since"] > 31.0:
        memo.update(phase=None, retry=ctx.time + 50.0)
        return None
    if memo["phase"] == "back":
        post = world_point(ctx, (1.05, 7.5))
        if distance(robot, post) < 0.2:
            memo.update(phase=None, retry=ctx.time + 50.0)
            return None
        return chassis_line(robot, ctx, post)
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if x > 1.40 and y < 8.85:
        via = (1.02, 5.92) if y < 6.60 and x < 3.5 else (3.9, 8.97)
        return chassis_line(robot, ctx, world_point(ctx, via))
    result = chassis_line(robot, ctx, bench)
    if distance(robot, bench) < 0.25:
        result.update(move=(0.0, 0.0), brake=True, install_launcher=True)
    return result


def heavy_sortie(robot, ctx):
    """Support the highlands from a flank with a short route back to base."""
    if robot.get("launcher") not in ("installed", "fitted") or robot.get("weak"):
        ctx.state.pop("heavy_sortie", None)
        return None
    memo = ctx.state.setdefault("heavy_sortie", {})
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    now = ctx.time
    armed = 3 in ctx.economy.get("completed_difficulties", ()) or now >= ctx.economy.get(
        "launcher_unlock_s", 300.0
    )
    contacts = [
        local_point(ctx.team, (e["x"], e["y"]))
        for e in ctx.obs["enemies"]
        if e["alive"] and e["role"] != "aerial" and not e.get("invulnerable")
    ]
    breach = (
        ctx.enemy in ctx.active[ctx.base]
        or not ctx.controls(ctx.base)
        or any(ex < 5.8 and abs(ey - 7.5) < 4.8 for ex, ey in contacts)
    )
    healthy = robot["hp"] / robot["max_hp"]
    if not breach and not ctx.divers and healthy > 0.62:
        ctx.state.pop("guard_cover", None)
    central = [p for p in contacts if p[0] < 18.0]
    pressure = ctx.enemy_base_vulnerable() or central or ctx.enemy in ctx.active[ctx.home]
    if not memo.get("phase"):
        if (
            not armed
            or breach
            or not pressure
            or healthy < 0.62
            or robot["ammo"] < 2
            or now < memo.get("retry", 0)
            or ctx.remaining < 8
            or not 3.55 <= x <= 4.55
        ):
            return None
        # With a clear firing line, buy a second salvo while still in contact.
        if (
            robot["ammo"] <= 5
            and can_buy_here(robot, ctx)
            and ctx.budget >= 220
            and ctx.economy.get("purchased_42", 0) <= 95
        ):
            ctx.budget -= 50
            return {"buy_ammo": {"amount": 5, "remote": False}, "brake": True}
        lane = 9.25 if y > 8.6 or central and min(central)[1] > 7.5 else 5.65
        memo.update(phase="out", lane=lane, departed=now, contact=now)
        ctx.state.pop("guard_cover", None)
    if pressure:
        memo["contact"] = now
    if memo["phase"] == "out" and (
        breach
        or healthy < 0.48
        or robot["ammo"] == 0
        or ctx.remaining < 4
        or now - memo["contact"] > 3.0
        or now - memo["departed"] > 24.0
        and not ctx.open
    ):
        memo.update(phase="return")
    if memo["phase"] == "return" and at_anchor(robot, ctx):
        memo.clear()
        memo["retry"] = now + 3.0
        return None
    lane = memo["lane"]
    returning = memo["phase"] == "return"
    if x < 5.0 and returning:
        goal = (3.85, 7.55)
    elif x < 5.0 and abs(y - lane) > 0.35:
        goal = (4.35, lane)
    else:
        goal = (4.5, lane) if returning else (8.55, lane)
    fields = allocate_resources(robot, ctx)
    fields.update(chassis_line(robot, ctx, world_point(ctx, goal), cap=2.55))
    shot = None
    # The 42 mm round reaches the exposed upper base plate from this line.
    # Settle after braking, then align to the real muzzle rather than the hull.
    if not returning and x > 7.6 and math.hypot(robot["vx"], robot["vy"]) < 0.16:
        shot = artillery(robot, ctx, memo)
    if not returning and "bearing" in memo:
        fields["heading"] = memo["bearing"]
    fields.update(shot or weapon(robot, ctx, reach=11.0))
    return fields


def commissioned(robot, ctx):
    """The workbench enables aiming. Shooting also requires the referee's release."""
    return robot.get("launcher") in ("fitted", "installed") and (
        3 in ctx.economy.get("completed_difficulties", ())
        or ctx.time >= ctx.economy.get("launcher_unlock_s", 300.0)
    )


def shells(robot, ctx, count, reserve=0):
    """Reserve 42 mm purchases in the same purse used for infantry and paid returns."""
    local = can_buy_here(robot, ctx)
    if robot.get("pending_ammo") or robot.get("weak") or not local and not disengaged(robot, ctx.time):
        return {}
    batch, price = (1, 10) if local else (10, 150)
    allowance = min(count - robot["ammo"], 100 - ctx.economy.get("purchased_42", 0))
    packs = min(allowance // batch, int((ctx.budget - reserve) // price))
    if packs <= 0:
        return {}
    ctx.budget -= packs * price
    return {"buy_ammo": {"amount": batch * packs, "remote": not local}}


def breach_shot(robot, ctx):
    """Break full protection by destroying the enemy outpost. The rotor
    can still be turning if the aircraft were downed or the pilot took over."""
    if (
        ctx.open
        or not ctx.controls(ctx.front, ctx.enemy, full=True)
        or not robot["ammo"]
        or robot.get("weak")
    ):
        return None
    post = ctx.obs["outposts"][ctx.enemy]
    if (
        post["hp"] <= 0
        or post.get("owner", ctx.enemy) != ctx.enemy
        or (not post.get("rotation_stopped") and not ctx.spin)
    ):
        return None
    heavy = robot["role"] == "heavy"
    opening = not heavy and ctx.time < 6
    if not opening and (not robot.get("grounded", True) or math.hypot(robot["vx"], robot["vy"]) > 0.25):
        return None
    if heavy and not commissioned(robot, ctx):
        return None
    target = dict(post, kind="outpost")
    if ctx.spin:
        # Predict the plate normal at impact. All three modules have different heights.
        dx, dy = robot["x"] - post["x"], robot["y"] - post["y"]
        gap = math.hypot(dx, dy)
        flight = max(0.0, gap - 0.2965 - robot.get("muzzle_reach_m", 0.22)) / muzzle_speed(robot)
        advance = ctx.spin * (flight * (1 + 0.006 * gap) + 0.025)
        if opening:
            travel = flight * (1 + 0.011 * gap) + 0.032
            now = ctx.time
            ramp = min(travel, max(0, 5 - now))
            advance = math.copysign(0.8 * math.pi, ctx.spin) * (ramp * (now + 0.5 * ramp) / 5 + travel - ramp)
        c, s = math.cos(advance), math.sin(advance)
        best = 0.69 * gap
        found = None
        for plate in post.get("armor_plates", ()):
            nx, ny, _ = plate["normal"]
            x, y = c * nx - s * ny, s * nx + c * ny
            if x * dx + y * dy > best:
                best = x * dx + y * dy
                radius = math.dist(plate["center"][:2], (post["x"], post["y"]))
                found = dict(x=post["x"] + radius * x, y=post["y"] + radius * y, aim_z=plate["center"][2])
        if not found:
            return None
        target = found
    x, y, _ = _aim_target(robot, target)
    gap = math.hypot(x - robot["x"], y - robot["y"])
    if gap < 1.25 or gap > 17.0 or not clear_shot(robot, target, ctx):
        return None
    solution = trajectory_solution(robot, target)
    if solution is None:
        return None
    aim, up = solution
    yaw, pitch = barrel_angles(robot)
    limit = min(0.016, 0.045 / gap)
    if ctx.spin:
        limit += min(0.02, 0.08 * abs(ctx.spin) * 0.2965 / gap)
    aligned = abs(wrap(aim - yaw)) < limit and abs(up - pitch) < limit
    if opening:
        aligned = abs(wrap(aim - yaw)) < 0.065 and abs(up - pitch) < 0.032
    ready = can_fire(robot)
    if not heavy:
        ready = ready and (
            robot.get("posture_enhanced")
            and robot.get("posture") == "attack"
            or robot["heat"] + 20 <= robot["max_heat"]
        )
    return {
        "aim": wrap(aim),
        "pitch": up,
        "fire": aligned
        and (ready or heavy and robot.get("launcher") == "fitted")
        and not robot.get("launcher_interlock", False),
    }


def artillery(robot, ctx, memo):
    """Track the live plate, including the upper target on a closed shell."""
    if not ctx.open:
        return breach_shot(robot, ctx)
    if not commissioned(robot, ctx) or not robot["ammo"]:
        return None
    base = dict(ctx.obs["bases"][ctx.enemy], kind="base")
    if not clear_shot(robot, base, ctx, base_plate=True):
        return None
    solution = trajectory_solution(robot, base)
    if solution is None:
        return None
    aim, pitch = solution
    a, p = barrel_angles(robot)
    yaw_error = abs(wrap(aim - a))
    if robot.get("launcher_interlock") and yaw_error > 0.15 and "bearing" not in memo:
        # Bring the gun past the shoulder of the loaded arm, without overriding the interlock.
        memo["bearing"] = wrap(aim - math.copysign(1.7, wrap(robot["aim"] - robot["heading"])))
    aligned = yaw_error < 0.006 and abs(pitch - p) < 0.006 and math.hypot(robot["vx"], robot["vy"]) < 0.16
    ready = can_fire(robot) or (robot["launcher"] == "fitted" and not robot.get("overheated"))
    shot = {
        "aim": wrap(aim),
        "pitch": pitch,
        "fire": aligned and ready and not robot.get("launcher_interlock"),
    }
    if "bearing" in memo:
        shot["heading"] = memo["bearing"]
    return shot


def battery(robot, ctx):
    """The 2712 can cover the base over the central deck. If the gate closes,
    help occupy the far card instead of waiting in the spawn area for a target."""
    memo = ctx.state.setdefault("battery", {})
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    now = ctx.time
    if not memo:
        memo.update(
            phase="socket" if ctx.team + "_assembly" in robot.get("last_raw_zones", ()) else "clear",
            since=now,
        )
    if memo["phase"] == "socket":
        # Infantry hits cannot stand in for evidence that this gun has a shot.
        if robot["damage"] > memo.get("damage", robot["damage"]):
            memo["since"] = now
        memo["damage"] = robot["damage"]
        if ctx.open:
            memo.pop("closed", None)
        else:
            memo.setdefault("closed", now)
        if now - memo["since"] < 6 and now - memo.get("closed", now) < (
            5.8 if ctx.obs["outposts"][ctx.enemy]["hp"] > 0 else 2.8
        ):
            fields = chassis_line(robot, ctx, world_point(ctx, (13.50, 6.98)))
            if robot["ammo"] < 11:
                fields.update(shells(robot, ctx, robot["ammo"] + 20))
            shot = artillery(robot, ctx, memo)
            if shot:
                fields.update(shot)
            return fields
        memo.update(phase="clear", since=now)
        memo.pop("bearing", None)
    if memo["phase"] == "clear":
        if x > 12.78 and y > 6.5 and now - memo["since"] < 3.5:
            return chassis_line(robot, ctx, world_point(ctx, (12.4, 6.1)))
        memo.update(phase="fire", since=now)
    if not ctx.open or not commissioned(robot, ctx):
        memo.setdefault("closed", now)
    else:
        memo.pop("closed", None)
    if robot["damage"] > memo.get("damage", robot["damage"]):
        memo.pop("obstructed", None)
    memo["damage"] = robot["damage"]
    phase = memo["phase"]
    if phase == "fire" and (
        now - memo.get("closed", now) > 3.8 or now - memo.get("obstructed", now) > 3.3 or x > 14.6
    ):
        memo.update(phase="advance", since=now)
        memo.pop("bearing", None)
        memo.pop("obstructed", None)
    if memo["phase"] == "advance" and x > 15.85:
        memo.update(phase="hold", since=now)
    if now - memo["since"] > 7.5 and memo["phase"] == "advance":
        memo.update(phase="fire", since=now)
        memo.pop("closed", None)
    if memo["phase"] == "advance":
        goal = (14.8, 5.35) if x < 14.35 else (16.4, 5.88)
    elif memo["phase"] == "hold":
        goal = (17.12, 6.62)
        if not ctx.open and ctx.obs["zones"].get(ctx.enemy + "_central", {}).get("owner") == ctx.enemy:
            goal = (16.79, 4.27)
        if now - memo.get("obstructed", now) > 2.6:
            memo["alternate"] = not memo.get("alternate")
            memo.pop("obstructed", None)
            memo.pop("bearing", None)
        if memo.get("alternate") and ctx.open:
            goal = (17.27, 7.95)
    else:
        goal = (11.45, 5.86)
    fields = chassis_line(robot, ctx, world_point(ctx, goal), cap=2.2)
    if robot["ammo"] < 11:
        fields.update(shells(robot, ctx, robot["ammo"] + 20))
    fields.update(allocate_resources(robot, ctx))
    if not commissioned(robot, ctx) or not robot["ammo"]:
        return fields
    if ctx.open or ctx.obs["outposts"][ctx.enemy]["hp"] > 0:
        shot = artillery(robot, ctx, memo)
        if math.dist((x, y), goal) < 0.32 and (
            shot is None
            or robot.get("launcher_interlock")
            or can_fire(robot)
            or robot["launcher"] == "fitted"
        ):
            memo.setdefault("obstructed", now)
        if shot:
            fields.update(shot)
            return fields
    # Reserve the salvo for the base. A shot at a defender is justified to
    # remove a card holder or stop immediate damage, not a distant chase.
    if not ctx.open and ctx.enemy in ctx.active[ctx.front]:
        fields.update(weapon(robot, ctx, reach=6.0))
    elif not ctx.open and ctx.time - robot.get("last_damage_time", -99) < 1.3:
        fields.update(weapon(robot, ctx, reach=3.5))
    return fields


def stage_gun(robot, ctx):
    """An incomplete assembly need not strand the heavy until the timer expires.
    Cross the road when the gate is safe, occupy the far card if it is vacant,
    and arrive with a salvo instead of departing only at the unlock signal."""
    if robot.get("launcher") not in ("fitted", "installed") or robot.get("weak"):
        ctx.state.pop("stage", None)
        return None
    route = ctx.state.get("stage")
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if not route:
        if commissioned(robot, ctx) or not ctx.state.get("production", {}).get("back"):
            return None
        if ctx.home_breach or ctx.counter or not (ctx.contained or ctx.depleted or ctx.open):
            return None
        if not at_anchor(robot, ctx) or robot["hp"] < 0.58 * robot["max_hp"]:
            return None
        route = ctx.state["stage"] = {"since": ctx.time, "start": x < 2.4}
    if ctx.time - route["since"] > 44 or route.get("returning"):
        ctx.state.pop("stage", None)
        return None
    if route.get("start") and y < 9.6:
        order = chassis_line(robot, ctx, world_point(ctx, (1.25, 10.1)))
    else:
        route["start"] = False
        order = tech_route(robot, ctx, route) or chassis_line(robot, ctx, world_point(ctx, (11.45, 5.86)))
    if can_buy_here(robot, ctx):
        order.update(shells(robot, ctx, 25, 60))
    return order


def field_service(robot, ctx):
    """A weak heavy cannot fit, capture or fire. Retrace the ramps into the
    supply zone; do not wait for an escort on the shielded side of the base."""
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    weak = robot.get("weak")
    dock = ctx.team + "_supply" in robot.get("last_raw_zones", ())
    repairing = ctx.state.get("service")
    if not repairing:
        if weak and robot["hp"] >= 0.9 * robot["max_hp"] and robot.get("shield", 0) <= 3.1:
            return {"brake": True, "move": (0, 0), "fire": False}
        if not weak and (
            x > 5.6 or robot["hp"] >= 0.63 * robot["max_hp"] or ctx.home_breach and robot["ammo"]
        ):
            return None
        path = service_route(x, y)
        repairing = ctx.state["service"] = {"path": path, "last": ctx.time}
        for key in ("heavy_sortie", "stage", "guard_cover", "guard_recover", "battery"):
            ctx.state.pop(key, None)
    if dock and not weak and robot["hp"] >= 0.84 * robot["max_hp"]:
        ctx.state.pop("service", None)
        return None
    path = repairing["path"]
    while len(path) > 1 and math.dist((x, y), path[0]) < 0.3:
        path.pop(0)
        repairing["last"] = ctx.time
    if ctx.time - repairing["last"] > 6 and not dock:
        fields = go_to(robot, world_point(ctx, path[0]), ctx, 0.2)
        if ctx.time - repairing["last"] > 10:
            ctx.state.pop("service", None)
    else:
        fields = chassis_line(robot, ctx, world_point(ctx, path[0]), cap=2.4)
    if dock and not weak and commissioned(robot, ctx):
        fields.update(shells(robot, ctx, 32))
    return fields


def fire_from_transit(robot, ctx):
    """An unlocked 42 mm can already have a clear arc above the road.
    Do not insist on touching the friendly base before taking that shot."""
    if (
        not commissioned(robot, ctx)
        or robot.get("weak")
        or robot.get("tipped")
        or not robot.get("grounded", True)
    ):
        return None
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if not 7.55 < x < 23 or ctx.home_breach and x < 10:
        return None
    # The central battery and the short sortie manage their own firing positions.
    if 9.6 < x < 19.6 and 3.4 < y < 10.7 or ctx.state.get("heavy_sortie", {}).get("phase") == "return":
        return None
    memo = ctx.state.setdefault("road_fire", {})
    if ctx.time < memo.get("move_until", 0):
        return None
    if robot["damage"] > memo.get("last_damage", 0) or ctx.time - memo.get("last", -5) > 1.0:
        memo.update(last_damage=robot["damage"], since=ctx.time)
    memo["last"] = ctx.time
    shot = artillery(robot, ctx, memo)
    if shot is None:
        memo.pop("last", None)
        return None
    if ctx.time - memo["since"] > 4.0:
        memo.update(move_until=ctx.time + 3.0)
        memo.pop("bearing", None)
        return None
    return {**shot, "brake": True, "move": (0.0, 0.0), "power": 180}


def heavy_orders(robot, ctx):
    do = production(robot, ctx)
    if do is not None:
        if robot.get("launcher") == "fitted":
            # Park the muzzle behind the work envelope until the gripper releases the core.
            do.update(aim=wrap(do.get("heading", robot["heading"]) + math.pi), pitch=0.0)
            if ctx.time > 80 and robot["ammo"] < 24:
                do.update(shells(robot, ctx, 30, 70 if ctx.time < 115 else 0))
        return do
    shot = fire_from_transit(robot, ctx)
    if shot is not None:
        return shot
    maintenance = field_service(robot, ctx)
    if maintenance is not None:
        return maintenance
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if (
        robot.get("launcher") in ("fitted", "installed")
        and 9.6 < x < 19.6
        and 3.4 < y < 10.7
        and not robot.get("weak")
    ):
        ctx.state.pop("stage", None)
        return battery(robot, ctx)
    ctx.state.pop("battery", None)
    task = refit(robot, ctx)
    if task is not None:
        return task
    if commissioned(robot, ctx) and y > 9.2 and x < 4.35 and not ctx.home_breach:
        fields = chassis_line(robot, ctx, world_point(ctx, (2.8, 10.67) if y > 11.1 else (4.05, 8.98)))
        if can_buy_here(robot, ctx):
            fields.update(shells(robot, ctx, 32))
        return fields
    staging = stage_gun(robot, ctx)
    if staging is not None:
        return staging
    attack = heavy_sortie(robot, ctx)
    if attack is not None:
        return attack
    fields = anchor(robot, ctx)
    if ctx.time < 25 or robot.get("weak"):
        return fields
    memory = ctx.state.setdefault("guard_cover", {})
    base = ctx.obs["bases"][ctx.team]
    on_card = robot["id"] in ctx.obs["zones"].get(f"{ctx.team}_base", {}).get("occupants", [])
    relief = any(
        r["slot"] != robot["slot"]
        and r["alive"]
        and not r.get("weak")
        and r["id"] in ctx.obs["zones"].get(f"{ctx.team}_base", {}).get("occupants", [])
        for r in ctx.obs["robots"]
    )
    if ctx.state.get("guard_recover") and relief:
        return fields
    if not on_card and (not memory or distance(robot, (base["x"], base["y"])) > 4.0):
        return fields
    threats = [
        e
        for e in ctx.obs["enemies"]
        if e["alive"]
        and not e.get("invulnerable")
        and e.get("role") != "aerial"
        and distance(e, (base["x"], base["y"])) < 9.0
    ]
    points = [
        world_point(ctx, p)
        for p in (
            (1.05, 7.5),
            (1.05, 8.8),
            (2.4, 8.8),
            (3.85, 8.8),
            (3.85, 7.5),
            (3.85, 6.2),
            (2.4, 6.2),
            (1.05, 6.2),
        )
    ]
    body = min(
        (w for w in ctx.arena["forbidden"] if w["kind"] == "base"),
        key=lambda w: math.hypot(w["x"] + w["w"] / 2 - base["x"], w["y"] + w["h"] / 2 - base["y"]),
    )

    def risk(point):
        return sum(
            (0.015 if base_body_blocks((e["x"], e["y"]), point, body) else 1.0) / max(0.6, distance(e, point))
            for e in threats
        )

    closest = min(range(len(points)), key=lambda i: distance(robot, points[i]))
    recent = ctx.time - robot.get("last_damage_time", -99) < 2.5
    exposed = risk((robot["x"], robot["y"])) > min(risk(p) for p in points) + 0.08
    if "target" not in memory and not (exposed or recent and robot["hp"] < robot["max_hp"] * 0.85):
        return fields
    if threats:
        desired = min((0, 2, 4, 6), key=lambda i: risk(points[i]) + 0.006 * distance(robot, points[i]))
        old = memory.get("target", desired)
        if "target" not in memory or risk(points[old]) > risk(points[desired]) + 0.08:
            memory.update(target=desired, since=ctx.time, until=ctx.time + 8.0)
    elif recent and robot["hp"] < robot["max_hp"] * 0.9:
        # A close attacker can be outside every camera. React to our own
        # damage telemetry without assuming a hidden opponent position.
        if "target" not in memory or ctx.time > memory.get("until", 0):
            memory.update(
                target=max((0, 2, 4, 6), key=lambda i: distance(robot, points[i])),
                since=ctx.time,
                until=ctx.time + 8.0,
            )
    if "target" not in memory:
        return fields
    desired = memory["target"]
    if memory.get("route_target") != desired:
        clockwise = (desired - closest) % len(points)
        counter = (closest - desired) % len(points)
        direction = 1 if clockwise <= counter else -1
        route = []
        index = closest
        if distance(robot, points[index]) > 0.25:
            route.append(index)
        while index != desired:
            index = (index + direction) % len(points)
            route.append(index)
        memory.update(route_target=desired, route=route, heading=robot["heading"])
    route = memory["route"]
    while route and distance(robot, points[route[0]]) < 0.18:
        route.pop(0)
    goal = points[route[0]] if route else points[desired]
    dx, dy = goal[0] - robot["x"], goal[1] - robot["y"]
    gap = math.hypot(dx, dy)
    if gap < 0.15:
        fields.update(move=(0, 0), brake=True)
    else:
        speed = min(1.8, gap * 3.0) / robot["speed_reference_mps"]
        fields.update(
            move=(dx / gap * speed, dy / gap * speed), heading=memory["heading"], brake=True, power=200
        )

    return fields


# Aircraft launch and rotating armour

DASH_STANDOFF = 0.45  # hold this far outside the armor ring, then dash
DASH_TIME = 0.32  # seconds from the hold point to the plate
DASH_TOLERANCE = 0.13  # radians of lead error accepted when launching a dash


def rotor_intercept(drone, tower, now, eta):
    """The rotor ramps up linearly for five seconds. The opening wave
    arrives inside that ramp, so integrate spin over the time still to fly."""
    cx, cy = tower["x"], tower["y"]
    rotation = math.copysign(0.8 * math.pi, tower["spin"])
    turn = rotation * eta * (now + eta / 2) / 5
    bearing = math.atan2(drone["y"] - cy, drone["x"] - cx)
    choices = []
    for plate in tower["armor_plates"]:
        nx, ny, _ = plate["normal"]
        angle = math.atan2(ny, nx) + turn
        choices.append((abs(wrap(angle - bearing)), angle, plate))
    _, normal, plate = min(choices)
    x = cx + 0.335 * math.cos(normal)
    y = cy + 0.335 * math.sin(normal)
    z = plate["center"][2]
    return x, y, z


def opening_ram(d, target, ctx):
    """Clear the gantry sideways, then fly directly into the moving plate.
    Set separate arrival times, beyond the 200 ms lock on repeat impacts."""
    now = ctx.time
    if target["kind"] != "outpost" or d["strikes"] or now > 3.31 or not target["spin"]:
        return
    sign = 1 if ctx.team == "red" else -1
    if now < 0.8:
        return {"move": [-0.7 * sign, -0.7 * sign, 0]}
    # The 2763's third bay is closest to the enemy outpost.
    arrival = {3: 2.74, 1: 3.0, 2: 3.24}.get(d["index"])
    if arrival is None:
        return None
    eta = max(0.04, arrival - now)
    x, y, z = rotor_intercept(d, target, now, eta)
    if eta < 0.13:
        dx, dy = x - d["x"], y - d["y"]
        scale = math.hypot(dx, dy) or 1
        vx, vy = dx / scale, dy / scale
    else:
        # Lead with the current velocity while the rotors spool up.
        lag = 0.24 * (1 - math.exp(-4.17 * eta))
        vx = (x - d["x"] - d["vx"] * lag) / (eta - lag)
        vy = (y - d["y"] - d["vy"] * lag) / (eta - lag)
        scale = max(5.3, math.hypot(vx, vy))
        vx, vy = vx / scale, vy / scale
    # Hold altitude over the hangar roof. Start the descent only once
    # clear and aim high to account for downward momentum.
    vz = max(-0.55, min(0.55, (z + 0.07 - d["z"]) / (2 * max(0.15, eta - 0.23)))) if now >= 1.45 else -0.08
    return {"move": [vx, vy, vz]}


def dive_base(d, target, ctx, m):
    """Reserve the front plate for the sentry. Keep each drone on a side
    plate even if another aircraft drops out of the formation."""
    plates = [p for p in target["armor_plates"] if p["face"] in (4, 5)]
    if not plates:
        return
    plate = plates[(d["index"] - 1) % len(plates)]
    cx, cy, cz = plate["center"]
    nx, ny, _ = plate["normal"]
    dx, dy = d["x"] - cx, d["y"] - cy
    radial = nx * dx + ny * dy
    side = nx * dy - ny * dx
    vr = nx * d["vx"] + ny * d["vy"]
    vs = nx * d["vy"] - ny * d["vx"]
    if abs(side) > 1 or radial < -0.01:
        return {"goto": [cx + nx * 0.64, cy + ny * 0.64, cz]}
    # Predict drift to the plate under about 6 m/s² of closing acceleration.
    # A bounce ends the run immediately, leaving room for another approach.
    eta = (vr + math.sqrt(max(0, vr * vr + 12 * (radial - 0.05)))) / 6
    if 0.19 < radial < 0.75 and abs(side + vs * eta) < 0.078 and abs(cz - d["z"]) < 0.06:
        m["dive"] = (d["last_strike"], ctx.time + min(0.5, eta + 0.12))
    if "dive" in m and d["last_strike"] == m["dive"][0] and ctx.time < m["dive"][1]:
        return {"move": [-nx, -ny, 0]}
    return {"goto": [cx + nx * 0.46, cy + ny * 0.46, cz]}


def rebound(d, target, ctx, m):
    """Use a rebound for the next impact while the outpost still stands."""
    now = ctx.time
    if now < 2.5 or not d.get("strikes") and now < 3.28:
        return None
    if target["kind"] == "base":
        return dive_base(d, target, ctx, m)
    if now > 6.9:
        return None
    x, y, z = d["x"], d["y"], d["z"]
    vx, vy, vz = d["vx"], d["vy"], d["vz"]
    dx, dy = x - target["x"], y - target["y"]
    reach = math.hypot(dx, dy)
    impact = d["last_strike"]
    if m.get("attempt") and m["attempt"][0] == impact and m["attempt"][1] > now:
        return m["attempt"][2]
    # Integrate the velocity response across both the reduced-gain
    # recovery period and normal flight, then solve for the command that
    # reaches the plate with sufficient inward speed.
    for step in range(5, 33):
        t = step * 0.04
        soft = max(0, min(t, d["recover_until"] - now))
        a = math.exp(-1.2 * soft)
        b = math.exp(-4 * (t - soft))
        lag = (1 - a) / 1.2 + a * (1 - b) / 4
        ramp = min(t, max(0, 5 - now))
        advance = (
            math.copysign(0.8 * math.pi, target["spin"]) * (ramp * (now + 0.5 * ramp) / 5 + t - ramp)
            if target["spin"]
            else 0.0
        )
        for p in target["armor_plates"]:
            normal = math.atan2(p["normal"][1], p["normal"][0]) + advance
            nx, ny = math.cos(normal), math.sin(normal)
            if dx * nx + dy * ny < 0.18 * reach:
                continue
            gx, gy = 0.34 * nx, 0.34 * ny
            ux = (gx - dx - lag * vx) / (t - lag)
            uy = (gy - dy - lag * vy) / (t - lag)
            uz = (p["center"][2] - z - lag * vz) / (t - lag)
            size = math.hypot(ux, uy)
            if size > 6 or abs(uz) > 2.6:
                continue
            normal_speed = -((ux * nx + uy * ny) * (1 - a * b) + (vx * nx + vy * ny) * a * b)
            if normal_speed < 1.75:
                continue
            cmd = {"move": [ux / max(5.3, size), uy / max(5.3, size), max(-1, min(1, uz / 2))]}
            if t <= 0.36:
                m["attempt"] = (impact, now + t, cmd)
            return cmd
    if reach < 0.58:
        return {"move": [dx / max(0.1, reach), dy / max(0.1, reach), 0]}
    return {"move": [0, 0, 0]}


def aerial(robot, ctx):
    team = ctx.team
    memory = ctx.state.setdefault("aerial", {})
    hangar = ctx.arena["hangars"][team]
    commands = {}
    fleet = [d for d in drones(robot) if d["state"] != "disabled"]
    if not fleet:
        return {"drones": commands}
    target = aerial_target(ctx, memory)
    for k, d in enumerate(fleet):
        key = str(d["index"])
        if d["state"] == "down":
            commands[key] = {"launch": True} if target else {}
            continue
        if target is None or d["battery_wh"] < 0.5:
            if d["state"] != "docked":
                commands[key] = {"dock": True}
            continue
        if d["state"] == "docked":
            memory[d["id"]] = {"mode": "exit"}
            commands[key] = {"launch": True}
            continue
        m = memory.setdefault(d["id"], {"mode": "exit"})
        rush = None
        if target.get("armor_plates"):
            rush = opening_ram(d, target, ctx) or rebound(d, target, ctx, m)
        if rush:
            m["mode"] = "approach"
            commands[key] = rush
            continue
        if m["mode"] == "exit":
            exit_point = gantry_exit(hangar, target, ctx)
            if math.hypot(d["x"] - exit_point[0], d["y"] - exit_point[1]) > 0.2:
                commands[key] = {"goto": [exit_point[0], exit_point[1], 2.0]}
                continue
            m["mode"] = "approach"
        commands[key] = ram(d, target, k, len(fleet), ctx.time, memory, (hangar["x"], hangar["y"]))
    return {"drones": commands}


def aerial_target(ctx, memory):
    """Strike exposed outposts, then transfer the remaining aircraft to a vulnerable base."""
    obs = ctx.obs
    own = obs["outposts"][ctx.team]
    outpost = (
        dict(own, kind="outpost", site=ctx.team)
        if ctx.hold_lead and own["hp"] > 0 and own.get("owner", ctx.team) != ctx.team
        else ctx.hostile_outpost()
    )
    if ctx.open:
        return dict(obs["bases"][ctx.enemy], kind="base", spin=0.0)
    if outpost:
        track_spin(memory, outpost["site"], outpost, ctx.time)
        return dict(outpost, spin=memory.get("spin", {}).get(outpost["site"], 0.0))
    return None


def track_spin(memory, owner, outpost, now):
    last = memory.setdefault("rotation", {}).get(owner)
    if last and now > last[0] and not outpost.get("rotation_stopped"):
        memory.setdefault("spin", {})[owner] = wrap(outpost["rotation"] - last[1]) / (now - last[0])
    elif outpost.get("rotation_stopped"):
        memory.setdefault("spin", {})[owner] = 0.0
    memory["rotation"][owner] = [now, outpost["rotation"]]


def gantry_exit(hangar, target, ctx):
    """Leave the hangar sideways: its platform sits beside a rune-gantry post."""
    rune = ctx.arena["rune"]
    axis = (hangar["x"] - rune["x"], hangar["y"] - rune["y"])
    length = math.hypot(*axis) or 1
    side = (-axis[1] / length, axis[0] / length)
    toward = (target["x"] - hangar["x"], target["y"] - hangar["y"])
    if side[0] * toward[0] + side[1] * toward[1] < 0:
        side = (-side[0], -side[1])
    return (hangar["x"] + side[0] * 0.6, hangar["y"] + side[1] * 0.6)


def ram(d, target, k, n, now, memory, hangar):
    """Hold outside the armor of `target` at a fixed bearing; dash when a plate turns into
    line `DASH_TIME` ahead. Each robot takes its own plate and bearing."""
    plates = sorted(target.get("armor_plates", []), key=lambda p: p["face"])
    if not plates:
        return {"goto": [hangar[0], hangar[1], 2.0]}
    cx, cy = target["x"], target["y"]
    m = memory.setdefault(d["id"], {"mode": "approach"})
    if target["spin"] == 0:
        # Ground fire already occupies the forward module's impact interval.
        # Send aircraft around to the two upper side faces instead.
        if target["kind"] == "base":
            plates = [p for p in plates if p["face"] in (4, 5)] or plates
        plate = plates[k % len(plates)]
        bearing = math.atan2(plate["normal"][1], plate["normal"][0])
        radius = math.hypot(plate["center"][0] - cx, plate["center"][1] - cy)
        anchor = (
            plate["center"][0] - math.cos(bearing) * radius,
            plate["center"][1] - math.sin(bearing) * radius,
        )
    else:
        plate = plates[k % len(plates)]
        bearing = math.atan2(hangar[1] - cy, hangar[0] - cx) + (k - (n - 1) / 2) * 0.9
        radius = math.hypot(plate["center"][0] - cx, plate["center"][1] - cy)
        anchor = (cx, cy)
    hold = (
        anchor[0] + math.cos(bearing) * (radius + DASH_STANDOFF),
        anchor[1] + math.sin(bearing) * (radius + DASH_STANDOFF),
        plate["center"][2],
    )
    if m["mode"] == "dash" and now < m["until"]:
        return {"move": m["dir"]}
    if m["mode"] == "dash":
        m.update(mode="retreat", until=now + 0.4)
    if m["mode"] == "retreat" and now < m["until"]:
        return {"move": [math.cos(bearing), math.sin(bearing), 0]}
    m["mode"] = "approach"
    if math.hypot(d["x"] - anchor[0], d["y"] - anchor[1]) < radius + 0.15:
        return {"move": [math.cos(bearing), math.sin(bearing), 0]}
    gap = math.dist((d["x"], d["y"], d["z"]), hold)
    if gap > 0.07 or math.hypot(d["vx"], d["vy"]) > 0.35:
        return {"goto": [round(v, 3) for v in hold]}
    facing = math.atan2(plate["normal"][1], plate["normal"][0]) + target["spin"] * DASH_TIME
    if abs(wrap(facing - bearing)) <= DASH_TOLERANCE:
        m.update(
            mode="dash",
            until=now + DASH_TIME + 0.15,
            dir=[-math.cos(bearing), -math.sin(bearing), round((plate["center"][2] - d["z"]) * 3, 3)],
        )
        return {"move": m["dir"]}
    return {"goto": [round(v, 3) for v in hold]}


# Infantry and sentry assignments


# Mobile highland support and coordinated base attacks


def wing_goal(robot, ctx):
    """The rear 305 crosses the highland along the clear lane above the rune.
    Commit while a firing window is open and leave enough time to turn back."""
    now = ctx.time
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    memo = ctx.state.setdefault("wing", {})
    if x < 9.85 or y < 3.5 or y > 11.7 or robot.get("weak"):
        memo.clear()
        return None
    rune = ctx.obs["runes"][ctx.team]
    buff = rune["status"] == "active"
    if now < 12 and any(
        e["alive"] and e["role"] in ("sentry", "infantry") and distance(e, world_point(ctx, (10.8, 9))) < 5
        for e in ctx.obs["enemies"]
    ):
        return world_point(ctx, (10.72, 6.0))
    pressure = ctx.enemy in ctx.active[ctx.home]
    cover = any(r["slot"] != 4 and on_outpost_card(r, ctx.team, ctx) for r in ctx.ready.values())
    hostiles = [
        local_point(ctx.team, (e["x"], e["y"]))
        for e in ctx.obs["enemies"]
        if e["alive"] and e["role"] != "aerial" and not e.get("invulnerable")
    ]
    # An opposing driver about to enter our card takes precedence over
    # chasing damaged units on the far side.
    breach = any(a < 12.3 and 4.0 < b < 11.0 for a, b in hostiles)
    returning = (
        pressure
        or breach
        or ctx.enemy in ctx.active[ctx.base]
        or robot["ammo"] < 14
        or robot["hp"] < robot["max_hp"] * 0.42
        or ctx.remaining < 7
        and ctx.hold_lead
    )
    target = any(12.3 <= a <= 22.0 and 2.0 < b < 13.0 for a, b in hostiles)
    front_needs_help = ctx.enemy in ctx.active[ctx.front] or not ctx.controls(ctx.front)
    support = any(
        r["slot"] != 4 and local_point(ctx.team, (r["x"], r["y"]))[0] > 13.8 for r in ctx.ready.values()
    )
    can_hold = ctx.controls(ctx.home, full=True) or cover or ctx.team in ctx.active[ctx.home]
    short_window = not cover and not ctx.controls(ctx.home, full=True)
    push = memo.get("since")
    if push is not None:
        if (
            returning
            or not can_hold
            or now - push > (3.1 if short_window else 17.0)
            or buff
            and rune.get("active_until", now + 6) - now < 3.0
            or not target
            and not front_needs_help
            and now - push > 6
        ):
            memo.clear()
            memo["rest"] = now + (4.0 if returning else 6.0)
            push = None
    if push is None and not returning and can_hold and now > memo.get("rest", 0.0):
        opportunity = front_needs_help or target or buff or support and ctx.enemy_base_vulnerable()
        if (
            opportunity
            and now >= 7
            and ctx.remaining > 7
            and on_outpost_card(robot, ctx.team, ctx)
            and robot["hp"] >= robot["max_hp"] * 0.58
            and robot["ammo"] >= 28
            and (not buff or rune.get("active_until", now + 10) > now + 6)
            and rune["status"] != "activating"
        ):
            memo["since"] = push = now
    if push is not None:
        if x < 13.25:
            return world_point(ctx, (13.85, 9.45))
        if front_needs_help and ctx.team not in ctx.active[ctx.front]:
            return world_point(ctx, (17.22, 8.85))
        return world_point(ctx, (16.86, 8.98 if support else 8.53))
    # Keep clear of the core mast on the way home.
    if x > 13.7 and y < 8.9:
        return world_point(ctx, (14.35, 9.45))
    if pressure and ctx.team not in ctx.active[ctx.home]:
        if ctx.obs["zones"].get(ctx.team + "_central", {}).get("owner") == ctx.enemy:
            return outpost_card_spot(ctx, ctx.team)
    return None


def raid_motion(robot, ctx):
    """Finish the existing flanking route on the base card, facing a plate."""
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if x < 23.1 or not 4.1 <= y <= 10.9:
        return None
    memory = ctx.state.setdefault("siege", {}).setdefault(str(robot["slot"]), {})
    if x < 25.6:
        face = 0
    elif abs(y - 7.5) > 0.32:
        face = -1 if y < 7.5 else 1
    else:
        face = memory.get("face") or -1
    if memory.get("face") != face or ctx.time - memory.get("seen", -10) > 1.0:
        memory.update(face=face, check=ctx.time, shift=0)
    memory["seen"] = ctx.time
    # Maintain the card while changing the firing angle if the base is
    # shielded, there is no ammunition or the last burst was obstructed.
    if ctx.time - memory["check"] > 2.8 or ctx.time < memory.get("blocked_until", 0):
        if not memory["shift"]:
            memory.update(shift=ctx.time + 1.65, side=-memory.get("side", 1))
    if memory["shift"] and ctx.time >= memory["shift"]:
        memory.update(shift=0, check=ctx.time)
    if face:
        if x > 26.72 and abs(y - 7.5) < 1.1:
            goal = (26.97, 7.5 + face * 1.27)
        else:
            goal = (26.4, 7.5 + face * 1.47)
        if memory["shift"]:
            goal = (26.96, 7.5 + face * 1.07)
    else:
        goal = (23.94, 7.5 + (memory["side"] * 0.61 if memory["shift"] else 0.0))
    return go_to(robot, world_point(ctx, goal), ctx, 0.09)


def base_fire(robot, ctx):
    """Prefer the vulnerable plate. Leave bodyguard duty to the two 305s."""
    if (
        robot["slot"] not in (3, 4, 7)
        or not robot["alive"]
        or robot.get("weak")
        or robot.get("tipped")
        or not ctx.enemy_base_vulnerable()
        or not robot.get("grounded", True)
    ):
        return None
    base = ctx.obs["bases"][ctx.enemy]
    radius = distance(robot, (base["x"], base["y"]))
    if not 1.12 < radius < 15.65 or (robot["slot"] != 7 and math.hypot(robot["vx"], robot["vy"]) > 0.4):
        return None
    if robot["ammo"] <= 0:
        return None
    if robot["slot"] == ctx.guard or (robot["slot"] == 4 and ctx.scan and not ctx.finish):
        return None
    # Once the sentry is heat-limited or down, fill the gaps ourselves.
    # Hold the first burst for a visible threat while the sentry is firing.
    if robot["role"] == "infantry":
        sentry = ctx.ready.get(7)
        burst_left = sentry and sentry["ammo"] and sentry.get("posture_enhanced_time", [0])[0] < 14.6
        if ctx.time < 8 or (burst_left and ctx.time < 25) or (ctx.base_lead < -600 and not ctx.finish):
            if ctx.under_fire and (robot["slot"] == 4 or ctx.barrage) and base["hp"] > 750:
                return None
            if robot["slot"] == 4 and ctx.counter and not ctx.finish and not ctx.surge:
                return None
            if not ctx.finish and any(
                e["role"] in ("sentry", "infantry")
                and e["alive"]
                and e.get("targetable", True)
                and not e.get("invulnerable")
                and 1.15 < distance(e, (robot["x"], robot["y"])) < 7.5
                and clear_shot(robot, e, ctx)
                for e in ctx.obs["enemies"]
            ):
                return None
    memo = ctx.state.setdefault("siege", {}).setdefault(str(robot["slot"]), {})
    if ctx.time < memo.get("blocked_until", 0):
        return None
    # A pellet striking a plate at a grazing angle cannot score. Aim just
    # above centre at close range to pass over the closed shell's upper lip.
    pivot = _rotate(robot.get("quaternion", (0, 0, 0, 1)), (0, 0, robot.get("muzzle_height_m", 0.47)))
    ox, oy, oz = robot["x"] + pivot[0], robot["y"] + pivot[1], robot.get("z", 0) + pivot[2]
    plate, best = None, 0.66
    for p in base.get("armor_plates", ()):
        if p.get("heavy_only"):
            continue
        px, py, pz = p["center"]
        nx, ny, nz = p["normal"]
        score = ((ox - px) * nx + (oy - py) * ny + (oz - pz) * nz) / max(
            0.1, math.dist((ox, oy, oz), p["center"])
        )
        if score > best:
            plate, best = p, score
    if not plate:
        return None
    tx, ty, tz = plate["center"]
    if radius < 2.55 and tz > base["z"] + 0.9:
        tz += 0.035
    point = {"x": tx, "y": ty, "aim_z": tz}
    if not clear_shot(robot, point, ctx, base_plate=True):
        return None
    gap = math.hypot(tx - ox, ty - oy)
    solution = trajectory_solution(robot, point)
    if not solution:
        return None
    yaw, pitch = barrel_angles(robot)
    aim, up = solution
    limit = min(0.021, 0.036 / max(gap, 0.1))
    # The world-stabilized turret can correct a small yaw error in the
    # physics step before release, even as the chassis rotates under it.
    turret = ctx.obs["robot_models"][str(robot["model_slot"])]
    slew = turret["turret_yaw_rate_rad_s"] / 120
    aligned = abs(wrap(aim - yaw)) < min(slew, 0.048) and abs(up - pitch) < max(limit, 0.01)
    unlimited = robot.get("posture") == "attack" and robot.get("posture_enhanced")
    fire = aligned and can_fire(robot) and (unlimited or robot["heat"] + 20 <= robot["max_heat"])
    if fire:
        memo["check"] = ctx.time
        last_hit = max(base.get("armor_hit_times") or [-100.0])
        shot = memo.get("shot", -100.0)
        if last_hit >= shot or ctx.time - shot > 1.5:
            memo["shot"] = ctx.time
        elif ctx.time - shot > max(1.0, gap / 20 + 0.35):
            memo.update(blocked_until=ctx.time + 1.45, shot=-100.0)
            return None
    return {"aim": wrap(aim), "pitch": up, "fire": fire}


def siege_station(robot, ctx):
    """Cover both sides of the highland. Keep a good firing line until
    the shield returns, the line is blocked or the sentry runs dry."""
    slot = robot["slot"]
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if not (9.85 < x < 21 and 3 < y < 10.9):
        return None
    # At the outer edge a charging sentry can pass below the barrel.
    # Cover it from the middle of the card, away from the north lane.
    if slot == 4 and 10.1 < x < 13 and ctx.time < 40 and not ctx.surge and robot["ammo"]:
        return go_to(robot, world_point(ctx, (10.77, 7.45)), ctx, 0.18)
    if slot == 3 and 12 < x < 16.75 and ctx.time < 6 and ctx.race and not ctx.surge:
        return {"move": (0, 0), "brake": True, "leg_height": 0.2}
    if slot == 7 and robot["ammo"]:
        blocked = ctx.state.get("siege", {}).get("7", {}).get("blocked_until", 0)
        if (
            10.35 < x < 17
            and ctx.time < 50
            and ctx.time >= blocked
            and (ctx.open or ctx.time < 5)
            # A paid revival can outlast the pressure window and the
            # rifle holding the far card. Keep an unobstructed shot here.
            and (
                ctx.race
                or ctx.covered
                or ctx.time < 12
                or clear_shot(robot, ctx.obs["bases"][ctx.enemy], ctx, base_plate=True)
            )
        ):
            return {"move": (0, 0), "brake": True, "leg_height": 0.245}
        return go_to(robot, world_point(ctx, (16.68, 4.21)), ctx, 0.25)
    if slot == 4 and ctx.assignments[slot] == "support":
        target = (13.85, 9.45) if x < 13.3 else (16.1, 9.25)
        return go_to(robot, world_point(ctx, target), ctx, 0.2)
    if slot == 4 and 10.35 < x < 13 and ctx.time < 30 and (ctx.time < 12 or ctx.counter or ctx.under_fire):
        return {"move": (0, 0), "brake": True, "leg_height": 0.245}
    if slot == 4 and ctx.counter and not ctx.home_breach and x < 13:
        return go_to(robot, world_point(ctx, (10.85, 8.35)), ctx, 0.26)
    if ctx.resist and slot != 3:
        return None
    central = ctx.obs["zones"].get(ctx.enemy + "_central", {})
    if slot == 3 and x > 14.4 and robot["ammo"]:
        sentry = ctx.ready.get(7)
        if central.get("owner") == ctx.enemy and not sentry and not ctx.covered:
            return go_to(robot, outpost_card_spot(ctx, ctx.enemy), ctx, 0.12)
        return go_to(robot, world_point(ctx, (17.2, 8.9)), ctx, 0.23)
    if ctx.time <= 5:
        return None
    if (
        slot == 4
        and not ctx.defend
        and not ctx.counter
        and ctx.time > 15
        and (ctx.commit or x > 13.1 or not ctx.covered or ctx.cannon)
    ):
        if x < 13.3:
            return go_to(robot, world_point(ctx, (13.85, 9.45)), ctx, 0.18)
        return go_to(robot, world_point(ctx, (16.1, 9.25)), ctx, 0.12)
    if not ctx.open or not robot["ammo"]:
        return None
    if slot == 4 and ctx.assignments[slot] == "home":
        return go_to(robot, world_point(ctx, (10.85, 9.28)), ctx, 0.1)
    return None


def join_formation(robot, ctx):
    """Redistribute only after the successor is on the card."""
    key = str(robot["slot"])
    slot = robot["slot"]
    duty = ctx.assignments[slot]
    m = leg_memory(robot, ctx.obs, ctx.memory)
    x, y = local_point(ctx.team, (robot["x"], robot["y"]))
    if slot == 4 and duty != "home":
        ctx.state.pop("wing", None)
    if duty == "relief":
        m["relieved"] = True
        return go_to(robot, support_goal(robot, ctx, ctx.divers), ctx)
    if m.pop("relieved", False) and x < 8.4:
        for k in ("entry", "entry_done", "entry_wait", "road_escape", "rim_hop"):
            m.pop(k, None)
    entry = highland_entry(robot, ctx)
    if entry is not None:
        return entry
    station = siege_station(robot, ctx)
    if station is not None:
        ctx.state.get("raids", {}).pop(key, None)
        return station
    if slot == 4 and duty == "home":
        forward = wing_goal(robot, ctx)
        if forward is not None:
            return go_to(robot, forward, ctx, 0.23)
    if duty == "raid":
        approach = raid_motion(robot, ctx)
        if approach is not None:
            return approach
        return flank_route(
            robot,
            ctx,
            [
                (11.8, 5.3),
                (16.2, 3.0),
                (16.2, 1.0),
                (19.7, 1.0),
                (19.7, 3.4),
                (20.0, 4.85),
                (23.7, 4.85),
                (26.8, 4.4),
                (27.0, 7.5),
            ],
        )
    ctx.state.get("raids", {}).pop(key, None)
    if duty == "outpost":
        goal = outpost_card_spot(ctx, ctx.enemy)
    elif duty == "retake":
        goal = outpost_card_spot(ctx, ctx.team)
    elif duty == "reinforce":
        goal = world_point(ctx, (10.8, 7.65))
    elif duty == "home":
        goal = world_point(ctx, (10.8, 9.25))
    else:
        goal = world_point(ctx, (17.4, 8.1))
    return take_position(robot, goal, ctx)


def resupply(robot, ctx):
    """Paid returns clear weakness in three seconds without a hospital.
    A natural respawn needs contact with a valid card before it can shoot."""
    key = str(robot["slot"])
    slots = ctx.state.setdefault("healing", {})
    memo = slots.get(key)
    ratio = robot["hp"] / robot["max_hp"]
    if robot.get("weak") and ratio >= 0.96 and robot.get("shield", 0.0) <= 3.1:
        slots.pop(key, None)
        return None
    sentry = robot["slot"] == 7
    grants = int(ctx.time // 60) - robot.get("supply_grants_taken", 0) if sentry else 0
    grant = grants > 0 and robot["ammo"] < 30
    backup = any(
        other["slot"] != robot["slot"]
        and other["hp"] > other["max_hp"] * 0.5
        and on_outpost_card(other, ctx.team, ctx)
        for other in ctx.ready.values()
    )
    needed = on_outpost_card(robot, ctx.team, ctx) and not backup
    critical = ctx.remaining < 25.0 or (ctx.gap > ctx.remaining and ctx.controls(ctx.home))
    damaged = ratio < 0.30 and not needed and not critical
    if not memo and not (robot.get("weak") or damaged or (grant and not critical and not needed)):
        return None
    if not memo:
        memo = slots[key] = {"since": ctx.time}
        ctx.state.get("raids", {}).pop(key, None)
    if (
        not robot.get("weak")
        and not grant
        and (
            ratio >= 0.83
            or critical
            or ratio >= 0.56
            and (ctx.time - memo["since"] > 24 or ctx.team not in ctx.active[ctx.home])
        )
    ):
        slots.pop(key, None)
        nav = leg_memory(robot, ctx.obs, ctx.memory)
        if not nav.get("nav_jump"):
            nav.clear()
            nav["last_jump"] = -10.0
        return None
    if hospital(robot, ctx) and (not grant or ctx.team + "_supply" in robot.get("last_raw_zones", ())):
        return {"brake": True, "move": (0, 0), "leg_height": 0.245}
    supply = world_point(ctx, {3: (2.25, 12.35), 4: (2.8, 13.1), 7: (2.2, 14.0)}[robot["slot"]])
    candidates = [supply]
    if not grant and ctx.time - memo["since"] < 22:
        for owner in (ctx.team, ctx.enemy):
            if ctx.controls(owner + "_outpost", full=True):
                candidates.append(outpost_card_spot(ctx, owner))
    goal = min(candidates, key=lambda g: distance(robot, g))
    return go_to(robot, goal, ctx, 0.14)


def posture(robot, ctx, fields):
    if robot.get("weak") or ctx.time < (robot.get("posture_ready_at") or 0):
        return
    # Stay in the default movement posture on the run-up. A switch
    # here would lock us out of enhanced attack for five seconds.
    memory = leg_memory(robot, ctx.obs, ctx.memory)
    travel = (ctx.time < 25.0 or memory.get("entry") or memory.get("entry_wait")) and not memory.get(
        "entry_done"
    )
    if (
        travel
        or any(memory.get(k) for k in ("nav_jump", "rim_hop", "road_escape"))
        or not robot.get("grounded", True)
    ):
        fields.update(posture="move", posture_enhanced=False)
        return
    close = [
        e
        for e in ctx.obs["enemies"]
        if e["role"] in ("infantry", "sentry", "heavy")
        and e["alive"]
        and not e.get("invulnerable")
        and distance(e, (robot["x"], robot["y"])) < 6.0
    ]
    recently_hit = ctx.time - robot.get("last_damage_time", -99) < 1.2
    threaten = bool(close) or recently_hit
    engaged = "pitch" in fields and robot["ammo"] > 0
    attacking, defending, _ = robot.get("posture_enhanced_time", (0.0, 0.0, 0.0))
    health = robot["hp"] / robot["max_hp"]
    busy = math.hypot(*fields.get("move", (0, 0))) > 0.08
    # The attack clock keeps running through a paid revival. Bank
    # remaining time before a likely knockout if we can come right back.
    if (
        robot.get("posture") == "attack"
        and robot.get("posture_enhanced")
        and attacking < 12
        and health <= 0.20
        and recently_hit
        and ctx.budget >= instant_revive_cost(robot, ctx.time)
        and not ctx.finish
    ):
        fields.update(posture="attack", posture_enhanced=False)
    elif (
        ctx.enemy_base_vulnerable()
        and distance(robot, ctx.zone(ctx.enemy, "base")) < 15.6
        and robot["ammo"] > 0
        and engaged
    ):
        fields.update(posture="attack", posture_enhanced=attacking < 14.6)
    elif ctx.time < 10 and robot["ammo"]:
        # Avoid a five-second posture lock just as the outpost falls.
        return
    elif threaten and defending < 14.8 and (recently_hit or engaged):
        fields.update(posture="defense", posture_enhanced=True)
    elif engaged and close and attacking < 14.8 and health > 0.45:
        fields.update(posture="attack", posture_enhanced=True)
    elif engaged and health > 0.55 and not recently_hit:
        fields.update(posture="attack", posture_enhanced=False)
    else:
        fields.update(posture="defense" if threaten or not busy else "move", posture_enhanced=False)


# Energy mechanism interception


def rune_rotate(point, seconds, rune, arena, team):
    if "_decision_time" in rune:
        now = rune["_decision_time"]
        seconds = math.ceil((now + seconds - 1e-9) * 20) / 20 - now
    angle = arena.get("axis_yaw", math.pi / 4)
    nx, ny = math.cos(angle), math.sin(angle)
    sign = -1.0 if team == "red" else 1.0
    center = (
        arena["x"] + sign * arena.get("face_offset_m", 0.35) * nx,
        arena["y"] + sign * arena.get("face_offset_m", 0.35) * ny,
        arena["z"],
    )
    u = -(point[0] - center[0]) * ny + (point[1] - center[1]) * nx
    v = point[2] - center[2]
    delta = (rune.get("angular_velocity") or 0.0) * seconds + 0.5 * (
        rune.get("angular_acceleration") or 0.0
    ) * seconds * seconds
    a, b = u * math.cos(delta) - v * math.sin(delta), u * math.sin(delta) + v * math.cos(delta)
    return center[0] - ny * a, center[1] + nx * a, center[2] + b


def rune_plane_flight(robot, yaw, pitch, arena, team):
    angle = arena.get("axis_yaw", math.pi / 4)
    nx, ny = math.cos(angle), math.sin(angle)
    sign = -1.0 if team == "red" else 1.0
    center = (
        arena["x"] + sign * arena.get("face_offset_m", 0.35) * nx,
        arena["y"] + sign * arena.get("face_offset_m", 0.35) * ny,
        arena["z"],
    )
    direction = (math.cos(yaw) * math.cos(pitch), math.sin(yaw) * math.cos(pitch), math.sin(pitch))
    pivot = _rotate(robot.get("quaternion", (0, 0, 0, 1)), (0, 0, robot.get("muzzle_height_m", 0.47)))
    origin = [
        robot[k] + pivot[i] + robot.get("muzzle_reach_m", 0.22) * direction[i]
        for i, k in enumerate(("x", "y", "z"))
    ]
    velocity = [
        muzzle_speed(robot) * direction[i] + robot.get(k, 0.0) for i, k in enumerate(("vx", "vy", "vz"))
    ]
    elapsed = 0.0
    dt = 1 / 120
    drag = 0.5 * 1.225 * 0.47 * math.pi * 0.0084**2 / 0.0032
    for _ in range(240):
        speed = math.sqrt(sum(v * v for v in velocity))
        accel = [-drag * speed * v for v in velocity]
        accel[2] -= 9.81
        end = [o + v * dt + 0.5 * a * dt * dt for o, v, a in zip(origin, velocity, accel)]
        before = (origin[0] - center[0]) * nx + (origin[1] - center[1]) * ny
        after = (end[0] - center[0]) * nx + (end[1] - center[1]) * ny
        if before * after <= 0:
            fraction = before / (before - after)
            return elapsed + dt * fraction, tuple(o + (e - o) * fraction for o, e in zip(origin, end))
        origin = end
        velocity = [v + a * dt for v, a in zip(velocity, accel)]
        elapsed += dt
    return None


def rune_solution(robot, target, rune, arena, team, delay):
    point = (target["x"], target["y"], target["z"])
    flight = math.dist((robot["x"], robot["y"], robot["z"]), point) / muzzle_speed(robot)
    for _ in range(3):
        predicted = rune_rotate(point, flight + delay, rune, arena, team)
        proxy = {"x": predicted[0], "y": predicted[1], "aim_z": predicted[2], "kind": "rune_target"}
        solution = trajectory_solution(robot, proxy)
        if solution is None:
            return None
        yaw, pitch = solution
        q = robot.get("quaternion", (0, 0, 0, 1))
        local = _rotate(
            (-q[0], -q[1], -q[2], q[3]),
            (math.cos(yaw) * math.cos(pitch), math.sin(yaw) * math.cos(pitch), math.sin(pitch)),
        )
        if not -0.255 < math.atan2(local[2], math.hypot(local[0], local[1])) < 0.78:
            return None
        impact = rune_plane_flight(robot, yaw, pitch, arena, team)
        if impact is None:
            return None
        flight = impact[0]
    return yaw, pitch, flight


def rune_aim(robot, ctx):
    state = ctx.state.setdefault("rotor", {})
    rune = dict(ctx.obs.get("runes", {}).get(ctx.team, {}), _decision_time=ctx.time)
    arena = ctx.arena["rune"]
    targets = rune.get("targets") or []
    fields = {
        "aim": math.atan2(arena["y"] - robot["y"], arena["x"] - robot["x"]),
        "pitch": 0.6,
        "fire": False,
    }
    if rune.get("status") not in ("activating", "active"):
        fields["rune_start"] = True
        state.clear()
        return fields
    if rune.get("status") == "active":
        return fields
    if ctx.time < state.get("wait_until", -1.0):
        fields.update(
            aim=state.get("last_aim", fields["aim"]), pitch=state.get("last_pitch", fields["pitch"])
        )
        return fields
    lit = [t for t in targets if t.get("lit")]
    if not lit:
        return fields
    solutions = []
    for target in lit:
        solution = rune_solution(robot, target, rune, arena, ctx.team, 7 / 120)
        if solution is not None:
            solutions.append((target, solution))
    if not solutions:
        return fields
    target, solution = next(
        ((t, s) for t, s in solutions if t["arm"] == state.get("arm")),
        min(solutions, key=lambda ts: abs(ts[1][1] - barrel_angles(robot)[1])),
    )
    yaw, pitch, flight = solution
    design = ctx.obs["robot_models"][str(robot["model_slot"])]
    rate = design["turret_yaw_rate_rad_s"]
    offset = rate * 0.045
    choices = []
    for sign in (-1, 1):
        first_yaw = wrap(yaw + sign * (offset - rate / 120))
        impact = rune_plane_flight(robot, first_yaw, pitch, arena, ctx.team)
        if impact is None:
            continue
        predicted = [
            rune_rotate((t["x"], t["y"], t["z"]), impact[0] + 1 / 120, rune, arena, ctx.team) for t in targets
        ]
        clearance = min(math.dist(impact[1], point) for point in predicted)
        choices.append((clearance, sign))
    if not choices:
        return fields
    clearances = {sign: distance for distance, sign in choices}
    best = max(choices)
    old_clear = clearances.get(state.get("sign"), -1.0)
    if state.get("arm") != target["arm"] or old_clear < 0.4 or old_clear < best[0] - 0.15:
        state.update(arm=target["arm"], sign=best[1])
    sign = state["sign"]
    actual_yaw, actual_pitch = barrel_angles(robot)
    prepared = abs(wrap(actual_yaw - wrap(yaw + sign * offset))) < 0.025 and abs(actual_pitch - pitch) < 0.025
    reserve = 40 if rune["mode"] == "large" and not rune.get("pair_deadline") else 20
    if prepared and can_fire(robot) and robot["heat"] + reserve <= robot["max_heat"]:
        fields.update(aim=yaw, pitch=pitch, fire=True)
        state.update(wait_until=ctx.time + 7 / 120 + flight + 0.06, last_aim=yaw, last_pitch=pitch)
        state["arm"] = None
        return fields
    future = rune_solution(robot, target, rune, arena, ctx.team, 19 / 120)
    if future is not None:
        fields.update(aim=wrap(future[0] + sign * offset), pitch=future[1])
    return fields


def rune_job(robot, ctx):
    """Use a quiet part of the home card, never leaving the capture area.
    Under fire the gun immediately returns to the opposing robots."""
    if robot["slot"] != 4 or ctx.assignments[4] != "home" or robot.get("weak") or ctx.remaining < 18:
        return None
    rune = ctx.obs["runes"][ctx.team]
    if rune["status"] == "active" or ctx.time < 60 or 150 < ctx.time < 180:
        return None
    if ctx.team not in ctx.active[ctx.home] or ctx.enemy in ctx.active[ctx.home]:
        return None
    if ctx.time - robot.get("last_damage_time", -99) < 3.0:
        return None
    if any(
        e["role"] != "aerial"
        and e["alive"]
        and not e.get("invulnerable")
        and distance(e, (robot["x"], robot["y"])) < 6.5
        for e in ctx.obs["enemies"]
    ):
        return None
    large = ctx.time >= 180
    ongoing = rune["status"] == "activating"
    if not ongoing:
        if not rune.get("large_chances" if large else "small_chances"):
            return None
        if robot["ammo"] < (32 if large else 25) or robot["hp"] < robot["max_hp"] * 0.56:
            return None
        if robot["max_heat"] - robot["heat"] < (125 if large else 70):
            return None
    if robot["id"] not in ctx.cards.get(ctx.team + "_central", ()):
        return None
    point = world_point(ctx, (10.65, 6.25))
    if distance(robot, point) > (0.4 if ongoing else 0.18):
        return go_to(robot, point, ctx, 0.12)
    command = {"move": (0, 0), "heading": math.pi / 2, "leg_height": 0.245, "brake": True, "fire": False}
    if math.hypot(robot["vx"], robot["vy"]) < 0.12 or ongoing:
        command.update(rune_aim(robot, ctx))
    return command


def opening_rune(robot, ctx):
    """Sweep onto the active arm with the second pellet of a sentry burst."""
    rune = ctx.obs["runes"][ctx.team]
    arena = ctx.arena["rune"]
    memo = ctx.state.setdefault("opening_rune", {})
    lit = next((t for t in rune.get("targets") or () if t["lit"]), None)
    waiting = lit and lit["arm"] == memo.get("arm") and ctx.time < memo.get("due", 0)
    # Keep the barrel outside the rotor while the last pellet is in flight.
    # Raise the waiting pitch as the chassis runs up to the highland.
    facing = math.atan2(arena["y"] - robot["y"], arena["x"] - robot["x"])
    fields = {"aim": wrap(facing - 0.165), "pitch": 0.33 + 0.011 * abs(robot["vx"]) ** 1.7, "fire": False}
    if rune["status"] == "idle" and rune.get("small_chances"):
        fields["rune_start"] = True
    lag = 7 / 120
    vx = robot["vx"]
    dv = vx - memo.get("vx", vx)
    memo["vx"] = vx
    if not lit or waiting or ctx.time < 0.3:
        return fields
    # At release the pellet inherits the chassis velocity. Include acceleration
    # during the sprint and the vertical arc if the jump has already begun.
    flying = not robot.get("grounded", True)
    vz = robot["vz"]
    shooter = dict(
        robot,
        x=robot["x"] + lag * vx,
        y=robot["y"] + lag * robot["vy"],
        z=robot["z"] + (lag * vz - 4.905 * lag**2 if flying else 0.0),
        vx=vx + 0.45 * dv,
        vz=vz - 9.81 * lag if flying else 0.45 * vz,
    )
    solution = rune_solution(shooter, lit, dict(rune, _decision_time=ctx.time), arena, ctx.team, lag)
    if not solution:
        return fields
    yaw, pitch, flight = solution
    heading, elevation = barrel_angles(robot)
    # Leave space for the first pellet to miss, yet stay inside the gimbal's
    # seven-substep slew range so the second can hit the lamp.
    ready = 0.098 < abs(wrap(yaw - heading)) < 0.37 and abs(elevation - pitch) < 0.136
    if ready and can_fire(robot) and robot["heat"] + 20 <= robot["max_heat"]:
        memo.update(arm=lit["arm"], due=ctx.time + lag + flight)
        fields.update(aim=yaw, pitch=pitch, fire=True)
    else:
        fields.update(aim=wrap(yaw - 0.24), pitch=pitch)
    return fields


def fighter(robot, ctx):
    keep_firing = (
        (not ctx.resist or robot["slot"] == 7)
        and ctx.open
        and distance(robot, ctx.zone(ctx.enemy, "base")) < 15.6
        and robot["ammo"] > 4
        and not robot.get("weak")
    )
    move = None if keep_firing else resupply(robot, ctx)
    if move is None:
        opportunity = None if ctx.open and (ctx.finish or ctx.time < 150) else rune_job(robot, ctx)
        if opportunity is not None:
            return {**allocate_resources(robot, ctx), **opportunity}
        move = join_formation(robot, ctx)
    fields = allocate_resources(robot, ctx)
    # Both rifles need the heat capacity to interrupt a full-health
    # gunner immediately, before it can finish its opening burst.
    if ctx.obs["tick"] == 0 and robot["role"] == "infantry":
        fields["profile"] = {"chassis": "hp", "weapon": "burst"}
    fields.update(move)
    # Rotate the exposed armor while the turret tracks in world space.
    # Keep the axle under route control on approaches and take-offs.
    if (
        ctx.time > 2.5
        and robot.get("grounded")
        and not robot.get("weak")
        and math.hypot(*move.get("move", (0, 0))) < 0.01
        and not move.get("jump")
        and move.get("leg_height", 1) >= 0.18
        and ctx.team + "_supply" not in robot.get("last_raw_zones", ())
        and not leg_memory(robot, ctx.obs, ctx.memory).get("entry_wait")
    ):
        fields["yaw_rate"] = 3.0
    if (
        robot["slot"] == 7
        and ctx.time < 3.6
        and not robot.get("weak")
        and ctx.obs["runes"][ctx.team]["status"] != "active"
    ):
        fields.update(opening_rune(robot, ctx))
        return fields
    attack = None
    if ctx.open:
        attack = base_fire(robot, ctx)
    elif ctx.time >= 5 and not ctx.resist and (robot["slot"] != 4 or not ctx.counter):
        attack = breach_shot(robot, ctx)
    reach = 15.0 if ctx.under_fire and robot["role"] == "infantry" else 10.0
    fields.update(attack if attack is not None else weapon(robot, ctx, reach=reach))
    # Keep the infantry's initial heat capacity for the exposed armor.
    # An incursion or a missing air wing calls for immediate covering fire.
    if (
        robot["role"] == "infantry"
        and ctx.time < 3.6
        and attack is None
        and not ctx.under_fire
        and not ctx.surge
        and not ctx.open
        and not ctx.defend
        and not ctx.counter
        and "6" in ctx.obs["controlled_ids"]
    ):
        fields["fire"] = False
    if robot["role"] == "sentry":
        posture(robot, ctx, fields)
        # The posture RPC precedes firing. Recheck both shots if this very
        # command drops enhanced attack or exhausts its remaining budget.
        if fields.get("fire") and robot["heat"] + 20 > robot["max_heat"] + 1e-8:
            stays_cold = (
                fields.get("posture", robot.get("posture")) == "attack"
                and fields.get("posture_enhanced", robot.get("posture_enhanced"))
                and robot.get("posture_enhanced_time", [15])[0] < 14.8
            )
            if not stays_cold:
                fields["fire"] = False
    return fields


# Team entry point


def decide(robot, ctx):
    if robot["role"] == "aerial":
        return aerial(robot, ctx)
    if not robot["alive"]:
        return revive_fields(robot, ctx)
    if robot.get("tipped"):
        return {"brake": True, "move": (0.0, 0.0), "fire": False}
    if robot["role"] == "heavy":
        # The workbench route crosses the second rifle's starting lane.
        if ctx.time < 1.2 and "4" in ctx.obs["controlled_ids"]:
            return {"move": (0, 0), "brake": True}
        fields = heavy_orders(robot, ctx)
        fields.setdefault("aim", search_bearing(robot, ctx))
        return fields
    return fighter(robot, ctx)


def traffic_velocity(r, cmd):
    """A short forecast mixes measured momentum and this tick's drive request."""
    v = r["vx"], r["vy"]
    if cmd is None:
        return v
    speed = r["speed_reference_mps"]
    return tuple(0.55 * a + 0.45 * b * speed for a, b in zip(v, cmd["move"]))


def passing_point(r, friend, velocity, allies, ctx):
    """Move clear of the other vehicle's lane or skirt a parked chassis."""
    start = r["x"], r["y"]
    dx, dy = friend["x"] - r["x"], friend["y"] - r["y"]
    gap = max(0.001, math.hypot(dx, dy))
    speed = math.hypot(*velocity)
    clearance = r["radius"] + friend["radius"] + 0.36
    if speed > 0.5:
        ux, uy = velocity[0] / speed, velocity[1] / speed
        lateral = dx * uy - dy * ux
        # A crossing partner will pass ahead. Brake before its lane.
        if abs(lateral) > clearance or dx * ux + dy * uy > 0:
            return None
        centre = r["x"] + lateral * uy, r["y"] - lateral * ux
    else:
        ux, uy = dx / gap, dy / gap
        lateral = 0.0
        # At short range a diagonal straight to a point abeam of the
        # obstacle cuts right across its hull. Turn before drawing level.
        advance = min(gap, (gap - clearance) * 1.6)
        centre = r["x"] + advance * ux, r["y"] + advance * uy
    graph = _SERIAL_ROADMAPS[ctx.team]
    for side in (1, -1) if lateral >= 0 else (-1, 1):
        goal = (centre[0] - side * uy * clearance, centre[1] + side * ux * clearance)
        if not (0.3 < goal[0] < 27.7 and 0.3 < goal[1] < 14.7 and graph.clear(start, goal)):
            continue
        if all(b is r or distance(b, goal) > r["radius"] + b["radius"] + 0.08 for b in allies):
            return goal
    # A narrow ramp has no shoulder. Reverse along the incoming path.
    goal = r["x"] - dx / gap * 0.72, r["y"] - dy / gap * 0.72
    if (
        0.3 < goal[0] < 27.7
        and 0.3 < goal[1] < 14.7
        and graph.clear(start, goal, True)
        and all(b is r or distance(b, goal) > r["radius"] + b["radius"] + 0.08 for b in allies)
    ):
        return goal
    return None


def yield_to_allies(ctx, orders):
    """Give manual pilots, jumping legs and the heavy a clear path. Resolve
    remaining right of way once, preserving gimbal and logistics commands."""
    # The planned opening uses staggered launch rows. A pilot taking a
    # different route still gets priority while the team rolls out.
    if ctx.time < 4.0 and len(orders) == len(ctx.allies):
        return
    # Wrecks remain physical obstacles while waiting for a respawn.
    allies = [r for r in ctx.allies.values() if r["role"] != "aerial"]
    detours = ctx.memory.setdefault("passing", {})
    velocities = {r["slot"]: traffic_velocity(r, orders.get(str(r["slot"]))) for r in allies}
    protected = set()
    for r in allies:
        key = str(r["slot"])
        cmd = orders.get(key)
        m = ctx.memory.get("serial", {}).get(key, {})
        if (
            not cmd
            or not r["alive"]
            or r["role"] == "heavy"
            or r.get("tipped")
            or not r.get("grounded")
            or cmd.get("jump")
            or cmd.get("leg_height", 1) < 0.18
            or m.get("nav_jump")
            or m.get("road_escape")
            or m.get("rim_hop")
        ):
            protected.add(r["slot"])
            detours.pop(key, None)
    # Approaching each other, the sentry goes first, then 4 and 3.
    # A follower always yields to the leader regardless of slot.
    for slot in (3, 4, 7):
        key = str(slot)
        r = ctx.allies.get(slot)
        if slot in protected or r is None:
            continue
        cmd = orders[key]
        vx, vy = velocities[slot]
        turn = detours.pop(key, None)
        if (
            turn
            and ctx.time < turn["until"]
            and distance(r, turn["goal"]) > 0.18
            and turn["slot"] in ctx.allies
            and distance(ctx.allies[turn["slot"]], turn["goal"]) < 3.5
        ):
            goal = turn["goal"]
            detours[key] = turn
        else:
            conflicts = []
            for other in allies:
                if other is r or abs(other["z"] - r["z"]) > 0.46:
                    continue
                dx, dy = other["x"] - r["x"], other["y"] - r["y"]
                ux, uy = velocities[other["slot"]]
                rx, ry = vx - ux, vy - uy
                closing = dx * rx + dy * ry
                ahead = dx * vx + dy * vy
                if closing <= 0.01 or (ahead <= 0.01 and other["slot"] not in protected):
                    continue
                if other["slot"] not in protected and slot > other["slot"] and dx * ux + dy * uy < -0.08:
                    continue
                t = min(0.76, closing / max(0.01, rx * rx + ry * ry))
                if math.hypot(dx - rx * t, dy - ry * t) < r["radius"] + other["radius"] + 0.17:
                    conflicts.append((t, other["slot"]))
            if not conflicts:
                continue
            other = min(conflicts)[1]
            goal = passing_point(r, ctx.allies[other], velocities[other], allies, ctx)
            if goal:
                detours[key] = {"slot": other, "goal": goal, "until": ctx.time + 1.45}
        fields = steer_axle(r, goal, 1.9) if goal else {"move": (0, 0), "brake": True}
        if goal:
            # A stationary evasive spin would override the new axle heading.
            cmd.pop("yaw_rate", None)
        cmd.update(fields, move=list(fields["move"]))
        ctx.memory.get("nav_stall", {}).get(key, {}).get("trail", []).clear()


def act(obs, state):
    state = state or {}
    ctx = Context(obs, state)
    commands = {}
    for r in obs["robots"]:
        slot = str(r["slot"])
        if slot in obs["controlled_ids"]:
            commands[slot] = action(**decide(r, ctx))
    yield_to_allies(ctx, commands)
    return commands, state
