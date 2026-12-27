"""Compare a locally authored Astra team to the frozen e05776e3cde871a0 team.

Place the previous bundled submission under build/astra-sortie/baseline/.
Do not use for downloaded opponents: these workers execute trusted local code.
"""

import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
import hashlib
import json
import math
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from rmuc_arena.engine import DT, Match
from rmuc_arena.platform_support import file_lock
from rmuc_arena.runner import Battle
from rmuc_arena.submissions import load_submission, manifest_season

WORK = ROOT / "build/astra-sortie"
BUNDLED = ROOT / "examples/2027/gpt63_astra_persistent"
BASELINE = WORK / "baseline"
ORIGINAL = "e05776e3cde871a0"
ORIGINAL_SHA = "e84ab603fd44228f56eb3ad2f7be3c2d44e7e7fa69ee12ddadf07250eadef4ad"
LINEUP = {"1": 2712, "3": 305, "4": 305, "6": 2763, "7": 2772}
TEAMS = ("red", "blue")
SLOTS = ("1", "3", "4")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def freeze(source, dest, *, baseline=False):
    source = source.absolute()
    if source.resolve() != source or not (source == BUNDLED or source.parent == WORK):
        raise ValueError("Use the bundled team or a directly authored folder under build/astra-sortie")
    if baseline and source != BASELINE:
        raise ValueError("Unexpected baseline folder")
    dest.mkdir()
    for name in ("manifest.json", "strategy.py"):
        item = source / name
        if item.is_symlink() or not item.is_file():
            raise ValueError(f"Expected a regular {name} in {source}")
        (dest / name).write_bytes(item.read_bytes())
    manifest, _ = load_submission(dest)
    if (
        manifest["mode"] != "team"
        or manifest["api_version"] != 3
        or manifest_season(manifest) != "2027"
        or manifest["entries"] != {"team": "strategy.py"}
        or manifest.get("team_lineup") != LINEUP
    ):
        raise ValueError("Expected a 2027 Astra submission with the original hardware")
    identity = {"version": manifest["version"], "sha256": sha(dest / "strategy.py")}
    if baseline and identity != {"version": ORIGINAL, "sha256": ORIGINAL_SHA}:
        raise ValueError("Previous Astra version or source changed")
    return identity


def protocol(candidate, baseline, seeds):
    with Match(42, 420, "rmuc2027") as engine:
        snapshot = engine.snapshot()
    return {
        "format": "arena-astra-sortie-v1",
        "season": "2027",
        "duration_s": 420,
        "decision_timeout_ms": 200,
        "sandbox": "trusted-local",
        "seeds": sorted(seeds),
        "lineup": LINEUP,
        "candidate": candidate,
        "baseline": baseline,
        "engine_hash": snapshot["engine_hash"],
        "rules_hash": snapshot["rules_hash"],
        "runtime": {
            module: sha(ROOT / "rmuc_arena" / (module + ".py"))
            for module in ("sdk", "runner", "worker", "diagnostics")
        },
        "evaluator_sha256": sha(Path(__file__)),
        "metrics": {
            "slots": "Per-match metrics for slots 1, 3, 4. Summary slot values are totals over valid matches except mean_*.",
            "location": "Live time only. Near base = within 6 m of enemy base center. Enemy objectives = enemy central, outpost or base card.",
            "armed": "Slot 1 after launcher fit. Forward = at least 6 m from own end. X measured from own end.",
            "shots": "shot events from each robot. shots_near_base counts muzzle locations, not inferred targets.",
            "base_hits": "Only positive-damage base_hit events against the opponent from this robot. Drone hits excluded.",
            "long_idle_s": "Whole spells that triggered an idle warning, including the initial 30 s, per RuntimeMonitor.",
        },
    }


class Activity:
    """Track actual movement and damage separately from warning messages and intended shots."""

    def __init__(self, team, width):
        self.team = team
        self.enemy = "blue" if team == "red" else "red"
        self.width = width
        self.slots = {s: Counter() for s in SLOTS}
        self.last = {}
        self.idle_since = {}
        self.runes = Counter()
        self.overheat = 0

    def step(self, frame, monitor):
        base = frame["bases"][self.enemy]

        def near(unit):
            return math.hypot(unit["x"] - base["x"], unit["y"] - base["y"]) <= 6

        for robot in frame["robots"]:
            slot = str(robot["slot"])
            if robot["team"] != self.team or slot not in self.slots:
                continue
            role = self.slots[slot]
            role["damage"] = robot["damage"]
            if not robot["alive"]:
                self.last.pop(slot, None)
                continue
            x, y = robot["x"], robot["y"]
            forward = x if self.team == "red" else self.width - x
            old = self.last.get(slot)
            self.last[slot] = (x, y)
            step = math.dist(old, (x, y)) if old else 0
            if step >= 1:  # teleport on respawn
                step = 0
            role["distance_m"] += step
            role["alive_s"] += DT
            role["enemy_half_s"] += DT * (forward > self.width / 2)
            role["near_base_s"] += DT * near(robot)
            zones = robot.get("last_raw_zones", ())
            role["enemy_base_zone_s"] += DT * (self.enemy + "_base" in zones)
            role["own_central_s"] += DT * (self.team + "_central" in zones)
            role["enemy_objective_s"] += DT * any(
                self.enemy + "_" + z in zones for z in ("central", "outpost", "base")
            )
            idle = monitor[robot["id"]]["conditions"].get("idle")
            duration = frame["time"] - idle[0] + DT if idle else 0
            role["max_idle_s"] = max(role["max_idle_s"], duration)
            if "idle" in monitor[robot["id"]]["active"]:
                role["long_idle_s"] += DT if self.idle_since.get(slot) == idle[0] else duration
                self.idle_since[slot] = idle[0]
            if slot == "1" and robot.get("launcher") in ("fitted", "installed"):
                role.setdefault("fitted_at_s", frame["time"])
                role["armed_s"] += DT
                role["armed_outside_base_s"] += DT * (self.team + "_base" not in zones)
                role["armed_distance_m"] += step
                role["armed_forward_s"] += DT * (forward >= 6)
                role["armed_max_x_m"] = max(role["armed_max_x_m"], forward)
                role["armed_max_idle_s"] = max(
                    role["armed_max_idle_s"], min(duration, frame["time"] - role["fitted_at_s"] + DT)
                )

        for event in frame["events"]:
            kind, rid = event["type"], event.get("robot", "")
            if kind == "rune_activated" and event.get("team") == self.team:
                self.runes[event["mode"]] += 1
            if not isinstance(rid, str) or not rid.startswith(self.team + "-"):
                continue
            self.overheat += int(kind == "overheat")
            slot = rid.split("-")[1]
            if slot not in self.slots:
                continue
            role = self.slots[slot]
            if kind == "shot":
                role["shots"] += 1
                role["shots_near_base"] += int(near(event))
            elif (
                kind == "base_hit"
                and event["target_team"] == self.enemy
                and event["damage"] > 0
                and not event.get("drone")
            ):
                role["base_hits"] += 1
                role["base_damage"] += event["damage"]
                role.setdefault("first_base_hit_s", event["time"])
            elif kind == "destroy":
                role["deaths"] += 1
            elif kind == "overheat":
                role["overheat"] += 1
            elif kind == "runtime_warning":
                role[event["kind"] + "_warnings"] += 1

    def report(self, result):
        totals = result["teams"][self.team]
        slots = {}
        for slot, stats in self.slots.items():
            # Always expose zero counts to distinguish no hits from missing telemetry.
            if slot == "1":
                for key in ("armed_s", "armed_distance_m", "armed_forward_s", "armed_outside_base_s"):
                    stats.setdefault(key, 0)
            for key in (
                "shots",
                "base_hits",
                "base_damage",
                "shots_near_base",
                "idle_warnings",
                "long_idle_s",
                "no_progress_warnings",
            ):
                stats.setdefault(key, 0)
            slots[slot] = {k: round(v, 3) for k, v in stats.items()}
        return dict(
            control=round(totals["control"], 2),
            damage=totals["attack_damage"],
            completed_levels=totals["completed_difficulties"],
            runes=dict(self.runes),
            overheat=self.overheat,
            slots=slots,
        )


def play(candidate, baseline, settings, seed, side):
    paths = (candidate, baseline) if side == "red" else (baseline, candidate)
    enemy = "blue" if side == "red" else "red"
    invalid = 0
    with Battle(
        *paths,
        seed=seed,
        duration=settings["duration_s"],
        map_name="rmuc2027",
        sandbox="trusted-local",
        timeout=0.2,
        record=False,
    ) as battle:
        for key in ("engine_hash", "rules_hash"):
            if battle.metadata[key] != settings[key]:
                raise ValueError(f"Unexpected {key}")
        for team, label in [(side, "candidate"), (enemy, "baseline")]:
            units = {str(d["slot"]): d["model"] for d in battle.metadata["lineups"][team]}
            if units != LINEUP or battle.metadata["teams"][team]["version"] != settings[label]["version"]:
                raise ValueError("Worker version or roster mismatch")
        stats = {team: Activity(team, battle.match.arena["width"]) for team in TEAMS}
        while battle.match.status != "finished":
            frame = battle.step()
            invalid += sum(e["type"] == "invalid_action" for e in frame["events"])
            for a in stats.values():
                a.step(frame, battle.runtime_monitor.robots)
        battle.finish_diagnostics()
        result = battle.result()
        outcome = "draw" if not result["winner"] else "win" if result["winner"] == side else "loss"
        valid = not (invalid or result["policy_errors"] or result["policy_lags"])
        return dict(
            seed=seed,
            side=side,
            outcome=outcome,
            winner=result["winner"],
            reason=result["reason"],
            time=result["time"],
            digest=result["digest"],
            valid=valid,
            invalid_actions=invalid,
            policy_errors=result["policy_errors"],
            policy_lags=result["policy_lags"],
            warnings=result["runtime_warnings"],
            candidate=stats[side].report(result),
            baseline=stats[enemy].report(result),
        )


def summarize(matches):
    valid = [m for m in matches if m["valid"]]

    def outcomes(rows):
        c = Counter(m["outcome"] for m in rows)
        return {key: c[key] for key in ("win", "draw", "loss")}

    data = {**outcomes(valid), "valid_games": len(valid), "excluded_attempts": len(matches) - len(valid)}
    if not valid:
        return data
    for team in TEAMS:
        data[team] = outcomes([m for m in valid if m["side"] == team])
    for label in ("candidate", "baseline"):
        sides = [m[label] for m in valid]

        def mean(key):
            return round(sum(r[key] for r in sides) / len(sides), 3)

        totals = dict(
            mean_control=mean("control"),
            mean_damage=mean("damage"),
            completed_level_3=sum(3 in r["completed_levels"] for r in sides),
            large_rune_games=sum(bool(r["runes"].get("large")) for r in sides),
            overheat=sum(r["overheat"] for r in sides),
        )
        for slot in SLOTS:
            units = [r["slots"][slot] for r in sides]
            keys = sorted(
                set().union(*units)
                - {"fitted_at_s", "first_base_hit_s", "max_idle_s", "armed_max_x_m", "armed_max_idle_s"}
            )
            totals[slot] = {key: round(sum(u.get(key, 0) for u in units), 3) for key in keys}
            totals[slot]["base_hit_games"] = sum(u["base_hits"] > 0 for u in units)
            totals[slot]["mean_max_idle_s"] = round(sum(u["max_idle_s"] for u in units) / len(units), 3)
            if slot == "1":
                totals[slot]["fitted_games"] = sum("fitted_at_s" in u for u in units)
                totals[slot]["armed_forward_games"] = sum(u["armed_forward_s"] > 0 for u in units)
        data[label] = totals
    data["mean_control_margin"] = round(
        sum(m["candidate"]["control"] - m["baseline"]["control"] for m in valid) / len(valid), 3
    )
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate", type=Path, default=BUNDLED)
    parser.add_argument("--seeds", nargs="+", type=int, default=[42, 3761, 17471, 50627])
    parser.add_argument("--report", type=Path)
    parser.add_argument("--jobs", type=int, choices=(1, 2, 3, 4), default=1)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    if any(not 0 <= s < 2**31 for s in args.seeds) or len(set(args.seeds)) != len(args.seeds):
        parser.error("Use unique nonnegative 32-bit signed seeds")
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "candidate"
        old = Path(tmp) / "baseline"
        settings = protocol(freeze(args.candidate, source), freeze(BASELINE, old, baseline=True), args.seeds)
        if settings["candidate"] == settings["baseline"]:
            parser.error("Candidate must differ from the frozen team")
        target = args.report or WORK / ("bench-" + settings["candidate"]["version"] + ".json")
        target.parent.mkdir(parents=True, exist_ok=True)
        with file_lock(target.with_suffix(".lock")):
            report = dict(protocol=settings, matches=[])
            if target.exists():
                if not args.resume:
                    parser.error(f"Report already exists: {target}. Use --resume")
                report = json.loads(target.read_text())
                if report["protocol"] != settings:
                    parser.error("Resume requires identical code, versions, settings and seed set")
            wanted = [(seed, side) for seed in args.seeds for side in TEAMS]
            done = set()
            for row in report["matches"]:
                key = row["seed"], row["side"]
                if (
                    key not in wanted
                    or key in done
                    or row["valid"]
                    != (not any(row[k] for k in ("invalid_actions", "policy_errors", "policy_lags")))
                ):
                    parser.error("Unexpected or duplicate journal entry")
                if row["valid"]:
                    done.add(key)
            with ProcessPoolExecutor(max_workers=args.jobs) as pool:
                pending = [
                    pool.submit(play, source, old, settings, seed, side)
                    for seed, side in wanted
                    if (seed, side) not in done
                ]
                for future in as_completed(pending):
                    row = future.result()
                    report["matches"].append(row)
                    if row["valid"]:
                        done.add((row["seed"], row["side"]))
                    report["summary"] = summarize(report["matches"])
                    report["complete"] = len(done) == len(wanted)
                    tmpfile = target.with_suffix(".json.tmp")
                    tmpfile.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
                    tmpfile.replace(target)
                    print(
                        row["seed"],
                        row["side"],
                        row["outcome"],
                        "control",
                        row["candidate"]["control"],
                        row["baseline"]["control"],
                        "valid",
                        row["valid"],
                        flush=True,
                    )
            print(target, {k: report["summary"][k] for k in ("win", "draw", "loss", "excluded_attempts")})
            if len(done) != len(wanted):
                raise SystemExit("Incomplete comparison. Retry invalid games with --resume.")


if __name__ == "__main__":
    main()
