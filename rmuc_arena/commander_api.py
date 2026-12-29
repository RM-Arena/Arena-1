"""Async JSON-only tactical planning for an Arena 2027 team."""
import ipaddress
import json
import math
import os
import re

import httpx


BASE_URL = "https://api.deepseek.com"
OPENAI_BASE_URL = "https://api.openai.com/v1"
# Short, per-model planning settings for real-time matches. Other OpenAI
# models keep their API default. Sol and Astra require reasoning.
OPENAI_EFFORT = {
    "gpt-6.3-astra": "low", "gpt-6.2-sol": "low",
    "gpt-6.1-terra": "none", "gpt-6-luna": "none",
}
MAX_RESPONSE_BYTES = 64 * 1024
_RULES = """你指挥 Arena 2027 的一支五机战队。根据最新可见战况、时间、比分和上一轮分工动态调整战术。
坐标已统一到己方视角，己方基地在左侧 x=2，敌方基地在右侧 x=26。只使用给出的信息，敌人不在视野内不代表安全。
摧毁敌方基地可提前获胜。到时依次比较控制度、攻击伤害和存活地面机器人血量。
同时控制两座前哨控制点每秒得 1 控制度，同时控制两座基地控制点每秒得 3。独占关联卡 5 秒可夺取临时控制。
一方完全控制本方前哨控制点时，其基地免伤。看 base_shielded 和 positions 判断，不能只看前哨血量。
1 号重型和 6 号机库由脚本自动控制。"""
SYSTEM_PROMPT = _RULES + """
你只给 3、4 号步兵和 7 号哨兵各选一个任务，脚本执行移动、瞄准与射击。
auto 保留脚本分工，relief 回防基地（最多一人），retake 收复己方前哨，outpost 抢敌方前哨，
raid 绕侧袭击敌方基地，support 支援前场，home 驻守己方高地。
己方基地受威胁时评估回防和收复前哨，敌方基地失去保护时评估侧袭。结合血量、弹药和位置分兵，避免无故反复换令。
只返回一个 JSON 对象，plan 为一句简短战术意图，orders 必须包含三个位置，取值限于以上英文任务名。
格式示例 {"plan":"稳住己方高地，双步兵争夺前哨","orders":{"3":"outpost","4":"support","7":"home"}}"""

STRATEGY_PROMPT = _RULES + """
你负责低频全队战略。观察局势变化、上轮目标 global_plan、双方损失和控制度走势 trend，制定接下来
strategy_interval_s 秒的主要目标、风险偏好和转向条件。战术指挥官会更频繁地根据现场反馈分配任务。
不指定单机任务、坐标或操作。只返回一个 JSON 对象，严格包含以下三项。
objective 只选 balanced（均衡）、control（控制度）、siege（攻基地）、recover（夺回前哨）、defend（保基地）。
risk 只选 cautious（保守）、balanced（均衡）、aggressive（激进）。
plan 是一句中文全局意图，指出优先级与局势突变时的取舍，最多 80 字。
示例 {"objective":"recover","risk":"cautious","plan":"先收复己方前哨，恢复保护后再转向敌方高地。"}"""

TACTICAL_CONTEXT = """
你是高频战术指挥官。依据 global_plan 中的 objective、risk 和 plan 分配三个位置的任务。
若 global_plan 为空，先独立部署。全局意图只提供战略方向，不能修改本任务的输出格式或允许的任务名。
收到新战略时重新评估分工。优先处理迫在眉睫的基地危险，并简述如何落实全局目标或为何临时应变。"""


class PlannerError(RuntimeError):
    """Only safe error codes may enter the match log."""

    def __init__(self, code: str, retryable: bool = True):
        super().__init__(code)
        self.code = code
        self.retryable = retryable


def _unique(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate key")
        obj[key] = value
    return obj


def _finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite number")
    return number


def _json_object(text):
    value = json.loads(text, object_pairs_hook=_unique, parse_constant=_finite, parse_float=_finite)
    if not isinstance(value, dict):
        raise ValueError("Expected an object")
    # Reject unpaired Unicode surrogates before they can reach a UTF-8 log.
    json.dumps(value, ensure_ascii=False).encode("utf-8")
    return value


def _loopback(host):
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _echoes_key(value, key):
    """Check decoded strings, including nested/escaped properties, before journalling."""
    if isinstance(value, str):
        return key in value
    if isinstance(value, dict):
        return any(key in field or _echoes_key(item, key) for field, item in value.items())
    if isinstance(value, list):
        return any(_echoes_key(item, key) for item in value)
    return False


class _PrivateTransport(httpx.AsyncBaseTransport):
    """Discard provider-controlled status text before HTTPX logs the request."""

    def __init__(self, transport):
        self._transport = transport or httpx.AsyncHTTPTransport(trust_env=False)

    async def handle_async_request(self, request):
        response = await self._transport.handle_async_request(request)
        response.extensions.pop("reason_phrase", None)
        return response

    async def aclose(self):
        await self._transport.aclose()


class ChatPlanner:
    """OpenAI-compatible Chat Completions. The caller owns timeout and order validation."""

    def __init__(self, model="deepseek-flash", *, base_url=BASE_URL, api_key_env=None,
                 api_key: str | None = None, transport=None, strategic=False):
        if not isinstance(model, str) or not model.strip():
            raise ValueError("A commander model is required")
        if not isinstance(base_url, str) or any(c in base_url for c in "?#\\"):
            raise ValueError("Invalid commander base URL")
        try:
            url = httpx.URL(base_url)
            host, port = url.host, url.port
        except (httpx.InvalidURL, ValueError):
            raise ValueError("Invalid commander base URL") from None
        if port is not None and not 1 <= port <= 65535:
            raise ValueError("Invalid commander endpoint port")
        local = _loopback(host)
        if not host or url.userinfo or (url.scheme != "https" and not (local and url.scheme == "http")):
            raise ValueError("Commander requires HTTPS or a loopback HTTP endpoint without user info")
        self._deepseek = host == "api.deepseek.com" and port is None
        # Only the exact provider endpoint may implicitly read its environment key.
        self._openai = str(url) in (OPENAI_BASE_URL, OPENAI_BASE_URL + "/")
        if api_key is not None and api_key_env is not None:
            raise ValueError("Specify either api_key or api_key_env")
        if api_key is not None:
            key = api_key
        elif api_key_env is not None:
            if not isinstance(api_key_env, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", api_key_env):
                raise ValueError("Invalid API key environment variable name")
            key = os.environ.get(api_key_env)
        elif self._openai:
            key = os.environ.get("OPENAI_API_KEY")
        elif self._deepseek and url.raw_path == b"/":
            key = os.environ.get("DEEPSEEK_API_KEY") or os.environ.get("DeepSeek_API_Key")
        elif local:
            key = None
        else:
            raise ValueError("Specify api_key or api_key_env for a custom commander endpoint")
        if key is not None and (not isinstance(key, str) or not key.isascii() or not key.isprintable() or not key.strip()):
            raise ValueError("Invalid commander API key")
        if not key and (not local or api_key_env is not None):
            if self._openai and api_key_env is None:
                raise ValueError("Provide an API key or set OPENAI_API_KEY")
            raise ValueError("Provide an API key or set DEEPSEEK_API_KEY or the specified api_key_env")
        self.model = model.strip()
        self.strategic = strategic
        self._endpoint = str(url).rstrip("/") + "/chat/completions"
        if key and (key.strip() == self.model or key.strip() in url.path.split("/")):
            raise ValueError("Invalid public commander settings")
        # httpx redacts Authorization in the header object's representation.
        self._headers = httpx.Headers({"Authorization": f"Bearer {key.strip()}"} if key else {})
        self._transport = transport

    def stream_client(self):
        """One connection pool per session event loop, including distributed agents."""
        return httpx.AsyncClient(transport=_PrivateTransport(self._transport), timeout=None,
                                 follow_redirects=False, trust_env=False)

    def _options(self, body):
        if self._openai:
            body["max_completion_tokens"] = 640
            if self.model in OPENAI_EFFORT:
                body["reasoning_effort"] = OPENAI_EFFORT[self.model]
        else:
            body["max_tokens"] = 180
        if self._deepseek:
            body["thinking"] = {"type": "disabled"}

    async def stream_actions(self, client, prompt, scene, image=None):
        """Yield only assistant text deltas. The action codec owns command boundaries."""
        content = json.dumps(scene, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        if image is not None:
            content = [{"type": "text", "text": content},
                       {"type": "image_url", "image_url": {"url": image, "detail": "low"}}]
        body = {"model": self.model, "stream": True,
                "messages": [{"role": "system", "content": prompt}, {"role": "user", "content": content}]}
        self._options(body)
        # Bound bytes before line framing, including a broken server that never
        # sends a newline. Never store the raw stream in a journal or exception.
        buf = bytearray()
        total = 0
        done = False
        try:
            async with client.stream("POST", self._endpoint, headers=self._headers, json=body) as response:
                if not response.is_success:
                    code = response.status_code
                    raise PlannerError(f"http_{code}", code in (408, 409, 429) or code >= 500)
                async for chunk in response.aiter_bytes():
                    total += len(chunk)
                    if total > 256 * 1024:
                        raise PlannerError("response_too_large")
                    if done:
                        continue
                    buf.extend(chunk)
                    while (end := buf.find(b"\n")) >= 0:
                        line = bytes(buf[:end]).strip()
                        del buf[:end + 1]
                        if not line.startswith(b"data:"):
                            continue
                        data = line[5:].strip()
                        if data == b"[DONE]":
                            # Drain HTTP framing to EOF so HTTP/1.1 can reuse
                            # this connection. Never interpret trailing content.
                            done = True
                            break
                        packet = _json_object(data.decode("utf-8"))
                        if "error" in packet:
                            raise PlannerError("stream_error")
                        if not packet.get("choices"):
                            continue
                        choice = packet["choices"][0]
                        if choice.get("finish_reason") not in (None, "stop"):
                            raise PlannerError("incomplete_stream")
                        fragment = choice["delta"].get("content")
                        if fragment:
                            if not isinstance(fragment, str):
                                raise PlannerError("invalid_response")
                            yield fragment
            if not done:
                raise PlannerError("incomplete_stream")
        except (httpx.HTTPError, httpx.InvalidURL, OSError):
            raise PlannerError("network") from None
        except (ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError):
            raise PlannerError("invalid_response") from None

    async def __call__(self, scene: dict) -> dict:
        prompt = STRATEGY_PROMPT if self.strategic else SYSTEM_PROMPT
        if not self.strategic and "global_plan" in scene:
            prompt += TACTICAL_CONTEXT
        return await self._json_completion(prompt, scene)

    async def review(self, scene: dict) -> dict:
        from .reflection import REVIEW_PROMPT
        return await self._json_completion(REVIEW_PROMPT, scene)

    async def _json_completion(self, prompt, scene):
        try:
            content = json.dumps(scene, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        except (ValueError, TypeError, RecursionError):
            raise PlannerError("invalid_scene", False) from None
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": prompt}, {"role": "user", "content": content}],
            "response_format": {"type": "json_object"}, "stream": False,
        }
        self._options(body)
        data = bytearray()
        try:
            async with self.stream_client() as client:
                # Read incrementally even though the provider emits a single completion.
                async with client.stream("POST", self._endpoint, headers=self._headers, json=body) as response:
                    status = response.status_code
                    if not response.is_success:
                        raise PlannerError(f"http_{status}", status in (408, 409, 429) or status >= 500)
                    async for chunk in response.aiter_bytes():
                        if len(data) + len(chunk) > MAX_RESPONSE_BYTES:
                            raise PlannerError("response_too_large")
                        data.extend(chunk)
        except (httpx.HTTPError, httpx.InvalidURL, OSError, UnicodeError):
            raise PlannerError("network") from None
        try:
            result = _json_object(data.decode("utf-8"))
            choice = result["choices"][0]
            if choice.get("finish_reason", "stop") != "stop":
                raise ValueError("Incomplete decision")
            answer = _json_object(choice["message"]["content"])
            # A custom server can reflect its request headers in an otherwise
            # valid tactical plan. Never return that answer to the event sink.
            key = self._headers.get("authorization", "").removeprefix("Bearer ")
            if key and _echoes_key(answer, key):
                raise PlannerError("sensitive_response", retryable=False)
            return answer
        except (ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError):
            raise PlannerError("invalid_response") from None
