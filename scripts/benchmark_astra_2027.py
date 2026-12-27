"""Compare Astra with an explicitly selected 2027 team in Docker or validate a cross-play run."""

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from rmuc_arena.showcase import load_profile
from rmuc_arena.strategy_sources import ASTRA_KEY, ASTRA_PATH
from rmuc_arena.submissions import load_submission, manifest_season

# Include the docking failures which led to the short-reach correction.
SEEDS = (
    2089,
    3761,
    5843,
    9421,
    17471,
    31849,
    50627,
    88763,
    920894560,
    956910017,
    770971413,
    762376136,
    703681762,
    1369175648,
    873201102,
    1650244184,
)
HOST = ROOT / "scripts/evaluate_2027.py"
CROSSPLAY_JOBS = ROOT / "benchmarks/gpt63_astra_persistent_jobs.json"


def run_directory(version, seeds, reference_version):
    """Isolate each pairing and seed collection from other journals."""
    base = ROOT / "build" / "astra-benchmark" / version / ("reference-" + reference_version)
    ordered = sorted(seeds)
    if ordered == sorted(SEEDS):
        return base
    tag = hashlib.sha256(json.dumps(ordered).encode("ascii")).hexdigest()[:16]
    return base / ("seeds-" + tag)


def summarize_crossplay(directory, candidate):
    """Keep only completed, error-free pairs, without exporting local paths or logs."""
    run = json.loads((directory / "run.json").read_text())
    jobs = json.loads(CROSSPLAY_JOBS.read_text())
    pairs = [(job["blue"].removeprefix("remote:"), swap) for job in jobs for swap in (False, True)]
    versions = {s["name"]: s["version"] for s in run["sources"]}
    if len(run["jobs"]) != len(pairs) or versions.get(ASTRA_KEY) != candidate["version"]:
        raise ValueError("Batch size or Astra version does not match the current comparison")
    results, opponents, excluded = {}, {}, []
    for line in (directory / "results.jsonl").read_text().splitlines():
        row = json.loads(line)
        index = row["index"]
        if not 0 <= index < len(pairs):
            raise ValueError("Unexpected job in the journal")
        name, swap = pairs[index]
        if row["seed"] != 42 or row["swapped"] != swap or index in results:
            raise ValueError("Unexpected seed, side or duplicate result")
        team, other = ("blue", "red") if swap else ("red", "blue")
        if row["status"] != "ok" or row["policy_errors"] or row["policy_lags"]:
            excluded.append(
                dict(
                    index=index,
                    seed=row["seed"],
                    side=team,
                    opponent=name,
                    status=row["status"],
                    policy_errors=row.get("policy_errors"),
                    policy_lags=row.get("policy_lags"),
                )
            )
            continue
        meta = row["metadata"]
        ours, foe = meta["teams"][team], meta["teams"][other]
        hardware = {
            side: {str(r["slot"]): r["model"] for r in units} for side, units in meta["lineups"].items()
        }
        if (
            meta["engine_hash"] != run["engine_hash"]
            or meta["rules_hash"] != run["rules_hash"]
            or meta["seed"] != row["seed"]
            or meta["season"] != "2027"
            or meta["duration"] != 420
            or meta["decision_timeout_s"] != 0.2
            or meta["sandbox"] != "docker"
            or ours["name"] != ASTRA_KEY
            or ours["version"] != candidate["version"]
            or hardware[team] != candidate["team_lineup"]
            or foe["name"] != name
            or foe["version"] != versions[name]
        ):
            raise ValueError("Mixed opponents, software, settings or hardware")
        opponent = dict(display_name=foe["display_name"], version=foe["version"], lineup=hardware[other])
        if opponents.setdefault(name, opponent) != opponent:
            raise ValueError("Opponent changed between sides")
        a, b = row["teams"][team], row["teams"][other]
        results[index] = dict(
            opponent=name,
            side=team,
            outcome=row["outcome"],
            reason=row["reason"],
            elapsed_s=row["time"],
            control=round(a["control"], 2),
            opponent_control=round(b["control"], 2),
            damage=a["attack_damage"],
            opponent_damage=b["attack_damage"],
            completed_levels=a["completed_difficulties"],
            policy_errors=row["policy_errors"],
            policy_lags=row["policy_lags"],
            digest=row["digest"],
        )
    if len(results) != len(pairs):
        raise ValueError("Incomplete cross-play pairs. Resume the batch before reporting.")
    games = [results[i] for i in range(len(pairs))]
    counts = Counter(g["outcome"] for g in games)
    return dict(
        format="arena-astra-cross-play-2027-v1",
        submission=ASTRA_KEY,
        version=candidate["version"],
        season="2027",
        lineup=candidate["team_lineup"],
        protocol=dict(
            seed=42,
            duration_s=420,
            decision_timeout_ms=200,
            sandbox="docker",
            hardware="Each policy uses its own registered lineup.",
        ),
        engine_hash=run["engine_hash"],
        rules_hash=run["rules_hash"],
        sdk_hash=run["sdk_hash"],
        opponents=opponents,
        games=games,
        excluded_attempts=excluded,
        summary=dict(
            win=counts["win"],
            draw=counts["draw"],
            loss=counts["loss"],
            valid_games=len(games),
            excluded_attempts=len(excluded),
        ),
    )


def summarize(data, candidate, reference, seeds):
    """Account for every side of every seed once, excluding failed attempts."""
    games = {}
    invalid = []
    identity = set()
    for row in data["matches"]:
        side = row["side"]
        other = "blue" if side == "red" else "red"
        key = row["seed"], side
        if (
            side not in ("red", "blue")
            or row["seed"] not in seeds
            or row["versions"][side] != candidate["version"]
            or row["versions"][other] != reference["version"]
            or row["lineup"] != candidate["team_lineup"]
            or row["native_hardware"]
        ):
            raise ValueError("Mixed strategies or hardware in comparison")
        if not row["valid"] or row["policy_errors"] or row["action_errors"]:
            invalid.append(
                dict(
                    seed=key[0],
                    side=side,
                    policy_errors=row["policy_errors"],
                    lags=sum(entry.get("type") == "policy_lag" for entry in row["diagnostics"]),
                    invalid_actions=len(row["action_errors"]),
                )
            )
            continue
        if key in games:
            raise ValueError("Duplicate valid match")
        identity.add((row["engine_hash"], row["rules_hash"], row["sdk_hash"]))
        own, rival = row["candidate"], row["opponent_final"]
        activations = Counter(
            e["mode"] for e in row["events"] if e["type"] == "rune_activated" and e["team"] == side
        )
        alerts = Counter(
            e["kind"] for e in row["diagnostics"] if e["type"] == "runtime_warning" and e["team"] == side
        )
        games[key] = dict(
            seed=key[0],
            side=side,
            outcome=row["outcome"],
            elapsed_s=row["time"],
            reason=row["reason"],
            control=round(own["control"], 2),
            reference_control=round(rival["control"], 2),
            damage=own["attack_damage"],
            reference_damage=rival["attack_damage"],
            completed_levels=own["completed_difficulties"],
            decision_ms={k: round(v, 2) for k, v in row["decision_ms"].items()},
            runtime_warnings=dict(alerts),
            runes=dict(activations),
            digest=row["digest"],
        )
    expected = {(seed, side) for seed in seeds for side in ("red", "blue")}
    if set(games) != expected or len(identity) != 1 or data["duration"] != 420:
        raise ValueError("Incomplete or mixed comparison. Resume missing games on the same engine.")
    engine, rules, sdk = identity.pop()
    results = [games[key] for key in sorted(games)]

    def totals(rows):
        counts = Counter(r["outcome"] for r in rows)
        return {label: counts[label] for label in ("win", "draw", "loss")}

    return {
        "format": "arena-astra-2027-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "submission": ASTRA_KEY,
        "version": candidate["version"],
        "source_hashes": candidate["hashes"],
        "agent": load_profile(ASTRA_PATH)["agent"],
        "reference": {
            "submission": reference["name"],
            "version": reference["version"],
            "source_hashes": reference["hashes"],
        },
        "lineup": candidate["team_lineup"],
        "protocol": {
            "season": "2027",
            "seeds": list(seeds),
            "duration_s": 420,
            "sides": ["red", "blue"],
            "sandbox": data["sandbox"],
            "decision_timeout_ms": 200,
            "scope": "Identical registered hardware. Control degree is the first timeout tiebreaker.",
        },
        "engine_hash": engine,
        "rules_hash": rules,
        "sdk_hash": sdk,
        "evaluation_host_sha256": data["evaluation_host_sha256"],
        "summary": {
            **totals(results),
            "valid_games": len(results),
            "invalid_attempts": len(invalid),
            "completed_level_3": sum(3 in r["completed_levels"] for r in results),
            "activated_large_rune": sum(bool(r["runes"].get("large")) for r in results),
            "red": totals(r for r in results if r["side"] == "red"),
            "blue": totals(r for r in results if r["side"] == "blue"),
            "mean_control_margin": round(
                sum(r["control"] - r["reference_control"] for r in results) / len(results), 2
            ),
        },
        "excluded_attempts": invalid,
        "matches": results,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, choices=(1, 2, 4), default=1)
    parser.add_argument("--seeds", type=int, nargs="+", default=SEEDS)
    parser.add_argument("--resume", action="store_true")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--reference", type=Path, help="Registered 2027 team directory with the same lineup as Astra")
    mode.add_argument("--crossplay-run", type=Path, help="Summarize a completed native-lineup Docker batch")
    parser.add_argument(
        "--summarize-only",
        action="store_true",
        help="Verify and summarize the existing complete report without starting games",
    )
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    if len(set(args.seeds)) != len(args.seeds):
        parser.error("Each seed must be unique")
    candidate, _ = load_submission(ASTRA_PATH)
    if args.crossplay_run:
        if args.resume or args.summarize_only or tuple(args.seeds) != SEEDS:
            parser.error("--crossplay-run reads an existing batch with its own seeds")
        report = summarize_crossplay(args.crossplay_run, candidate)
        target = args.report or args.crossplay_run / "crossplay.json"
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(target, report["summary"])
        return
    policy = args.reference.resolve()
    reference, _ = load_submission(policy)
    if (
        manifest_season(reference) != "2027"
        or reference["mode"] != "team"
        or reference.get("team_lineup") != candidate["team_lineup"]
    ):
        parser.error("--reference must be a 2027 team using Astra's registered hardware")
    reference["name"] = policy.name
    run = run_directory(candidate["version"], args.seeds, reference["version"])
    raw = run / "games.json"
    if args.summarize_only and not raw.is_file():
        parser.error(f"No recorded games for this pairing and seed set at {raw}")
    if (args.resume or args.summarize_only) and raw.exists():
        old = json.loads(raw.read_text(encoding="utf-8"))
        if old["evaluation_host_sha256"] != hashlib.sha256(HOST.read_bytes()).hexdigest():
            raise ValueError("The evaluation code changed between attempts")
        if old.get("sandbox") != "docker":
            raise ValueError("Expected a Docker evaluation")
    command = [
        sys.executable,
        "-u",
        str(HOST),
        str(ASTRA_PATH),
        str(policy),
        "--duration",
        "420",
        "--jobs",
        str(args.jobs),
        "--lineup",
        json.dumps(candidate["team_lineup"]),
        "--seeds",
        *map(str, args.seeds),
        "--output",
        str(raw),
    ]
    if args.resume:
        command.append("--resume")
    if not args.summarize_only:
        subprocess.run(command, cwd=ROOT, check=True)
    report = summarize(json.loads(raw.read_text(encoding="utf-8")), candidate, reference, args.seeds)
    target = args.report or run / "summary.json"
    target.parent.mkdir(exist_ok=True, parents=True)
    target.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(target, report["summary"])


if __name__ == "__main__":
    main()
