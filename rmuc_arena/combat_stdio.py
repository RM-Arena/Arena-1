"""Run a trusted local combat harness over two independent UTF-8 JSONL streams.

The child's stdin receives a protocol-1 start record, then observation records.
EOF ends the session. Flush each actions record to stdout and log to stderr.
An observation may yield zero, one or multiple actions records.
"""
import asyncio
from collections.abc import Sequence
from contextlib import suppress
import json
import os
import signal
from typing import Literal

from .combat import PROTOCOL_VERSION, CombatSession, Harness


# Allow space for the envelope beyond the session's 16 KiB actions budget.
_LINE_LIMIT = 32 * 1024
_EXIT_GRACE = .15


async def _write_observations(session, stream):
    async def write(record):
        stream.write(json.dumps(record, allow_nan=False, ensure_ascii=False,
                                separators=(",", ":")).encode("utf-8") + b"\n")
        await stream.drain()

    await write({"type": "start", "protocol": PROTOCOL_VERSION, "team": session.team,
                 "controlled_ids": session.controlled_ids, "season": session.season,
                 "seed": session.seed, "dt": session.dt, "policy_interval": session.policy_interval})
    # Pull directly from the session's latest observation slot. Never queue an
    # unbounded history while a slow subprocess puts backpressure on its pipe.
    async for observation in session.observations():
        await write({"type": "observation", "observation": observation})
    stream.close()


def _reject_constant(_):
    raise ValueError("Non-finite number")


async def _read_actions(session, stream):
    required = {"type", "seq", "based_on_tick", "actions"}
    allowed = required | {"valid_until_tick"}
    while True:
        try:
            line = await stream.readline()
        except ValueError:
            raise ValueError("Combat action line exceeds 32 KiB") from None
        if not line:
            return
        try:
            record = json.loads(line.decode("utf-8"), parse_constant=_reject_constant)
        except (ValueError, RecursionError):
            raise ValueError("Invalid combat action JSON") from None
        if (not isinstance(record, dict) or not required <= record.keys() <= allowed
                or record["type"] != "actions"):
            raise ValueError("Invalid combat actions envelope")
        # The session owns slot validation, sequencing and expiry. A stale
        # packet returns False and does not terminate the stream.
        await session.send(record["actions"], based_on_tick=record["based_on_tick"],
                           seq=record["seq"], valid_until_tick=record.get("valid_until_tick"))


def stdio_harness(argv: Sequence[str], *, name: str | None = None,
                  mode: Literal["team", "distributed"] = "team") -> Harness:
    """Launch argv directly for each session, with inherited environment and stderr.

    Distributed mode creates one process per slot, each with its own start record.
    Only use trusted executables. The process has the host user's permissions.
    """
    if isinstance(argv, (str, bytes)) or not isinstance(argv, Sequence) or not argv:
        raise ValueError("Combat command must be a nonempty sequence of strings")
    command = tuple(argv)
    if any(not isinstance(arg, str) or "\0" in arg for arg in command) or not command[0]:
        raise ValueError("Invalid combat command or arguments")

    async def run(session: CombatSession):
        try:
            process = await asyncio.create_subprocess_exec(
                *command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                limit=_LINE_LIMIT, start_new_session=os.name == "posix")
        except OSError as error:
            # Diagnostics can enter public replays. Keep argv and paths private.
            raise RuntimeError(f"Cannot start combat process ({type(error).__name__})") from None
        writer = asyncio.create_task(_write_observations(session, process.stdin))
        reader = asyncio.create_task(_read_actions(session, process.stdout))
        try:
            done, _ = await asyncio.wait((writer, reader), return_when=asyncio.FIRST_COMPLETED)
            if reader in done:
                reader.result()
                if writer not in done:
                    raise RuntimeError("Combat process closed stdout before session end")
            writer.result()
            # The child may flush final actions after reading stdin EOF.
            try:
                _, code = await asyncio.wait_for(asyncio.gather(reader, process.wait()), _EXIT_GRACE)
            except asyncio.TimeoutError:
                return
            if code:
                raise RuntimeError(f"Combat process exited with status {code}")
        finally:
            writer.cancel()
            reader.cancel()
            process.stdin.close()
            try:
                if os.name == "posix":
                    # A model worker may have inherited stdout from its parent.
                    os.killpg(process.pid, signal.SIGKILL)
                elif process.returncode is None:
                    process.kill()
            except ProcessLookupError:
                pass
            await asyncio.gather(writer, reader, return_exceptions=True)
            # Draining a paused stdout pipe also unblocks asyncio's process.wait().
            await process.communicate()
            # Python 3.10 reports an unhandled BrokenPipeError if a pending
            # write is interrupted and the stream's close future is ignored.
            with suppress(BrokenPipeError, ConnectionResetError):
                await process.stdin.wait_closed()

    return Harness(run, name="external" if name is None else name, mode=mode)
