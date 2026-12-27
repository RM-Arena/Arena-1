"""Component telemetry seen through the public API, including resets and replay."""
import math
import tempfile
import unittest
from pathlib import Path

from rmuc_arena import sdk
from rmuc_arena.engine import Match
from rmuc_arena.env import ArenaEnv
from rmuc_arena.models import robot_models
from rmuc_arena.replays import verify_replay


def lineups(*models):
    return {t: [{"slot": slot, "model": model} for slot, model in enumerate(models, 8)]
            for t in ("red", "blue")}


def by_id(frame, name):
    return next(r for r in frame["robots"] if r["id"] == name)


def command(tick):
    heavy = sdk.action(
        brake=True,
        arm={"joints": [0, .44, .29, 0, .15, -.2, .7]},
        arm2={"joints": [0, .33, .26, 0, -.1, .12, .25]},
    )
    infantry = sdk.action(move=[.65 if tick < 18 else 0, 0], heading=0, leg_height=.26,
                          jump=.5 if tick == 24 else 0)
    return {"red": {"8": heavy, "9": infantry}}


class JointDynamicsTests(unittest.TestCase):
    def test_installed_components_determine_telemetry_in_both_seasons(self):
        # Deploy the catalogue on nonstandard slots. Include one five-bar and
        # one conventional chassis as controls for the absence of serial data.
        for season in ("2026", "2027"):
            legal = [d for d in robot_models().values() if d["seasons"][season]["legal"]]
            selected = [d for d in legal if d.get("leg_type") == "serial" or d.get("arm")]
            selected.append(next(d for d in legal if d.get("leg_type") == "five_bar"))
            selected.append(next(d for d in legal if d["chassis_type"] == "mecanum" and not d.get("arm")))
            teams = lineups(*(d["slot"] for d in selected))
            orders = {}
            for slot, design in enumerate(selected, 8):
                if design.get("leg_type") == "serial":
                    orders[str(slot)] = sdk.action(move=(.5, 0), heading=0, leg_height=.30)
                elif design.get("arm"):
                    arms = {}
                    for key in ("arm", "arm2"):
                        if design.get(key):
                            joints = design[key]["stowed"].copy()
                            joints[1] += .06
                            joints[6] = .4
                            arms[key] = {"joints": joints}
                    orders[str(slot)] = sdk.action(brake=True, **arms)

            with Match(7, 3, "rmuc" + season, lineups=teams) as game:
                initial = game.snapshot()
                frames = [game.step({"red": orders}) for _ in range(12)]
                self.assertFalse([e for f in frames for e in f["events"] if e["type"] == "invalid_action"])
                observation = game.observation("red")
            for slot, design in enumerate(selected, 8):
                name = f"red-{slot}"
                serial = design.get("leg_type") == "serial"
                active = [by_id(f, name) for f in frames]
                with self.subTest(season=season, model=design["slot"]):
                    for robot in (by_id(initial, name), active[-1], by_id(observation, name)):
                        self.assertEqual(robot["model_slot"], design["slot"])
                        for field in ("serial_leg_joints", "wheel_angles", "serial_motor_speeds", "serial_motor_torques"):
                            self.assertEqual(field in robot, serial, field)
                            if serial:
                                self.assertEqual(len(robot[field]), 2)
                        for key in ("arm", "arm2"):
                            for field in ("_joint_velocities", "_joint_efforts", "_motor_power_w"):
                                self.assertEqual(key + field in robot, bool(design.get(key)), key + field)
                            if design.get(key):
                                for field in ("_joints", "_joint_velocities", "_joint_efforts"):
                                    values = robot[key + field]
                                    self.assertEqual(len(values), 7)
                                    self.assertTrue(all(map(math.isfinite, values)))
                                self.assertTrue(math.isfinite(robot[key + "_motor_power_w"]))
                    if serial:
                        self.assertTrue(any(abs(angle) > .1 for angle in active[-1]["wheel_angles"]))
                        self.assertTrue(any(abs(row[2]) > .01 for r in active for row in r["serial_motor_torques"]))
                    for key in ("arm", "arm2"):
                        if design.get(key):
                            self.assertTrue(any(r[key + "_motor_power_w"] > 0 for r in active))
                            self.assertTrue(any(abs(r[key + "_joint_velocities"][1]) > .001 for r in active))
                            self.assertGreater(active[-1][key + "_joints"][1], design[key]["stowed"][1])

    def test_crouched_305_can_use_its_full_stroke_on_the_double_riser(self):
        # Start on the low side of the 2027 highland, in one of the opening lanes.
        # The approach uses the same short legs and power request as existing pilots.
        sides = ("red", "blue")
        teams = {
            team: [{"slot": slot, "model": model}
                   for slot, model in [(1, 2712), (3, 305 if team == "red" else 2731),
                                       (4, 305), (6, 2763), (7, 2772)]]
            for team in sides
        }
        start = {"robots": {"red-3": {"x": 8.05, "y": 6.90, "heading": 0.0}}}
        with Match(42, 60, "rmuc2027", lineups=teams, training_scenario=start) as game:
            for _ in range(24):
                robot = by_id(game.step({"red": {"3": {"leg_height": .12, "brake": True}}}), "red-3")
            self.assertLess(max(robot["legs"]), .14)
            initial = peak = robot["z"]
            launched = False
            for _ in range(65):
                jump = not launched and robot["grounded"] and robot["x"] > 8.65
                launched |= jump
                drive = {"move": [.5, 0], "heading": 0, "leg_height": .12,
                         "power": 180, "brake": True, "jump": jump}
                robot = by_id(game.step({"red": {"3": drive}}), "red-3")
                peak = max(peak, robot["z"])
                for hip, knee, hub in robot["serial_motor_torques"]:
                    self.assertLessEqual(abs(hip), 42)
                    self.assertLessEqual(abs(knee), 88)
                    self.assertLessEqual(abs(hub), 11)
                if robot["x"] > 10.75:
                    break
            self.assertTrue(launched)
            self.assertGreater(peak - initial, .55)
            self.assertGreater(robot["x"], 10.75)
            self.assertGreater(robot["upright"], .90)

    def test_both_arms_and_serial_wheels_report_actual_states_to_the_original_sdk(self):
        with Match(42, 10, "rmuc2027", lineups=lineups(2712, 305, 2772, 2711)) as game:
            start = game.snapshot()
            first = game.step(command(0))
            r = by_id(first, "red-8")
            self.assertNotAlmostEqual(r["arm_joints"][1], .44)
            self.assertNotAlmostEqual(r["arm2_joints"][1], .33)
            frames = [first] + [game.step(command(i)) for i in range(1, 60)]
            self.assertFalse([e for f in frames for e in f["events"] if e["type"] == "invalid_action"])
            obs = game.observation("red")
            self.assertEqual(obs["api_version"], 3)
            heavy, walker = (by_id(obs, name) for name in ("red-8", "red-9"))
            for arm in ("arm", "arm2"):
                for field in ("_joints", "_joint_efforts", "_joint_velocities"):
                    self.assertEqual(len(heavy[arm + field]), 7)
                    self.assertTrue(all(map(math.isfinite, heavy[arm + field])))
                self.assertEqual(len(heavy[arm + "_tip"]), 3)
                self.assertTrue(any(by_id(f, "red-8")[arm + "_motor_power_w"] > 0 for f in frames))
                self.assertGreater(heavy[arm + "_joints"][1], by_id(start, "red-8")[arm + "_joints"][1])
            self.assertGreater(heavy["arm_joints"][1] - heavy["arm2_joints"][1], .05)
            self.assertLess(heavy["battery_remaining_wh"], by_id(start, "red-8")["battery_remaining_wh"])
            self.assertEqual(len(walker["serial_leg_joints"]), 2)
            self.assertTrue(any(abs(value) > 0.1 for value in walker["wheel_angles"]))
            for i in (0, 1):
                self.assertEqual(len(walker["serial_motor_torques"][i]), 3)
                self.assertEqual(len(walker["serial_motor_speeds"][i]), 3)
                self.assertAlmostEqual(walker["wheel_angular_velocity"][i], walker["serial_motor_speeds"][i][2])
                self.assertTrue(any(abs(by_id(f,"red-9")["serial_motor_torques"][i][2]) > .01 for f in frames))
            self.assertEqual(len(by_id(obs, "red-10")["serial_leg_joints"]), 2)
            single = by_id(obs, "red-11")
            self.assertEqual(len(single["arm_joint_efforts"]), 7)
            self.assertNotIn("arm2_joint_efforts", single)

    def test_2026_duplicate_305_instances_do_not_share_motors(self):
        with Match(17, 4, "rmuc2026", lineups=lineups(305, 305)) as game:
            for _ in range(12):
                game.step({"red": {"8": sdk.action(move=(.5, 0), heading=0, leg_height=.30)}})
            a, b = (by_id(game.snapshot(), name) for name in ("red-8", "red-9"))
            self.assertNotEqual(a["serial_leg_joints"], b["serial_leg_joints"])
            self.assertGreater(abs(a["wheel_angles"][0]-b["wheel_angles"][0]), .1)
            initial = game.reset(seed=17, duration=4, map_name="rmuc2026", lineups=lineups(305, 305))
            for r in initial["robots"]:
                self.assertEqual(r["wheel_angles"], [0, 0])
                self.assertEqual(r["serial_motor_speeds"], [[0]*3]*2)

    def test_replay_and_training_reset_keep_both_drives_deterministic(self):
        with ArenaEnv(season="2027", lineups=lineups(2712, 305), record=True) as env:
            def advance():
                env.reset(7)
                frames = []
                for tick in range(32):
                    env.step(command(tick))
                    frames.append(env.match.raw_frame)
                return frames

            first = advance()
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "joint-replay.json"
                env.save_replay(path)
                self.assertEqual(verify_replay(path)["digest"], env.match.digest())
            self.assertEqual(first, advance())
