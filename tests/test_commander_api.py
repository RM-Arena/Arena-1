"""Exercise commander HTTP boundaries entirely through an in-memory transport."""
import asyncio
import json
import os
import unittest
from unittest.mock import patch

import httpx

from rmuc_arena.commander_api import ChatPlanner, MAX_RESPONSE_BYTES, PlannerError


def completion(text, finish="stop"):
    return httpx.Response(200, json={"choices": [{"message": {"content": text}, "finish_reason": finish}]})


class ChatPlannerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        env = patch.dict(os.environ, {"DEEPSEEK_API_KEY": "default-token", "OTHER_KEY": "custom-token"}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def test_openai_environment_key_is_only_inherited_at_the_default_v1_root(self):
        model = "gpt-6-luna"
        with patch.dict(os.environ, {"OPENAI_API_KEY": "openai-test-token"}, clear=True):
            for base in ("https://api.openai.com/v1", "https://api.openai.com/v1/"):
                planner = ChatPlanner(model, base_url=base)
                self.assertEqual(planner._endpoint, "https://api.openai.com/v1/chat/completions")
                self.assertEqual(planner._headers["authorization"], "Bearer openai-test-token")
            for base in ("https://api.openai.com.example/v1", "https://api.openai.com:8000/v1",
                         "https://api.openai.com/other", "http://api.openai.com/v1"):
                with self.assertRaises(ValueError):
                    ChatPlanner(model, base_url=base)
            self.assertNotIn("authorization", ChatPlanner(model, base_url="http://localhost:1234/v1")._headers)
        with self.assertRaisesRegex(ValueError, "OPENAI_API_KEY"):
            ChatPlanner(model, base_url="https://api.openai.com/v1")

    async def test_deepseek_receives_scene_and_returns_unmodified_object(self):
        scene = {"tick": 12, "team": "blue", "previous_orders": {"3": "home"}}
        orders = {"plan": "前压", "orders": {"3": "outpost", "4": "support", "7": "home"}}

        def reply(request):
            self.assertEqual(str(request.url), "https://api.deepseek.com/chat/completions")
            self.assertEqual(request.headers["authorization"], "Bearer default-token")
            self.assertEqual(request.method, "POST")
            self.assertNotIn(b"default-token", request.content)
            body = json.loads(request.content)
            self.assertEqual(body["model"], "deepseek-flash")
            self.assertEqual(body["thinking"], {"type": "disabled"})
            self.assertEqual(body["max_tokens"], 180)
            self.assertFalse(body["stream"])
            self.assertEqual(body["response_format"], {"type": "json_object"})
            system, user = body["messages"]
            self.assertEqual(system["role"], "system")
            for option in ("auto", "relief", "retake", "outpost", "raid", "support", "home"):
                self.assertIn(option, system["content"])
            self.assertEqual(json.loads(user["content"]), scene)
            return completion(json.dumps(orders))

        for variable in ("DEEPSEEK_API_KEY", "DeepSeek_API_Key"):
            with self.subTest(variable=variable), patch.dict(os.environ, {variable: "default-token"}, clear=True):
                planner = ChatPlanner(transport=httpx.MockTransport(reply))
                self.assertEqual(planner.model, "deepseek-flash")
                self.assertEqual(await planner(scene), orders)

    async def test_custom_or_local_destination_never_inherits_default_key(self):
        for url, variable in (("http://localhost:8080/v1", None), ("http://[::1]:9876/v1", None),
                              ("http://127.0.0.1/v1", None), ("https://model.example/v1/", "OTHER_KEY")):
            def reply(request):
                body = json.loads(request.content)
                self.assertNotIn("thinking", body)
                self.assertEqual(body["model"], "my-model")
                self.assertEqual(request.url.path, "/v1/chat/completions")
                self.assertEqual(request.headers.get("authorization"), "Bearer custom-token" if variable else None)
                # Semantic checks belong to the harness.
                return completion('{"other":true}')

            with self.subTest(url=url):
                planner = ChatPlanner("my-model", base_url=url, api_key_env=variable, transport=httpx.MockTransport(reply))
                self.assertEqual(await planner({}), {"other": True})

    async def test_direct_key_is_per_instance_and_only_sent_as_authorization(self):
        key = "desktop-only-key"

        def response(request):
            self.assertEqual(request.headers.get("authorization"), f"Bearer {key}")
            self.assertNotIn(key.encode(), request.content)
            self.assertNotIn(key, str(request.url))
            return completion('{"plan":"支援前场"}')

        for url in ("https://api.deepseek.com", "https://model.example/v1", "http://localhost:9000"):
            with self.subTest(url=url):
                planner = ChatPlanner(base_url=url, api_key=key, transport=httpx.MockTransport(response))
                self.assertEqual(await planner({}), {"plan": "支援前场"})
                self.assertNotIn(key, repr(vars(planner)))
                self.assertEqual(os.environ["DEEPSEEK_API_KEY"], "default-token")
                self.assertNotIn(key, os.environ.values())

    def test_conflicting_invalid_or_misplaced_direct_key_is_rejected(self):
        key = "desktop-only-key"
        for options in (dict(api_key_env="OTHER_KEY"), dict(base_url="http://remote.example"),
                        dict(model=key), dict(base_url=f"https://model.example/{key}")):
            with self.subTest(options=list(options)), self.assertRaises(ValueError) as error:
                ChatPlanner(api_key=key, **options)
            self.assertNotIn(key, str(error.exception))
        for value in (True, 1234, [], "", " ", "bad\nheader", "bad\rheader", "中文"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                ChatPlanner(api_key=value)

    async def test_reflected_keys_are_not_returned_in_decisions_or_error_messages(self):
        for args, key in (({}, "default-token"), ({"api_key": "desktop-key"}, "desktop-key")):
            for payload in ({"plan": "BearER " + key}, {"orders": {"3": key}}, {"nested": [{key: 1}]}):
                text = json.dumps(payload).replace("-", r"\u002d")
                planner = ChatPlanner(**args, transport=httpx.MockTransport(lambda _: completion(text)))
                with self.assertRaises(PlannerError) as error:
                    await planner({})
                self.assertEqual(str(error.exception), "sensitive_response")
                self.assertFalse(error.exception.retryable)

    async def test_reflected_error_details_do_not_reach_http_logs(self):
        key = "desktop-key"

        def response(request):
            return httpx.Response(401, extensions={"reason_phrase": key.encode()}, content=key)

        planner = ChatPlanner(api_key=key, transport=httpx.MockTransport(response))
        with self.assertLogs("httpx", level="INFO") as logged, self.assertRaises(PlannerError) as error:
            await planner({})
        self.assertEqual(str(error.exception), "http_401")
        self.assertNotIn(key, str(logged.output))

    def test_rejects_unsafe_destinations_and_missing_credentials_before_inference(self):
        for url in ("https://api.deepseek.com.example", "https://api.deepseek.com:5555",
                    "https://api.deepseek.com/custom", "https://model.example"):
            with self.subTest(url=url), self.assertRaisesRegex(ValueError, "api_key_env"):
                ChatPlanner(base_url=url)
        for url in ("http://remote.example", "http://localhost.example", "file:///tmp/test",
                    "https://user:private@model.example", "https://model.example?key=private",
                    "https://model.example#private", "https://model.example:private", "https://",
                    "http://localhost:99999", "https://xn--.example"):
            with self.subTest(url=url), self.assertRaises(ValueError) as error:
                ChatPlanner(base_url=url, api_key_env="OTHER_KEY")
            self.assertNotIn("private", str(error.exception))
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(ValueError, "DEEPSEEK_API_KEY"):
                ChatPlanner()
            with self.assertRaises(ValueError):
                ChatPlanner(base_url="http://127.0.0.1", api_key_env="MISSING")

    async def test_status_classification_redaction_and_no_redirects(self):
        for status, retry in ((301, False), (401, False), (408, True), (429, True), (500, True)):
            calls = []

            def reply(request):
                calls.append(request)
                return httpx.Response(status, headers={"Location": "https://private.example/key"},
                                      content="default-token private")

            with self.subTest(status=status), self.assertRaises(PlannerError) as error:
                await ChatPlanner(transport=httpx.MockTransport(reply))({})
            self.assertEqual(len(calls), 1)
            self.assertEqual(error.exception.code, f"http_{status}")
            self.assertEqual(error.exception.retryable, retry)
            self.assertEqual(str(error.exception), error.exception.code)

    async def test_invalid_response_rejects_non_json_duplicate_keys_overflow_and_incomplete_output(self):
        bad = [completion(text) for text in (
            "private", "[]", '{"plan":"private","plan":null}', '{"orders":{"3":1,"3":2}}',
            '{"n":NaN}', '{"n":Infinity}', '{"n":1e999}', r'{"plan":"\udfff"}',
        )]
        bad.extend((completion("{}", "length"), completion(None), httpx.Response(200, content=b"\xff"),
                    httpx.Response(200, content=b'{"choices":[],"choices":[]}')))
        for response in bad:
            with self.subTest(response=response), self.assertRaises(PlannerError) as error:
                await ChatPlanner(transport=httpx.MockTransport(lambda _: response))({})
            self.assertEqual(str(error.exception), "invalid_response")
            self.assertTrue(error.exception.retryable)

    async def test_bounded_response_and_sanitized_network_failure(self):
        def oversized(request):
            return httpx.Response(200, content=b"x" * (MAX_RESPONSE_BYTES + 1))

        def timeout(request):
            raise httpx.ReadTimeout("default-token private", request=request)

        for callback, code in ((oversized, "response_too_large"), (timeout, "network")):
            with self.subTest(code=code), self.assertRaises(PlannerError) as error:
                await ChatPlanner(transport=httpx.MockTransport(callback))({})
            self.assertEqual(str(error.exception), code)
            self.assertTrue(error.exception.retryable)

    async def test_cancellation_propagates_to_in_flight_request(self):
        started = asyncio.Event()

        async def hanging(request):
            started.set()
            await asyncio.Event().wait()

        planner = ChatPlanner(transport=httpx.MockTransport(hanging))
        task = asyncio.create_task(planner({}))
        await asyncio.wait_for(started.wait(), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
