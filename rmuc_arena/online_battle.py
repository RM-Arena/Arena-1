"""One live RMUC 2027 match, using only the server's built-in robot policies."""
import json
import math
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal

from pydantic import ConfigDict, Field, TypeAdapter, ValidationError
from typing_extensions import Required, TypedDict

from . import seasons
from .engine import DT
from .paths import ROOT
from .robot_presets import PROFILES_2027, TACTICS
from .runner import Battle, PLAYER_TIMEOUT
from .strategy_sources import BUNDLED_TEAMS
from .submissions import load_submission, save_submission


_TEAMS = ("red", "blue")
_SLOTS = range(1, 6)  # Deck slots are consecutive, unlike standard season roster IDs.
_DESIGNS = {m: seasons.config()["robot_designs"][str(m)] for m in seasons.legal_models("2027")}
MODELS = [
    {"id": model, "name": design["name"], "role": design["role"], "asset": design["asset"],
     "tactics": {t: PROFILES_2027[design["role"]][t][0] for t in TACTICS}}
    for model, design in _DESIGNS.items()
]


def bundled_lineup(key):
    """Read the server's verified bundle, never a player-supplied submission."""
    manifest, _ = load_submission(BUNDLED_TEAMS[key])
    if manifest["mode"] != "team" or manifest["rules_profile"] != seasons.rules_profile("2027"):
        raise ValueError("整队策略阵容不可用")
    return {slot: manifest["team_lineup"][str(slot)] for slot in seasons.slots("2027")}


def _decks(seats, directory, controllers):
    """Build a private, short-lived submission for each selected model and tactic."""
    selected = {}
    fixed = {team: bundled_lineup(key) for team, key in controllers.items()}
    slots = {team: fixed[team].keys() if team in fixed else _SLOTS for team in _TEAMS}
    for seat in seats:
        if not isinstance(seat, dict):
            raise ValueError("Invalid online seat")
        team, slot = seat.get("team"), seat.get("slot")
        model, tactic = seat.get("model"), seat.get("tactic")
        if team not in _TEAMS or type(slot) is not int or slot not in slots[team] or (team, slot) in selected:
            raise ValueError("Invalid or duplicate online seat")
        if type(model) is not int or model not in _DESIGNS or type(tactic) is not str or tactic not in TACTICS:
            raise ValueError("Unknown online robot or tactic")
        if team in fixed and model != fixed[team][slot]:
            raise ValueError("整队策略使用固定阵容")
        selected[team, slot] = model, tactic
    if len(selected) != len(_TEAMS) * len(_SLOTS):
        raise ValueError("Online battles require two teams of five robots")
    for team in _TEAMS:
        if sum(_DESIGNS[selected[team, slot][0]]["role"] == "aerial" for slot in slots[team]) > 1:
            raise ValueError("Each team can deploy at most one aerial system")

    # The only executable source is a resource bundled with the server. In particular,
    # never resolve a player's choice through the desktop submission or download catalog.
    template = (ROOT / "scripts/robot_policy_2027.py").read_text(encoding="utf-8")
    marker = 'TACTIC = "balanced"'
    if template.count(marker) != 1:
        raise RuntimeError("Unexpected built-in policy template")
    cards = {}
    for model, tactic in set(selected.values()):
        source = directory / f"{tactic}.py"
        if not source.exists():
            source.write_text(template.replace(marker, f'TACTIC = "{tactic}"'), encoding="utf-8")
        card = directory / f"{model}-{tactic}"
        save_submission(card, "adaptive", {str(model): source}, robot=model, season="2027")
        cards[model, tactic] = card
    return {team: [cards[selected[team, slot]] for slot in slots[team]] for team in _TEAMS}


# The browser cockpit sends a subset of the strategy action protocol. Reject
# malformed fields before Battle holds them and reuses them on future ticks.
_STRICT = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
_Angle = Annotated[float, Field(ge=-math.tau, le=math.tau)]
_Unit = Annotated[float, Field(ge=0, le=1)]
_Axis = Annotated[float, Field(ge=-1, le=1)]
_Coordinate = Annotated[float, Field(ge=-64, le=64)]


class _AmmoOrder(TypedDict, total=False):
    __pydantic_config__ = _STRICT
    remote: Required[bool]
    amount: Annotated[int, Field(ge=1, le=1000)]


class _PilotAction(TypedDict, total=False):
    __pydantic_config__ = _STRICT
    move: Annotated[list[_Axis], Field(min_length=2, max_length=2)]
    aim: _Angle
    pitch: Annotated[float, Field(ge=-math.pi / 2, le=math.pi / 2)]
    fire: bool
    brake: bool
    power: Annotated[float, Field(ge=0, le=200)]
    yaw_rate: Annotated[float, Field(ge=-12, le=12)]
    yaw_boost: _Unit
    heading: _Angle
    leg_height: _Unit
    jump: _Unit
    climb: _Unit
    buy_ammo: _AmmoOrder
    remote_heal: bool
    revive: bool
    install_launcher: bool
    pick_unit: bool
    assembly: Annotated[int, Field(ge=1, le=4)]
    assembly_insert: bool
    assembly_lift: bool
    assembly_flip: bool
    assembly_rotate: Annotated[float, Field(ge=-90, le=90)]
    assembly_confirm: bool
    assembly_extract: bool
    assembly_cancel: bool
    aim_point: Annotated[list[_Coordinate], Field(min_length=3, max_length=3)]
    posture: Literal["attack", "defense", "move"]


_PILOT = TypeAdapter(_PilotAction)
_STRUCTURES = {
    f"{t}_{name}" for t in _TEAMS for name in ("base", "outpost")
}


class _TeamBattle(Battle):
    """Keep team vision while removing piloted robots from the team strategy's orders and budget."""

    def encoded_observations(self, policies, hoist_static=True):
        observations = super().encoded_observations(policies, hoist_static)
        now = time.monotonic()
        with self.manual_lock:
            piloted = {key for key, (_, sent, _) in self.manual.items() if now - sent <= PLAYER_TIMEOUT}
        if piloted:
            for (team, slots, _), obs in zip(policies, observations):
                if slots is not None:  # Single-robot cards keep running as warm backups.
                    continue
                ids = [slot for slot in obs.controlled_ids if (team, slot) not in piloted]
                if len(ids) != len(obs.controlled_ids):
                    # Filtering the engine's observers would also strip pilot vision.
                    # Only narrow action ownership, in the payload and the validator.
                    payload = json.loads(obs.payload)
                    payload["controlled_ids"] = obs.controlled_ids = ids
                    obs.payload = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode() + b"\n"
        return observations


class OnlineBattle:
    """The room schedules ticks and authorizes each pilot's team and seat."""

    def __init__(self, seats: list[dict], *, duration: int = 420, team_strategies: dict | None = None):
        if type(duration) is not int or not 1 <= duration <= 420:
            raise ValueError("Invalid online match duration")
        strategies = {} if team_strategies is None else team_strategies
        if not isinstance(strategies, dict) or any(
            team not in _TEAMS or type(key) is not str or key != "cards" and key not in BUNDLED_TEAMS for team, key in strategies.items()
        ):
            raise ValueError("Invalid online team strategy")
        teams = {team: key for team, key in strategies.items() if key != "cards"}
        controllers = {team: BUNDLED_TEAMS[key] for team, key in teams.items()}
        # Battle stages verified copies in separate worker directories before returning.
        with TemporaryDirectory(prefix="rmuc-online-") as directory:
            decks = _decks(seats, Path(directory), teams)
            self.targets = _STRUCTURES | {f"{s['team']}-{s['slot']}" for s in seats}
            runner = _TeamBattle if controllers else Battle
            self.battle = runner(None, None, duration=duration, map_name="rmuc2027",
                                 free_team_strategies=controllers, registered_controller_slots=True,
                                 decks=decks, sandbox="trusted-local", record=False, parallel_deck_start=True)

    @property
    def frame(self) -> dict:
        return self.battle.frames[-1]

    def step(self) -> dict:
        return self.battle.step(budget=DT)

    def views(self, teams: list[str]) -> dict[str, dict]:
        if not teams:
            return {}
        _, lines = self.battle.match.observations([(team, None) for team in teams], static=False)
        return {team: json.loads(line) for team, line in zip(teams, lines)}

    def input(self, team: str, slot: int, action: dict | None, assist: str | None = None):
        if assist is not None and (not isinstance(assist, str) or assist not in self.targets):
            raise ValueError("Invalid aim assist target")
        if action is not None:
            try:
                action = _PILOT.validate_python(action)
            except ValidationError:
                raise ValueError("Invalid pilot action") from None
            if assist is not None and not ("aim" in action and "pitch" in action):
                raise ValueError("Aim assist requires the pilot's viewing angles")
        self.battle.set_manual(team, slot, action, assist)

    def manual(self) -> set[str]:
        with self.battle.manual_lock:
            return {f"{team}-{slot}" for team, slot in self.battle.manual}

    def close(self):
        self.battle.close()
