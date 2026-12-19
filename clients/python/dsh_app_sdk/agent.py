"""In-process model adapters and pure-Python agent runtime for DSH App SDK."""

from __future__ import annotations

import asyncio
import copy
import ipaddress
import json
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException, HTTPSConnection, IncompleteRead
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

from ._protocol import Usage
from .runtime import (
    AppError,
    BusinessTool,
    CancelCheck,
    CheckAccess,
    Principal,
    ToolContext,
    _resolve_async,
    _resolve_sync,
    identity,
)

DEFAULT_OPENAI_CONTEXT_WINDOW = 32768
DEFAULT_OPENAI_MAX_TOKENS = 4096
MAX_OPENAI_CONTEXT_WINDOW = 2_000_000
MAX_OPENAI_MAX_TOKENS = 1_000_000
_MAX_MODEL_RESPONSE_BYTES = 4 * 1024 * 1024
_MAX_TIMEOUT_SECONDS = 2_147_483.647
_MAX_TOKEN_COUNT = (1 << 53) - 1


@dataclass(frozen=True)
class ToolCall:
    """Single model-requested tool invocation."""

    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class ModelResponse:
    """Turn output from an in-process model, with the provider's stop reason."""

    text: str = ""
    tool_calls: tuple[ToolCall, ...] = ()
    usage: Usage | None = None
    stop_reason: str = "end_turn"


def _check_model_stop_reason(
    reason: object, has_tool_calls: bool, *, provider_response: bool = False
) -> None:
    if reason is None or reason == "":
        if provider_response:
            raise AppError("INVALID_OUTPUT", "missing model stop reason")
        return
    if reason in ("end_turn", "stop_sequence", "stop"):
        # Legacy custom ModelResponse instances default to end_turn even with calls.
        if not has_tool_calls or (reason == "end_turn" and not provider_response):
            return
    elif reason in ("tool_use", "tool_calls"):
        if has_tool_calls:
            return
    elif reason in ("max_tokens", "length", "model_context_window_exceeded"):
        raise AppError("INVALID_OUTPUT", "model response truncated")
    elif reason in ("content_filter", "refusal"):
        raise AppError("INVALID_OUTPUT", "model response refused or filtered")
    else:
        raise AppError("INVALID_OUTPUT", "unexpected model stop reason")
    raise AppError("INVALID_OUTPUT", "model stop reason does not match tool calls")


@dataclass(frozen=True)
class Skill:
    """Host-reviewed skill instructions. Grants no additional tool permissions."""

    name: str
    description: str
    instructions: str


def skill(name: str, description: str, instructions: str) -> Skill:
    """Create a validated host-selected Skill."""
    if (
        not isinstance(name, str)
        or not name.strip()
        or len(name) > 64
        or not isinstance(description, str)
        or not description.strip()
        or len(description) > 1024
        or not isinstance(instructions, str)
        or not instructions.strip()
        or "\x00" in instructions
    ):
        raise AppError("INVALID_INPUT", "Check skill name, description, and instructions")
    return Skill(name=name.strip(), description=description.strip(), instructions=instructions)


@dataclass(frozen=True)
class AgentResult:
    """Result of an in-process Agent.run() or Agent.arun() invocation."""

    text: str
    receipts: list[str]
    executed_tools: list[str]
    model_calls: int
    usage: Usage | None


def _parse_model_endpoint(
    base_url: str,
    *,
    require_api_key: bool,
    api_key: str | None,
) -> tuple[str, int, str, bool, bool]:
    """Validate model base URL; enforce HTTPS and server-side API key outside loopback."""
    if not isinstance(base_url, str) or not base_url.strip():
        raise AppError("INVALID_INPUT", "Invalid model base_url")
    if re.search(r"[\s\x00-\x1f\x7f\\?#@]", base_url):
        raise AppError("INVALID_INPUT", "Invalid model base_url")
    try:
        parsed = urlsplit(base_url)
        host = parsed.hostname or ""
        port = parsed.port
    except ValueError:
        raise AppError("INVALID_INPUT", "Invalid model base_url") from None
    if (
        not host
        or port == 0
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.scheme not in ("http", "https")
        or "%" in host
        or not parsed.path.isascii()
    ):
        raise AppError("INVALID_INPUT", "Invalid model base_url")
    pinned_host = "127.0.0.1" if host == "localhost" else host
    try:
        is_local = ipaddress.ip_address(pinned_host).is_loopback
    except ValueError:
        is_local = False
    if not is_local and parsed.scheme != "https":
        raise AppError("INVALID_INPUT", "Use HTTPS and a server-side API key outside loopback")
    if require_api_key and not is_local and (not isinstance(api_key, str) or not api_key.strip()):
        raise AppError("INVALID_INPUT", "Use HTTPS and a server-side API key outside loopback")
    secure = parsed.scheme == "https"
    resolved_port = port or (443 if secure else 80)
    return pinned_host, resolved_port, parsed.path.rstrip("/"), secure, is_local


def _http_post_json(
    *,
    host: str,
    port: int,
    path: str,
    secure: bool,
    headers: dict[str, str],
    body: dict[str, Any],
    timeout: float,
) -> tuple[int, Any]:
    """Direct HTTP(S) JSON POST with zero external deps, no redirects, no retries."""
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    conn_cls = HTTPSConnection if secure else HTTPConnection
    conn = conn_cls(host, port, timeout=max(0.05, timeout))
    try:
        conn.request("POST", path, body=payload, headers=headers)
        with conn.getresponse() as resp:
            status = resp.status
            if 300 <= status < 400:
                raise AppError("MODEL_UNAVAILABLE", "Redirect refused")
            raw = resp.read(_MAX_MODEL_RESPONSE_BYTES + 1)
            if len(raw) > _MAX_MODEL_RESPONSE_BYTES:
                raise AppError("INVALID_OUTPUT", "Model response too large")
            if status < 200 or status >= 300:
                raise AppError("MODEL_UNAVAILABLE", f"HTTP {status}")
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                raise AppError("INVALID_OUTPUT", "Malformed model JSON") from None
            return status, data
    except AppError:
        raise
    except TimeoutError:
        raise AppError("ABORTED") from None
    except (OSError, HTTPException, IncompleteRead):
        raise AppError("MODEL_UNAVAILABLE") from None
    finally:
        conn.close()


def _response_models(
    name: str, strict: bool, models: Sequence[str] | None,
) -> tuple[str, ...] | None:
    if type(strict) is not bool:
        raise AppError("INVALID_INPUT", "Expected boolean strict_receipts")
    if models is None:
        if not strict:
            return None
        models = (name,)
    if (
        not isinstance(models, Sequence)
        or isinstance(models, (str, bytes))
        or not 1 <= len(models) <= 32
        or any(
            not isinstance(m, str) or not re.fullmatch(r"[!-~]{1,100}", m)
            for m in (name, *models)
        )
    ):
        raise AppError("INVALID_INPUT", "Invalid model ID or response model list")
    return tuple(models)


def _token_count(value: Any) -> int:
    if type(value) is not int or not 0 <= value <= _MAX_TOKEN_COUNT:
        raise ValueError
    return value


def _valid_usage(usage: Usage) -> bool:
    try:
        inp = _token_count(usage["inputTokens"])
        out = _token_count(usage["outputTokens"])
        total = _token_count(usage["totalTokens"])
        read = usage.get("cacheReadTokens")
        return (
            inp > 0 and out > 0 and inp + out == total
            and (read is None or _token_count(read) <= inp)
        )
    except (KeyError, TypeError, ValueError):
        return False


def _anthropic_usage(raw: dict[str, Any]) -> Usage:
    # Messages reports uncached input separately. Include cache writes and reads once.
    read = raw.get("cache_read_input_tokens")
    created = raw.get("cache_creation_input_tokens")
    inp = _token_count(raw.get("input_tokens"))
    out = _token_count(raw.get("output_tokens"))
    if read is not None:
        inp += _token_count(read)
    if created is not None:
        inp += _token_count(created)
    tools = raw.get("server_tool_use")
    if tools is not None and (
        not isinstance(tools, dict) or any(_token_count(n) != 0 for n in tools.values())
    ):
        raise ValueError
    return {
        "inputTokens": inp,
        "outputTokens": out,
        "totalTokens": inp + out,
        "cacheReadTokens": read,
    }


def _openai_usage(raw: dict[str, Any], strict: bool) -> Usage:
    # Chat Completions already includes cache hits in prompt_tokens.
    inp = _token_count(raw.get("prompt_tokens"))
    out = _token_count(raw.get("completion_tokens"))
    total = _token_count(raw.get("total_tokens", None if strict else inp + out))
    details = raw.get("prompt_tokens_details")
    if details is not None and not isinstance(details, dict):
        raise ValueError
    read = details.get("cached_tokens") if details else None
    if "prompt_cache_hit_tokens" in raw:
        hits = _token_count(raw["prompt_cache_hit_tokens"])
        if read is not None and hits != _token_count(read):
            raise ValueError
        read = hits
    if "prompt_cache_miss_tokens" in raw:
        misses = _token_count(raw["prompt_cache_miss_tokens"])
        if read is None or misses + _token_count(read) != inp:
            raise ValueError
    return {
        "inputTokens": inp,
        "outputTokens": out,
        "totalTokens": total,
        "cacheReadTokens": read,
    }


def _model_usage(
    data: dict[str, Any],
    *,
    anthropic: bool,
    strict: bool,
    response_models: tuple[str, ...] | None,
    max_tokens: int,
) -> Usage | None:
    if response_models is not None and data.get("model") not in response_models:
        raise AppError("INVALID_OUTPUT", "Missing or unexpected response model")
    raw = data.get("usage")
    if raw is None:
        if strict:
            raise AppError("MISSING_RECEIPT", "Missing model usage")
        return None
    try:
        if not isinstance(raw, dict):
            raise ValueError
        usage = _anthropic_usage(raw) if anthropic else _openai_usage(raw, strict)
        if not _valid_usage(usage) or usage["outputTokens"] > max_tokens:
            raise ValueError
        return usage
    except ValueError:
        if strict:
            raise AppError("INVALID_OUTPUT", "Invalid model usage") from None
        # Legacy gateways can omit or zero out counts. Don't publish partial usage.
        return None


def _initial_usage() -> Usage:
    return {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0, "cacheReadTokens": 0}


def _merge_usage(acc: Usage | None, delta: Usage | None) -> Usage | None:
    if acc is None or delta is None or not _valid_usage(delta):
        return None
    total = acc["totalTokens"] + delta["totalTokens"]
    if total > _MAX_TOKEN_COUNT:
        raise AppError("INVALID_OUTPUT", "Model usage exceeds safe integer range")
    cache_a = acc["cacheReadTokens"]
    cache_b = delta.get("cacheReadTokens")
    return {
        "inputTokens": acc["inputTokens"] + delta["inputTokens"],
        "outputTokens": acc["outputTokens"] + delta["outputTokens"],
        "totalTokens": total,
        "cacheReadTokens": None if cache_a is None or cache_b is None else cache_a + cache_b,
    }


class DeepSeekModel:
    """Direct in-process DeepSeek model adapter (Anthropic Messages API protocol)."""

    protocol = "deepseek"

    def __init__(
        self,
        api_key: str,
        name: str = "deepseek-v4-flash",
        *,
        base_url: str = "https://api.deepseek.com/anthropic",
        max_tokens: int = DEFAULT_OPENAI_MAX_TOKENS,
        strict_receipts: bool = False,
        response_models: Sequence[str] | None = None,
    ):
        if not isinstance(api_key, str):
            raise AppError("INVALID_INPUT", "Invalid api_key")
        if not isinstance(name, str) or not name.strip():
            raise AppError("INVALID_INPUT", "Invalid model name")
        if type(max_tokens) is not int or not 1 <= max_tokens <= MAX_OPENAI_MAX_TOKENS:
            raise AppError("INVALID_INPUT", "Invalid max_tokens")
        host, port, prefix, secure, is_local = _parse_model_endpoint(
            base_url, require_api_key=False, api_key=api_key
        )
        self.api_key = api_key
        self.name = name.strip()
        self.strict_receipts = strict_receipts
        self.response_models = _response_models(self.name, strict_receipts, response_models)
        self.base_url = base_url.rstrip("/")
        self.max_tokens = max_tokens
        self._host = host
        self._port = port
        self._path = prefix + "/v1/messages"
        self._secure = secure
        self._is_local = is_local

    def _build_request(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        system_prompt: str | None,
    ) -> dict[str, Any]:
        anth_messages: list[dict[str, Any]] = []
        for msg in messages:
            role = msg["role"]
            if role == "user":
                anth_messages.append({"role": "user", "content": msg["content"]})
            elif role == "assistant":
                blocks: list[dict[str, Any]] = []
                if msg.get("content"):
                    blocks.append({"type": "text", "text": msg["content"]})
                for tc in msg.get("tool_calls", ()):
                    blocks.append(
                        {
                            "type": "tool_use",
                            "id": tc["id"],
                            "name": tc["name"],
                            "input": tc["arguments"],
                        }
                    )
                anth_messages.append({"role": "assistant", "content": blocks or ""})
            elif role == "tool":
                anth_messages.append(
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": msg["tool_call_id"],
                                "content": msg["content"],
                            }
                        ],
                    }
                )
        body: dict[str, Any] = {
            "model": self.name,
            "max_tokens": self.max_tokens,
            "messages": anth_messages,
        }
        if system_prompt:
            body["system"] = system_prompt
        if tools:
            body["tools"] = [
                {
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.json_schema,
                }
                for t in tools
            ]
        return body

    def _parse_response(self, data: Any) -> ModelResponse:
        if not isinstance(data, dict) or not isinstance(data.get("content"), list):
            raise AppError("INVALID_OUTPUT", "Malformed DeepSeek response")
        texts: list[str] = []
        tool_calls: list[ToolCall] = []
        for idx, block in enumerate(data["content"]):
            if not isinstance(block, dict):
                continue
            btype = block.get("type")
            if btype == "text" and isinstance(block.get("text"), str):
                texts.append(block["text"])
            elif btype == "tool_use":
                call_id = block.get("id")
                name = block.get("name")
                raw_input = block.get("input", {})
                if (
                    not isinstance(name, str)
                    or not name
                    or not isinstance(raw_input, dict)
                ):
                    raise AppError("INVALID_OUTPUT", "Malformed tool_use block")
                tool_calls.append(
                    ToolCall(
                        id=call_id if isinstance(call_id, str) and call_id else f"call_{idx}",
                        name=name,
                        arguments=raw_input,
                    )
                )
        stop_reason = data.get("stop_reason", "tool_use" if tool_calls else "end_turn")
        _check_model_stop_reason(stop_reason, bool(tool_calls), provider_response=True)
        usage = _model_usage(
            data, anthropic=True, strict=self.strict_receipts,
            response_models=self.response_models, max_tokens=self.max_tokens,
        )
        return ModelResponse(
            text="".join(texts),
            tool_calls=tuple(tool_calls),
            usage=usage,
            stop_reason=stop_reason,
        )

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        *,
        step: int = 0,
        timeout: float = 60.0,
        system_prompt: str | None = None,
    ) -> ModelResponse:
        del step
        if not self.api_key.strip():
            raise AppError("NOT_CONFIGURED")
        headers = {
            "content-type": "application/json",
            "accept": "application/json",
            "x-api-key": self.api_key,
            "anthropic-version": "2023-06-01",
        }
        body = self._build_request(messages, tools, system_prompt)
        _, data = _http_post_json(
            host=self._host,
            port=self._port,
            path=self._path,
            secure=self._secure,
            headers=headers,
            body=body,
            timeout=timeout,
        )
        return self._parse_response(data)

    async def acomplete(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        *,
        step: int = 0,
        timeout: float = 60.0,
        system_prompt: str | None = None,
    ) -> ModelResponse:
        return await asyncio.to_thread(
            self.complete,
            messages,
            tools,
            step=step,
            timeout=timeout,
            system_prompt=system_prompt,
        )


class OpenAIModel:
    """Direct in-process OpenAI-compatible Chat Completions model adapter."""

    protocol = "openai"

    def __init__(
        self,
        base_url: str,
        name: str,
        api_key: str | None = None,
        *,
        context_window: int = DEFAULT_OPENAI_CONTEXT_WINDOW,
        max_tokens: int | None = None,
        strict_receipts: bool = False,
        response_models: Sequence[str] | None = None,
    ):
        if not isinstance(name, str) or not name.strip():
            raise AppError("INVALID_INPUT", "Invalid model name")
        if api_key is not None and not isinstance(api_key, str):
            raise AppError("INVALID_INPUT", "Invalid api_key")
        if (
            type(context_window) is not int
            or not 1 <= context_window <= MAX_OPENAI_CONTEXT_WINDOW
        ):
            raise AppError("INVALID_INPUT", "Invalid model context_window")
        resolved_max = (
            min(DEFAULT_OPENAI_MAX_TOKENS, context_window) if max_tokens is None else max_tokens
        )
        if type(resolved_max) is not int or not 1 <= resolved_max <= MAX_OPENAI_MAX_TOKENS:
            raise AppError("INVALID_INPUT", "Invalid model max_tokens")
        if resolved_max > context_window:
            raise AppError("INVALID_INPUT", "Model max_tokens cannot exceed context_window")
        host, port, prefix, secure, is_local = _parse_model_endpoint(
            base_url, require_api_key=True, api_key=api_key
        )
        self.base_url = base_url.rstrip("/")
        self.name = name.strip()
        self.strict_receipts = strict_receipts
        self.response_models = _response_models(self.name, strict_receipts, response_models)
        self.api_key = api_key
        self.context_window = context_window
        self.max_tokens = resolved_max
        self._host = host
        self._port = port
        self._path = prefix + "/chat/completions"
        self._secure = secure
        self._is_local = is_local

    def _build_request(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        system_prompt: str | None,
    ) -> dict[str, Any]:
        oai_messages: list[dict[str, Any]] = []
        if system_prompt:
            oai_messages.append({"role": "system", "content": system_prompt})
        for msg in messages:
            role = msg["role"]
            if role == "user":
                oai_messages.append({"role": "user", "content": msg["content"]})
            elif role == "assistant":
                entry: dict[str, Any] = {"role": "assistant", "content": msg.get("content") or ""}
                if msg.get("tool_calls"):
                    entry["tool_calls"] = [
                        {
                            "id": tc["id"],
                            "type": "function",
                            "function": {
                                "name": tc["name"],
                                "arguments": json.dumps(tc["arguments"], ensure_ascii=False),
                            },
                        }
                        for tc in msg["tool_calls"]
                    ]
                oai_messages.append(entry)
            elif role == "tool":
                oai_messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": msg["tool_call_id"],
                        "content": msg["content"],
                    }
                )
        body: dict[str, Any] = {
            "model": self.name,
            "max_tokens": self.max_tokens,
            "messages": oai_messages,
        }
        if tools:
            body["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.json_schema,
                    },
                }
                for t in tools
            ]
        return body

    def _parse_response(self, data: Any) -> ModelResponse:
        if not isinstance(data, dict):
            raise AppError("INVALID_OUTPUT", "Malformed OpenAI response")
        choices = data.get("choices")
        if (
            not isinstance(choices, list)
            or not choices
            or (self.strict_receipts and len(choices) != 1)
            or not isinstance(choices[0], dict)
        ):
            raise AppError("INVALID_OUTPUT", "Malformed OpenAI choices")
        choice = choices[0]
        message = choice.get("message")
        if not isinstance(message, dict):
            raise AppError("INVALID_OUTPUT", "Malformed OpenAI message")
        refusal = message.get("refusal")
        if refusal is not None and refusal != "":
            raise AppError("INVALID_OUTPUT", "model response refused or filtered")
        content = message.get("content")
        text = content if isinstance(content, str) else ""
        tool_calls: list[ToolCall] = []
        raw_tcs = message.get("tool_calls")
        finish_reason = choice.get("finish_reason", "tool_calls" if raw_tcs else "stop")
        _check_model_stop_reason(finish_reason, bool(raw_tcs), provider_response=True)
        if raw_tcs is not None:
            if not isinstance(raw_tcs, list):
                raise AppError("INVALID_OUTPUT", "Malformed OpenAI tool_calls")
            for idx, tc in enumerate(raw_tcs):
                if not isinstance(tc, dict) or not isinstance(tc.get("function"), dict):
                    raise AppError("INVALID_OUTPUT", "Malformed OpenAI tool_call")
                fn = tc["function"]
                name = fn.get("name")
                raw_args = fn.get("arguments", "{}")
                if not isinstance(name, str) or not name:
                    raise AppError("INVALID_OUTPUT", "Malformed tool name")
                if isinstance(raw_args, str):
                    try:
                        parsed_args = json.loads(raw_args) if raw_args.strip() else {}
                    except ValueError:
                        raise AppError("INVALID_OUTPUT", "Malformed tool arguments JSON") from None
                elif isinstance(raw_args, dict):
                    parsed_args = raw_args
                else:
                    raise AppError("INVALID_OUTPUT", "Malformed tool arguments")
                if not isinstance(parsed_args, dict):
                    raise AppError("INVALID_OUTPUT", "Tool arguments must be an object")
                call_id = tc.get("id")
                tool_calls.append(
                    ToolCall(
                        id=call_id if isinstance(call_id, str) and call_id else f"call_{idx}",
                        name=name,
                        arguments=parsed_args,
                    )
                )
        usage = _model_usage(
            data, anthropic=False, strict=self.strict_receipts,
            response_models=self.response_models, max_tokens=self.max_tokens,
        )
        return ModelResponse(
            text=text,
            tool_calls=tuple(tool_calls),
            usage=usage,
            stop_reason=finish_reason,
        )

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        *,
        step: int = 0,
        timeout: float = 60.0,
        system_prompt: str | None = None,
    ) -> ModelResponse:
        del step
        headers = {
            "content-type": "application/json",
            "accept": "application/json",
        }
        if self.api_key:
            headers["authorization"] = "Bearer " + self.api_key
        body = self._build_request(messages, tools, system_prompt)
        _, data = _http_post_json(
            host=self._host,
            port=self._port,
            path=self._path,
            secure=self._secure,
            headers=headers,
            body=body,
            timeout=timeout,
        )
        return self._parse_response(data)

    async def acomplete(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        *,
        step: int = 0,
        timeout: float = 60.0,
        system_prompt: str | None = None,
    ) -> ModelResponse:
        return await asyncio.to_thread(
            self.complete,
            messages,
            tools,
            step=step,
            timeout=timeout,
            system_prompt=system_prompt,
        )


ScriptStep = (
    str
    | Mapping[str, Any]
    | ToolCall
    | ModelResponse
    | BaseException
)
ScriptFn = Callable[[list[dict[str, Any]], int], Awaitable[ScriptStep] | ScriptStep]


def _default_script_usage() -> Usage:
    return {
        "inputTokens": 10,
        "outputTokens": 5,
        "totalTokens": 15,
        "cacheReadTokens": None,
    }


def _coerce_script_step(raw: ScriptStep, step: int) -> ModelResponse:
    if isinstance(raw, BaseException):
        raise raw
    if isinstance(raw, ModelResponse):
        return raw
    if isinstance(raw, str):
        return ModelResponse(text=raw, usage=_default_script_usage(), stop_reason="end_turn")
    if isinstance(raw, ToolCall):
        return ModelResponse(
            tool_calls=(raw,),
            usage=_default_script_usage(),
            stop_reason="tool_use",
        )
    if isinstance(raw, Mapping):
        if "tool" in raw:
            tool_name = raw["tool"]
            args = raw.get("args", {})
            if not isinstance(tool_name, str) or not isinstance(args, Mapping):
                raise AppError("INVALID_INPUT", "Invalid scripted tool step")
            call_id = raw.get("id")
            return ModelResponse(
                tool_calls=(
                    ToolCall(
                        id=call_id if isinstance(call_id, str) and call_id else f"call_{step}",
                        name=tool_name,
                        arguments=copy.deepcopy(dict(args)),
                    ),
                ),
                usage=raw.get("usage", _default_script_usage()),
                stop_reason="tool_use",
            )
        if "tool_calls" in raw:
            raw_list = raw["tool_calls"]
            if not isinstance(raw_list, Sequence):
                raise AppError("INVALID_INPUT", "Invalid scripted tool_calls")
            calls: list[ToolCall] = []
            for idx, item in enumerate(raw_list):
                if isinstance(item, ToolCall):
                    calls.append(item)
                elif isinstance(item, Mapping) and isinstance(item.get("tool"), str):
                    args = item.get("args", {})
                    if not isinstance(args, Mapping):
                        raise AppError("INVALID_INPUT", "Invalid scripted tool args")
                    cid = item.get("id")
                    calls.append(
                        ToolCall(
                            id=cid if isinstance(cid, str) and cid else f"call_{step}_{idx}",
                            name=item["tool"],
                            arguments=copy.deepcopy(dict(args)),
                        )
                    )
                else:
                    raise AppError("INVALID_INPUT", "Invalid scripted tool_calls entry")
            return ModelResponse(
                text=raw.get("text", "") if isinstance(raw.get("text"), str) else "",
                tool_calls=tuple(calls),
                usage=raw.get("usage", _default_script_usage()),
                stop_reason="tool_use",
            )
        if "text" in raw:
            txt = raw["text"]
            if not isinstance(txt, str):
                raise AppError("INVALID_INPUT", "Invalid scripted text")
            return ModelResponse(
                text=txt,
                usage=raw.get("usage", _default_script_usage()),
                stop_reason="end_turn",
            )
    raise AppError("INVALID_INPUT", "Invalid scripted model step")


class ScriptedModel:
    """Deterministic offline model for tests, CI, and local development."""

    protocol = "script"
    name = "deepseek-v4-flash"

    def __init__(self, *steps: ScriptStep | ScriptFn):
        if len(steps) == 1 and callable(steps[0]):
            self._fn: ScriptFn | None = steps[0]
            self._steps: tuple[ScriptStep, ...] = ()
        elif (
            len(steps) == 1
            and isinstance(steps[0], (list, tuple))
            and not isinstance(steps[0], (str, bytes))
        ):
            self._fn = None
            self._steps = tuple(steps[0])
        elif steps:
            self._fn = None
            self._steps = tuple(steps)  # type: ignore[arg-type]
        else:
            raise AppError("INVALID_INPUT", "ScriptedModel requires at least one step or callable")

    def eval_raw(self, messages: list[dict[str, Any]], step: int) -> ScriptStep:
        if self._fn is not None:
            return _resolve_sync(self._fn(copy.deepcopy(messages), step))
        if step >= len(self._steps):
            raise AppError("RUNTIME_FAILED", "ScriptedModel exhausted")
        return self._steps[step]

    async def aeval_raw(self, messages: list[dict[str, Any]], step: int) -> ScriptStep:
        if self._fn is not None:
            return await _resolve_async(self._fn(copy.deepcopy(messages), step))
        if step >= len(self._steps):
            raise AppError("RUNTIME_FAILED", "ScriptedModel exhausted")
        return self._steps[step]

    def complete(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        *,
        step: int = 0,
        timeout: float = 60.0,
        system_prompt: str | None = None,
    ) -> ModelResponse:
        del tools, timeout, system_prompt
        return _coerce_script_step(self.eval_raw(messages, step), step)

    async def acomplete(
        self,
        messages: list[dict[str, Any]],
        tools: Sequence[BusinessTool],
        *,
        step: int = 0,
        timeout: float = 60.0,
        system_prompt: str | None = None,
    ) -> ModelResponse:
        del tools, timeout, system_prompt
        return _coerce_script_step(await self.aeval_raw(messages, step), step)


ModelAdapter = DeepSeekModel | OpenAIModel | ScriptedModel


def _instructions_for_skills(skills: Sequence[Skill]) -> str:
    if len(skills) > 8:
        raise AppError("INVALID_INPUT", "Expected at most eight active skills")
    seen: set[str] = set()
    validated: list[Skill] = []
    for item in skills:
        if not isinstance(item, Skill) or item.name in seen:
            raise AppError("INVALID_INPUT", "Use distinct Skill instances")
        seen.add(item.name)
        validated.append(item)
    if not validated:
        return ""
    sections = [
        f"## {item.name}\n{item.description}\n\n{item.instructions}" for item in validated
    ]
    return "\n\n".join(
        [
            "Apply these host-selected Agent Skills to the request. They grant no additional permissions.",
            *sections,
            "## User request\n",
        ]
    )


class Agent:
    """In-process enterprise agent with authorized business tools and TOCTOU checks."""

    def __init__(
        self,
        *,
        tools: Sequence[BusinessTool],
        model: Any,
        required_tools: Sequence[str] = (),
        skills: Sequence[Skill] = (),
        max_model_calls: int = 8,
        timeout: float = 60.0,
        check_access: CheckAccess | None = None,
    ):
        if model is None or not callable(getattr(model, "complete", None)):
            raise AppError("INVALID_INPUT", "Expected a valid model adapter")
        if type(max_model_calls) is not int or max_model_calls < 1:
            raise AppError("INVALID_INPUT", "Expected max_model_calls to be a positive integer")
        if (
            type(timeout) not in (int, float)
            or not 0 < float(timeout) <= _MAX_TIMEOUT_SECONDS
        ):
            raise AppError("INVALID_INPUT", "Expected a positive timeout in seconds")
        if check_access is not None and not callable(check_access):
            raise AppError("INVALID_INPUT", "Expected callable check_access")
        tool_map: dict[str, BusinessTool] = {}
        tool_list: list[BusinessTool] = []
        for item in tools:
            if not isinstance(item, BusinessTool) or item.name in tool_map:
                raise AppError("INVALID_INPUT", "Expected distinct BusinessTool instances")
            tool_map[item.name] = item
            tool_list.append(item)
        req_list: list[str] = []
        for req in required_tools:
            if not isinstance(req, str) or req not in tool_map:
                raise AppError("INVALID_INPUT", f"Unknown required tool: {req!r}")
            req_list.append(req)
        self._instructions = _instructions_for_skills(skills)
        self._tools = tuple(tool_list)
        self._tool_map = tool_map
        self._required = tuple(req_list)
        self._model = model
        self._max_model_calls = max_model_calls
        self._timeout = float(timeout)
        self._check_access = check_access

    @property
    def tools(self) -> tuple[BusinessTool, ...]:
        return self._tools

    @property
    def model(self) -> Any:
        return self._model

    def _validate_run_input(self, prompt: str, principal: Principal) -> Principal:
        who = identity(principal)
        if not isinstance(prompt, str) or not prompt.strip() or prompt.lstrip().startswith("/"):
            raise AppError("INVALID_INPUT")
        return who

    def run(
        self,
        prompt: str,
        principal: Principal,
        *,
        cancelled: CancelCheck | None = None,
    ) -> AgentResult:
        """Execute the pure in-process tool-calling loop synchronously."""
        who = self._validate_run_input(prompt, principal)
        deadline = monotonic() + self._timeout

        def is_aborted() -> bool:
            return monotonic() >= deadline or (cancelled is not None and bool(cancelled()))

        def check_aborted() -> None:
            if is_aborted():
                raise AppError("ABORTED")

        def run_check_access() -> None:
            if self._check_access is not None:
                try:
                    _resolve_sync(self._check_access())
                except AppError:
                    raise
                except Exception:
                    raise AppError("DENIED") from None

        check_aborted()
        messages: list[dict[str, Any]] = [
            {"role": "user", "content": self._instructions + prompt}
        ]
        receipts: list[str] = []
        executed_tools: list[str] = []
        model_calls = 0
        total_usage: Usage | None = _initial_usage()
        final_text = ""

        while True:
            check_aborted()
            run_check_access()
            check_aborted()
            if model_calls >= self._max_model_calls:
                raise AppError("MODEL_LIMIT")
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise AppError("ABORTED")
            step_index = model_calls
            model_calls += 1
            try:
                response = self._model.complete(
                    messages,
                    self._tools,
                    step=step_index,
                    timeout=remaining,
                )
            except Exception as exc:
                check_aborted()
                if isinstance(exc, AppError):
                    raise
                raise AppError("MODEL_UNAVAILABLE") from None
            check_aborted()
            _check_model_stop_reason(getattr(response, "stop_reason", None), bool(response.tool_calls))
            total_usage = _merge_usage(total_usage, response.usage)
            if response.tool_calls:
                messages.append(
                    {
                        "role": "assistant",
                        "content": response.text,
                        "tool_calls": [
                            {
                                "id": tc.id,
                                "name": tc.name,
                                "arguments": tc.arguments,
                            }
                            for tc in response.tool_calls
                        ],
                    }
                )
                for tc in response.tool_calls:
                    check_aborted()
                    business_tool = self._tool_map.get(tc.name)
                    if business_tool is None:
                        raise AppError("DENIED", tc.name)
                    run_check_access()
                    check_aborted()
                    tool_ctx = ToolContext(
                        principal=who,
                        cancelled=is_aborted,
                        check_access=self._check_access,
                    )
                    output_json = business_tool.invoke(tc.arguments, tool_ctx)
                    check_aborted()
                    receipts.append(business_tool.name)
                    executed_tools.append(business_tool.name)
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": tc.id,
                            "name": business_tool.name,
                            "content": output_json,
                        }
                    )
                continue
            if not isinstance(response.text, str) or not response.text.strip():
                raise AppError("RUNTIME_FAILED")
            final_text = response.text
            break

        for req in self._required:
            if req not in receipts:
                raise AppError("MISSING_RECEIPT", req)
        run_check_access()
        check_aborted()
        return AgentResult(
            text=final_text,
            receipts=receipts,
            executed_tools=executed_tools,
            model_calls=model_calls,
            usage=total_usage,
        )

    async def arun(
        self,
        prompt: str,
        principal: Principal,
        *,
        cancelled: CancelCheck | None = None,
    ) -> AgentResult:
        """Execute the pure in-process tool-calling loop asynchronously."""
        who = self._validate_run_input(prompt, principal)
        deadline = monotonic() + self._timeout

        def is_aborted() -> bool:
            return monotonic() >= deadline or (cancelled is not None and bool(cancelled()))

        def check_aborted() -> None:
            if is_aborted():
                raise AppError("ABORTED")

        async def run_check_access() -> None:
            if self._check_access is not None:
                try:
                    await _resolve_async(self._check_access())
                except AppError:
                    raise
                except Exception:
                    raise AppError("DENIED") from None

        check_aborted()
        messages: list[dict[str, Any]] = [
            {"role": "user", "content": self._instructions + prompt}
        ]
        receipts: list[str] = []
        executed_tools: list[str] = []
        model_calls = 0
        total_usage: Usage | None = _initial_usage()
        final_text = ""

        acomplete = getattr(self._model, "acomplete", None)
        while True:
            check_aborted()
            await run_check_access()
            check_aborted()
            if model_calls >= self._max_model_calls:
                raise AppError("MODEL_LIMIT")
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise AppError("ABORTED")
            step_index = model_calls
            model_calls += 1
            try:
                if callable(acomplete):
                    response = await acomplete(
                        messages,
                        self._tools,
                        step=step_index,
                        timeout=remaining,
                    )
                else:
                    response = await asyncio.to_thread(
                        self._model.complete,
                        messages,
                        self._tools,
                        step=step_index,
                        timeout=remaining,
                    )
            except Exception as exc:
                check_aborted()
                if isinstance(exc, AppError):
                    raise
                raise AppError("MODEL_UNAVAILABLE") from None
            check_aborted()
            _check_model_stop_reason(getattr(response, "stop_reason", None), bool(response.tool_calls))
            total_usage = _merge_usage(total_usage, response.usage)
            if response.tool_calls:
                messages.append(
                    {
                        "role": "assistant",
                        "content": response.text,
                        "tool_calls": [
                            {
                                "id": tc.id,
                                "name": tc.name,
                                "arguments": tc.arguments,
                            }
                            for tc in response.tool_calls
                        ],
                    }
                )
                for tc in response.tool_calls:
                    check_aborted()
                    business_tool = self._tool_map.get(tc.name)
                    if business_tool is None:
                        raise AppError("DENIED", tc.name)
                    await run_check_access()
                    check_aborted()
                    tool_ctx = ToolContext(
                        principal=who,
                        cancelled=is_aborted,
                        check_access=self._check_access,
                    )
                    output_json = await business_tool.ainvoke(tc.arguments, tool_ctx)
                    check_aborted()
                    receipts.append(business_tool.name)
                    executed_tools.append(business_tool.name)
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": tc.id,
                            "name": business_tool.name,
                            "content": output_json,
                        }
                    )
                continue
            if not isinstance(response.text, str) or not response.text.strip():
                raise AppError("RUNTIME_FAILED")
            final_text = response.text
            break

        for req in self._required:
            if req not in receipts:
                raise AppError("MISSING_RECEIPT", req)
        await run_check_access()
        check_aborted()
        return AgentResult(
            text=final_text,
            receipts=receipts,
            executed_tools=executed_tools,
            model_calls=model_calls,
            usage=total_usage,
        )


def create_agent(
    tools: Sequence[BusinessTool] = (),
    model: Any = None,
    *,
    required_tools: Sequence[str] = (),
    skills: Sequence[Skill] = (),
    max_model_calls: int = 8,
    timeout: float = 60.0,
    check_access: CheckAccess | None = None,
) -> Agent:
    """Create a pure in-process Agent exposing sync run() and async arun()."""
    return Agent(
        tools=tools,
        model=model,
        required_tools=required_tools,
        skills=skills,
        max_model_calls=max_model_calls,
        timeout=timeout,
        check_access=check_access,
    )
