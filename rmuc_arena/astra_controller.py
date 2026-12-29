"""Run Astra Persistent's 2027 team script with optional live formation orders."""
import builtins
from copy import copy
import hashlib
from types import FunctionType, ModuleType

from . import sdk
from .strategy_sources import ASTRA_PATH
from .submissions import load_submission


DUTIES = ("auto", "relief", "retake", "outpost", "raid", "support", "home")
_FIGHTERS = ("3", "4", "7")


def validate_orders(orders: dict[str, str]) -> dict[str, str]:
    """Accept only a complete fighter assignment, never raw robot actions."""
    if not isinstance(orders, dict) or set(orders) != set(_FIGHTERS):
        raise ValueError("Orders must assign exactly slots 3, 4 and 7")
    if any(not isinstance(v, str) or v not in DUTIES for v in orders.values()):
        raise ValueError(f"Each order must be one of {', '.join(DUTIES)}")
    if list(orders.values()).count("relief") > 1:
        raise ValueError("Only one fighter can be assigned relief")
    return {s: orders[s] for s in _FIGHTERS}


def _strategy_import(name, *args, **kwargs):
    # A submitted strategy expects a top-level sdk module in the worker.
    # Resolve it privately so concurrent sessions never alter sys.modules.
    if name == "sdk":
        return sdk
    return builtins.__import__(name, *args, **kwargs)


def _load_astra():
    manifest, entries = load_submission(ASTRA_PATH)
    path = entries["team"]
    source = path.read_bytes()
    if hashlib.sha256(source).hexdigest() != manifest["hashes"][manifest["entries"]["team"]]:
        raise ValueError("Astra source changed during loading")
    strategy = ModuleType("astra_persistent")
    strategy.__builtins__ = {**vars(builtins), "__import__": _strategy_import}
    exec(compile(source, str(path), "exec"), vars(strategy))
    return strategy, manifest["team_lineup"]


def _private_functions(source):
    """Share compiled code and static geometry, give functions private globals."""
    private = ModuleType(source.__name__)
    vars(private).update(vars(source))
    for name, fn in vars(source).items():
        if isinstance(fn, FunctionType) and fn.__globals__ is vars(source):
            local = FunctionType(fn.__code__, vars(private), fn.__name__, fn.__defaults__, fn.__closure__)
            local.__kwdefaults__ = fn.__kwdefaults__
            setattr(private, name, local)
    return private


def _new_session(template):
    strategy = _private_functions(template)
    # Terrain cells, edges and waypoints are read-only. Only destination
    # costs are memoized during play, in both Astra and the SDK navigator.
    strategy._SERIAL_ROADMAPS = {k: copy(graph) for k, graph in template._SERIAL_ROADMAPS.items()}
    for graph in strategy._SERIAL_ROADMAPS.values():
        graph.costs = {}
    navigation = _private_functions(sdk)
    navigation._NAV_ROUTE_COSTS = {}
    navigation._NAV_GRAPHS = sdk._NAV_GRAPHS.copy()
    strategy.navigate = navigation.navigate
    return strategy


def _automatic_only(route):
    def automatic_route(robot, ctx):
        if robot["slot"] in ctx.directives:
            return None
        return route(robot, ctx)
    return automatic_route


class AstraController:
    """One controller per match and team, including its navigation and firing memory."""

    def __init__(self, *, _template=None):
        self._template = _template or _load_astra()
        strategy = _new_session(self._template[0])
        self.lineup = self._template[1].copy()
        self.assignments: dict[str, str] = {}
        self.tasks: dict[str, str] = {}
        self._directives: dict[int, str] = {}
        self._state = None

        class DirectedContext(strategy.Context):
            def plan(ctx):
                # Astra's planner and base-fire check must agree on the single
                # guard. Retain the script's choice unless explicitly replaced.
                ctx.directives = self._directives
                guard = next((s for s, duty in ctx.directives.items() if duty == "relief"), None)
                if guard is not None or ctx.guard in ctx.directives:
                    ctx.guard = guard
                super().plan()
                ctx.assignments.update(ctx.directives)
                self.assignments = {str(s): duty for s, duty in ctx.assignments.items()}

        # These two optional automatic diversions run *before* the assigned
        # route in join_formation. Keep all other execution and safety checks.
        strategy.Context = DirectedContext
        strategy.siege_station = _automatic_only(strategy.siege_station)
        strategy.wing_goal = _automatic_only(strategy.wing_goal)
        # The heavy and hangar remain autonomous. Observe the route Astra
        # actually chose instead of inferring a mission from the LLM's text.
        def track_heavy(route, duty):
            def run(robot, ctx):
                result = route(robot, ctx)
                if result is not None:
                    self.tasks["1"] = duty
                return result
            return run

        for route, duty in (("production", "assembly"), ("fire_from_transit", "artillery"),
                            ("field_service", "service"), ("battery", "artillery"),
                            ("refit", "refit"), ("stage_gun", "stage_gun"),
                            ("heavy_sortie", "sortie"), ("anchor", "guard")):
            setattr(strategy, route, track_heavy(getattr(strategy, route), duty))

        target = strategy.aerial_target

        def track_air(ctx, memory):
            chosen = target(ctx, memory)
            if chosen:
                self.tasks["6"] = "ram_base" if chosen["kind"] == "base" else "ram_outpost"
            return chosen

        strategy.aerial_target = track_air
        self._strategy = strategy

    def fresh(self) -> "AstraController":
        """Start a clean match without rebuilding the public geometry."""
        return AstraController(_template=self._template)

    def act(self, obs: dict, orders: dict[str, str] | None = None) -> dict:
        """Run one native decision. None or all auto selects Astra's own plan."""
        if obs.get("season") != "2027":
            raise ValueError("AstraController requires a 2027 observation")
        plan = {} if orders is None else validate_orders(orders)
        self._directives = {int(s): duty for s, duty in plan.items() if duty != "auto"}
        self.tasks = {"1": "standby", "6": "standby"}
        actions, self._state = self._strategy.act(obs, self._state)
        self.tasks.update(self.assignments)
        drones = actions.get("6", {}).get("drones", {})
        if drones and all(cmd.get("dock") for cmd in drones.values()):
            self.tasks["6"] = "dock"
        return actions
