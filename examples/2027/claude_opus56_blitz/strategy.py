"""Opus Blitz: RMUC 2027 whole-team base race.

Everything below is computed in one "own" frame in which this team always attacks toward +x.
The field is point symmetric, so a blue observation is turned half a turn on the way in and
the orders are turned back on the way out. Only public observations are used.

Two plans share the opening. Normally everything goes into the enemy base as fast as the plates
can count hits. When the enemy drives straight for the highland as well, both bases are open and
the guns that reach them decide the match: the sentry lights the energy mechanism on its run-up
(25% less damage to our base for 45 s), all three rifles break the enemy sentry and its escort,
and the base follows once finishing it is quicker than stopping them. See View.read_brawl.
"""
import math

from sdk import (DESIGNS, action, assembly_work_point, muzzle_speed, navigate, resource_pickup_point,
                 terrain_height, workbench_point, zone_center)

LENGTH, WIDTH = 28.0, 15.0
TAU = 2 * math.pi
OUTPOST_SPIN = 0.8 * math.pi  # rad/s once the rotor is up to speed
DRAG17 = 0.5 * 1.225 * 0.47 * math.pi * 0.0084**2 / 0.0032
DRAG42 = 0.5 * 1.225 * 0.47 * math.pi * 0.02125**2 / 0.0445
STEP = 1 / 120


def wrap(a):
    return (a + math.pi) % TAU - math.pi


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


def rotate(q, v):
    x, y, z, w = q
    vx, vy, vz = v
    tx, ty, tz = 2 * (y * vz - z * vy), 2 * (z * vx - x * vz), 2 * (x * vy - y * vx)
    return (vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx)


# ---- Own frame -----------------------------------------------------------------------


class Frame:
    """Half-turn between the field frame and the own frame."""

    def __init__(self, team):
        self.blue = team == "blue"
        self.sign = -1.0 if self.blue else 1.0

    def point(self, x, y):
        return (LENGTH - x, WIDTH - y) if self.blue else (x, y)

    def vector(self, x, y):
        return self.sign * x, self.sign * y

    def angle(self, a):
        return wrap(a + math.pi) if self.blue else wrap(a)

    def body(self, r):
        """A robot, drone or structure expressed in the own frame."""
        b = dict(r)
        b["x"], b["y"] = self.point(r["x"], r["y"])
        if "vx" in r:
            b["vx"], b["vy"] = self.vector(r["vx"], r["vy"])
        for key in ("heading", "yaw", "rotation"):
            if key in r:
                b[key] = self.angle(r[key])
        if "aim" in r:
            b["aim"] = self.angle(r["aim"])
        q = r.get("quaternion")
        if q and self.blue:
            x, y, z, w = q
            b["quaternion"] = [-y, x, w, -z]
        if r.get("drones"):
            b["drones"] = [self.body(d) for d in r["drones"]]
        if r.get("armor_plates"):
            b["armor_plates"] = [self.plate(p) for p in r["armor_plates"]]
        return b

    def plate(self, p):
        n = p["normal"]
        return dict(p, center=[*self.point(p["center"][0], p["center"][1]), p["center"][2]],
                    normal=[*self.vector(n[0], n[1]), n[2]])


# ---- Ballistics ----------------------------------------------------------------------


def barrel_origin(r):
    lift = rotate(r.get("quaternion", (0, 0, 0, 1)), (0, 0, r.get("muzzle_height_m", 0.47)))
    return r["x"] + lift[0], r["y"] + lift[1], r.get("z", 0) + lift[2]


def barrel(r):
    """Yaw and pitch the gun really has in the world, hull tilt included."""
    yaw, pitch = r["aim"] - r["heading"], r.get("pitch", 0.0)
    d = rotate(r.get("quaternion", (0, 0, 0, 1)),
               (math.cos(yaw) * math.cos(pitch), math.sin(yaw) * math.cos(pitch), math.sin(pitch)))
    return math.atan2(d[1], d[0]), math.atan2(d[2], math.hypot(d[0], d[1]))


def fly(origin, velocity, drag, reach):
    """Integrate a pellet like the arena does until it has covered `reach` metres of ground."""
    x = y = 0.0
    z = origin[2]
    vx, vy, vz = velocity
    t = 0.0
    k = drag * STEP
    half = 0.5 * STEP
    gone = 0.0
    while t < 3.0:
        speed = math.sqrt(vx * vx + vy * vy + vz * vz)
        ax, ay, az = -k * speed * vx, -k * speed * vy, -9.81 * STEP - k * speed * vz
        dx, dy, dz = (vx + 0.5 * ax) * STEP, (vy + 0.5 * ay) * STEP, (vz + 0.5 * az) * STEP
        step = math.hypot(dx, dy)
        if gone + step >= reach:
            u = (reach - gone) / max(1e-9, step)
            return x + dx * u, y + dy * u, z + dz * u, t + STEP * u, (vx, vy, vz)
        x, y, z, gone, t = x + dx, y + dy, z + dz, gone + step, t + STEP
        vx, vy, vz = vx + ax, vy + ay, vz + az
        if z < -2.0:
            break
    return x, y, z, t, (vx, vy, vz)


def solve_shot(r, where, lag=0.035):
    """Aim angles for a target whose position is `where(seconds from now)`.

    The chassis velocity is inherited by the pellet, so yaw and pitch are corrected by
    the miss of a simulated flight. Returns yaw, pitch, flight time and arrival velocity.
    """
    speed = muzzle_speed(r)
    drag = DRAG42 if r["role"] == "heavy" else DRAG17
    ox, oy, oz = barrel_origin(r)
    rvx, rvy, rvz = r.get("vx", 0.0), r.get("vy", 0.0), r.get("vz", 0.0) * 0.5
    ox, oy, oz = ox + rvx * lag, oy + rvy * lag, oz + rvz * lag
    muzzle = r.get("muzzle_reach_m", 0.22)
    tx, ty, tz = where(lag + math.hypot(where(0)[0] - ox, where(0)[1] - oy) / (0.85 * speed))
    yaw = math.atan2(ty - oy, tx - ox)
    gap = math.hypot(tx - ox, ty - oy)
    pitch = math.atan2(tz - oz, gap) + 0.5 * 9.81 * gap / (0.8 * speed * speed)
    pitch = clamp(pitch, -0.26, 0.78)
    result = None
    for _ in range(5):
        cp, sp = math.cos(pitch), math.sin(pitch)
        cy, sy = math.cos(yaw), math.sin(yaw)
        px, py, pz = ox + muzzle * cp * cy, oy + muzzle * cp * sy, oz + muzzle * sp
        gap = math.hypot(tx - px, ty - py)
        dx, dy, z, t, v = fly((0, 0, pz), (speed * cp * cy + rvx, speed * cp * sy + rvy, speed * sp + rvz), drag, gap)
        tx, ty, tz = where(lag + t)
        ex, ey = tx - px, ty - py
        gap = math.hypot(ex, ey)
        lateral = wrap(math.atan2(ey, ex) - math.atan2(dy, dx))
        rise = tz - z
        result = (yaw, pitch, t, v, abs(lateral) * gap, abs(rise))
        if abs(lateral) * gap < 0.006 and abs(rise) < 0.006:
            break
        yaw = wrap(yaw + lateral)
        pitch = clamp(pitch + rise / max(0.4, gap) * cp * cp, -0.26, 0.78)
    return result


def spun(angle, now, ahead, direction):
    """Outpost rotor angle `ahead` seconds from `now`; the rotor takes 5 s to spin up."""
    ramp = lambda t: t * t / 10 if t < 5 else t - 2.5
    return angle + direction * OUTPOST_SPIN * (ramp(now + ahead) - ramp(now))


# ---- Drones --------------------------------------------------------------------------

DRONE_PULL = 6.1  # usable horizontal acceleration, m/s2 (0.6 rad tilt limit)
DRONE_GAIN = 4.0  # the arena's velocity loop: a = gain * (wanted - v)
RAMS = [(push, lean) for push in (3.0, 4.4, 2.2) for lean in (0.0, 0.5, -0.5, 0.85, -0.85) if push * math.cos(lean) > 1.8]
PLATE_REST = 0.23  # a plate ignores a drone within 0.2 s of any earlier hit


class Swarm:
    """Ramming drones: each picks the plate and moment it can hit soonest."""

    def __init__(self, view):
        self.view = view
        self.hangar = view.mine[6]
        design = DESIGNS.get(str(self.hangar.get("model_slot") or 6), {}).get("drone", {})
        self.speed = design.get("speed_reference_mps", 5.0)
        self.climb = design.get("climb_mps", 2.0)
        self.radius = design.get("radius_m", 0.07)
        self.booked = {}  # face -> arrival times already claimed this decision

    def targets(self):
        v = self.view
        if v.base_open:
            # The forward module belongs to the sentry; its pellets would void every ram there.
            return "base", v.foe_base, [p for p in v.foe_base["armor_plates"] if p["normal"][0] > 0]
        post = v.foe_outpost
        if post:
            return "outpost", post, post["armor_plates"]
        return None, None, []

    def orders(self):
        kind, body, plates = self.targets()
        out = {}
        fleet = [d for d in self.hangar.get("drones", []) if d["state"] != "disabled"]
        if body:
            fleet.sort(key=lambda d: math.hypot(d["x"] - body["x"], d["y"] - body["y"]))
        for d in fleet:
            out[str(d["index"])] = self.order(d, kind, body, plates)
        return {k: v for k, v in out.items() if v}

    def order(self, d, kind, body, plates):
        v = self.view
        if d["state"] in ("docked", "down"):
            return {"launch": True} if body and d["battery_wh"] > 0.3 else None
        if not body or d["battery_wh"] < 0.15:
            return {"dock": True}
        if self.leave(d):
            ux, uy = self.leave(d)
            x, y = v.frame.vector(ux, uy)
            return {"move": [round(x, 4), round(y, 4), round(clamp((2.2 - d["z"]) * 2, -0.4, 0.4), 4)]}
        runs = v.memory.setdefault("rams", {})
        horizon, best = 0.25, self.keep_run(d, kind, body, plates, runs.get(d["id"]))
        if not best:
            for p in plates:
                plan = self.strike(d, kind, body, p)
                if plan and (best is None or plan[0] < best[0]):
                    best = plan
        if best:
            horizon, face, wanted, z, ram = best
            self.booked.setdefault(face, []).append(horizon)
            runs[d["id"]] = [kind, face, v.time + horizon, ram, d.get("strikes", 0)]
        else:
            runs.pop(d["id"], None)
            wanted, z = self.hold(d, kind, body, plates)
        # A hard descent unloads the rotors and takes the sideways pull with it.
        fall = (z - d["z"]) / max(0.16, horizon - 0.12)
        vz = clamp(fall, -self.climb, self.climb) / self.climb
        x, y = v.frame.vector(wanted[0] / self.speed, wanted[1] / self.speed)
        size = max(1.0, math.hypot(x, y))
        return {"move": [round(x / size, 4), round(y / size, 4), round(vz, 4)]}

    def keep_run(self, d, kind, body, plates, run):
        """Hold on to a committed run-in; replanning from scratch every tick never finishes one."""
        if not run or run[0] != kind or run[4] != d.get("strikes", 0):
            return None
        left = run[2] - self.view.time
        plate = next((p for p in plates if p["face"] == run[1]), None)
        if left < -0.08 or plate is None:
            return None
        if body["armor_hit_times"][run[1]] + 0.2 > run[2] or any(abs(left - t) < 0.2 for t in self.booked.get(run[1], ())):
            return None
        return self.run_in(d, kind, body, plate, left, run[3], 2.2 if left < 0.45 else 1.4)

    def plate_at(self, kind, body, p, ahead):
        """Centre and outward normal of a plate `ahead` seconds from now."""
        n = p["normal"]
        a = math.atan2(n[1], n[0])
        radius = math.hypot(p["center"][0] - body["x"], p["center"][1] - body["y"])
        if kind == "outpost" and not body.get("rotation_stopped"):
            a = spun(a, self.view.time, ahead, self.view.spin)
        return a, radius

    def strike(self, d, kind, body, p):
        """Soonest reachable impact on one plate: (seconds, face, wanted velocity, height, ram)."""
        v = self.view
        gap = math.hypot(d["x"] - body["x"], d["y"] - body["y"])
        ready = body["armor_hit_times"][p["face"]] + PLATE_REST - v.time
        claims = self.booked.get(p["face"], ())
        horizon = max(0.22, (gap - 0.45) / self.speed)
        end = horizon + 1.6
        while horizon < end:
            if horizon >= ready and all(abs(horizon - t) >= PLATE_REST for t in claims):
                for ram in RAMS:
                    plan = self.run_in(d, kind, body, p, horizon, ram, 1.0)
                    if plan:
                        return plan
            horizon += 0.03 if horizon < 0.9 else 0.05
        return None

    def run_in(self, d, kind, body, p, horizon, ram, slack):
        """Smooth path meeting the plate after `horizon` s with a chosen closing speed and lean."""
        v = self.view
        px, py, vx, vy = d["x"], d["y"], d["vx"], d["vy"]
        rx, ry = px - body["x"], py - body["y"]
        gap = math.hypot(rx, ry)
        turning = kind == "outpost" and not body.get("rotation_stopped")
        gain = 1.2 if v.time < d.get("recover_until", 0) else DRONE_GAIN
        pull = (DRONE_PULL if gain > 2 else min(DRONE_PULL, gain * self.speed)) * slack
        horizon = max(horizon, 0.04)
        a, radius = self.plate_at(kind, body, p, horizon)
        nx, ny = math.cos(a), math.sin(a)
        reach = radius + self.radius - 0.012
        if kind == "outpost":
            facing = (rx * nx + ry * ny) / (gap or 1.0)
            if facing < (-0.45 if gap > 1.3 else 0.15 if gap > 0.7 else 0.35):
                return None
        spin = OUTPOST_SPIN * v.spin * min(1.0, (v.time + horizon) / 5) if turning else 0.0
        gx, gy = body["x"] + nx * reach, body["y"] + ny * reach
        push, lean = ram
        c, w = math.cos(lean), math.sin(lean)
        fx = -(nx * c - ny * w) * push - ny * reach * spin
        fy = -(ny * c + nx * w) * push + nx * reach * spin
        z = p["center"][2]
        if horizon < 0.13:
            # Too late to steer: close the gap that is left and lean into the plate.
            wx, wy = (gx - px) / horizon, (gy - py) / horizon
            if math.hypot(gx - px, gy - py) > 0.12 + horizon * math.hypot(vx, vy):
                return None
            return horizon, p["face"], (wx * 0.6 + fx, wy * 0.6 + fy), z, ram
        t2 = horizon * horizon
        ax = (6 * (gx - px) - horizon * (4 * vx + 2 * fx)) / t2
        ay = (6 * (gy - py) - horizon * (4 * vy + 2 * fy)) / t2
        if ax * ax + ay * ay > pull * pull:
            return None
        bx = (-6 * (gx - px) + horizon * (2 * vx + 4 * fx)) / t2
        by = (-6 * (gy - py) + horizon * (2 * vy + 4 * fy)) / t2
        if bx * bx + by * by > (DRONE_PULL * 1.05 * slack) ** 2 or abs(z - d["z"]) > 0.05 + self.climb * horizon:
            return None
        core = 0.30 if kind == "outpost" else 0.02
        if slack == 1.0 and not self.path_ok(rx, ry, vx, vy, ax, ay, bx, by, horizon, core, kind == "base"):
            return None
        share = min(1.0, 0.05 / horizon)
        ux, uy = ax * (1 - share) + bx * share, ay * (1 - share) + by * share
        lead = 1 / gain + 0.05
        return horizon, p["face"], (vx + ux * lead, vy + uy * lead), self.level(d, body, z), ram

    def path_ok(self, x, y, vx, vy, ax, ay, bx, by, horizon, core, lane):
        """The smooth path neither outruns the drone, nor cuts through the tower, nor crosses our fire."""
        jx, jy = (bx - ax) / horizon, (by - ay) / horizon
        for k in range(1, 8):
            t = horizon * k / 8
            qx = x + vx * t + ax * t * t / 2 + jx * t**3 / 6
            qy = y + vy * t + ay * t * t / 2 + jy * t**3 / 6
            if qx * qx + qy * qy < core * core and k < 7:
                return False
            if lane and qx < 0.03 and abs(qy) < 0.24:
                return False
            wx, wy = vx + ax * t + jx * t * t / 2, vy + ay * t + jy * t * t / 2
            if wx * wx + wy * wy > (self.speed * 1.06) ** 2:
                return False
        return True

    def level(self, d, body, z):
        """Stay above the hangar roofs until clear of the rune gantry."""
        if math.hypot(d["x"] - 14.0, d["y"] - 7.5) < 1.9 and math.hypot(d["x"] - body["x"], d["y"] - body["y"]) > 1.6:
            return max(z, 2.16)
        return z

    def leave(self, d):
        """Sidestep the gantry post beside the hangar before turning for the target."""
        along, across = d["x"] - d["y"], d["x"] + d["y"] - 21.5
        if along < 5.25 and across > -0.27 and math.hypot(d["x"] - 13.01, d["y"] - 8.49) < 0.7:
            return (-0.78, -0.62) if along > 4.5 else (-0.35, -0.94)
        return None

    def hold(self, d, kind, body, plates):
        """No clean strike yet: move toward the best plate's stand-off point."""
        options = []
        for p in plates:
            a, radius = self.plate_at(kind, body, p, 0.6)
            r = radius + 0.55
            point = (body["x"] + r * math.cos(a), body["y"] + r * math.sin(a))
            crowd = len(self.booked.get(p["face"], ())) * 1.2
            options.append((math.hypot(point[0] - d["x"], point[1] - d["y"]) + crowd, p, point, a))
        if not options:
            return (0.0, 0.0), d["z"]
        _, p, point, a = min(options, key=lambda o: o[0])
        self.booked.setdefault(p["face"], []).append(9.0)
        gx, gy = point[0] - d["x"], point[1] - d["y"]
        # Swing around the structure instead of through it.
        bx, by = d["x"] - body["x"], d["y"] - body["y"]
        off = wrap(a - math.atan2(by, bx))
        if abs(off) > 1.0 and math.hypot(bx, by) < 1.6:
            side = 1 if off > 0 else -1
            gx, gy = -by * side + bx * 0.2, bx * side + by * 0.2
        if kind == "base" and bx < 0.15 and by * (by + gy) < 0:
            gx, gy = 0.5 - bx, clamp(by, -0.6, 0.6) - by  # pass behind the base, clear of our own fire
        size = math.hypot(gx, gy) or 1.0
        pace = min(self.speed, size * 3.5)
        return (gx / size * pace, gy / size * pace), self.level(d, body, p["center"][2])


# Upright fixtures above barrel height, own frame: x, y, half width, bottom, top.
PILLARS = [(14.79, 6.71, 0.15, 0.5, 3.1), (13.21, 8.29, 0.15, 0.5, 3.1), (14.81, 6.69, 0.42, 0.5, 0.95),
           (13.19, 8.31, 0.42, 0.5, 0.95), (13.01, 8.49, 0.3, 1.72, 2.05), (14.99, 6.51, 0.3, 1.72, 2.05)]
TOWERS = [(17.0, 3.6, 0.42, 0.0, 2.4), (11.0, 11.4, 0.42, 0.0, 2.4)]  # outposts, for shots at anything behind them


# ---- Shared view ---------------------------------------------------------------------


class View:
    def __init__(self, obs, memory):
        self.obs, self.memory = obs, memory
        self.time, self.tick = obs["time"], obs["tick"]
        self.team = obs["team"]
        self.enemy = "blue" if self.team == "red" else "red"
        f = self.frame = Frame(self.team)
        self.mine = {r["slot"]: f.body(r) for r in obs["robots"]}
        self.raw = {r["slot"]: r for r in obs["robots"]}
        self.foes = [f.body(r) for r in obs["enemies"]]
        self.foe_base = f.body(obs["bases"][self.enemy])
        # Outposts and lamps turn the same way all match, but nobody reports it while our robots are all down.
        turn = obs["runes"][self.team].get("angular_velocity")
        if turn is not None:
            memory["spin"] = 1.0 if turn >= 0 else -1.0
        self.spin = memory.get("spin", 1.0)
        posts = obs["outposts"]
        site = posts[self.enemy]
        self.foe_outpost = None
        if site["hp"] > 0 and (site.get("owner") or self.enemy) != self.team:
            self.foe_outpost = f.body(site)
        hold = obs["positions"][self.enemy + "_outpost"]
        self.base_open = not (hold["controller"] == self.enemy and hold["control"] == "full")
        self.coins = obs["teams"][self.team]["resources"]
        self.pillars = PILLARS + TOWERS if self.base_open else PILLARS
        self.intruders = ()
        self.read_brawl()
        if hold["controller"] == self.team and hold["progress"] > 0.6 and self.enemy in hold["active"]:
            self.intruders = {i for z in hold["zones"] for i in obs["zones"][z].get("occupants") or [] if i.startswith(self.enemy)}

    def read_brawl(self):
        """Is the enemy sentry racing us to a base, and does stopping it beat simply being faster?"""
        book = self.memory.setdefault("brawl", {})
        rival = self.rival = next((e for e in self.foes if e["role"] == "sentry"), None)
        home = self.obs["positions"][self.team + "_outpost"]
        self.exposed = not (home["controller"] == self.team and home["control"] == "full")
        if rival and rival["alive"]:
            # Only a sentry sent straight for the highland is this far forward this early.
            if self.time < 3.3 and rival["x"] < 23.8 - 3.4 * (self.time - 1.5):
                book["race"] = True
            if book.get("race") and rival["x"] < (18.9 if self.time < 5 else 17.6) or self.exposed and rival["x"] < 15.8:
                book["seen"] = self.time
        # Its riflemen come into view first, already at full speed; nobody else drives like that.
        if self.time < 1.6 and any(e["role"] == "infantry" and e["x"] < 23.8 and e.get("vx", 0) < -2.6 for e in self.foes):
            book["race"] = True
        self.racing = bool(book.get("race"))
        self.brawl = self.time - book.get("seen", -99) < 8.0
        if self.brawl:
            rune = self.obs["runes"][self.team]
            shield = rune.get("defense", 0.0) if rune["status"] == "active" else 0.0
            free = self.free_fire_left()
            left = self.foe_base["hp"]
            # About 440 HP/s with free fire, 220 on the heat budget; a sentry left alone does 420 to us.
            ours = left / 440 if left <= 440 * free else free + (left - 440 * free) / 220
            theirs = self.obs["bases"][self.team]["hp"] / (420 * (1 - shield))
            if ours < 0.75 * theirs:
                self.brawl = False

    def rams_suffice(self):
        """Drones already on their run-in will bring the outpost down."""
        runs = [v for v in self.memory.get("rams", {}).values() if v[0] == "outpost" and v[2] - self.time < 0.9]
        return bool(self.foe_outpost) and len(runs) * 200 >= self.foe_outpost["hp"]

    def free_fire_left(self):
        """Seconds until the sentry has used up its heat-free budget."""
        s = self.mine[7]
        spent = (s.get("posture_enhanced_time") or [0, 0, 0])[0]
        return max(0.0, 15.2 - spent)

    def lull(self):
        """The forward plate has spare hits: the sentry is down, weak, dry or out of free fire."""
        s = self.mine[7]
        if not s["alive"] or s.get("weak") or s["ammo"] < 3 or s.get("tipped") or s["overheated"]:
            return True
        if s.get("posture_enhanced"):
            return self.foe_base["hp"] < 500
        # Before the free fire starts it has a full tank; afterwards wait until that burst is gone.
        return self.time > 8 and s["max_heat"] - s["heat"] < 40 or self.time - s.get("last_shot_time", -99) > 0.4

    def ground(self, x, y):
        if self.frame.blue:
            x, y = LENGTH - x, WIDTH - y
        key = (int(x * 10), int(y * 10))
        z = GROUND.get(key)
        if z is None:
            z = GROUND[key] = terrain_height(self.obs["arena"], (key[0] + 0.5) / 10, (key[1] + 0.5) / 10)
        return z

    def can_trade(self, r):
        """Standing on a card that sells ammunition on the spot."""
        sites = [self.team + "_base", self.team + "_supply", self.team + "_high_point"]
        for owner in (self.team, self.enemy):
            hold = self.obs["positions"][owner + "_outpost"]
            if hold["controller"] == self.team and hold["control"] == "full":
                sites.append(owner + "_outpost")
        now = self.time
        contacts = r.get("zone_contacts") or {}
        return any(now - contacts.get(z, -99) < 1.9 for z in sites)


# ---- Gunnery -------------------------------------------------------------------------

GROUND = {}  # terrain heights sampled so far, field frame


def blocked(origin, aim, view, me, prey=None):
    """True when another robot, live or wrecked, or a tall fixture crosses the pellet's path."""
    ox, oy, oz = origin
    yaw, pitch, gap = aim
    c, s = math.cos(yaw), math.sin(yaw)
    tan = math.tan(pitch)

    def height(d):
        t = d / 21.5
        return oz + d * tan - 4.9 * t * t

    for r in view.mine.values():
        if r["slot"] == me or r["role"] == "aerial":
            continue
        dx, dy = r["x"] - ox, r["y"] - oy
        along = dx * c + dy * s
        if 0.1 < along < gap and abs(-dx * s + dy * c) < 0.34 and height(along) < r.get("z", 0) + 0.62:
            return True
    for e in view.foes:
        if e["role"] == "aerial" or e["id"] == prey:
            continue
        dx, dy = e["x"] - ox, e["y"] - oy
        along = dx * c + dy * s
        if 0.1 < along < gap - 0.2 and abs(-dx * s + dy * c) < 0.27 and height(along) < e.get("z", 0) + 0.55:
            return True
    for x, y, half, low, high in view.pillars:
        dx, dy = x - ox, y - oy
        along = dx * c + dy * s
        if 0.1 < along < gap - 0.4 and abs(-dx * s + dy * c) < half and low < height(along) < high:
            return True
    return False


class Shot:
    __slots__ = ("yaw", "pitch", "flight", "odds", "miss", "clear", "hold", "gap")


def plate_shot(view, r, body, plate, turning=False):
    """Aim at one armour plate and estimate the chance that the pellet scores."""
    centre = plate["center"]
    normal = plate["normal"]
    if turning:
        a0 = math.atan2(normal[1], normal[0])
        radius = math.hypot(centre[0] - body["x"], centre[1] - body["y"])

        def where(ahead):
            a = spun(a0, view.time, ahead, view.spin)
            return body["x"] + radius * math.cos(a), body["y"] + radius * math.sin(a), centre[2]
    else:
        where = lambda ahead: centre
    yaw, pitch, flight, v, side, rise = solve_shot(r, where)
    shot = Shot()
    shot.yaw, shot.pitch, shot.flight = yaw, pitch, flight
    if turning:
        a = spun(a0, view.time, flight + 0.035, view.spin)
        normal = (math.cos(a), math.sin(a), 0.0)
    head = -(v[0] * normal[0] + v[1] * normal[1] + v[2] * normal[2])
    speed = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
    shot.miss = side + rise
    if head < 12.4 or shot.miss > 0.05:
        shot.odds = 0.0
        shot.clear = False
        return shot
    gap = math.hypot(centre[0] - r["x"], centre[1] - r["y"])
    spread = math.radians(0.3) * gap * 1.04
    slant = math.hypot(v[0], v[1]) / speed
    wide = plate["width"] / 2 * min(1.0, head / speed / slant)
    tall = plate["height"] / 2 * slant
    shot.odds = min(1.0, 4 * wide * tall / (math.pi * spread * spread)) * (0.9 if spread > min(wide, tall) else 1.0)
    shot.clear = not blocked(barrel_origin(r), (yaw, pitch, gap), view, r["slot"])
    return shot


def structure_shot(view, r):
    """Best plate of the building that currently matters, or None."""
    best = None
    kind = "base" if view.base_open else "outpost" if view.foe_outpost else None
    if kind is None:
        return None
    body = view.foe_base if kind == "base" else view.foe_outpost
    turning = kind == "outpost" and not body.get("rotation_stopped")
    crowded = kind == "base" and r["slot"] != 7 and view.time > 5 and not view.lull()
    for p in body["armor_plates"]:
        if crowded and p["normal"][0] < 0:
            continue  # the sentry already fills every beat of the forward plate
        s = plate_shot(view, r, body, p, turning)
        s.hold = hush(view, kind, p["face"], s.flight)
        if s.clear and (best is None or s.odds * (0.1 if s.hold else 1) > best.odds * (0.1 if best.hold else 1)):
            best = s
    return best if best and best.odds > 0.05 else None


TILT_C, TILT_S = math.cos(math.pi / 12), math.sin(math.pi / 12)


def armour(e, ahead):
    """Centres and outward normals of a robot's four plates `ahead` seconds from now."""
    q = e.get("quaternion") or (0, 0, 0, 1)
    turn = (e.get("angular_velocity") or (0, 0, 0))[2] * ahead * 0.5
    c, w = math.cos(turn), math.sin(turn)
    x, y, z, k = q
    q = (c * x - w * y, w * x + c * y, c * z + w * k, c * k - w * z)
    px, py = e["x"] + e.get("vx", 0) * ahead, e["y"] + e.get("vy", 0) * ahead
    size = e.get("chassis_size_m") or (0.5, 0.5, 0.2)
    skin = e.get("armor_hit_face_offset_m", 0.0)
    out = []
    for face, (nx, ny) in enumerate(((1, 0), (0, 1), (-1, 0), (0, -1))):
        side = face % 2
        mount = e.get("armor_mount_offset_m", 0.0)
        height = e.get("armor_center_z_m", 0.26)
        if side:
            mount = e.get("armor_side_mount_offset_m", mount)
            height = e.get("armor_side_center_z_m", height)
        d = size[side] / 2 - e.get("armor_inset_m", 0.03) + mount + TILT_C * skin
        o = rotate(q, (nx * d, ny * d, height + TILT_S * skin))
        n = rotate(q, (nx * TILT_C, ny * TILT_C, TILT_S))
        out.append(((px + o[0], py + o[1], e["z"] + o[2]), n))
    return out


def robot_shot(view, r, e):
    """Shot at the plate of an enemy robot that will face us when the pellet arrives."""
    gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
    flight = gap / 22.0 + 0.035
    best = None
    for face, (c, n) in enumerate(armour(e, flight)):
        dx, dy, dz = r["x"] - c[0], r["y"] - c[1], r["z"] + 0.47 - c[2]
        size = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
        facing = (dx * n[0] + dy * n[1] + dz * n[2]) / size
        if best is None or facing > best[0]:
            best = (facing, face, n)
    facing, face, n = best

    def where(ahead):
        return armour(e, ahead)[face][0]

    yaw, pitch, t, v, side, rise = solve_shot(r, where)
    shot = Shot()
    shot.yaw, shot.pitch, shot.flight, shot.miss, shot.hold = yaw, pitch, t, side + rise, False
    speed = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
    head = -(v[0] * n[0] + v[1] * n[1] + v[2] * n[2])
    if head < 12.4 or shot.miss > 0.08:
        shot.odds, shot.clear = 0.0, False
        return shot
    spread = math.radians(0.3) * gap
    drift = 0.10 * min(1.0, math.hypot(e.get("vx", 0), e.get("vy", 0)) / 3) * min(1.0, t / 0.4)
    drift += 0.02 * abs((e.get("angular_velocity") or (0, 0, 0))[2]) * min(1.0, t / 0.4)
    reach = math.hypot(spread, drift) + 1e-6
    wide, tall = 0.0675 * head / speed, 0.0625
    shot.odds = min(1.0, wide / reach * 0.9) * min(1.0, tall / math.hypot(spread, drift * 0.4) * 0.9)
    shot.clear = not blocked(barrel_origin(r), (yaw, pitch, gap), view, r["slot"], e["id"]) and sight(view, r, e, pitch)
    return shot


def sight(view, r, e, pitch):
    """No deck edge or ramp swallows the pellet on its way to a robot."""
    ox, oy, oz = barrel_origin(r)
    dx, dy = e["x"] - ox, e["y"] - oy
    gap = math.hypot(dx, dy)
    n = int(gap / 0.35)
    tan = math.tan(pitch)
    for i in range(1, n):
        d = gap * i / n
        t = d / 21.5
        if oz + d * tan - 4.9 * t * t < view.ground(ox + dx * i / n, oy + dy * i / n) + 0.02:
            return False
    return True


def prey(view, r, reach):
    """Enemies worth a burst right now, best first: (score, enemy, shot)."""
    out = []
    for e in view.foes:
        if e["role"] == "aerial" or not e["alive"] or e.get("invulnerable") or e.get("weak"):
            continue
        gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
        if gap > reach:
            continue
        shot = robot_shot(view, r, e)
        if not shot.clear or shot.odds < 0.25:
            continue
        guard = 1 - e.get("defense_buff", 0) + e.get("vulnerability", 0)
        if guard < 0.3:
            continue
        rounds = math.ceil(e["hp"] / (20 * guard)) / shot.odds
        danger = {"sentry": 2.6, "infantry": 1.2, "heavy": 0.3}.get(e["role"], 1.0)
        turn = abs(wrap(shot.yaw - r["aim"])) / 7.0
        out.append((danger / (rounds / 20 + turn + 0.15), e, shot))
    out.sort(key=lambda o: -o[0])
    return out


def on_target(r, shot):
    """The gimbal reaches the solution before the pellet leaves (it slews ahead of each shot)."""
    yaw, pitch = barrel(r)
    return abs(wrap(yaw - shot.yaw)) < 0.05 and abs(pitch - shot.pitch) < 0.02


def lined_up(r, shot, gap, free):
    """`on_target` for a spinning or passing robot, whose plates never let the gun settle.

    A decision holds two pellets, 1/120 s and 7/120 s in, and the gimbal slews all the while. With
    free fire the second one alone is worth the trigger; on a heat budget both have to land.
    """
    yaw, pitch = barrel(r)
    dy, dp = abs(wrap(yaw - shot.yaw)), abs(pitch - shot.pitch)
    if free:
        return dy < 0.30 and dp < 0.12
    slack = 0.05 / max(0.6, gap)
    return dy < 0.045 + slack and dp < 0.03 + slack


def hush(view, kind, face, flight):
    """A pellet landing just before a drone would void its impact on the same plate."""
    land = view.time + flight + 0.03
    for run in view.memory.get("rams", {}).values():
        if run[0] == kind and run[1] == face and run[2] - 0.24 < land < run[2] + 0.02:
            return True
    return False


# ---- Energy mechanism ----------------------------------------------------------------

HUB = (14.0, 7.5, 2.896)
ACROSS = math.sqrt(0.5)  # the shaft points along (1, 1); our face looks back toward our side
FACE = 0.35


def lamp_hit(r, yaw, pitch, lag):
    """Where a pellet leaving after `lag` s crosses the plane of our lamps: (seconds, u, v)."""
    ox, oy, oz = barrel_origin(r)
    vx, vy, vz = r.get("vx", 0.0), r.get("vy", 0.0), r.get("vz", 0.0)
    reach = r.get("muzzle_reach_m", 0.22)
    cp, sp, cy, sy = math.cos(pitch), math.sin(pitch), math.cos(yaw), math.sin(yaw)
    px, py, pz = ox + vx * lag + reach * cp * cy, oy + vy * lag + reach * cp * sy, oz + 0.5 * vz * lag + reach * sp
    speed = muzzle_speed(r)
    wx, wy = speed * cp * cy + vx, speed * cp * sy + vy
    pace = math.hypot(wx, wy)
    closing = (wx + wy) * ACROSS / pace
    gap = (HUB[0] - px + HUB[1] - py) * ACROSS - FACE
    if closing < 0.3 or gap < 0.5:
        return None
    dx, dy, z, t, v = fly((0, 0, pz), (wx, wy, speed * sp + 0.5 * vz), DRAG17, gap / closing)
    if (v[0] + v[1]) * ACROSS < 12.6:
        return None
    x, y = px + dx - HUB[0], py + dy - HUB[1]
    return lag + t, (y - x) * ACROSS, z - HUB[2]


def on_lamp_duty(view, r):
    """The sentry shoots lamps while it is still on the flat run-up, or a little longer to finish."""
    if r["slot"] != 7 or not (view.racing or view.time < 1.15):
        return False  # by then the charging riflemen would be in view: nobody is racing us
    return r["x"] < 8.6 and view.time < 5 or view.obs["runes"][view.team]["hit_count"] >= 3 and view.time < 5.5


def lamps_pending(view, r):
    """Seconds of lamp shooting still to do, beyond the time the run-up takes at full speed."""
    rune = view.obs["runes"][view.team]
    due = 0.42 * (5 - rune["hit_count"]) if rune["status"] != "active" else 0.0
    return due - (8.3 - r["x"]) / 4.0 - max(0.0, 3.6 - r["vx"]) * 0.14


def light_up(view, r, note):
    """Shoot the lit lamp exactly once per visit.

    Two pellets leave per decision, and a second hit on a lamp that has just gone out resets the
    sequence. So the gun waits beside the lamp and swings onto it between the two pellets.
    """
    rune = view.obs["runes"][view.team]
    if rune["status"] == "active" or (rune["status"] != "activating" and not rune.get("small_chances")) or view.time >= 180:
        return None
    if rune["status"] != "activating":
        return {"rune_start": True}
    lamps = rune.get("targets") or []
    lit = next((t for t in lamps if t["lit"]), None)
    if not lit:
        return None
    turn = (rune.get("angular_velocity") or 0.0) * (-1.0 if view.frame.blue else 1.0)

    def lamp(t, ahead):
        x, y = view.frame.point(t["x"], t["y"])
        u, v = (y - HUB[1] - (x - HUB[0])) * ACROSS, t["z"] - HUB[2]
        c, s = math.cos(turn * ahead), math.sin(turn * ahead)
        return u * c - v * s, u * s + v * c

    def place(ahead):
        u, v = lamp(lit, ahead)
        return HUB[0] - ACROSS * (u + FACE), HUB[1] + ACROSS * (u - FACE), HUB[2] + v

    def room(hit):
        """Distance by which a stray pellet clears the nearest lamp."""
        if hit is None:
            return 9.0
        return min(math.hypot(hit[1] - u, hit[2] - v) for u, v in (lamp(t, hit[0]) for t in lamps))

    left = note.get("lamp_wait", -1.0) - view.time
    if left > 0.17:
        return None  # the pellet is still on its way: the gun is free for something else
    if left > 1e-6:
        return {"aim": math.atan2(HUB[1] - r["y"], HUB[0] - r["x"]), "pitch": min(0.76, note["lamp_aim"][1])}
    slew, tilt = 7.0 / 120, 2.5 / 120  # what the gimbal turns in one physics step
    yaw, pitch, flight, _, side, rise = solve_shot(r, place, 7 / 120)
    now_yaw, now_pitch = barrel(r)
    dy, dp = wrap(yaw - now_yaw), pitch - now_pitch
    if side + rise < 0.06 and pitch < 0.76 and abs(dy) < 6.6 * slew and abs(dp) < 6.6 * tilt and r["ammo"] > 1 \
            and r["max_heat"] - r["heat"] >= 20 and r.get("grounded") and abs(r.get("vz", 0)) < 0.3:
        first = lamp_hit(r, now_yaw + clamp(dy, -slew, slew), now_pitch + clamp(dp, -tilt, tilt), 1 / 120)
        if room(first) > 0.21 and not blocked(barrel_origin(r), (yaw, pitch, 2.5), view, r["slot"]):
            note["lamp_wait"] = view.time + 7 / 120 + flight + 0.02
            note["lamp_aim"] = [yaw, pitch]
            return {"aim": yaw, "pitch": pitch, "fire": True}
    # Wait beside the lamp, on the side from which the first pellet passes clear of every other lamp.
    yaw, pitch, flight, _, _, _ = solve_shot(r, place, 19 / 120)
    best = None
    for side in (-0.30, 0.30):
        first = lamp_hit(r, yaw + side * (1 - slew / 0.30), pitch, 13 / 120)
        cost = -min(room(first), 0.4) * 4 + abs(wrap(yaw + side - now_yaw))
        if best is None or cost < best[0]:
            best = (cost, side)
    return {"aim": wrap(yaw + best[1]), "pitch": min(pitch, 0.76)}


# ---- Ground robots -------------------------------------------------------------------


# Opening runs, own frame. The kerb around the central highland has a gap between
# y 6.1 and 8.9 on both sides, where one hop clears the two low steps.
STEP_IN = 10.0
RUNS = {
    7: [(10.8, 5.5), (13.3, 4.95)],
    3: [(10.8, 5.6), (12.8, 5.0), (14.8, 5.2), (17.2, 5.9)],
    4: [(10.8, 8.75), (13.0, 9.4), (15.0, 9.7), (17.0, 9.25), (19.5, 9.4), (21.0, 10.0), (24.5, 9.9)],
}
ROWS = {7: 6.0, 3: 6.35, 4: 8.65}
STEP_OUT = 17.87
HOP_OUT = (0.4, 0.25, 0.1)  # seconds before the rim, thrust, lean


def settle(r, dx, dy, gap):
    """Shuffle the last metre onto a firing position without turning the hull around."""
    if gap < 0.45:
        return {"move": (0.0, 0.0), "brake": True, "leg_height": 0.2}
    course = math.atan2(dy, dx)
    heading = course if math.cos(course - r["heading"]) > 0 else wrap(course + math.pi)
    pace = min(0.6, math.sqrt(4.0 * gap) / 4.1) * max(0.0, abs(math.cos(course - r["heading"])) - 0.3)
    return {"move": (pace * math.cos(course), pace * math.sin(course)), "heading": heading, "brake": True,
            "leg_height": 0.2, "power": 160}


def around(view, r, aim, note):
    """Bend the course past any robot, live or wrecked, that stands in the way."""
    x, y = r["x"], r["y"]
    dx, dy = aim[0] - x, aim[1] - y
    size = math.hypot(dx, dy) or 1.0
    ux, uy = dx / size, dy / size
    worst = None
    for o in [m for m in view.mine.values() if m["slot"] != r["slot"]] + view.foes:
        if o["role"] == "aerial" or abs(o["z"] - r["z"]) > 0.6:
            continue
        # Where the other robot will be when we get there.
        gap = math.hypot(o["x"] - x, o["y"] - y)
        t = min(0.5, gap / 4.0)
        ox, oy = o["x"] + o.get("vx", 0) * t - x, o["y"] + o.get("vy", 0) * t - y
        along, side = ox * ux + oy * uy, -ox * uy + oy * ux
        if 0.05 < along < 1.9 and abs(side) < 0.66 and (worst is None or along < worst[0]):
            worst = (along, side, ox, oy)
    if worst is None:
        note.pop("veer", None)
        return aim
    along, side, ox, oy = worst
    veer = note.get("veer")
    if veer is None:
        veer = -1.0 if side > 0 else 1.0
        if y + veer * 0.9 * ux > 11.2 or y + veer * 0.9 * ux < 3.9:
            veer = -veer
        note["veer"] = veer
    return x + ox - uy * veer * 0.82, y + oy + ux * veer * 0.82


def wriggle(view, r, order, note):
    """Pushing without moving for half a second: back off, then try the other side."""
    speed = math.hypot(r["vx"], r["vy"])
    pushing = math.hypot(*order["move"]) > (0.1 if 10.4 < r["x"] < 17.6 else 0.45)
    if view.time < note.get("back", -1):
        c = r["heading"] + math.pi
        return dict(order, move=(0.8 * math.cos(c), 0.8 * math.sin(c)), heading=r["heading"] + 0.5 * note.get("veer", 1.0))
    if not pushing or speed > 0.35 or not r.get("grounded"):
        note["push"] = view.time
    elif view.time - note.get("push", view.time) > 0.5:
        note["push"] = view.time + 0.5
        note["back"] = view.time + 0.45
        note["veer"] = -note.get("veer", 1.0)
    return order


def follow(view, r, path, note, near=None):
    """Pure pursuit along a polyline, full power on straights, easing off while the hull turns."""
    x, y = r["x"], r["y"]
    end = path[-1]
    left = math.hypot(end[0] - x, end[1] - y)
    k = note.get("leg", 0)
    # Advance past every vertex that now lies behind the robot.
    while k < len(path) - 1:
        ax, ay = path[k]
        bx, by = path[k + 1]
        if (x - ax) * (bx - ax) + (y - ay) * (by - ay) <= 0 and math.hypot(ax - x, ay - y) > 0.35:
            break
        k += 1
    note["leg"] = k
    speed = math.hypot(r["vx"], r["vy"])
    if k == len(path) - 1:
        ahead = (end[0] - x) * math.cos(r["heading"]) + (end[1] - y) * math.sin(r["heading"])
        near = near or (0.8 if r["slot"] == 7 else 0.45)  # a sentry that already fires cleanly stays put
        if left < min(0.45, near) or left < near and speed < 0.5 or left < 1.6 and ahead < 0.5:
            return settle(r, end[0] - x, end[1] - y, 0.0 if left < near else max(left, 0.45))
    reach = 0.5 + 0.16 * speed
    px, py = x, y
    aim = end
    for q in path[k:]:
        d = math.hypot(q[0] - px, q[1] - py)
        if d >= reach:
            u = reach / d
            aim = (px + (q[0] - px) * u, py + (q[1] - py) * u)
            break
        reach -= d
        px, py = q
        aim = q
    if x > 11:
        aim = around(view, r, aim, note)
    course = math.atan2(aim[1] - y, aim[0] - x)
    error = wrap(course - r["heading"])
    pace = 1.0 if abs(error) < 0.25 else clamp(1.35 - 1.4 * abs(error), 0.12, 1.0)
    if k == len(path) - 1:
        pace = min(pace, math.sqrt(6.0 * max(0.0, left)) / 4.1)
    order = {"power": 200, "heading": course, "leg_height": 0.2, "brake": True,
             "move": (pace * math.cos(course), pace * math.sin(course))}
    # The far rim is a 0.1 m lip with a 0.3 m drop behind it: leave the deck in one hop.
    early, thrust, lean = HOP_OUT
    if r["vx"] > 1.2 and STEP_OUT - early * r["vx"] - 0.25 <= x < STEP_OUT - 0.15 and end[0] > STEP_OUT:
        if r.get("grounded") and view.time - note.get("hop", -9) > 1.1:
            order["jump"] = thrust
            note["hop"] = view.time
    if r["vx"] < -0.9 and 10.2 < x < 10.95 and end[0] < 10 and r.get("grounded") and view.time - note.get("hop", -9) > 1.1:
        order["jump"] = 0.3  # the same lip on our own side, going home
        note["hop"] = view.time
    stalled = speed < 0.9 and r.get("grounded") and view.time - note.get("hop", -9) > 1.1
    if stalled and (17.3 < x < 18.3 and end[0] > STEP_OUT or 9.7 < x < 10.8 and end[0] < 10) and abs(error) < 0.5:
        order["jump"] = 0.6
        note["hop"] = view.time
    if x > 15.0 and view.time - note.get("hop", -9) < 0.5:
        order["lean"] = lean
    return wriggle(view, r, order, note)


def climb_in(view, r, row, entry, note):
    """Run straight at the gap in the kerb and hop both steps at speed."""
    if r["x"] > STEP_IN + 0.5:
        return None
    if r["x"] < 7.1:
        course = clamp(math.atan2(row - r["y"], 2.0), -0.4, 0.4)
    else:
        course = clamp(math.atan2(entry[1] - r["y"], max(0.8, entry[0] - r["x"])), -0.5, 0.5)
    order = {"power": 200, "heading": course, "leg_height": 0.16, "brake": True,
             "move": (math.cos(course), math.sin(course))}
    # The clean take-off window is 7.9 to 8.3 m; go on the last decision inside it.
    if r.get("grounded") and r["x"] < 8.7 and r["x"] + 0.1 * r["vx"] > 8.32 and view.time - note.get("hop", -9) > 1.1:
        order["jump"] = 1.0
        note["hop"] = view.time
    slow = math.hypot(r["vx"], r["vy"]) < 0.5
    if not slow or r["x"] < 8.7:
        note["stuck"] = view.time
    elif view.time - note.get("stuck", view.time) > 0.4 and r.get("grounded") and view.time - note.get("hop", -9) > 1.1:
        order["jump"] = 0.9  # landed short, on the lower step or against the rim
        note["hop"] = view.time
    if view.time - note.get("hop", -9) < 0.6:
        order["lean"] = 0.05 if r["slot"] == 7 else 0.09
    return order


DOCKS = ((14.81, 6.69), (13.19, 8.31))  # assembly docks and gantry posts on the deck


def gantry_cuts(ax, ay, bx, by, room):
    """The straight way from a to b runs into the gantry across the middle of the deck."""
    for k in range(1, 12):
        u = k / 12
        x, y = ax + (bx - ax) * u, ay + (by - ay) * u
        along = clamp(((x - 14.0) - (y - 7.5)) * ACROSS, -1.15, 1.15)
        if math.hypot(x - 14.0 - along * ACROSS, y - 7.5 + along * ACROSS) < room:
            return True
    return False


def on_deck(x, y):
    return 10.4 < x < 17.6 and 3.0 < y < 12.0


def deck_drive(view, r, goal, note, near=0.3):
    """Drive between two points of the central highland, round the gantry if it is in the way."""
    x, y = r["x"], r["y"]
    path = [goal]
    if gantry_cuts(x, y, goal[0], goal[1], 0.62):
        path = min(([c, goal] for c in ((15.8, 5.7), (12.2, 9.3))),
                   key=lambda p: math.hypot(p[0][0] - x, p[0][1] - y) + math.hypot(p[0][0] - goal[0], p[0][1] - goal[1]))
    way = note.setdefault("deck", {})
    way["leg"] = 0
    return follow(view, r, path, way, near)


def sees(x, y, tx, ty, room=0.43):
    """Flat line of fire that passes clear of both docks."""
    dx, dy = tx - x, ty - y
    size = math.hypot(dx, dy) or 1.0
    for px, py in DOCKS:
        along = ((px - x) * dx + (py - y) * dy) / size
        if 0.0 < along < size and abs((px - x) * dy - (py - y) * dx) / size < room:
            return False
    return True


# Stands within reach of the base, clear of the raised centre whose edge pins the wheels.
PERCHES = [(13.2 + 0.25 * i, y) for i in range(14) for y in (4.6, 5.0, 5.4)]
PERCHES += [(15.6, 9.6), (16.1, 9.2), (16.6, 8.4), (16.6, 7.6), (15.0, 9.9)]


def lane_open(view, me, x, y):
    """Nobody stands in the first metres of the line from here to the base's forward plate."""
    dx, dy = 25.49 - x, 7.5 - y
    size = math.hypot(dx, dy)
    for o in [m for m in view.mine.values() if m["slot"] != me] + view.foes:
        if o["role"] == "aerial":
            continue
        along = ((o["x"] - x) * dx + (o["y"] - y) * dy) / size
        if 0.1 < along < 3.5 and abs((o["x"] - x) * dy - (o["y"] - y) * dx) / size < 0.42:
            return False
    return True


def vantage(view, r, note):
    """A sentry position that sees the enemy base and the rival sentry at once."""
    rival = view.rival
    if rival and rival["alive"] and on_deck(rival["x"], rival["y"]) and math.hypot(rival["vx"], rival["vy"]) < 0.8:
        note["rival"] = [rival["x"], rival["y"]]
    spot = note.get("rival")
    held = note.get("perch")
    if spot is None:
        return held
    here = (r["x"], r["y"])
    blind = view.time - max(note.get("saw", view.time), r.get("last_shot_time", -99)) > 0.8
    if held and sees(*held, *spot, 0.40) and not blind:
        return held
    options = []
    for p in PERCHES:
        if not sees(*p, *spot) or math.hypot(p[0] - spot[0], p[1] - spot[1]) < 1.3 or not lane_open(view, r["slot"], *p):
            continue
        if any(o["role"] != "aerial" and o["alive"] and math.hypot(o["x"] - p[0], o["y"] - p[1]) < 0.75 for o in view.foes) \
                or any(m["slot"] in (3, 4) and math.hypot(m["x"] - p[0], m["y"] - p[1]) < 0.75 for m in view.mine.values()):
            continue
        way = math.hypot(p[0] - here[0], p[1] - here[1]) + (2.5 if gantry_cuts(*here, *p, 0.62) else 0.0)
        options.append((way, p))
    if options:
        note["perch"] = held = min(options)[1]
        note["saw"] = view.time
    return held


def depot(view, r):
    """Nearest card on the deck where we may trade: an outpost position under our full control."""
    out = []
    for owner, card in ((view.enemy, (16.85, 4.42)), (view.team, (11.15, 10.65))):
        hold = view.obs["positions"][owner + "_outpost"]
        if hold["controller"] == view.team and hold["control"] == "full":
            out.append((math.hypot(card[0] - r["x"], card[1] - r["y"]), card))
    return min(out)[1] if out else None


def advance(view, r, note):
    slot = r["slot"]
    path = RUNS[slot]
    run_up = climb_in(view, r, ROWS[slot], path[0], note)
    if run_up:
        return run_up
    if on_deck(r["x"], r["y"]) and not r.get("weak") and view.coins >= (10 if slot == 7 or not view.racing else 160):
        # A quiet moment, with the rival sentry down, is the time to fill up: the card sees the base too.
        e = view.rival
        calm = slot == 7 and view.racing and not (e and e["alive"] and not e.get("weak") and on_deck(e["x"], e["y"]))
        card = depot(view, r) if r["ammo"] < (120 if calm else 25) else None
        if card:
            return deck_drive(view, r, card, note, 0.16)
    if (view.brawl or view.racing and slot != 3) and on_deck(r["x"], r["y"]):
        if slot == 7 and r["x"] > 12.6:
            spot = vantage(view, r, note)
            if spot:
                return deck_drive(view, r, spot, note, 0.25)
        if slot == 4 and r["x"] > 12.0:
            return deck_drive(view, r, POST_4, note, 0.45)
    return follow(view, r, path, note)


BEAT = 0.2  # tolerated phase error before the hull is nudged


def metronome(r, shot):
    """Keep an even beat of impacts on the plate.

    A plate counts one pellet per 0.05 s. Pellets leave exactly that far apart, so any jitter in
    flight time makes the plate drop some of them. Standing where the flight ends mid-way through
    a time step keeps the beat clean; at most 8 cm of range decides it.
    """
    phase = shot.flight / STEP % 1.0 - 0.5
    if abs(phase) < BEAT:
        return (0.0, 0.0)
    c, s = math.cos(shot.yaw), math.sin(shot.yaw)
    along = math.cos(r["heading"] - shot.yaw)
    if abs(along) < 0.8:
        return (0.0, 0.0)
    pace = clamp(phase * 0.35, -0.12, 0.12)
    return (c * pace, s * pace)


START_AMMO = {7: 220, 3: 60, 4: 70}
WARD_REACH = {7: 6.5, 3: 9.0, 4: 3.5}  # metres within which each robot answers enemy robots
SPIN = 8.5  # rad/s asked for while standing; what the hull reaches stays within the gimbal's 7


BRAWL_SPIN = 3.0  # slow enough for the gimbal to change targets while the hull turns
POST_4 = (15.7, 9.4)  # north side of the deck: sees the enemy sentry's usual stand, blocks nobody
STROLL = 0.4


def soldier(view, r, note):
    slot = r["slot"]
    if not r["alive"]:
        return {"revive": buy_back(view, r)}
    away = errand(view, r, note)
    if away:
        away["field"] = True  # already in field coordinates
        shot = None if r.get("weak") else structure_shot(view, r)
        if shot and r["ammo"] > 0 and r["max_heat"] - r["heat"] >= 20:
            away.update(aim=view.frame.angle(shot.yaw), pitch=shot.pitch, fire=on_target(r, shot))
        return away
    order = advance(view, r, note)
    if view.tick == 0 and slot != 7:
        order["profile"] = {"chassis": "power", "weapon": "burst"}
    order.update(shopping(view, r, note))
    if r.get("weak"):
        return order
    if slot == 7 and view.racing and 1.15 < view.time < 3.0 and r["x"] < 7.0 and lamps_pending(view, r) > 0.1:
        order["move"] = tuple(v * STROLL for v in order["move"])  # from the deck the lamps are too steep
    shot = structure_shot(view, r)
    if shot or not view.base_open or r["ammo"] == 0:
        note["saw"] = view.time
    if math.hypot(*order["move"]) < 0.02 and r.get("grounded") and "jump" not in order and r["upright"] > 0.95:
        order.pop("heading", None)
        order["yaw_rate"] = SPIN if not view.brawl else BRAWL_SPIN
        if shot and view.base_open:
            order["move"] = metronome(r, shot)
    hunted = pick_fight(view, r, shot, note)
    if hunted:
        shot = hunted
    lamps = light_up(view, r, note) if on_lamp_duty(view, r) else None
    if lamps:
        order.update(lamps)
    if lamps and "aim" in lamps:
        order.setdefault("fire", False)
    elif shot:
        order["aim"], order["pitch"] = shot.yaw, shot.pitch
        room = r["max_heat"] - r["heat"] >= 20 or r.get("posture_enhanced")
        if not hunted:
            if view.base_open and slot != 7 and r["x"] < 20:
                # On the deck only the forward plate is in view: use the beats the sentry leaves free.
                room = room and (view.lull() or view.time < 5 and slot == 3)
            elif not view.base_open and view.time < 3.9:
                # The drones and the sentry break the outpost; bursts are kept for the base.
                helps = slot == 7 or slot == 3 and not view.racing and view.time > 1.5 and shot.odds > 0.3
                room = room and helps and not view.rams_suffice()
        ready = lined_up(r, shot, shot.gap, r.get("posture_enhanced")) if hunted and view.brawl else on_target(r, shot)
        order["fire"] = bool(ready and not shot.hold and r["ammo"] > 0 and room)
    else:
        order["aim"], order["pitch"] = 0.0, 0.05
    if slot == 7:
        order.update(stance(view, r, shot, note))
    return order


WORTH = {"sentry": 1300.0, "infantry": 900.0, "heavy": 60.0}  # base damage a kill saves


def give_up(view, r, note):
    """Drop a target that swallows a burst without losing health: something we cannot see is in the way."""
    book = note.setdefault("burst", {})
    prey = note.get("prey")
    e = next((e for e in view.foes if e["id"] == prey), None)
    if e is None or book.get("id") != prey or e["hp"] < book["hp"] or e["hp"] > book["hp"] + 60:
        note["burst"] = {"id": prey, "hp": e["hp"] if e else 0, "ammo": r["ammo"]}
    elif book["ammo"] - r["ammo"] >= 14:
        note["skip"] = [prey, view.time + 3.0]
        note["prey"] = None
        note["burst"] = {}


def brawl_target(view, r, note):
    """In a two-sided race every kill silences guns that would otherwise reach our base or sentry."""
    give_up(view, r, note)
    skip = note.get("skip") or [None, 0]
    best = None
    for e in view.foes:
        if e["role"] == "aerial" or not e["alive"] or e.get("invulnerable") or e.get("weak"):
            continue
        gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
        if gap > 9.0 or e["id"] == skip[0] and view.time < skip[1]:
            continue
        shot = robot_shot(view, r, e)
        guard = 1 - e.get("defense_buff", 0) + e.get("vulnerability", 0)
        if not shot.clear or shot.odds < 0.2 or guard < 0.3:
            continue
        rounds = math.ceil(e["hp"] / (20 * guard)) / shot.odds
        turn = abs(wrap(shot.yaw - r["aim"])) / 6.0
        score = WORTH.get(e["role"], 100.0) / (rounds / 20 + turn + 0.2) * (1.5 if note.get("prey") == e["id"] else 1.0)
        if best is None or score > best[0]:
            best = (score, e, shot)
    note["prey"] = best[1]["id"] if best else None
    return best


def pick_fight(view, r, shot, note):
    """Enemy robots come first only where shooting them speeds the base kill up."""
    slot = r["slot"]
    if view.brawl:
        found = brawl_target(view, r, note)
        if found:
            found[2].gap = math.hypot(found[1]["x"] - r["x"], found[1]["y"] - r["y"])
            return found[2]
        return None
    options = prey(view, r, 11.0)
    for score, e, best in options:
        # Five seconds on that card and the base closes again.
        if e["id"] in view.intruders and slot != 7:
            return best
    options = [o for o in options if math.hypot(o[1]["x"] - r["x"], o[1]["y"] - r["y"]) < WARD_REACH[slot]]
    if not options:
        return None
    score, e, best = options[0]
    if not view.base_open and shot:
        return None if view.time < 4 else best
    if slot == 7:
        return None if shot else best  # trading shots costs more base damage than it saves
    if slot == 4 and r["x"] > 18.5 or shot and (r["x"] > 22 or view.lull()):
        return None  # the burst is for the base
    gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
    # Heat spent now has to be gone again when the sentry's free fire ends.
    ready = max(40.0, view.free_fire_left() * r.get("cooling_rate", 10.0)) if slot == 3 else 40.0
    keep = ready if gap > 4.0 else r["max_heat"]
    return best if r["heat"] < keep else None


def shopping(view, r, note):
    if view.time < 0.99:
        return {}
    slot = r["slot"]
    if not note.get("bought"):
        note["bought"] = True
        return {"buy_ammo": {"amount": START_AMMO[slot], "remote": False}}
    quiet = view.time - max(r.get("last_shot_time", -99), r.get("last_damage_time", -99)) >= 6.0
    if r["ammo"] < (60 if slot == 7 else 25) and not r.get("weak") and view.coins >= (10 if slot == 7 or not view.racing else 160):
        want = int(min(100 if slot == 7 else 40, view.coins // 10 * 10))
        if view.can_trade(r):
            return {"buy_ammo": {"amount": want, "remote": False}}
        if quiet and view.coins >= (350 if view.racing else 150) and not r.get("pending_ammo"):
            return {"buy_ammo": {"amount": 100, "remote": True}}
    return {}


def buy_back(view, r):
    """Paid revival at once for the sentry; riflemen only while the sentry stays covered."""
    price = math.ceil(max(view.time, 0.05) / 60) * 80 + 20 * (1 if r["slot"] == 7 else r.get("level", 1))
    if view.coins < price:
        return False
    return r["slot"] == 7 or view.coins >= price + (200 if view.racing else 100)


def stance(view, r, shot, note):
    """Attack posture from the first second; spend the heat-free budget once the base is open."""
    enhanced = r.get("posture_enhanced")
    spent = (r.get("posture_enhanced_time") or [0, 0, 0])[0]
    if view.time >= r.get("posture_ready_at", 0) - 1e-6:
        if enhanced and spent < 12 and r["hp"] <= 80 and view.time - r.get("last_damage_time", -99) < 0.5 and buy_back(view, r):
            return {"posture": "attack", "posture_enhanced": False}
        if view.base_open and shot and shot.odds > 0.5 and spent < 14.9 and r["hp"] > 80:
            if not enhanced:
                return {"posture": "attack", "posture_enhanced": True}
        elif r.get("posture") != "attack":
            return {"posture": "attack"}
    return {}


# ---- Long games ----------------------------------------------------------------------


def walk(view, slot, point, note, tolerance=0.3):
    """Field-frame drive along the public road graph, with a push-off when it jams."""
    r = view.raw[slot]
    gap = math.hypot(point[0] - r["x"], point[1] - r["y"])
    if gap <= tolerance:
        note.pop("seen", None)
        return {"move": (0.0, 0.0), "brake": True}
    if view.time < note.get("shove_until", -1):
        return {"move": note["shove"], "heading": r["heading"], "power": 200}
    move = navigate(r, point, view.obs["arena"])
    seen = note.get("seen")
    if not seen or math.hypot(seen[1] - r["x"], seen[2] - r["y"]) > 0.15:
        note["seen"] = [view.time, r["x"], r["y"]]
    elif view.time - seen[0] > 1.6 and math.hypot(*move) > 0.05:
        note["turns"] = note.get("turns", 0) + 1
        back = math.atan2(move[1], move[0]) + math.pi + (0.9 if note["turns"] % 2 else -0.9)
        note.update(shove=[0.7 * math.cos(back), 0.7 * math.sin(back)], shove_until=view.time + 0.7, seen=None)
    out = {"move": tuple(move), "power": 200 if r.get("supercap_energy_j", 0) > 250 else 60}
    if getattr(move, "heading", None) is not None:
        out["heading"] = move.heading
    return out


def errand(view, r, note):
    """Reasons to leave the line: weak after a free revival, or dry with nothing left to buy with."""
    slot = r["slot"]
    home = zone_center(view.obs["arena"], view.team + "_supply")
    stuck_weak = r.get("weak") and r.get("invulnerable_until", 0) - view.time > 3.5
    dry = r["ammo"] == 0 and not r.get("pending_ammo") and view.time > 12
    if on_deck(r["x"], r["y"]) and not note.get("home"):
        card = depot(view, r)
        if card and stuck_weak:
            order = deck_drive(view, r, card, note, 0.16)  # a card we fully hold also ends the weakness
            order["move"], order["heading"] = view.frame.vector(*order["move"]), view.frame.angle(order.get("heading", r["heading"]))
            return order
        if dry and (card and view.coins >= 10 or view.racing and slot != 7):
            return None
    if stuck_weak or note.get("home") or (dry and view.coins < 150 and (slot == 7 or view.coins >= 10)):
        note["home"] = True
        raw = view.raw[slot]
        there = view.team + "_supply" in (raw.get("zone_contacts") or {})
        if there and not r.get("weak") and r["hp"] > 0.7 * r["max_hp"] and (r["ammo"] > 0 or view.coins < 10):
            note.update(home=False, leg=0)
            note.pop("retreat", None)
            return None
        if 5.0 < r["x"] < 17.6 and r["y"] < 11.0:
            # From the deck, drop off its near edge instead of taking the long road round.
            row = 6.3 if r["y"] < 7.5 else 8.7
            out = [(12.6, 5.0 if row < 7.5 else 9.6), (10.8, row), (4.4, row)]
            way = note.setdefault("retreat", {"leg": 0 if r["x"] > 12.6 else 1 if r["x"] > 10.8 else 2})
            order = follow(view, r, out, way)
            order["move"], order["heading"] = view.frame.vector(*order["move"]), view.frame.angle(order.get("heading", 0.0))
        else:
            order = walk(view, slot, home, note)
        if there and r["ammo"] < 60 and view.coins >= 10:
            order["buy_ammo"] = {"amount": int(min(100, view.coins // 10 * 10)), "remote": False}
        return order
    # Back from the supply zone: rejoin the lane before the run-up.
    if r["x"] < 5.5 and r["y"] > 9.6 or r["x"] < 3.6 and view.time > 12:
        return walk(view, slot, view.frame.point(5.2, ROWS[slot]), note)
    return None


LEVEL_OPENS = {1: 0.0, 2: 60.0, 3: 120.0}


def porter(view, note):
    """The heavy robot only matters if the rush stalls: units, three assemblies, then the 42 mm gun."""
    r, obs, arena, team = view.raw[1], view.obs, view.obs["arena"], view.team
    if not r["alive"]:
        price = math.ceil(max(view.time, 0.05) / 60) * 80 + 20 * r.get("level", 1)
        return {"revive": view.time > 45 and view.coins >= price + 250}
    if view.time < 1.5:
        return {"move": (0.0, 0.0), "brake": True}
    supply = zone_center(arena, team + "_supply")
    if r.get("weak"):
        return walk(view, 1, supply, note)
    launcher = r.get("launcher", "locked")
    core = obs["assemblies"][team]
    done = obs["teams"][team].get("completed_difficulties") or []
    work = assembly_work_point(r, arena)
    frame = arena["assembly_frames"][team]["origin"]
    plinth = zone_center(arena, team + "_assembly")
    dock = math.atan2(frame[1] - plinth[1], frame[0] - plinth[0])
    gap = math.hypot(work[0] - r["x"], work[1] - r["y"])
    if core["stage"] in ("moving", "inserting") and gap < 1.2:
        order = {"move": (0.0, 0.0), "brake": True} if gap < 0.16 else walk(view, 1, work, note, 0.1)
        if core.get("blocked_reason") == "arm_out_of_reach" and core.get("difficulty") == 3:
            # A tilted core sits off the dock's centre line: shift the hull sideways after it.
            note.setdefault("creep", view.time)
            waited = view.time - note["creep"]
            if waited > 24:
                note["skip3"] = True  # not worth the match: fit the gun early and wait for the timer
                return {"move": (0.0, 0.0), "brake": True, "assembly_cancel": True}
            side = (core.get("current_pose") or [0.0, 0.0])[1] * (0.5, 0.9, 0.7, 0.2)[int(waited / 5.0) % 4]
            across = arena["assembly_frames"][team]["y_axis"]
            tx, ty = work[0] + side * across[0] - r["x"], work[1] + side * across[1] - r["y"]
            off = math.hypot(tx, ty)
            if off > 0.02 and waited > 2.0:
                pace = min(0.12, 0.04 + off * 0.8)
                order["move"] = (tx / off * pace, ty / off * pace)
        else:
            note.pop("creep", None)
        cores = core.get("cores") or [core]
        order.update(heading=dock, assembly_insert=True, assembly_lift=True, assembly_flip=True, assembly_confirm=True,
                     assembly_rotate=cores[0].get("target_rotation") or 0.0)
        return order
    if launcher in ("unlocked", "installing"):
        bench = workbench_point(r, arena)
        if math.hypot(bench[0] - r["x"], bench[1] - r["y"]) > 0.25:
            return walk(view, 1, bench, note, 0.2)
        order = {"move": (0.0, 0.0), "brake": True, "install_launcher": True}
        if r["ammo"] < 12 and view.coins >= 120:
            order["buy_ammo"] = {"amount": 12, "remote": False}
        return order
    level = next((k for k in (1, 2, 3) if k not in done), None)
    if level == 3 and note.get("skip3"):
        bench = workbench_point(r, arena)
        if launcher == "locked":
            if math.hypot(bench[0] - r["x"], bench[1] - r["y"]) > 0.25:
                return walk(view, 1, bench, note, 0.2)
            order = {"move": (0.0, 0.0), "brake": True, "install_launcher": True}
            if r["ammo"] < 12 and view.coins >= 120:
                order["buy_ammo"] = {"amount": 12, "remote": False}
            return order
        level = None
    if launcher in ("fitted", "installed") or level is None:
        return gunner(view, r, note, supply)
    carried = r.get("carried_units", 0)
    pick = resource_pickup_point(r, arena)
    near_pick = math.hypot(pick[0] - r["x"], pick[1] - r["y"])
    left = obs["teams"][team].get("energy_units_left", 0)
    if left > 0 and (carried == 0 or carried < 2 and near_pick < 1.0):
        hub = next(f for f in arena["field_geometry"]["fixtures"] if f["kind"] == "resource" and f["team"] == team)
        face = math.atan2(hub["pick_dir"][1], hub["pick_dir"][0])
        off = abs((r["x"] - pick[0]) * math.sin(face) - (r["y"] - pick[1]) * math.cos(face))
        order = {"move": (0.0, 0.0), "brake": True} if near_pick < 0.12 and off < 0.05 else walk(view, 1, pick, note, 0.03)
        order.update(heading=face, pickup_arm=carried % 2, pick_unit=near_pick < 0.3 and off < 0.05)
        return order
    if carried == 0:
        return gunner(view, r, note, supply)
    if gap > 0.16:
        order = walk(view, 1, work, note, 0.1)
        pace = math.hypot(*order["move"])
        if gap < 1.0 and 0 < pace < 0.25:
            order["move"] = tuple(v / pace * 0.25 for v in order["move"])
        return order
    order = {"move": (0.0, 0.0), "brake": True, "heading": dock}
    if view.time >= LEVEL_OPENS[level] and core["stage"] not in ("moving", "inserting"):
        order["assembly"] = level
    return order


def gunner(view, r, note, supply):
    """42 mm fire on the base from the near side of the deck."""
    if r["ammo"] == 0 and view.coins < 150 and not r.get("pending_ammo"):
        return walk(view, 1, supply, note)
    order = walk(view, 1, view.frame.point(12.3, 9.9), note, 0.5)
    quiet = view.time - max(r.get("last_shot_time", -99), r.get("last_damage_time", -99)) >= 6
    if r["ammo"] < 3 and quiet and view.coins >= 150 and not r.get("pending_ammo"):
        order["buy_ammo"] = {"amount": 10, "remote": True}
    mine = view.mine[1]
    shot = structure_shot(view, mine)
    if shot:
        order["aim"], order["pitch"] = view.frame.angle(shot.yaw), shot.pitch
        order["fire"] = bool(on_target(mine, shot) and r["ammo"] > 0 and r["max_heat"] - r["heat"] >= 100)
    return order


def world_order(view, order):
    """Turn an own-frame order back into the field frame."""
    f = view.frame
    out = dict(order)
    if out.pop("field", False):
        return action(**out)
    mx, my = f.vector(*out.pop("move", (0.0, 0.0)))
    size = max(1.0, math.hypot(mx, my))
    for key in ("heading", "aim"):
        if out.get(key) is not None:
            out[key] = f.angle(out[key])
    return action(move=(mx / size, my / size), **out)


def fly_team(view, note):
    return action(drones=Swarm(view).orders())


def act(obs, state):
    memory = state or {}
    view = View(obs, memory)
    notes = memory.setdefault("unit", {})
    jobs = {
        "6": fly_team,  # first: the riflemen read which plates the drones have claimed
        "7": lambda v, note: world_order(v, soldier(v, v.mine[7], note)),
        "3": lambda v, note: world_order(v, soldier(v, v.mine[3], note)),
        "4": lambda v, note: world_order(v, soldier(v, v.mine[4], note)),
        "1": lambda v, note: action(**porter(v, note)),
    }
    orders = {}
    for slot, job in jobs.items():
        if slot not in obs["controlled_ids"]:
            continue
        try:
            orders[slot] = job(view, notes.setdefault(slot, {}))
        except Exception as error:  # one robot's bad moment must not disable the other four
            if memory.get("faults", 0) < 5:
                memory["faults"] = memory.get("faults", 0) + 1
                print(f"t={view.time:.1f} slot {slot}: {type(error).__name__}: {error}")
            orders[slot] = action()
    return orders, memory
