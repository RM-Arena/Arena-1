"""Mirrored RMUC 2027 siege trials. Run the documented local teams in separate workers.

The incumbent comes from the v0.8.0 tag. DeepSeek is an optional, pinned copy
from the Arena strategy library. Never execute a different opponent in trusted-local.
"""

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from rmuc_arena.runner import Battle
from rmuc_arena.submissions import load_submission

ASTRA = ROOT / "examples/2027/gpt63_astra_persistent"
LINEUP = {"1": 2712, "3": 305, "4": 305, "6": 2763, "7": 2772}
PINS = {
    "old": ("9ea181d27c1104ae", "e0fc7f286ea6be507beb71a8af618cbd2e3b401a54c198473d1243a898462fde"),
    "deepseek": ("06039c6ce5bf0bf6", "d4faaf3971b5d673128110e691ac90471cb82a47ce94f360bfa351c5afea406a"),
}
SIDES = ("red", "blue")
PAIRINGS = ("old-deepseek", "astra-deepseek", "astra-old")


class DecisionTimeout(ValueError):
    """Only a pure worker deadline miss can be retried, never invalid actions."""


def freeze(target, name, deepseek):
    target.mkdir()
    for file in ("manifest.json", "strategy.py"):
        if name == "old":
            data = subprocess.check_output(
                ["git", "show", f"v0.8.0:{ASTRA.relative_to(ROOT).as_posix()}/{file}"], cwd=ROOT
            )
        else:
            source = (ASTRA if name == "astra" else deepseek) / file
            if source.is_symlink() or not source.is_file():
                raise ValueError(f"Expected a regular {file}")
            data = source.read_bytes()
        (target / file).write_bytes(data)
    manifest, _ = load_submission(target)
    version = manifest["version"]
    digest = hashlib.sha256((target / "strategy.py").read_bytes()).hexdigest()
    if name in PINS and (version, digest) != PINS[name]:
        raise ValueError(f"Not the reviewed {name} strategy")
    if (
        manifest["entries"] != {"team": "strategy.py"}
        or name != "deepseek"
        and manifest["team_lineup"] != LINEUP
    ):
        raise ValueError("Unregistered entry or changed Astra roster")
    return {"version": version, "sha256": digest, "lineup": manifest["team_lineup"]}


def play(work, teams, matchup, seed, side):
    left, right = matchup.split("-")
    rival = "blue" if side == "red" else "red"
    names = {side: left, rival: right}
    first = {}
    damage = {s: 0 for s in LINEUP}
    invalid = 0
    with Battle(
        *(work / names[s] for s in SIDES),
        seed=seed,
        duration=420,
        map_name="rmuc2027",
        sandbox="trusted-local",
        timeout=0.2,
        record=False,
    ) as game:
        for team, name in names.items():
            deployed = {str(unit["slot"]): unit["model"] for unit in game.metadata["lineups"][team]}
            if (
                deployed != teams[name]["lineup"]
                or game.metadata["teams"][team]["version"] != teams[name]["version"]
            ):
                raise ValueError("Roster or strategy identity mismatch")
        while game.match.status != "finished":
            frame = game.step()
            clock = frame["time"]
            info = frame["teams"][side]
            if 3 in info["completed_difficulties"] or clock >= info.get("launcher_unlock_s", 300):
                first.setdefault("permission_s", clock)
            for event in frame["events"]:
                kind = event["type"]
                invalid += kind == "invalid_action"
                if kind == "launcher_fitted" and event.get("robot") == side + "-1":
                    first.setdefault("fit_s", event["time"])
                if kind != "base_hit" or event["target_team"] != rival or event["damage"] <= 0:
                    continue
                slot = event["robot"].split("-")[1]
                damage[slot] += int(event["damage"])
                first.setdefault("hit_s", event["time"])
                if not event.get("drone"):
                    first.setdefault("ground_s", event["time"])
                    if slot == "1":
                        first.setdefault("heavy_s", event["time"])
        game.finish_diagnostics()
        result = game.result()
        if invalid or result["policy_errors"] or result["policy_lags"]:
            problems = [
                (e["time"], e["team"], e.get("message", e["type"]))
                for e in game.diagnostics
                if e["type"] in ("policy_error", "policy_lag")
            ]
            if (
                not invalid
                and not result["policy_lags"]
                and problems
                and len(problems) == result["policy_errors"]
                and all(message == "decision exceeded deadline" for _, _, message in problems)
            ):
                raise DecisionTimeout(
                    dict(
                        matchup=matchup,
                        seed=seed,
                        side=side,
                        issue="decision exceeded deadline",
                        decisions=[dict(time_s=t, team=team) for t, team, _ in problems],
                    )
                )
            raise ValueError(
                f"{matchup}, seed {seed}, {side}: {invalid} invalid actions, "
                f"{result['policy_errors']} errors, {result['policy_lags']} lags, {str(problems)[:300]}"
            )
        outcome = "win" if result["winner"] == side else "loss" if result["winner"] else "draw"
        return dict(
            matchup=matchup,
            seed=seed,
            side=side,
            outcome=outcome,
            reason=result["reason"],
            time_s=result["time"],
            first=first,
            base_damage=damage,
            kills=result["teams"][side]["kills"],
            digest=result["digest"],
            engine_hash=game.metadata["engine_hash"],
            rules_hash=game.metadata["rules_hash"],
        )


def summarize(games, seeds):
    pairs = {(seed, side) for seed in seeds for side in SIDES}
    if not games or len(games) != len(pairs) or {(g["seed"], g["side"]) for g in games} != pairs:
        raise ValueError("Expected exactly one match per seed and side")
    wins = [g for g in games if g["outcome"] == "win"]
    heavy = [g for g in games if "heavy_s" in g["first"]]
    ground = [g["first"]["ground_s"] for g in games if "ground_s" in g["first"]]
    return {
        "matches": len(games),
        "wins": len(wins),
        "losses": sum(g["outcome"] == "loss" for g in games),
        "base_wins": sum(g["reason"] == "base_destroyed" for g in wins),
        "median_time_s": round(statistics.median(g["time_s"] for g in games), 3),
        "ground_hit_games": len(ground),
        "median_first_ground_s": round(statistics.median(ground), 3) if ground else None,
        "permission_games": sum("permission_s" in g["first"] for g in games),
        "heavy_hit_games": len(heavy),
        "median_first_heavy_s": round(statistics.median(g["first"]["heavy_s"] for g in heavy), 3)
        if heavy
        else None,
        "mean_kills": round(statistics.mean(g["kills"] for g in games), 2),
        "mean_base_damage": {
            k: round(statistics.mean(g["base_damage"][k] for g in games), 2) for k in LINEUP
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deepseek", type=Path)
    parser.add_argument("--matchup", nargs="+", choices=PAIRINGS, default=["astra-old"])
    parser.add_argument("--seeds", nargs="+", type=int, required=True)
    parser.add_argument("--jobs", type=int, default=1)
    parser.add_argument(
        "--retry-timeouts",
        action="store_true",
        help="After the pool closes, repeat only timed-out trials once, serially. Log every exclusion.",
    )
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    names = sorted({name for pairing in args.matchup for name in pairing.split("-")})
    if "deepseek" in names and args.deepseek is None:
        parser.error("--deepseek must point to dsv41_1017_sentry_dual_arm")
    if len(set(args.seeds)) != len(args.seeds) or len(set(args.matchup)) != len(args.matchup):
        parser.error("Duplicate matchup or seed")
    if args.report.exists():
        parser.error("Choose a new report path")
    rows, excluded = [], []
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        teams = {name: freeze(folder / name, name, args.deepseek) for name in names}
        with ProcessPoolExecutor(max_workers=args.jobs) as pool:
            trials = [
                pool.submit(play, folder, teams, pairing, seed, side)
                for seed in args.seeds
                for pairing in args.matchup
                for side in SIDES
            ]
            failures = []
            for future in as_completed(trials):
                try:
                    row = future.result()
                except DecisionTimeout as exc:
                    if not args.retry_timeouts:
                        raise
                    excluded.append(exc.args[0])
                    print(json.dumps(exc.args[0]), file=sys.stderr, flush=True)
                    continue
                except ValueError as exc:
                    failures.append(str(exc))
                    print(exc, file=sys.stderr, flush=True)
                    continue
                rows.append(row)
                print(json.dumps(row), flush=True)
            if failures:
                raise ValueError(f"Discarded incomplete series ({len(failures)} invalid trials)")
        for run in excluded:
            row = play(folder, teams, run["matchup"], run["seed"], run["side"])
            rows.append(row)
            print(json.dumps(row), flush=True)
    rows.sort(key=lambda r: (r["matchup"], r["seed"], r["side"]))
    protocol = dict(
        seeds=args.seeds,
        teams=teams,
        map="rmuc2027",
        duration_s=420,
        timeout_ms=200,
        sandbox="trusted-local",
        invalid_actions=0,
        policy_errors=0,
        policy_lags=0,
        excluded_attempts=excluded,
        retry_policy="Only pure deadline misses may be repeated once, serially, with an unchanged seed and side."
        if args.retry_timeouts
        else "No retries.",
    )
    for key in ("engine_hash", "rules_hash"):
        (protocol[key],) = {row.pop(key) for row in rows}
    summary = {p: summarize([r for r in rows if r["matchup"] == p], args.seeds) for p in args.matchup}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    with args.report.open("x", encoding="utf-8") as f:
        json.dump(dict(protocol=protocol, summary=summary, matches=rows), f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(summary)


if __name__ == "__main__":
    main()
