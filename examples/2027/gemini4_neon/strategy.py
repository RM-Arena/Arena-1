"""Gemini 4 Neon: RMUC 2027 whole-team hunter-assault strategy.

Lineup: 1: 2712 (HV-D), 3: 305 (I-L), 4: 305 (I-L), 6: 2761 (AS-4), 7: 2772 (S27-L).

All tactical computations run in a single normalized "own" frame attacking toward +x;
blue observations are rotated by pi on entry and commands rotated back on exit.
Only public match observations and referee broadcasts are used.
"""
import math

from sdk import (
    DESIGNS,
    action,
    assembly_work_point,
    muzzle_speed,
    navigate,
    resource_pickup_point,
    terrain_height,
    workbench_point,
    zone_center,
)

LENGTH, WIDTH = 28.0, 15.0
TAU = 2.0 * math.pi
OUTPOST_SPIN = 0.8 * math.pi
DRAG17 = 0.5 * 1.225 * 0.47 * math.pi * 0.0084**2 / 0.0032
DRAG42 = 0.5 * 1.225 * 0.47 * math.pi * 0.02125**2 / 0.0445
STEP = 1.0 / 120.0
TILT_C, TILT_S = math.cos(math.pi / 12.0), math.sin(math.pi / 12.0)

# Upright fixtures above barrel height, own frame: x, y, half-width, bottom, top.
PILLARS = (
    (14.79, 6.71, 0.15, 0.50, 3.10),
    (13.21, 8.29, 0.15, 0.50, 3.10),
    (14.81, 6.69, 0.42, 0.50, 0.95),
    (13.19, 8.31, 0.42, 0.50, 0.95),
    (13.01, 8.49, 0.30, 1.72, 2.05),
    (14.99, 6.51, 0.30, 1.72, 2.05),
)

GROUND = {}


def wrap(a):
    return (a + math.pi) % TAU - math.pi


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


def rotate(q, v):
    x, y, z, w = q
    vx, vy, vz = v
    tx = 2.0 * (y * vz - z * vy)
    ty = 2.0 * (z * vx - x * vz)
    tz = 2.0 * (x * vy - y * vx)
    return (
        vx + w * tx + y * tz - z * ty,
        vy + w * ty + z * tx - x * tz,
        vz + w * tz + x * ty - y * tx,
    )


# ---- Normalized own frame (+x offense) -----------------------------------------------


class Frame:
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
        return dict(
            p,
            center=[*self.point(p["center"][0], p["center"][1]), p["center"][2]],
            normal=[*self.vector(n[0], n[1]), n[2]],
        )


# ---- Ballistics & Gunnery ------------------------------------------------------------


def barrel_origin(r):
    lift = rotate(r.get("quaternion", (0, 0, 0, 1)), (0, 0, r.get("muzzle_height_m", 0.47)))
    return r["x"] + lift[0], r["y"] + lift[1], r.get("z", 0.0) + lift[2]


def fly(origin, velocity, drag, reach):
    x = y = 0.0
    z = origin[2]
    vx, vy, vz = velocity
    t = 0.0
    k = drag * STEP
    gone = 0.0
    while t < 3.0:
        speed = math.sqrt(vx * vx + vy * vy + vz * vz)
        ax = -k * speed * vx
        ay = -k * speed * vy
        az = -9.81 * STEP - k * speed * vz
        dx = (vx + 0.5 * ax) * STEP
        dy = (vy + 0.5 * ay) * STEP
        dz = (vz + 0.5 * az) * STEP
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
    speed = muzzle_speed(r)
    drag = DRAG42 if r["role"] == "heavy" else DRAG17
    ox, oy, oz = barrel_origin(r)
    rvx, rvy, rvz = r.get("vx", 0.0), r.get("vy", 0.0), r.get("vz", 0.0) * 0.5
    ox, oy, oz = ox + rvx * lag, oy + rvy * lag, oz + rvz * lag
    muzzle = r.get("muzzle_reach_m", 0.22)
    p0 = where(0.0)
    tx, ty, tz = where(lag + math.hypot(p0[0] - ox, p0[1] - oy) / (0.85 * speed))
    yaw = math.atan2(ty - oy, tx - ox)
    gap = math.hypot(tx - ox, ty - oy)
    pitch = clamp(math.atan2(tz - oz, gap) + 0.5 * 9.81 * gap / (0.8 * speed * speed), -0.26, 0.78)
    result = None
    for _ in range(3):
        cp, sp = math.cos(pitch), math.sin(pitch)
        cy, sy = math.cos(yaw), math.sin(yaw)
        px, py, pz = ox + muzzle * cp * cy, oy + muzzle * cp * sy, oz + muzzle * sp
        gap = math.hypot(tx - px, ty - py)
        dx, dy, z, t, v = fly(
            (0.0, 0.0, pz),
            (speed * cp * cy + rvx, speed * cp * sy + rvy, speed * sp + rvz),
            drag,
            gap,
        )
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
    ramp = lambda t: t * t / 10.0 if t < 5.0 else t - 2.5
    return angle + direction * OUTPOST_SPIN * (ramp(now + ahead) - ramp(now))


# ---- Drone Swarm (#6, 2761 AS-4) -----------------------------------------------------

DRONE_PULL = 6.1
DRONE_GAIN = 4.0
RAMS = [
    (push, lean)
    for push in (3.0, 4.4, 2.2)
    for lean in (0.0, 0.5, -0.5, 0.85, -0.85)
    if push * math.cos(lean) > 1.8
]
PLATE_REST = 0.23


class Swarm:
    """Four-drone minimum-jerk striker: breaks outpost fast, then hammers base side plates."""

    def __init__(self, view):
        self.view = view
        self.hangar = view.mine[6]
        design = DESIGNS.get(str(self.hangar.get("model_slot") or 6), {}).get("drone", {})
        self.speed = design.get("speed_reference_mps", 6.0)
        self.climb = design.get("climb_mps", 2.0)
        self.radius = design.get("radius_m", 0.0705)
        self.booked = {}

    def targets(self):
        v = self.view
        if v.base_open:
            # Leave front face (normal x < 0) clear for sentry's 20 Hz stream.
            return "base", v.foe_base, [p for p in v.foe_base["armor_plates"] if p["normal"][0] > 0.0]
        if v.foe_outpost:
            return "outpost", v.foe_outpost, v.foe_outpost["armor_plates"]
        return None, None, []

    def orders(self):
        kind, body, plates = self.targets()
        out = {}
        fleet = [d for d in self.hangar.get("drones", []) if d["state"] != "disabled"]
        if body:
            fleet.sort(key=lambda d: math.hypot(d["x"] - body["x"], d["y"] - body["y"]))
        for d in fleet:
            cmd = self.order(d, kind, body, plates)
            if cmd:
                out[str(d["index"])] = cmd
        return out

    def order(self, d, kind, body, plates):
        v = self.view
        if d["state"] in ("docked", "down"):
            return {"launch": True} if body and d["battery_wh"] > 0.3 else None
        if not body or d["battery_wh"] < 0.15:
            return {"dock": True}
        exit_vec = self.leave(d)
        if exit_vec:
            x, y = v.frame.vector(*exit_vec)
            return {"move": [round(x, 4), round(y, 4), round(clamp((2.2 - d["z"]) * 2.0, -0.4, 0.4), 4)]}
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
        fall = (z - d["z"]) / max(0.16, horizon - 0.12)
        vz = clamp(fall, -self.climb, self.climb) / self.climb
        x, y = v.frame.vector(wanted[0] / self.speed, wanted[1] / self.speed)
        size = max(1.0, math.hypot(x, y))
        return {"move": [round(x / size, 4), round(y / size, 4), round(vz, 4)]}

    def keep_run(self, d, kind, body, plates, run):
        if not run or run[0] != kind or run[4] != d.get("strikes", 0):
            return None
        left = run[2] - self.view.time
        plate = next((p for p in plates if p["face"] == run[1]), None)
        if left < -0.08 or plate is None:
            return None
        if body["armor_hit_times"][run[1]] + 0.2 > run[2] or any(
            abs(left - t) < 0.2 for t in self.booked.get(run[1], ())
        ):
            return None
        return self.run_in(d, kind, body, plate, left, run[3], 2.2 if left < 0.45 else 1.4)

    def plate_at(self, kind, body, p, ahead):
        n = p["normal"]
        a = math.atan2(n[1], n[0])
        radius = math.hypot(p["center"][0] - body["x"], p["center"][1] - body["y"])
        if kind == "outpost" and not body.get("rotation_stopped"):
            a = spun(a, self.view.time, ahead, self.view.spin)
        return a, radius

    def strike(self, d, kind, body, p):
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
        v = self.view
        px, py, vx, vy = d["x"], d["y"], d["vx"], d["vy"]
        rx, ry = px - body["x"], py - body["y"]
        gap = math.hypot(rx, ry)
        turning = kind == "outpost" and not body.get("rotation_stopped")
        gain = 1.2 if v.time < d.get("recover_until", 0.0) else DRONE_GAIN
        pull = (DRONE_PULL if gain > 2.0 else min(DRONE_PULL, gain * self.speed)) * slack
        horizon = max(horizon, 0.04)
        a, radius = self.plate_at(kind, body, p, horizon)
        nx, ny = math.cos(a), math.sin(a)
        reach = radius + self.radius - 0.012
        if kind == "outpost":
            facing = (rx * nx + ry * ny) / (gap or 1.0)
            if facing < (-0.45 if gap > 1.3 else 0.15 if gap > 0.7 else 0.35):
                return None
        spin = OUTPOST_SPIN * v.spin * min(1.0, (v.time + horizon) / 5.0) if turning else 0.0
        gx, gy = body["x"] + nx * reach, body["y"] + ny * reach
        push, lean = ram
        c, w = math.cos(lean), math.sin(lean)
        fx = -(nx * c - ny * w) * push - ny * reach * spin
        fy = -(ny * c + nx * w) * push + nx * reach * spin
        z = p["center"][2]
        if horizon < 0.13:
            wx, wy = (gx - px) / horizon, (gy - py) / horizon
            if math.hypot(gx - px, gy - py) > 0.12 + horizon * math.hypot(vx, vy):
                return None
            return horizon, p["face"], (wx * 0.6 + fx, wy * 0.6 + fy), z, ram
        t2 = horizon * horizon
        ax = (6.0 * (gx - px) - horizon * (4.0 * vx + 2.0 * fx)) / t2
        ay = (6.0 * (gy - py) - horizon * (4.0 * vy + 2.0 * fy)) / t2
        if ax * ax + ay * ay > pull * pull:
            return None
        bx = (-6.0 * (gx - px) + horizon * (2.0 * vx + 4.0 * fx)) / t2
        by = (-6.0 * (gy - py) + horizon * (2.0 * vy + 4.0 * fy)) / t2
        if bx * bx + by * by > (DRONE_PULL * 1.05 * slack) ** 2 or abs(z - d["z"]) > 0.05 + self.climb * horizon:
            return None
        core = 0.30 if kind == "outpost" else 0.02
        if slack == 1.0 and not self.path_ok(rx, ry, vx, vy, ax, ay, bx, by, horizon, core, kind == "base"):
            return None
        share = min(1.0, 0.05 / horizon)
        ux, uy = ax * (1.0 - share) + bx * share, ay * (1.0 - share) + by * share
        lead = 1.0 / gain + 0.05
        return horizon, p["face"], (vx + ux * lead, vy + uy * lead), self.level(d, body, z), ram

    def path_ok(self, x, y, vx, vy, ax, ay, bx, by, horizon, core, lane):
        jx, jy = (bx - ax) / horizon, (by - ay) / horizon
        for k in range(1, 8):
            t = horizon * k / 8.0
            qx = x + vx * t + 0.5 * ax * t * t + jx * t**3 / 6.0
            qy = y + vy * t + 0.5 * ay * t * t + jy * t**3 / 6.0
            if qx * qx + qy * qy < core * core and k < 7:
                return False
            if lane and qx < 0.03 and abs(qy) < 0.24:
                return False
            wx = vx + ax * t + 0.5 * jx * t * t
            wy = vy + ay * t + 0.5 * jy * t * t
            if wx * wx + wy * wy > (self.speed * 1.06) ** 2:
                return False
        return True

    def level(self, d, body, z):
        if math.hypot(d["x"] - 14.0, d["y"] - 7.5) < 1.9 and math.hypot(d["x"] - body["x"], d["y"] - body["y"]) > 1.6:
            return max(z, 2.16)
        return z

    def leave(self, d):
        along, across = d["x"] - d["y"], d["x"] + d["y"] - 21.5
        if along < 5.25 and across > -0.27 and math.hypot(d["x"] - 13.01, d["y"] - 8.49) < 0.7:
            return (-0.78, -0.62) if along > 4.5 else (-0.35, -0.94)
        return None

    def hold(self, d, kind, body, plates):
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
        bx, by = d["x"] - body["x"], d["y"] - body["y"]
        off = wrap(a - math.atan2(by, bx))
        if abs(off) > 1.0 and math.hypot(bx, by) < 1.6:
            side = 1.0 if off > 0.0 else -1.0
            gx, gy = -by * side + bx * 0.2, bx * side + by * 0.2
        if kind == "base" and bx < 0.15 and by * (by + gy) < 0.0:
            gx, gy = 0.5 - bx, clamp(by, -0.6, 0.6) - by
        size = math.hypot(gx, gy) or 1.0
        pace = min(self.speed, size * 3.5)
        return (gx / size * pace, gy / size * pace), self.level(d, body, p["center"][2])


# ---- Shared tactical view & public threat detection ----------------------------------


class View:
    def __init__(self, obs, memory):
        self.obs, self.memory = obs, memory
        self.time, self.tick = obs["time"], obs["tick"]
        self.team = obs["team"]
        self.enemy = "blue" if self.team == "red" else "red"
        f = self.frame = Frame(self.team)
        self.mine = {r["slot"]: f.body(r) for r in obs["robots"]}
        self.raw = {r["slot"]: r for r in obs["robots"]}
        self.foes = self._track_foes([f.body(r) for r in obs["enemies"]])
        self.foe_base = f.body(obs["bases"][self.enemy])
        self.own_base = f.body(obs["bases"][self.team])
        self.spin = 1.0 if obs["runes"][self.team]["angular_velocity"] >= 0.0 else -1.0
        posts = obs["outposts"]
        site = posts[self.enemy]
        self.foe_outpost = None
        if site["hp"] > 0.0 and (site.get("owner") or self.enemy) != self.team:
            self.foe_outpost = f.body(site)
        hold = obs["positions"][self.enemy + "_outpost"]
        self.base_open = not (hold["controller"] == self.enemy and hold["control"] == "full")
        self.coins = obs["teams"][self.team]["resources"]
        self.budget = self.coins
        self.pillars = PILLARS
        self.intruders = set()
        if hold["controller"] == self.team and hold["progress"] > 0.6 and self.enemy in hold["active"]:
            self.intruders = {
                i
                for z in hold["zones"]
                for i in obs["zones"][z].get("occupants") or []
                if i.startswith(self.enemy)
            }
        # Own base card breachers
        own_base_pos = obs["positions"][self.team + "_base"]
        self.base_breachers = set()
        if self.enemy in own_base_pos["active"]:
            self.base_breachers = {
                i
                for z in own_base_pos["zones"]
                for i in obs["zones"][z].get("occupants") or []
                if i.startswith(self.enemy)
            }
        self._read_threats()

    def _track_foes(self, foes):
        hist = self.memory.setdefault("foe_hist", {})
        out = []
        for e in foes:
            old = hist.get(e["id"])
            ax = ay = 0.0
            if old and 0.0 < self.time - old[0] < 0.35 and e["alive"] and old[3]:
                dt = self.time - old[0]
                raw_ax = (e.get("vx", 0.0) - old[1]) / dt
                raw_ay = (e.get("vy", 0.0) - old[2]) / dt
                mag = math.hypot(raw_ax, raw_ay)
                scale = min(1.0, 5.5 / max(0.01, mag))
                ax = 0.55 * raw_ax * scale + 0.45 * old[4]
                ay = 0.55 * raw_ay * scale + 0.45 * old[5]
            e["_ax"], e["_ay"] = ax, ay
            hist[e["id"]] = [self.time, e.get("vx", 0.0), e.get("vy", 0.0), e["alive"], ax, ay, e["x"], e["y"]]
            out.append(e)
        for k in list(hist):
            if self.time - hist[k][0] > 4.0:
                del hist[k]
        return out

    def _read_threats(self):
        """Identify enemy base-shooters and sentry-attackers purely from public observations."""
        now = self.time
        book = self.memory.setdefault("threat", {})
        # 1) Own base loss over last 1.2 s minus public drone strikes.
        samples = book.setdefault("base_hp", [])
        samples.append([now, self.own_base["hp"]])
        while len(samples) > 1 and now - samples[0][0] > 1.2 + 1e-8:
            samples.pop(0)
        air = book.setdefault("air", {})
        for ev in self.obs.get("referee", {}).get("events", ()):
            if ev.get("type") == "drone_strike" and ev.get("team") == self.enemy and ev.get("target") == "base":
                air[str(ev["id"])] = [ev["time"], ev["damage"]]
        for k in list(air):
            if air[k][0] <= samples[0][0]:
                del air[k]
        self.base_ground_loss = max(0.0, samples[0][1] - self.own_base["hp"] - sum(v[1] for v in air.values()))

        # 2) Projectiles heading toward our base or our sentry (#7).
        base_shots = book.setdefault("base_shots", {})
        sentry_shots = book.setdefault("sentry_shots", {})
        for store in (base_shots, sentry_shots):
            for k in list(store):
                if now - store[k][0] > 1.2:
                    del store[k]
        s7 = self.mine[7]
        bx, by = self.own_base["x"], self.own_base["y"]
        for p in self.obs.get("projectiles", ()):
            if p.get("team") != self.enemy:
                continue
            px, py = self.frame.point(p["x"], p["y"])
            vx, vy = self.frame.vector(p["vx"], p["vy"])
            speed = math.hypot(vx, vy)
            if speed < 1.0:
                continue
            # Toward own base?
            dx, dy = bx - px, by - py
            if dx * vx + dy * vy > 0.0 and abs(dx * vy - dy * vx) < 0.65 * speed:
                base_shots.setdefault(str(p["id"]), [now, p["source"], p.get("damage", 20.0)])
            # Toward own sentry #7?
            if s7["alive"]:
                sx, sy = s7["x"] - px, s7["y"] - py
                if sx * vx + sy * vy > 0.0 and abs(sx * vy - sy * vx) < 0.55 * speed:
                    sentry_shots.setdefault(str(p["id"]), [now, p["source"], p.get("damage", 20.0)])

        self.base_shooters = {}
        for _, src, dmg in base_shots.values():
            self.base_shooters[src] = self.base_shooters.get(src, 0.0) + dmg
        self.sentry_attackers = {}
        for _, src, dmg in sentry_shots.values():
            self.sentry_attackers[src] = self.sentry_attackers.get(src, 0.0) + dmg

        # Supplement with visible aim orientation.
        self.sentry_under_fire = s7["alive"] and (now - s7.get("last_damage_time", -99.0) < 1.3 or bool(self.sentry_attackers))
        for e in self.foes:
            if not e["alive"] or e.get("invulnerable") or e["role"] == "aerial":
                continue
            if "aim" in e:
                b_ang = math.atan2(by - e["y"], bx - e["x"])
                if abs(wrap(b_ang - e["aim"])) < 0.09 and self.base_ground_loss >= 40.0:
                    self.base_shooters[e["id"]] = self.base_shooters.get(e["id"], 0.0) + 60.0
                if self.sentry_under_fire and s7["alive"]:
                    s_ang = math.atan2(s7["y"] - e["y"], s7["x"] - e["x"])
                    if abs(wrap(s_ang - e["aim"])) < 0.14:
                        self.sentry_attackers[e["id"]] = self.sentry_attackers.get(e["id"], 0.0) + 60.0

        # Track enemy sentry status from public referee reports + visual sightings.
        ref_robots = self.obs.get("referee", {}).get("robots", ())
        self.enemy_sentry_ref = next(
            (r for r in ref_robots if r["team"] == self.enemy and r["role"] == "sentry"),
            None,
        )
        self.enemy_sentry_vis = next(
            (e for e in self.foes if e["role"] == "sentry" and e["alive"]),
            None,
        )
        if self.enemy_sentry_vis:
            book["esentry_pos"] = [now, self.enemy_sentry_vis["x"], self.enemy_sentry_vis["y"]]
            if self.enemy_sentry_vis["x"] < 21.0:
                book["esentry_highland"] = now
        if self.enemy_sentry_ref and not self.enemy_sentry_ref.get("alive"):
            book.setdefault("esentry_dead_since", now)
        else:
            book.pop("esentry_dead_since", None)
        self.esentry_last_pos = book.get("esentry_pos")
        self.esentry_dead_for = now - book["esentry_dead_since"] if "esentry_dead_since" in book else 0.0
        # Enemy sentry is a live/reviving highland threat ONLY when actually on the central highland
        # (x < 18.2), not idling behind its own outpost/base.
        es_alive_or_instant = bool(self.enemy_sentry_ref and self.enemy_sentry_ref.get("alive")) or (
            bool(self.enemy_sentry_ref) and not self.enemy_sentry_ref.get("red_card") and self.esentry_dead_for < 0.8
        )
        self.enemy_sentry_highland = es_alive_or_instant and (
            (self.enemy_sentry_vis is not None and self.enemy_sentry_vis["x"] < 18.2)
            or (self.esentry_last_pos is not None and self.esentry_last_pos[1] < 18.2 and now - self.esentry_last_pos[0] < 7.0)
        )

    def rams_suffice(self):
        runs = [v for v in self.memory.get("rams", {}).values() if v[0] == "outpost" and v[2] - self.time < 0.9]
        return bool(self.foe_outpost) and len(runs) * 200 >= self.foe_outpost["hp"]

    def free_fire_left(self):
        s = self.mine[7]
        spent = (s.get("posture_enhanced_time") or [0.0, 0.0, 0.0])[0]
        return max(0.0, 15.0 - spent)

    def lull(self):
        s = self.mine[7]
        if not s["alive"] or s.get("weak") or s["ammo"] < 3 or s.get("tipped") or s["overheated"]:
            return True
        if s.get("posture") == "attack" and s.get("posture_enhanced"):
            return self.foe_base["hp"] < 600.0
        # After attack-enhanced finishes, #7 fires at 9 Hz (every 0.11s), leaving half of Face 3's 20 Hz slots open!
        return (
            (self.time > 6.0 and s["max_heat"] - s["heat"] < 70.0)
            or (self.time - s.get("last_shot_time", -99.0) > 0.30)
        )

    def ground(self, x, y):
        if self.frame.blue:
            x, y = LENGTH - x, WIDTH - y
        key = (int(x * 10.0), int(y * 10.0))
        z = GROUND.get(key)
        if z is None:
            z = GROUND[key] = terrain_height(self.obs["arena"], (key[0] + 0.5) / 10.0, (key[1] + 0.5) / 10.0)
        return z

    def can_trade(self, r):
        sites = [self.team + "_base", self.team + "_supply", self.team + "_high_point"]
        for owner in (self.team, self.enemy):
            hold = self.obs["positions"][owner + "_outpost"]
            if hold["controller"] == self.team and hold["control"] == "full":
                sites.append(owner + "_outpost")
        now = self.time
        contacts = r.get("zone_contacts") or {}
        return any(now - contacts.get(z, -99.0) < 1.9 for z in sites)


# ---- Visibility, Aiming & Target Selection -------------------------------------------


def blocked(origin, aim, view, me):
    ox, oy, oz = origin
    yaw, pitch, gap = aim
    c, s = math.cos(yaw), math.sin(yaw)
    tan = math.tan(pitch)

    def height(d):
        t = d / 21.5
        return oz + d * tan - 4.9 * t * t

    for r in view.mine.values():
        if r["slot"] == me:
            continue
        if r["role"] == "aerial":
            for dr in r.get("drones", ()):
                if dr["state"] != "flying":
                    continue
                dx, dy = dr["x"] - ox, dr["y"] - oy
                along = dx * c + dy * s
                if 0.2 < along < gap - 0.1 and abs(-dx * s + dy * c) < 0.14 and abs(height(along) - dr["z"]) < 0.12:
                    return True
            continue
        dx, dy = r["x"] - ox, r["y"] - oy
        along = dx * c + dy * s
        if 0.1 < along < gap and abs(-dx * s + dy * c) < 0.34 and height(along) < r.get("z", 0.0) + 0.62:
            return True
    for x, y, half, low, high in view.pillars:
        dx, dy = x - ox, y - oy
        along = dx * c + dy * s
        if 0.1 < along < gap - 0.4 and abs(-dx * s + dy * c) < half and low < height(along) < high:
            return True
    return False


class Shot:
    __slots__ = ("yaw", "pitch", "flight", "odds", "miss", "clear", "hold", "face")


def hush(view, kind, face, flight):
    land = view.time + flight + 0.03
    for run in view.memory.get("rams", {}).values():
        if run[0] == kind and run[1] == face and run[2] - 0.24 < land < run[2] + 0.02:
            return True
    return False


def plate_shot(view, r, body, plate, turning=False):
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
    shot.yaw, shot.pitch, shot.flight, shot.face = yaw, pitch, flight, plate["face"]
    if turning:
        a = spun(a0, view.time, flight + 0.035, view.spin)
        normal = (math.cos(a), math.sin(a), 0.0)
    head = -(v[0] * normal[0] + v[1] * normal[1] + v[2] * normal[2])
    speed = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
    shot.miss = side + rise
    if head < 12.3 or shot.miss > 0.055:
        shot.odds = 0.0
        shot.clear = False
        shot.hold = False
        return shot
    gap = math.hypot(centre[0] - r["x"], centre[1] - r["y"])
    spread = math.radians(0.3) * gap * 1.04
    slant = math.hypot(v[0], v[1]) / speed
    wide = plate["width"] * 0.5 * min(1.0, head / speed / slant)
    tall = plate["height"] * 0.5 * slant
    shot.odds = min(1.0, 4.0 * wide * tall / (math.pi * spread * spread)) * (0.9 if spread > min(wide, tall) else 1.0)
    shot.clear = not blocked(barrel_origin(r), (yaw, pitch, gap), view, r["slot"])
    shot.hold = False
    return shot


def structure_shot(view, r):
    best = None
    kind = "base" if view.base_open else "outpost" if view.foe_outpost else None
    if kind is None:
        return None
    body = view.foe_base if kind == "base" else view.foe_outpost
    turning = kind == "outpost" and not body.get("rotation_stopped")
    crowded = kind == "base" and r["slot"] != 7 and view.time > 4.0 and not view.lull()
    for p in body["armor_plates"]:
        if crowded and p["normal"][0] < 0.0:
            continue
        s = plate_shot(view, r, body, p, turning)
        s.hold = hush(view, kind, p["face"], s.flight)
        if s.clear and (best is None or s.odds * (0.1 if s.hold else 1.0) > best.odds * (0.1 if best.hold else 1.0)):
            best = s
    return best if best and best.odds > 0.05 else None


def armour(e, ahead):
    q = e.get("quaternion") or (0.0, 0.0, 0.0, 1.0)
    turn = (e.get("angular_velocity") or (0.0, 0.0, 0.0))[2] * ahead * 0.5
    c, w = math.cos(turn), math.sin(turn)
    x, y, z, k = q
    q = (c * x - w * y, w * x + c * y, c * z + w * k, c * k - w * z)
    t_acc = min(ahead, 0.25)
    px = e["x"] + e.get("vx", 0.0) * ahead + 0.5 * e.get("_ax", 0.0) * t_acc * t_acc
    py = e["y"] + e.get("vy", 0.0) * ahead + 0.5 * e.get("_ay", 0.0) * t_acc * t_acc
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
        d = size[side] * 0.5 - e.get("armor_inset_m", 0.03) + mount + TILT_C * skin
        o = rotate(q, (nx * d, ny * d, height + TILT_S * skin))
        n = rotate(q, (nx * TILT_C, ny * TILT_C, TILT_S))
        out.append(((px + o[0], py + o[1], e["z"] + o[2]), n))
    return out


def sight(view, r, e, pitch):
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


def robot_shot(view, r, e):
    gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
    flight = gap / 22.0 + 0.035
    omega = abs((e.get("angular_velocity") or (0.0, 0.0, 0.0))[2])
    best = None
    for face, (c, n) in enumerate(armour(e, flight)):
        dx, dy, dz = r["x"] - c[0], r["y"] - c[1], r["z"] + 0.47 - c[2]
        size = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
        facing = (dx * n[0] + dy * n[1] + dz * n[2]) / size
        if best is None or facing > best[0]:
            best = (facing, face, n)
    _, face, n = best

    def where(ahead):
        return armour(e, ahead)[face][0]

    yaw, pitch, t, v, side, rise = solve_shot(r, where)
    shot = Shot()
    shot.yaw, shot.pitch, shot.flight, shot.miss, shot.hold, shot.face = yaw, pitch, t, side + rise, False, face
    # Re-evaluate plate normal at exact impact time; gate spinning shots on square-facing ticks (>= 0.75)
    # via shot.hold=True (NOT clear=False!) so the turret stays locked on the spinning sentry instead of
    # whiplashing away to secondary targets between plates!
    c_hit, n_hit = armour(e, t + 0.035)[face]
    speed = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
    head = -(v[0] * n_hit[0] + v[1] * n_hit[1] + v[2] * n_hit[2])
    if omega >= 2.2:
        dx, dy, dz = r["x"] - c_hit[0], r["y"] - c_hit[1], r["z"] + 0.47 - c_hit[2]
        facing_hit = (dx * n_hit[0] + dy * n_hit[1] + dz * n_hit[2]) / (math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0)
        if facing_hit < 0.75 or head < 12.2:
            # Pre-aim at the plate that will face us 0.08 s later while holding fire for this tick.
            nxt_best = None
            for nf, (nc, nn) in enumerate(armour(e, t + 0.115)):
                ndx, ndy, ndz = r["x"] - nc[0], r["y"] - nc[1], r["z"] + 0.47 - nc[2]
                nfacing = (ndx * nn[0] + ndy * nn[1] + ndz * nn[2]) / (math.sqrt(ndx * ndx + ndy * ndy + ndz * ndz) or 1.0)
                if nxt_best is None or nfacing > nxt_best[0]:
                    nxt_best = (nfacing, nf, nc)
            _, _, nc = nxt_best
            ox, oy, oz = barrel_origin(r)
            shot.yaw = math.atan2(nc[1] - oy, nc[0] - ox)
            shot.pitch = clamp(math.atan2(nc[2] - oz, max(0.5, math.hypot(nc[0] - ox, nc[1] - oy))), -0.26, 0.78)
            shot.clear = not blocked(barrel_origin(r), (shot.yaw, shot.pitch, gap), view, r["slot"]) and sight(view, r, e, shot.pitch)
            shot.odds = 0.55 if shot.clear else 0.0
            shot.hold = True
            return shot
    if head < 12.2 or shot.miss > 0.09:
        shot.odds, shot.clear = 0.0, False
        return shot
    spread = math.radians(0.3) * gap
    drift = 0.09 * min(1.0, math.hypot(e.get("vx", 0.0), e.get("vy", 0.0)) / 3.0) * min(1.0, t / 0.4)
    reach = math.hypot(spread, drift) + 1e-6
    wide, tall = 0.0675 * head / speed, 0.0625
    shot.odds = min(1.0, wide / reach * 0.9) * min(1.0, tall / math.hypot(spread, drift * 0.4) * 0.9)
    shot.clear = not blocked(barrel_origin(r), (yaw, pitch, gap), view, r["slot"]) and sight(view, r, e, pitch)
    return shot


def on_target(r, shot, gap=8.0, loose=False):
    yaw, pitch = r["aim"] - r["heading"], r.get("pitch", 0.0)
    d = rotate(
        r.get("quaternion", (0, 0, 0, 1)),
        (math.cos(yaw) * math.cos(pitch), math.sin(yaw) * math.cos(pitch), math.sin(pitch)),
    )
    dy = wrap(math.atan2(d[1], d[0]) - shot.yaw)
    dp = math.atan2(d[2], math.hypot(d[0], d[1])) - shot.pitch
    if loose:
        tol_y = min(0.065, 0.14 / max(1.0, gap)) + 0.015
        return abs(dy) < tol_y and abs(dp) < 0.032
    return abs(dy) < 0.05 and abs(dp) < 0.022


def prey(view, r, reach):
    """Score visible enemy ground robots: enemy sentry & base shooters dominate priority."""
    out = []
    for e in view.foes:
        if e["role"] == "aerial" or not e["alive"] or e.get("invulnerable") or e.get("weak"):
            continue
        gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
        if gap > reach or gap < 1.05:
            continue
        guard = 1.0 - e.get("defense_buff", 0.0) + e.get("vulnerability", 0.0)
        if guard < 0.2:
            continue  # Do not waste ammo on 99% defense-enhanced sentry!
        shot = robot_shot(view, r, e)
        if not shot.clear or shot.odds < 0.16:
            continue
        eid = e["id"]
        rounds = math.ceil(e["hp"] / max(1.0, 20.0 * guard)) / max(0.2, shot.odds)
        priority = {"sentry": 45.0, "infantry": 2.5, "heavy": 0.4}.get(e["role"], 1.0)
        if eid in view.base_shooters:
            priority += 35.0
        if eid in view.sentry_attackers:
            priority += 12.0
        if eid in view.intruders:
            priority += 55.0
        if eid in view.base_breachers:
            priority += 8.0
        if e["hp"] <= 120.0:
            priority *= 1.35
        turn = abs(wrap(shot.yaw - r["aim"])) / 7.0
        score = priority / (rounds / 22.0 + turn + 0.18 + gap * 0.04)
        out.append((score, e, shot))
    out.sort(key=lambda o: -o[0])
    return out


# ---- Ground Motion & Highland Entry --------------------------------------------------

STEP_IN = 10.0
STEP_OUT = 17.87
HOP_OUT = (0.4, 0.25, 0.1)

# Lanes inside own_highland_low (y in [6.08, 8.92]) while keeping clear launch spacing!
ROWS = {7: 6.16, 3: 6.38, 4: 8.62}

RUNS_SENTRY = [(10.8, 5.55), (13.3, 5.15), (15.55, 5.95)]
# #3 anchors solidly INSIDE blue_central (x in [16.81, 17.645], y in [5.43, 9.13]) so the enemy
# can never regain full outpost control and re-shield their base.
RUNS_HUNTER_3 = [(10.8, 5.4), (13.2, 4.7), (16.5, 4.85), (17.20, 8.45)]
RUNS_BRACKET_3_S = [(10.8, 5.4), (13.2, 4.7), (16.5, 4.85), (17.20, 6.15)]
RUNS_KILLBOX_4_N = [(10.8, 8.75), (11.15, 9.5)]
RUNS_KILLBOX_4_S = [(10.8, 8.75), (11.15, 6.2)]
# Clean north highland exit drops to y=9.25 before STEP_OUT=17.87 to stay clear of the diagonal kerb.
RUNS_FLANK_4 = [(10.8, 8.75), (13.0, 9.4), (15.0, 9.7), (17.0, 9.25), (19.5, 9.4), (21.5, 10.0), (24.8, 9.85)]


def settle(r, dx, dy, gap):
    if gap < 0.45:
        return {"move": (0.0, 0.0), "brake": True, "leg_height": 0.2}
    course = math.atan2(dy, dx)
    heading = course if math.cos(course - r["heading"]) > 0.0 else wrap(course + math.pi)
    pace = min(0.6, math.sqrt(4.0 * gap) / 4.1) * max(0.0, abs(math.cos(course - r["heading"])) - 0.3)
    return {
        "move": (pace * math.cos(course), pace * math.sin(course)),
        "heading": heading,
        "brake": True,
        "leg_height": 0.2,
        "power": 160,
    }


def around(view, r, aim, note):
    x, y = r["x"], r["y"]
    dx, dy = aim[0] - x, aim[1] - y
    size = math.hypot(dx, dy) or 1.0
    ux, uy = dx / size, dy / size
    worst = None
    for o in [m for m in view.mine.values() if m["slot"] != r["slot"]] + view.foes:
        if o["role"] == "aerial" or abs(o["z"] - r["z"]) > 0.6:
            continue
        gap = math.hypot(o["x"] - x, o["y"] - y)
        t = min(0.5, gap / 4.0)
        ox, oy = o["x"] + o.get("vx", 0.0) * t - x, o["y"] + o.get("vy", 0.0) * t - y
        along, side = ox * ux + oy * uy, -ox * uy + oy * ux
        if 0.05 < along < 1.9 and abs(side) < 0.66 and (worst is None or along < worst[0]):
            worst = (along, side, ox, oy)
    if worst is None:
        note.pop("veer", None)
        return aim
    _, side, ox, oy = worst
    veer = note.get("veer")
    if veer is None:
        veer = -1.0 if side > 0.0 else 1.0
        nx, ny = x + ox - uy * veer * 0.95, y + oy + ux * veer * 0.95
        in_gantry = 12.5 < nx < 15.5 and 5.6 < ny < 8.9
        north_cap = 9.65 if 14.5 < nx < 18.2 else 11.2
        if ny > north_cap or ny < 3.9 or in_gantry:
            veer = -veer
        note["veer"] = veer
    return x + ox - uy * veer * 0.95, y + oy + ux * veer * 0.95


def wriggle(view, r, order, note):
    speed = math.hypot(r["vx"], r["vy"])
    pushing = math.hypot(*order["move"]) > 0.45
    if view.time < note.get("back", -1.0):
        c = r["heading"] + math.pi
        return dict(
            order,
            move=(0.8 * math.cos(c), 0.8 * math.sin(c)),
            heading=r["heading"] + 0.5 * note.get("veer", 1.0),
        )
    if not pushing or speed > 0.35 or not r.get("grounded"):
        note["push"] = view.time
    elif view.time - note.get("push", view.time) > 0.35:
        note["push"] = view.time + 0.5
        note["back"] = view.time + 0.42
        note["veer"] = -note.get("veer", 1.0)
    return order


def follow(view, r, path, note, leg_key="leg"):
    x, y = r["x"], r["y"]
    end = path[-1]
    left = math.hypot(end[0] - x, end[1] - y)
    k = note.get(leg_key, 0)
    if k >= len(path):
        k = len(path) - 1
    while k < len(path) - 1:
        ax, ay = path[k]
        bx, by = path[k + 1]
        if (x - ax) * (bx - ax) + (y - ay) * (by - ay) <= 0.0 and math.hypot(ax - x, ay - y) > 0.35:
            break
        k += 1
    note[leg_key] = k
    speed = math.hypot(r["vx"], r["vy"])
    if k == len(path) - 1:
        ahead = (end[0] - x) * math.cos(r["heading"]) + (end[1] - y) * math.sin(r["heading"])
        near = 0.8 if r["slot"] == 7 else 0.22 if r["slot"] == 3 else 0.45
        if left < (0.22 if r["slot"] == 3 else 0.45) or (left < near and speed < 0.5) or (left < 1.2 and r["slot"] != 3 and ahead < 0.5):
            return settle(r, end[0] - x, end[1] - y, 0.0 if left < near else left)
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
    if x > 10.3:
        aim = around(view, r, aim, note)
    course = math.atan2(aim[1] - y, aim[0] - x)
    error = wrap(course - r["heading"])
    pace = 1.0 if abs(error) < 0.25 else clamp(1.35 - 1.4 * abs(error), 0.12, 1.0)
    if k == len(path) - 1:
        pace = min(pace, math.sqrt(6.0 * max(0.0, left)) / 4.1)
    order = {
        "power": 200,
        "heading": course,
        "leg_height": 0.2,
        "brake": True,
        "move": (pace * math.cos(course), pace * math.sin(course)),
    }
    early, thrust, lean = HOP_OUT
    if end[0] > STEP_OUT and r.get("grounded") and view.time - note.get("hop", -9.0) > 1.1:
        if r["vx"] > 1.2 and STEP_OUT - early * r["vx"] - 0.25 <= x < STEP_OUT - 0.15:
            order["jump"] = thrust
            note["hop"] = view.time
        elif 17.2 <= x <= 18.2 and speed < 1.25:
            # Standstill/slow kerb-clearing hop so a robot that braked never hangs on the 0.10 m rim.
            order["jump"] = 0.55
            note["hop"] = view.time
    if (
        r["vx"] < -0.9
        and 10.2 < x < 10.95
        and end[0] < 10.0
        and r.get("grounded")
        and view.time - note.get("hop", -9.0) > 1.1
    ):
        order["jump"] = 0.3
        note["hop"] = view.time
    if x > 15.0 and view.time - note.get("hop", -9.0) < 0.5:
        order["lean"] = lean
    return wriggle(view, r, order, note)


def climb_in(view, r, row, entry, note):
    """Run straight through own_highland_low (y in [6.08, 8.92]) and hop both steps at full speed."""
    if r["x"] > STEP_IN + 0.5:
        return None
    if r["x"] < 7.1:
        course = clamp(math.atan2(row - r["y"], 2.0), -0.4, 0.4)
    else:
        course = clamp(math.atan2(entry[1] - r["y"], max(0.8, entry[0] - r["x"])), -0.5, 0.5)
    order = {
        "power": 200,
        "heading": course,
        "leg_height": 0.16,
        "brake": True,
        "move": (math.cos(course), math.sin(course)),
    }
    # Clean take-off window: 7.9 to 8.35 m clears both steps reliably at full speed.
    if r.get("grounded") and r["x"] < 8.7 and r["x"] + 0.1 * r["vx"] > 8.32 and view.time - note.get("hop", -9.0) > 1.1:
        order["jump"] = 1.0
        note["hop"] = view.time
    if view.time - note.get("hop", -9.0) < 0.6:
        order["lean"] = 0.05 if r["slot"] == 7 else 0.09
    return order


# ---- Combat Role Logic (#7 Sentry, #3 Hunter/Anchor, #4 Hunter/Flanker) --------------

BEAT = 0.2
START_AMMO = {7: 220, 3: 100, 4: 90}
SPIN_SENTRY = 8.2
SPIN_INFANTRY = 6.0


def metronome(r, shot):
    """Sub-step range micro-adjustment so every 20 Hz shot hits on its own 0.05 s interval."""
    phase = shot.flight / STEP % 1.0 - 0.5
    if abs(phase) < BEAT:
        return (0.0, 0.0)
    c, s = math.cos(shot.yaw), math.sin(shot.yaw)
    along = math.cos(r["heading"] - shot.yaw)
    if abs(along) < 0.8:
        return (0.0, 0.0)
    pace = clamp(phase * 0.35, -0.12, 0.12)
    return (c * pace, s * pace)


def shopping(view, r, note):
    if view.time < 0.99:
        return {}
    slot = r["slot"]
    if not note.get("bought"):
        amount = min(START_AMMO[slot], int(view.budget // 10) * 10)
        if amount > 0 and view.can_trade(r):
            note["bought"] = True
            view.budget -= amount
            return {"buy_ammo": {"amount": amount, "remote": False}}
        if view.time > 3.5:
            note["bought"] = True
    quiet = view.time - max(r.get("last_shot_time", -99.0), r.get("last_damage_time", -99.0)) >= 6.0
    if r["ammo"] < 25 and not r.get("weak") and view.budget >= 10:
        want = int(min(100 if slot == 7 else 60, view.budget // 10 * 10))
        if view.can_trade(r):
            view.budget -= want
            return {"buy_ammo": {"amount": want, "remote": False}}
        if quiet and view.budget >= 150 and not r.get("pending_ammo"):
            view.budget -= 150
            return {"buy_ammo": {"amount": 100, "remote": True}}
    return {}


def buy_back(view, r):
    price = math.ceil(max(view.time, 0.05) / 60.0) * 80.0 + 20.0 * (1 if r["slot"] == 7 else r.get("level", 1))
    if view.budget < price:
        return False
    if r["slot"] == 7:
        view.budget -= price
        return True
    # Keep 100 reserve for sentry unless sentry is healthy and base is nearly dead.
    reserve = 0.0 if (view.mine[7]["alive"] and view.foe_base["hp"] < 2500.0) else 100.0
    if view.budget >= price + reserve:
        view.budget -= price
        return True
    return False


def sentry_stance(view, r, shot, note):
    """Stay in move posture (150W, zero cooldown) for the jump, then pop attack-enhanced the
    instant the base opens. Save enhanced budget if about to die, and use 99% defense-enhanced
    after attack-enhanced finishes or when coins are too low to instant-revive."""
    if view.time < r.get("posture_ready_at", 0.0) - 1e-6 or r.get("weak"):
        return {}
    p_times = r.get("posture_enhanced_time") or [0.0, 0.0, 0.0]
    atk_spent, def_spent = p_times[0], p_times[1]
    posture = r.get("posture", "move")
    enhanced = bool(r.get("posture_enhanced"))

    can_buyback = view.budget >= math.ceil(max(view.time, 0.05) / 60.0) * 80.0 + 20.0
    recently_hit = view.time - r.get("last_damage_time", -99.0) < 1.2

    # If about to die during attack-enhanced with lots of budget left, turn OFF enhanced right
    # before death so 3.0 s of weak respawn doesn't burn away 3.0 s (1,200 dmg) of free-fire!
    if (
        posture == "attack"
        and enhanced
        and r["hp"] <= 85.0
        and recently_hit
        and atk_spent < 12.5
        and can_buyback
    ):
        return {"posture": "attack", "posture_enhanced": False}

    # Use 99% defense-enhanced (0 dmg from 17mm!) once attack-enhanced is done or we can't buyback.
    if (
        r["hp"] <= 165.0
        and recently_hit
        and def_spent < 14.5
        and (atk_spent >= 14.7 or not can_buyback)
    ):
        if posture != "defense" or not enhanced:
            return {"posture": "defense", "posture_enhanced": True}
        return {}

    if not view.base_open and view.time < 4.5:
        return {}

    # Stay in 150 W move posture until parked near our 10 m firing perch (15.55, 5.95) so we
    # don't cripple chassis power to 50 W mid-sprint and burn 4 s of attack-enhanced crawling!
    near_perch = r["x"] >= 14.9 or (view.time > 6.2 and math.hypot(r["vx"], r["vy"]) < 0.7)
    if view.base_open and shot and shot.odds > 0.45 and atk_spent < 14.9 and near_perch:
        if posture != "attack" or not enhanced:
            return {"posture": "attack", "posture_enhanced": True}
        return {}

    if view.time >= 6.5 and posture != "attack":
        return {"posture": "attack", "posture_enhanced": False}
    return {}


def pick_fight(view, r, base_shot, note):
    """Strict tiered hunter-killer targeting: enemy sentry & base shooters ALWAYS beat distractions."""
    slot = r["slot"]
    # Sentry fast path: never waste CPU or fire on robots while blasting an open base or a rebuilt outpost!
    if slot == 7:
        if base_shot and (view.base_open or view.time < 4.2 or view.time > 6.0):
            return None, None, False
        options = prey(view, r, 6.8)
        if options:
            _, e, best = options[0]
            return best, e, False
        return None, None, False

    options = prey(view, r, 15.0)
    if not options:
        return None, None, False

    # Tier 0: Outpost control intruders (prevent base re-shielding).
    for _, e, best in options:
        if e["id"] in view.intruders:
            return best, e, True

    # Infantry (#3 & #4):
    # Only ignore enemy robots to finish the base when base is nearly dead (<= 650 HP, or <= 1100 HP
    # when enemy sentry isn't almost dead and killable in a couple shots!).
    es_vis = view.enemy_sentry_vis
    es_low = bool(es_vis and not es_vis.get("invulnerable") and es_vis["hp"] <= 150.0)
    finish_base = view.base_open and base_shot is not None and (
        view.foe_base["hp"] <= 650.0 or (view.foe_base["hp"] <= 1100.0 and not es_low)
    )
    if finish_base:
        return None, None, False

    # Tier 1: Enemy SENTRY (even before base opens!) or confirmed base-shooter!
    for _, e, best in options:
        if e["role"] == "sentry":
            if slot == 4 and r["x"] > 20.5 and math.hypot(e["x"] - r["x"], e["y"] - r["y"]) > 8.5:
                continue
            return best, e, True
    for _, e, best in options:
        if e["id"] in view.base_shooters:
            if slot == 4 and r["x"] > 20.5 and math.hypot(e["x"] - r["x"], e["y"] - r["y"]) > 8.5:
                continue
            return best, e, True

    # Tier 2: Enemy attacking OUR sentry #7! (Especially during enemy sentry's 3s weak window!)
    es_alive_nonweak = bool(
        view.enemy_sentry_vis and not view.enemy_sentry_vis.get("weak") and not view.enemy_sentry_vis.get("invulnerable")
    )
    for _, e, best in options:
        if e["id"] in view.sentry_attackers:
            if slot == 4 and (r["x"] > 20.5 or (es_alive_nonweak and r["heat"] > 70.0)):
                continue
            return best, e, True

    # Tier 3: Opportunistic kills on highland when enemy sentry isn't demanding our heat.
    _, e, best = options[0]
    gap = math.hypot(e["x"] - r["x"], e["y"] - r["y"])
    if slot == 4:
        if r["x"] > 20.0 and base_shot:
            return None, None, False
        if not es_alive_nonweak and gap < 6.5 and e["role"] != "heavy" and best.odds >= 0.45 and r["heat"] < 70.0:
            return best, e, False
        return None, None, False
    # Slot 3 (cooling weapon): shoot nearby enemy infantry when base is crowded or during sentry weak window!
    if gap < 11.5 and e["role"] != "heavy" and (not base_shot or not view.lull() or not view.base_open):
        return best, e, False
    return None, None, False


def infantry_route(view, r, note, hunted_enemy, hunting_urgent):
    """Unobstructed crossfire pincer with zero traffic jams and zero overshoot:
    - #4 (HP+burst) lands early on the north highland, brakes cleanly onto the WEST kill-box
      (11.15, 9.5) on red_central (+25% defense, 2.2-3.0 m unobstructed shot on north enemy sentry)
      for as long as an enemy sentry is active on the highland; once enemy sentry is absent or out
      of revives, #4 sprints to enemy base Face 5 (25.55, 9.75)!
    - #3 (HP+cooling) sweeps cleanly around the outer SOUTH lane to the EAST kill-box (16.8, 8.6)
      on blue_central (+25% defense, locks enemy outpost control, 2.9-3.2 m unobstructed shot on
      enemy sentry AND 9.0 m shot on enemy base Face 3)."""
    slot = r["slot"]
    climb = climb_in(view, r, ROWS[slot], (RUNS_HUNTER_3 if slot == 3 else RUNS_FLANK_4)[0], note)
    if climb is not None:
        return climb

    es_pos = view.esentry_last_pos
    es_north = es_pos is None or es_pos[2] >= 7.0
    # Stay in the kill-box whenever an enemy sentry is active on the highland — never abandon it
    # late-game for a 6 s road trip that arrives after the match ends!
    bracket = view.enemy_sentry_highland

    if slot == 3:
        if bracket and not es_north:
            return follow(view, r, RUNS_BRACKET_3_S, note, leg_key="bs_leg")
        return follow(view, r, RUNS_HUNTER_3, note)

    # Slot 4: Hold west kill-box (11.15, 9.5) ONLY when an enemy sentry is actually on or rushing
    # onto the central highland (x < 20.5). Against non-rushing opponents, sprint straight to Face 5!
    early_check = (
        view.time < 4.0
        and view.enemy_sentry_vis is not None
        and view.enemy_sentry_vis["x"] < 20.5
    )
    if r["x"] < 14.5 and (bracket or early_check):
        # Hard-brake right after landing on the highland (x > 10.4) so 4.9 m/s jump momentum
        # stops dead on (11.15, 9.5) instead of overshooting 2.5 m into enemy traffic!
        if r["x"] > 10.45 and r["vx"] > 1.0 and r.get("grounded"):
            return {"move": (-0.65, 0.35 if es_north else -0.35), "heading": r["heading"], "brake": True, "leg_height": 0.2, "power": 200}
        target_path = RUNS_KILLBOX_4_N if es_north else RUNS_KILLBOX_4_S
        return follow(view, r, target_path, note, leg_key="kb_leg")
    return follow(view, r, RUNS_FLANK_4, note)


def soldier(view, r, note):
    slot = r["slot"]
    if not r["alive"]:
        return {"revive": buy_back(view, r)}
    away = errand(view, r, note)
    if away:
        away["field"] = True
        shot = None if r.get("weak") else structure_shot(view, r)
        if shot and r["ammo"] > 0 and r["max_heat"] - r["heat"] >= 20.0:
            away.update(aim=view.frame.angle(shot.yaw), pitch=shot.pitch, fire=on_target(r, shot))
        return away

    shot = None if r.get("weak") else structure_shot(view, r)
    if slot == 7:
        if (
            not view.base_open
            and view.foe_outpost
            and shot is None
            and view.time > 8.0
            and r["x"] > 10.5
            and not r.get("weak")
        ):
            # Rebuilt outpost stopped spinning with plates facing away from our perch: step to face its nearest plate!
            op = view.foe_outpost
            pts = []
            for p in op["armor_plates"]:
                nx, ny = p["normal"][0], p["normal"][1]
                tx = clamp(op["x"] + nx * 2.8, 1.5, LENGTH - 1.5)
                ty = clamp(op["y"] + ny * 2.8, 1.0, WIDTH - 1.0)
                pts.append((math.hypot(tx - r["x"], ty - r["y"]), (tx, ty)))
            _, best_pt = min(pts, key=lambda o: o[0])
            order = walk(view, 7, view.frame.point(*best_pt), note, 0.35)
            order["move"] = view.frame.vector(*order.get("move", (0.0, 0.0)))
            if order.get("heading") is not None:
                order["heading"] = view.frame.angle(order["heading"])
        else:
            order = climb_in(view, r, ROWS[7], RUNS_SENTRY[0], note) or follow(view, r, RUNS_SENTRY, note)
    else:
        order = None

    order_profile = None
    if view.tick == 0 and slot != 7:
        # #3: HP + cooling (300 HP, 20/s cooling for nonstop anti-sentry & defense)
        # #4: HP + burst (300 HP, 210 max_heat for instant sentry deletion & side-plate burst)
        order_profile = {"chassis": "hp", "weapon": "cooling" if slot == 3 else "burst"}

    hunted, hunted_enemy, urgent = (None, None, False) if r.get("weak") else pick_fight(view, r, shot, note)

    if order is None:
        order = infantry_route(view, r, note, hunted_enemy, urgent)

    if order_profile is not None:
        order["profile"] = order_profile
    order.update(shopping(view, r, note))

    if r.get("weak"):
        if math.hypot(*order["move"]) < 0.02 and r.get("grounded") and "jump" not in order:
            order.pop("heading", None)
            order["yaw_rate"] = SPIN_SENTRY if slot == 7 else SPIN_INFANTRY
        return order

    # Sentry ALWAYS spins when parked (shooting big base plate);
    # Infantry holds steady for laser-accurate anti-sentry bursts unless actively taking damage!
    if math.hypot(*order["move"]) < 0.02 and r.get("grounded") and "jump" not in order and r["upright"] > 0.95:
        under_attack = view.time - r.get("last_damage_time", -99.0) < 1.5
        if slot == 7 or under_attack or not hunted:
            order.pop("heading", None)
            order["yaw_rate"] = SPIN_SENTRY if slot == 7 else SPIN_INFANTRY
        if slot == 7 and shot and view.base_open and not hunted:
            order["move"] = metronome(r, shot)

    active_shot = hunted or shot
    if active_shot:
        order["aim"], order["pitch"] = active_shot.yaw, active_shot.pitch
        no_heat = r.get("posture") == "attack" and r.get("posture_enhanced")
        room = r["max_heat"] - r["heat"] >= 20.0 or no_heat
        speed = math.hypot(r.get("vx", 0.0), r.get("vy", 0.0))
        if hunted:
            gap = math.hypot(hunted_enemy["x"] - r["x"], hunted_enemy["y"] - r["y"])
            # Fire discipline: don't burn #4's burst heat while sprinting past at < 1.8m or > 6m!
            if slot == 4 and speed > 1.8 and (gap < 1.8 or gap > 5.5):
                room = False
            if active_shot.odds < 0.25 and gap > 4.5:
                room = False
            aligned = on_target(r, active_shot, gap=gap, loose=(slot != 7))
        else:
            if view.base_open and slot != 7 and r["x"] < 20.5:
                room = room and (view.lull() or (view.time < 4.5 and slot == 3))
            elif not view.base_open and view.time < 3.9:
                # #7 shoots outpost from early run-in up to 245/260 heat (attack-enhanced wipes heat to 0!)
                # and #3 (cooling weapon) assists to guarantee a fast sub-3.3s outpost break!
                if slot == 7:
                    room = room and not view.rams_suffice() and active_shot.odds >= 0.12 and r["heat"] < 245.0
                elif slot == 3:
                    room = room and not view.rams_suffice() and active_shot.odds >= 0.25 and view.time < 3.2
                else:
                    room = False
            aligned = on_target(r, active_shot)
        order["fire"] = bool(aligned and not active_shot.hold and r["ammo"] > 0 and room)
    else:
        # Pre-aim toward enemy sentry's last highland spot if waiting for its weak timer!
        if slot in (3, 4) and view.enemy_sentry_highland and view.esentry_last_pos and r["x"] > 11.0:
            order["aim"] = math.atan2(view.esentry_last_pos[2] - r["y"], view.esentry_last_pos[1] - r["x"])
            order["pitch"] = -0.02
        else:
            order["aim"], order["pitch"] = (0.0, 0.05)

    if slot == 7:
        order.update(sentry_stance(view, r, shot, note))
    return order


# ---- Long-Game Resupply & Heavy Porter (#1, 2712) ------------------------------------


def walk(view, slot, point, note, tolerance=0.3):
    r = view.raw[slot]
    gap = math.hypot(point[0] - r["x"], point[1] - r["y"])
    if gap <= tolerance:
        note.pop("seen", None)
        return {"move": (0.0, 0.0), "brake": True}
    if view.time < note.get("shove_until", -1.0):
        return {"move": note["shove"], "heading": r["heading"], "power": 200}
    move = navigate(r, point, view.obs["arena"])
    seen = note.get("seen")
    if not seen or math.hypot(seen[1] - r["x"], seen[2] - r["y"]) > 0.15:
        note["seen"] = [view.time, r["x"], r["y"]]
    elif view.time - seen[0] > 1.6 and math.hypot(*move) > 0.05:
        note["turns"] = note.get("turns", 0) + 1
        back = math.atan2(move[1], move[0]) + math.pi + (0.9 if note["turns"] % 2 else -0.9)
        note.update(shove=[0.7 * math.cos(back), 0.7 * math.sin(back)], shove_until=view.time + 0.7, seen=None)
    out = {"move": tuple(move), "power": 200 if r.get("supercap_energy_j", 0.0) > 250.0 else 60}
    if getattr(move, "heading", None) is not None:
        out["heading"] = move.heading
    return out


def errand(view, r, note):
    slot = r["slot"]
    home = zone_center(view.obs["arena"], view.team + "_supply")
    stuck_weak = r.get("weak") and r.get("invulnerable_until", 0.0) - view.time > 3.5
    dry = r["ammo"] == 0 and not r.get("pending_ammo") and view.time > 12.0
    if stuck_weak or note.get("home") or (dry and view.budget < 150.0 and (slot == 7 or view.budget >= 10.0)):
        note["home"] = True
        raw = view.raw[slot]
        there = view.team + "_supply" in (raw.get("zone_contacts") or {})
        if there and not r.get("weak") and r["hp"] > 0.7 * r["max_hp"] and (r["ammo"] > 0 or view.budget < 10.0):
            note.update(home=False, leg=0)
            note.pop("retreat", None)
            return None
        if 5.0 < r["x"] < 17.6 and r["y"] < 11.0:
            row = 6.3 if r["y"] < 7.5 else 8.7
            out = [(12.6, 5.0 if row < 7.5 else 9.6), (10.8, row), (4.4, row)]
            way = note.setdefault("retreat", {"leg": 0 if r["x"] > 12.6 else 1 if r["x"] > 10.8 else 2})
            order = follow(view, r, out, way)
            order["move"] = view.frame.vector(*order["move"])
            order["heading"] = view.frame.angle(order.get("heading", 0.0))
        else:
            order = walk(view, slot, home, note)
        if there and r["ammo"] < 60 and view.budget >= 10.0:
            amt = int(min(100, view.budget // 10 * 10))
            if amt > 0:
                view.budget -= amt
                order["buy_ammo"] = {"amount": amt, "remote": False}
        return order
    if (r["x"] < 5.5 and r["y"] > 9.6) or (r["x"] < 3.6 and view.time > 12.0):
        return walk(view, slot, view.frame.point(5.2, ROWS[slot]), note)
    return None


LEVEL_OPENS = {1: 0.0, 2: 60.0, 3: 120.0}


def porter(view, note):
    """Heavy reserve: yields launch lane, completes Lv1-3 assembly, installs 42 mm launcher for long games."""
    r, obs, arena, team = view.raw[1], view.obs, view.obs["arena"], view.team
    if not r["alive"]:
        price = math.ceil(max(view.time, 0.05) / 60.0) * 80.0 + 20.0 * r.get("level", 1)
        if view.time > 45.0 and view.budget >= price + 250.0:
            view.budget -= price
            return {"revive": True}
        return {"revive": False}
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
            note.setdefault("creep", view.time)
            waited = view.time - note["creep"]
            if waited > 24.0:
                note["skip3"] = True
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
        order.update(
            heading=dock,
            assembly_insert=True,
            assembly_lift=True,
            assembly_flip=True,
            assembly_confirm=True,
            assembly_rotate=cores[0].get("target_rotation") or 0.0,
        )
        return order
    if launcher in ("unlocked", "installing"):
        bench = workbench_point(r, arena)
        if math.hypot(bench[0] - r["x"], bench[1] - r["y"]) > 0.25:
            return walk(view, 1, bench, note, 0.2)
        order = {"move": (0.0, 0.0), "brake": True, "install_launcher": True}
        if r["ammo"] < 12 and view.budget >= 120.0:
            view.budget -= 120.0
            order["buy_ammo"] = {"amount": 12, "remote": False}
        return order
    level = next((k for k in (1, 2, 3) if k not in done), None)
    if level == 3 and note.get("skip3"):
        bench = workbench_point(r, arena)
        if launcher == "locked":
            if math.hypot(bench[0] - r["x"], bench[1] - r["y"]) > 0.25:
                return walk(view, 1, bench, note, 0.2)
            order = {"move": (0.0, 0.0), "brake": True, "install_launcher": True}
            if r["ammo"] < 12 and view.budget >= 120.0:
                view.budget -= 120.0
                order["buy_ammo"] = {"amount": 12, "remote": False}
            return order
        level = None
    if launcher in ("fitted", "installed") or level is None:
        return gunner(view, r, note, supply)
    carried = r.get("carried_units", 0)
    pick = resource_pickup_point(r, arena)
    near_pick = math.hypot(pick[0] - r["x"], pick[1] - r["y"])
    left = obs["teams"][team].get("energy_units_left", 0)
    if left > 0 and (carried == 0 or (carried < 2 and near_pick < 1.0)):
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
        if gap < 1.0 and 0.0 < pace < 0.25:
            order["move"] = tuple(v / pace * 0.25 for v in order["move"])
        return order
    order = {"move": (0.0, 0.0), "brake": True, "heading": dock}
    if view.time >= LEVEL_OPENS[level] and core["stage"] not in ("moving", "inserting"):
        order["assembly"] = level
    return order


def gunner(view, r, note, supply):
    if r["ammo"] == 0 and view.budget < 150.0 and not r.get("pending_ammo"):
        return walk(view, 1, supply, note)
    order = walk(view, 1, view.frame.point(12.3, 9.9), note, 0.5)
    quiet = view.time - max(r.get("last_shot_time", -99.0), r.get("last_damage_time", -99.0)) >= 6.0
    if r["ammo"] < 3 and quiet and view.budget >= 150.0 and not r.get("pending_ammo"):
        view.budget -= 150.0
        order["buy_ammo"] = {"amount": 10, "remote": True}
    mine = view.mine[1]
    shot = structure_shot(view, mine)
    if shot:
        order["aim"], order["pitch"] = view.frame.angle(shot.yaw), shot.pitch
        order["fire"] = bool(on_target(mine, shot) and r["ammo"] > 0 and r["max_heat"] - r["heat"] >= 100.0)
    return order


def world_order(view, order):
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
        "6": fly_team,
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
        except Exception as error:
            if memory.get("faults", 0) < 5:
                memory["faults"] = memory.get("faults", 0) + 1
                print(f"t={view.time:.1f} slot {slot}: {type(error).__name__}: {error}")
            orders[slot] = action()
    return orders, memory
