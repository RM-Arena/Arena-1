"""The self-hosted package copies a hand-written list of sources: nothing it needs may be left out."""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from rmuc_arena.engine import binary_path
from rmuc_arena.strategy_sources import BUNDLED_TEAMS
from scripts.stage_online import MODULES, ROOT, SIM

# Start the server, then play one second with strategy cards and with every bundled team. A module
# missing from the package can still be found through an editable install, so report those too.
START = """
import sys
from pathlib import Path
import rmuc_arena.online_server
from rmuc_arena.online import initial_seats
from rmuc_arena.online_battle import OnlineBattle, bundled_lineup
from rmuc_arena.strategy_sources import BUNDLED_TEAMS
for key in ("cards", *BUNDLED_TEAMS):
    seats = initial_seats()
    if key != "cards":
        for team in ("red", "blue"):
            for seat, (slot, model) in zip((s for s in seats if s["team"] == team), bundled_lineup(key).items()):
                seat.update(slot=int(slot), model=model)
    battle = OnlineBattle(seats, duration=1, team_strategies={"red": key, "blue": key})
    try:
        while battle.step()["status"] != "finished":
            pass
    finally:
        battle.close()
package = Path.cwd().resolve() / "rmuc_arena"
missing = sorted(name for name, module in sys.modules.items() if name.startswith("rmuc_arena.")
                 and Path(module.__file__).resolve().parent != package)
sys.exit(f"Not packaged: {missing}" if missing else 0)
"""


class StageOnlineTests(unittest.TestCase):
    def test_packaged_modules_start_the_server_and_play_a_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            package = Path(tmp)
            files = [f"rmuc_arena/{name}.py" for name in MODULES]
            files += ["config/rules.json", "config/battle_settings.json", "scripts/robot_policy_2027.py"]
            files += [(path / name).relative_to(ROOT) for path in BUNDLED_TEAMS.values()
                      for name in ("strategy.py", "manifest.json", "profile.json")]
            for file in files:
                (package / file).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / file, package / file)
            env = os.environ | {"PYTHONPATH": tmp, "RMUC_SIM_BINARY": str(binary_path()),
                                "RMUC_USER_DATA": str(package / "data")}
            run = subprocess.run([sys.executable, "-B", "-X", "utf8", "-c", START], cwd=tmp, env=env,
                                 capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(run.returncode, 0, run.stderr[-3000:])

    def test_packaged_rust_sources_are_complete(self):
        needed, todo = set(), ["main", "lib"]
        while todo:
            name = todo.pop()
            needed.add(name)
            source = (ROOT / f"simulation/src/{name}.rs").read_text(encoding="utf-8")
            folder = "" if name in ("main", "lib") else name + "/"
            for attributes, child in re.findall(r"^((?:#\[.*\]\s*)*)(?:pub(?:\(\w+\))? )?mod (\w+);", source, re.M):
                if "cfg(test)" not in attributes:
                    todo.append(folder + child)
        self.assertEqual(needed - set(SIM), set())


if __name__ == "__main__":
    unittest.main()
