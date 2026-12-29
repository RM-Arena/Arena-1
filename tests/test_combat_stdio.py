import asyncio
import sys
import unittest
from unittest.mock import patch

from rmuc_arena.combat_stdio import stdio_harness


class Session:
    team, controlled_ids, season, seed, dt, policy_interval = "red", ("1",), "2027", 42, .05, 2

    def __init__(self):
        self.frames = asyncio.Queue()
        self.actions = asyncio.Queue()

    async def observations(self):
        while (frame := await self.frames.get()) is not None:
            yield frame

    async def send(self, actions, *, seq, based_on_tick, valid_until_tick):
        await self.actions.put((actions, seq, based_on_tick, valid_until_tick))
        return seq != 0  # A stale action should not terminate the stream.


def child(code):
    return stdio_harness([sys.executable, "-I", "-u", "-c", code], name="test")


class CombatStdioTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.session = Session()
        self.processes = []
        spawn = asyncio.create_subprocess_exec

        async def capture(*args, **kwargs):
            process = await spawn(*args, **kwargs)
            self.processes.append(process)
            return process

        mock = patch("asyncio.create_subprocess_exec", capture)
        mock.start()
        self.addCleanup(mock.stop)

    def tearDown(self):
        for process in self.processes:
            self.assertIsNotNone(process.returncode, "Child process was not reaped")

    def test_controller_modes_and_public_name(self):
        command = [sys.executable, "-c", "pass"]
        harness = stdio_harness(command)
        self.assertEqual((harness.mode, harness.name), ("team", "external"))
        harness = stdio_harness(command, name="bot", mode="distributed")
        self.assertEqual((harness.mode, harness.name), ("distributed", "bot"))
        with self.assertRaises(ValueError):
            stdio_harness(command, mode="unknown")
        self.assertFalse(self.processes)

    async def test_full_duplex_no_lockstep_and_final_flush(self):
        harness = child("""
import json, sys
read = lambda: json.loads(sys.stdin.buffer.readline())
assert read() == dict(type="start", protocol=1, team="red", controlled_ids=["1"],
                      season="2027", seed=42, dt=.05, policy_interval=2)
for tick in (0, 2):
    frame = read()
    assert frame == {"type":"observation", "observation":{"tick":tick, "arena":"地图"}}
for seq in (0, 1):
    print(json.dumps(dict(type="actions", seq=seq, based_on_tick=2,
                          valid_until_tick=4, actions={"1":{"aim":seq}})))
assert sys.stdin.buffer.read() == b""
print(json.dumps(dict(type="actions", seq=2, based_on_tick=2, actions={})))
""")
        for tick in (0, 2):
            self.session.frames.put_nowait({"tick": tick, "arena": "地图"})
        task = asyncio.create_task(harness.run(self.session))
        try:
            for seq in (0, 1):
                sent = await asyncio.wait_for(self.session.actions.get(), 3)
                self.assertEqual(sent, ({"1": {"aim": seq}}, seq, 2, 4))
        finally:
            self.session.frames.put_nowait(None)
            await asyncio.wait_for(task, 3)
        self.assertEqual(self.session.actions.get_nowait(), ({}, 2, 2, None))
        self.assertEqual(self.processes[0].returncode, 0)

    async def test_invalid_output_stops_process(self):
        for line in ("[]", '{"type":"actions"}', "not json",
                     '{"type":"actions","seq":0,"based_on_tick":0,"actions":{"1":{"aim":NaN}}}'):
            with self.subTest(line=line), self.assertRaises(ValueError):
                harness = child(f"import time; print({line!r}); time.sleep(60)")
                await asyncio.wait_for(harness.run(self.session), 3)
        with self.assertRaisesRegex(ValueError, "32 KiB"):
            harness = child("import time; print('x' * 1000000); time.sleep(60)")
            await asyncio.wait_for(harness.run(self.session), 3)
        self.assertTrue(self.session.actions.empty())

    async def test_cancel_while_child_does_not_read_stdin(self):
        self.session.frames.put_nowait({"tick": 0, "data": "x" * 1000000})
        harness = child("""
import time
print('{"type":"actions","seq":1,"based_on_tick":0,"actions":{}}')
time.sleep(60)
""")
        task = asyncio.create_task(harness.run(self.session))
        try:
            await asyncio.wait_for(self.session.actions.get(), 3)
        finally:
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, 3)

    async def test_eof_deadline_reaps_unresponsive_child(self):
        self.session.frames.put_nowait(None)
        await asyncio.wait_for(child("import time; time.sleep(60)").run(self.session), 3)
        self.assertNotEqual(self.processes[0].returncode, 0)

    async def test_invalid_argv_and_child_failures(self):
        for invalid in ("shell command", [], [""], ["a", 3], ["a\0b"]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                stdio_harness(invalid)
        with self.assertRaisesRegex(RuntimeError, "Cannot start") as error:
            await stdio_harness(["/nonexistent/private-command"]).run(self.session)
        self.assertNotIn("private-command", str(error.exception))
        with self.assertRaisesRegex(RuntimeError, "closed stdout"):
            await asyncio.wait_for(child("input(); raise SystemExit(1)").run(self.session), 3)
