"""OpenAI-compatible streaming transport, using in-memory responses only."""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from rmuc_arena.commander_api import ChatPlanner, OPENAI_BASE_URL, PlannerError


KEY = "stream-fixture-token"
DONE = b"data: [DONE]\r\n\r\n"


def event(packet):
    return b"data: " + json.dumps(packet, ensure_ascii=False).encode() + b"\r\n\r\n"


def delta(text, finish=None):
    return event({"choices": [{"delta": {"content": text}, "finish_reason": finish}]})


class Fragments(httpx.AsyncByteStream):
    """Each chunk is one independent read. A gate can pause the response indefinitely."""

    def __init__(self, *chunks):
        self.chunks = chunks
        self.waiting = asyncio.Event()
        self.closed = False
        self.exhausted = False

    async def __aiter__(self):
        for chunk in self.chunks:
            if isinstance(chunk, asyncio.Event):
                self.waiting.set()
                await chunk.wait()
            elif isinstance(chunk, Exception):
                raise chunk
            else:
                yield chunk
        self.exhausted = True

    async def aclose(self):
        self.closed = True


def planner(transport):
    return ChatPlanner("gpt-6-luna", base_url=OPENAI_BASE_URL, api_key=KEY, transport=transport)


def response(stream):
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=stream)


async def collect(stream):
    model = planner(httpx.MockTransport(lambda _: response(stream)))
    async with model.stream_client() as client:
        return [part async for part in model.stream_actions(client, "Control", {"tick": 4})]


class StreamActionsTests(unittest.IsolatedAsyncioTestCase):
    async def test_one_byte_utf8_splits_multiple_events_and_terminal_marker(self):
        first = (b": keepalive\r\n\r\n" + event({"choices": [{"delta": {"role": "assistant"}}]})
                 + delta("推进") + delta("3 9"))
        tail = (delta(" 0 0 1 f push\n") + delta("7 0 0 0 0 - hold", finish="stop")
                + event({"choices": [], "usage": {"total_tokens": 23}}))
        stream = Fragments(*(first[i:i+1] for i in range(len(first))), tail + DONE[:8],
                           DONE[8:] + delta("ignored"), delta("also ignored"))
        self.assertEqual(await collect(stream), ["推进", "3 9", " 0 0 1 f push\n", "7 0 0 0 0 - hold"])
        self.assertTrue(stream.closed)
        self.assertTrue(stream.exhausted)

    async def test_yields_before_completion_and_cancel_releases_open_response(self):
        gate = asyncio.Event()
        stream = Fragments(delta("3 1 2 0 0 - -\n"), gate, DONE)
        model = planner(httpx.MockTransport(lambda _: response(stream)))
        async with model.stream_client() as client:
            it = model.stream_actions(client, "Control", {})
            self.assertEqual(await asyncio.wait_for(anext(it), 2), "3 1 2 0 0 - -\n")
            self.assertFalse(stream.closed)
            reading = asyncio.create_task(anext(it))
            try:
                await asyncio.wait_for(stream.waiting.wait(), 2)
            finally:
                reading.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await reading
            self.assertTrue(stream.closed)
            self.assertFalse(stream.exhausted)
            self.assertFalse(client.is_closed)

    async def test_explicit_early_close_after_one_delta_releases_only_the_response(self):
        stream = Fragments(delta("3 1 2 0 0 - -\n"), AssertionError("Unexpected read after close"))
        model = planner(httpx.MockTransport(lambda _: response(stream)))
        async with model.stream_client() as client:
            actions = model.stream_actions(client, "Control", {})
            self.assertEqual(await anext(actions), "3 1 2 0 0 - -\n")
            await actions.aclose()
            self.assertTrue(stream.closed)
            self.assertFalse(client.is_closed)

    async def test_state_and_vision_requests_share_the_session_transport(self):
        scene = {"slots": ["3"], "tick": 42}
        image = "data:image/png;base64,iVBORw0KGgo="
        bodies, streams = [], []

        def reply(request):
            self.assertEqual(request.method, "POST")
            self.assertEqual(str(request.url), OPENAI_BASE_URL + "/chat/completions")
            self.assertEqual(request.headers["authorization"], "Bearer " + KEY)
            self.assertNotIn(KEY.encode(), request.content)
            bodies.append(json.loads(request.content))
            # Retain a final read after [DONE]. HTTP/1.1 clients must see end
            # of message before returning a connection to the idle pool.
            stream = Fragments(delta("3 1 2 3 4 - -", finish="stop"), DONE, b"\r\n")
            streams.append(stream)
            return response(stream)

        transport = httpx.MockTransport(reply)
        model = planner(transport)
        with patch.object(transport, "aclose", new_callable=AsyncMock) as close:
            async with model.stream_client() as client:
                for frame in (None, image):
                    parts = [part async for part in model.stream_actions(client, "Control", scene, frame)]
                    self.assertEqual(parts, ["3 1 2 3 4 - -"])
                    self.assertTrue(streams[-1].closed)
                    self.assertTrue(streams[-1].exhausted)
                    close.assert_not_awaited()
            close.assert_awaited_once()
        self.assertEqual(len(bodies), 2)
        for body in bodies:
            self.assertIs(body["stream"], True)
            self.assertEqual(body["model"], model.model)
            self.assertNotIn("response_format", body)
            self.assertNotIn("thinking", body)
            self.assertEqual(body["messages"][0], {"role": "system", "content": "Control"})
            self.assertEqual(body["messages"][1]["role"], "user")
        text = bodies[0]["messages"][1]["content"]
        self.assertEqual(json.loads(text), scene)
        self.assertEqual(bodies[1]["messages"][1]["content"], [
            {"type": "text", "text": text},
            {"type": "image_url", "image_url": {"url": image, "detail": "low"}},
        ])

    async def test_http_failure_is_classified_without_reading_or_following_the_body(self):
        for status, retry in ((307, False), (401, False), (429, True), (503, True)):
            requests = []
            stream = Fragments(AssertionError("Unexpected error-body read"))

            def reply(request):
                requests.append(request)
                return httpx.Response(status, stream=stream, headers={"location": "https://redirect.invalid/"})

            model = planner(httpx.MockTransport(reply))
            async with model.stream_client() as client:
                with self.subTest(status=status), self.assertRaises(PlannerError) as error:
                    await anext(model.stream_actions(client, "Control", {}))
                self.assertEqual(str(error.exception), f"http_{status}")
                self.assertEqual(error.exception.retryable, retry)
                self.assertEqual(len(requests), 1)
                self.assertTrue(stream.closed)

    async def test_truncation_and_invalid_stream_never_complete_a_partial_command(self):
        for wire, code in (
            (delta("3 1", "stop"), "incomplete_stream"),
            (delta("3 1") + b'data: {"choices":[', "incomplete_stream"),
            (delta("3 1", "length") + DONE, "incomplete_stream"),
            (event({"error": {"message": KEY}}) + DONE, "stream_error"),
            (b'data: {"choices":[],"choices":[]}\n\n' + DONE, "invalid_response"),
            (b"data: \xff\n\n" + DONE, "invalid_response"),
            (delta([KEY]) + DONE, "invalid_response"),
            (httpx.ReadError(KEY), "network"),
        ):
            stream = Fragments(wire)
            with self.subTest(code=code), self.assertRaises(PlannerError) as error:
                await collect(stream)
            self.assertEqual(str(error.exception), code)
            self.assertTrue(stream.closed)

    async def test_response_limit_is_cumulative_even_without_newline(self):
        for chunk in (b"x" * 65536, b":" + b"x" * 65533 + b"\n\n"):
            stream = Fragments(*([chunk] * 4), b"x", AssertionError("Read beyond stream limit"))
            with self.subTest(prefix=chunk[:1]), self.assertRaises(PlannerError) as error:
                await collect(stream)
            self.assertEqual(error.exception.code, "response_too_large")
            self.assertTrue(stream.closed)
        stream = Fragments(DONE, b"x" * (256 * 1024))
        with self.assertRaisesRegex(PlannerError, "response_too_large"):
            await collect(stream)
        self.assertTrue(stream.closed)
