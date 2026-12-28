"""Repeatable single-vehicle tests against the actual embedded Rapier field.

Commanded axis, power, launch position, settling time and finish line are the
same for both teams. Each trial starts from a fresh training scenario.
"""

import argparse
import json
import math
import os
from pathlib import Path
import statistics
import subprocess

ROOT = Path(__file__).resolve().parents[1]
DEFAULT = ROOT / "simulation" / "target" / "release" / ("rmuc-sim.exe" if os.name == "nt" else "rmuc-sim")
DRIVES = ("swerve", "omni", "mecanum")


def course(binary, model, season, lane=13.95, route="bumps", power=120):
    # x, y, commanded direction, test distance, interval evaluated for attitude.
    x, y, theta, distance, window = {
        "bumps": (4.43, lane, 0.0, 3.8, (0.60, 3.6)),
        "ramp": (11.9, 13.54, -math.pi / 2, 2.7, (0.35, 2.20)),
        "portal": (9.32, 11.61, math.pi / 2, 1.96, (0.4, 1.8)),
        "near": (12.84, 13.475, 0.0, 2.90, (0.36, 2.64)),
    }[route]
    axis = (math.cos(theta), math.sin(theta))
    folded = route in ("portal", "near")
    lineup = [{"model": int(model), "slot": 8}]
    poses = {
        "red-8": dict(x=x, y=y, heading=theta),
        "blue-8": dict(x=28 - x, y=15 - y, heading=theta + math.pi),
    }
    init = dict(
        op="init",
        map=f"rmuc{season}",
        duration=14.0,
        seed=42,
        lineups={"red": lineup, "blue": lineup},
        training_scenario={"robots": poses},
    )
    data = [{"pitch": [], "roll": [], "contact": [], "offset_m": 0.0, "tipped": False} for _ in poses]
    with subprocess.Popen([str(binary)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as sim:

        def exchange(msg):
            sim.stdin.write(json.dumps(msg) + "\n")
            sim.stdin.flush()
            reply = json.loads(sim.stdout.readline())
            if "error" in reply:
                raise RuntimeError(reply["error"])
            return reply

        try:
            frame = exchange(init)
            for tick in range(-30, 200):
                actions = {}
                for r in frame["robots"]:
                    record = data[0 if r["team"] == "red" else 1]
                    side = r["team"]
                    sign = 1 if side == "red" else -1
                    origin = poses[side + "-8"]
                    dx, dy = (r["x"] - origin["x"]) * sign, (r["y"] - origin["y"]) * sign
                    progress = dx * axis[0] + dy * axis[1]
                    error = dy * axis[0] - dx * axis[1]
                    if tick >= 0 and "time_s" not in record:
                        record["tipped"] |= r["tipped"]
                        record["offset_m"] = max(record["offset_m"], abs(error))
                        if window[0] <= progress <= window[1]:
                            i, j, k, w = r["quaternion"]
                            record["pitch"].append(
                                math.degrees(math.asin(max(-1, min(1, 2 * (w * j - k * i)))))
                            )
                            record["roll"].append(
                                math.degrees(math.atan2(2 * (w * i + j * k), 1 - 2 * (i * i + j * j)))
                            )
                            record["contact"].append(sum(v > 1 for v in r["wheel_loads_n"]) / 4)
                        if progress >= distance:
                            record["time_s"] = tick * 0.05
                    cmd = dict(
                        move=[0.0, 0.0], brake=True, power=power, heading=origin["heading"], transform=folded
                    )
                    if tick >= 0 and "time_s" not in record:
                        correction = max(-0.45, min(0.45, error * 1.5))
                        cmd["move"] = [
                            sign * (axis[0] + axis[1] * correction),
                            sign * (axis[1] - axis[0] * correction),
                        ]
                    actions[side] = {"8": cmd}
                if all("time_s" in s for s in data):
                    break
                frame = exchange(dict(op="step", commands=actions, static=False))
        finally:
            sim.stdin.close()
    for record in data:
        record["contact_fraction"] = statistics.fmean(record["contact"]) if record["contact"] else 0.0
        del record["contact"]
        for axis in ["pitch", "roll"]:
            angles = record.pop(axis)
            record[axis + "_rms_deg"] = math.sqrt(statistics.fmean(a * a for a in angles)) if angles else None
        record["passed"] = "time_s" in record and not record["tipped"] and record["offset_m"] < 0.35
    return data


def suite(binary, designs, ids):
    results = []
    for key in ids:
        d = designs[str(key)]
        if d["chassis_type"] not in DRIVES:
            continue
        season = 2027 if d["seasons"]["2027"]["legal"] else 2026
        runs = [("bumps", lane) for lane in (13.64, 14.22)]
        if season == 2027:
            runs.append(("ramp", None))
            if d["transform_allowed"]:
                runs.extend([("near", None), ("portal", None)])
        for route, lane in runs:
            for team, record in zip(("red", "blue"), course(binary, key, season, lane, route)):
                results.append(
                    dict(slot=int(key), season=season, team=team, route=route, lane=lane, **record)
                )
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    parser.add_argument("--rules", type=Path, default=ROOT / "config/rules.json")
    parser.add_argument("--output", type=Path)
    parser.add_argument("models", nargs="*", type=int)
    args = parser.parse_args()
    designs = json.loads(args.rules.read_text(encoding="utf8"))["robot_designs"]
    rows = suite(args.binary, designs, args.models or designs)
    if args.output:
        args.output.parent.mkdir(exist_ok=True, parents=True)
        args.output.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf8")
    for key in dict.fromkeys(row["slot"] for row in rows):
        trials = [row for row in rows if row["slot"] == key]
        bumps = [row for row in trials if row["route"] == "bumps"]

        def metric(field):
            values = [r.get(field) for r in bumps]
            return statistics.fmean(values) if all(val is not None for val in values) else math.nan

        print(
            f"{key:4}: {sum(r['passed'] for r in trials)}/{len(trials)}  bumps {metric('time_s'):.2f}s  "
            f"pitch RMS {metric('pitch_rms_deg'):.2f} deg  wheel contact {metric('contact_fraction'):.1%}"
        )
