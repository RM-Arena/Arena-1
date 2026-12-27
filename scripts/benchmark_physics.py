"""Replay 30 seconds twice per season and check every native frame.

Run with --binary PATH for each build, keeping the same --trace-dir. The first
run records the bundled Astra bots locally and generates a scripted 2026 drive.
The 2027 trace also works with the web benchmark. Timings cover Match.step
(six physics substeps, game logic, snapshots, JSON and IPC), excluding bots,
initialization, validation and rendering. Similar timing does not imply that
different engine builds should produce identical trajectories.
"""

import argparse
import hashlib
import json
import math
import os
import statistics
import sys
from collections import Counter
from pathlib import Path
from time import perf_counter_ns

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from rmuc_arena.engine import DT, MATCH_DURATION, SLOT_IDS, Match, binary_path
from rmuc_arena.runner import Battle
from rmuc_arena.strategy_sources import ASTRA_PATH


def drive_2026(tick):
    """Two mirrored squads drive forward, strafe, reverse and brake."""
    if tick < 20:  # Stay in the purchase zone until both teams receive coins.
        return {}
    dx, dy = ((1, 0), (0.65, 0.6), (-1, 0), (0.65, -0.6))[tick // 80 % 4]
    commands = {
        team: {
            str(slot): {
                "move": [sign * dx, sign * dy],
                "aim": 0 if sign > 0 else math.pi,
                "fire": (tick - 20) % (80 if slot == 1 else 10) == 0,
                "brake": tick % 80 >= 75,
            }
            for slot in SLOT_IDS
        }
        for team, sign in (("red", 1), ("blue", -1))
    }
    if tick == 20:
        for squad in commands.values():
            for slot in ("1", "3", "4", "7"):
                squad[slot]["buy_ammo"] = {
                    "amount": 5 if slot == "1" else 50,
                    "remote": False,
                }
    return commands


def fixed_trace(directory, arena, ticks):
    path = directory / f"{arena}-{ticks}.json"
    if not path.exists():
        trace = {"seed": 42, "duration": MATCH_DURATION, "map": arena, "lineups": None}
        if arena == "rmuc2027":
            with Battle(
                ASTRA_PATH,
                ASTRA_PATH,
                seed=trace["seed"],
                duration=trace["duration"],
                map_name=arena,
                sandbox="trusted-local",
            ) as game:
                for _ in range(ticks):
                    if game.match.status == "finished":
                        raise RuntimeError(
                            f"Astra match ended after {game.match.tick} ticks, shorten --ticks"
                        )
                    game.step()
                if any(
                    d["type"] in ("policy_error", "policy_lag")
                    for d in game.diagnostics
                ):
                    raise RuntimeError(
                        "Astra decision failed while recording the trace"
                    )
                trace.update(lineups=game.metadata["lineups"], actions=game.actions)
        else:
            trace["actions"] = [drive_2026(tick) for tick in range(ticks)]
        directory.mkdir(parents=True, exist_ok=True)
        with path.open("x", encoding="utf-8") as output:
            json.dump(trace, output, allow_nan=False, separators=(",", ":"))
    data = path.read_bytes()
    trace = json.loads(data)
    if trace["map"] != arena or len(trace["actions"]) != ticks:
        raise ValueError(f"Unexpected map or trace length in {path}")
    return trace, hashlib.sha256(data).hexdigest()


def benchmark(trace, stream=None):
    samples, reference, events = [], [], Counter()
    arena = trace["map"]
    for run in range(2):
        with Match(
            trace["seed"], trace["duration"], arena, lineups=trace["lineups"]
        ) as match:
            initial = match.snapshot()
            if run == 0:
                start = match.digest()
                if stream:
                    stream.write(
                        json.dumps(initial, separators=(",", ":")).encode() + b"\n"
                    )
            elif match.digest() != start:
                raise RuntimeError(f"{arena} initial frames differ")
            for tick, commands in enumerate(trace["actions"], 1):
                before = perf_counter_ns()
                frame = match.step(commands)
                samples.append((perf_counter_ns() - before) / 1e6)
                if frame["tick"] != tick or match.raw_frame is None:
                    raise RuntimeError(f"{arena} missing compact frame at tick {tick}")
                for robot in frame["robots"]:
                    if not all(
                        isinstance(robot[k], (int, float)) and math.isfinite(robot[k])
                        for k in ("x", "y", "z", "vx", "vy", "vz", "upright")
                    ):
                        raise RuntimeError(
                            f"{arena} invalid pose for {robot['id']} at tick {tick}"
                        )
                checksum = hashlib.sha256(match.raw_frame).digest()
                if run == 0:
                    reference.append(checksum)
                    events.update(event["type"] for event in frame["events"])
                    if stream:
                        stream.write(match.raw_frame)
                elif checksum != reference[tick - 1]:
                    raise RuntimeError(f"{arena} replay diverged at tick {tick}")
            if run == 0:
                digest = match.digest()
            elif match.digest() != digest:
                raise RuntimeError(f"{arena} final digests differ")

    samples.sort()
    times = {
        f"p{p}": samples[math.ceil(len(samples) * p / 100) - 1] for p in (50, 95, 99)
    }
    times.update(mean=statistics.fmean(samples), max=samples[-1])
    return {
        "map": arena,
        "engine_hash": initial["engine_hash"],
        "rules_hash": initial["rules_hash"],
        "runs": 2,
        "verified_ticks": len(reference),
        "final_digest": digest,
        "events": events,
        "step_ms": {k: round(v, 4) for k, v in times.items()},
        "over_budget": sum(t > DT * 1000 for t in samples),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--binary",
        type=Path,
        help="Native rmuc-sim executable (defaults to the release build)",
    )
    parser.add_argument(
        "--trace-dir",
        type=Path,
        default=ROOT / "build/physics-traces",
        help="Create missing action files and reuse existing ones across builds",
    )
    parser.add_argument(
        "--frames-dir",
        type=Path,
        help="Save first pass as JSONL (initial frame then compact frames)",
    )
    parser.add_argument("--ticks", type=int, default=600)
    args = parser.parse_args()
    if not 1 <= args.ticks <= MATCH_DURATION / DT:
        parser.error("Tick count must fit a regulation match")
    if args.binary:
        os.environ["RMUC_SIM_BINARY"] = str(args.binary.resolve())
    results = []
    for arena in ("rmuc2027", "rmuc2026"):
        trace, fingerprint = fixed_trace(args.trace_dir, arena, args.ticks)
        if args.frames_dir:
            args.frames_dir.mkdir(parents=True, exist_ok=True)
            with (args.frames_dir / f"{arena}.jsonl").open("xb") as stream:
                result = benchmark(trace, stream)
        else:
            result = benchmark(trace)
        results.append(dict(trace_sha256=fingerprint, **result))
    print(json.dumps({"binary": str(binary_path()), "results": results}, indent=2))


if __name__ == "__main__":
    main()
