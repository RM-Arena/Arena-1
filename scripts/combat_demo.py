"""Standalone combat v1 agent. Only protocol messages go to stdout."""
import asyncio
from contextlib import suppress
import json
import math
import sys


async def plan(obs):
    """Replace this slow, local example with an async planner of your choice."""
    await asyncio.sleep(0.5)  # The controller keeps running through this delay.
    base = obs["bases"][obs["team"]]
    defending = any(e["alive"] and abs(e["x"] - base["x"]) < 6 for e in obs["enemies"])
    center = obs["arena"]["width"] / 2
    return base["x"] + (center - base["x"]) * 0.2 if defending else center


def control(obs, goal_x):
    """Infantry and sentry hold separate lanes and track visible opponents."""
    actions = {}
    side = 1 if obs["team"] == "red" else -1
    lanes = {"3": -1.5, "4": 1.5, "7": 0}
    for robot in obs["robots"]:
        slot = str(robot["slot"])
        if slot not in obs["controlled_ids"] or not robot["alive"] or slot not in lanes:
            continue
        x, y = robot["x"], robot["y"]
        lane = obs["arena"]["height"] / 2 + side * lanes[slot]
        dx, dy = goal_x - x, lane - y
        scale = max(1.0, math.hypot(dx, dy))
        action = {"move": [dx / scale, dy / scale]}
        visible = obs["vision"].get(slot, {}).get("enemies", [])
        target = min((e for e in obs["enemies"] if e["alive"] and e["id"] in visible),
                     key=lambda e: math.hypot(e["x"] - x, e["y"] - y), default=None)
        if target:
            action["aim"] = math.atan2(target["y"] - y, target["x"] - x)
            action["fire"] = robot["ammo"] > 0 and robot["heat"] + 10 <= robot["max_heat"]
        actions[slot] = action
    return actions


async def main():
    header = sys.stdin.buffer.readline()
    if not header:
        return
    start = json.loads(header)
    if start["type"] != "start" or start["protocol"] != 1:
        raise ValueError("Expected combat protocol v1")

    first = sys.stdin.buffer.readline()
    if not first:
        return
    latest = json.loads(first)["observation"]
    goal_x = latest["arena"]["width"] / 2
    closed = False
    changed = asyncio.Event()
    changed.set()

    async def receive():
        nonlocal latest, closed
        while line := await asyncio.to_thread(sys.stdin.buffer.readline):
            latest = json.loads(line)["observation"]  # No backlog of old frames.
            changed.set()
        closed = True
        changed.set()

    async def commander():
        nonlocal goal_x
        while True:
            goal_x = await plan(latest)
            changed.set()  # A new plan can trigger an action between observations.

    async def pilot():
        seq = 0
        while True:
            await changed.wait()
            changed.clear()
            if closed:
                return
            obs = latest
            packet = dict(type="actions", seq=seq, based_on_tick=obs["tick"], actions=control(obs, goal_x))
            await asyncio.to_thread(print, json.dumps(packet, allow_nan=False), flush=True)
            seq += 1

    planner = asyncio.create_task(commander())
    try:
        await asyncio.gather(receive(), pilot())
    finally:
        planner.cancel()
        with suppress(asyncio.CancelledError):
            await planner


if __name__ == "__main__":
    asyncio.run(main())
