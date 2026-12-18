"""Optional local DSH loopback bridge server for host-child isolation from Python."""

from __future__ import annotations

import hmac
import json
import threading
import uuid
from collections.abc import Sequence
from http.client import HTTPConnection, HTTPException, HTTPSConnection, IncompleteRead
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from time import monotonic
from typing import Any

from .agent import DeepSeekModel, OpenAIModel, ScriptedModel
from .runtime import (
    AppError,
    BusinessTool,
    CheckAccess,
    Principal,
    ToolContext,
    _resolve_sync,
    identity,
)

_MAX_INVOKE_BODY = 64_000
_MAX_MODEL_BODY = 4_000_000
_MAX_UPSTREAM_RESPONSE = 4_000_000
_DISABLED_DSH_TOOLS = (
    "persistent-bash",
    "persistent-pwsh",
    "tool-fs",
    "tool-working-directory",
)


def _anthropic_script_frames(raw_step: Any, index: int) -> bytes:
    """Serialize a scripted step into Anthropic SSE frames matching TS script-frames.ts."""
    is_call = not isinstance(raw_step, str)
    if is_call:
        if isinstance(raw_step, dict) and "tool" in raw_step:
            tool_name = raw_step["tool"]
            tool_args = raw_step.get("args", {})
        elif hasattr(raw_step, "name") and hasattr(raw_step, "arguments"):
            tool_name = raw_step.name
            tool_args = raw_step.arguments
        else:
            raise AppError("INVALID_INPUT", "Invalid scripted bridge step")
        content_block = {
            "type": "tool_use",
            "id": f"call_{index}",
            "name": tool_name,
            "input": {},
        }
        delta = {
            "type": "input_json_delta",
            "partial_json": json.dumps(tool_args, ensure_ascii=False),
        }
    else:
        content_block = {"type": "text", "text": ""}
        delta = {"type": "text_delta", "text": raw_step}

    events = [
        {
            "type": "message_start",
            "message": {
                "id": f"msg_{index}",
                "model": "deepseek-v4-flash",
                "role": "assistant",
                "type": "message",
                "content": [],
                "usage": {"input_tokens": 10, "output_tokens": 0},
            },
        },
        {
            "type": "content_block_start",
            "index": 0,
            "content_block": content_block,
        },
        {
            "type": "content_block_delta",
            "index": 0,
            "delta": delta,
        },
        {"type": "content_block_stop", "index": 0},
        {
            "type": "message_delta",
            "delta": {"stop_reason": "tool_use" if is_call else "end_turn"},
            "usage": {"output_tokens": 5},
        },
        {"type": "message_stop"},
    ]
    return "".join(
        f"event: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n" for ev in events
    ).encode("utf-8")


class DSHBridgeServer:
    """Ephemeral 127.0.0.1:0 loopback bridge exposing /invoke and a secret-isolating model proxy.

    The DSH child process receives only per-run UUID bearer tokens and never sees real API keys,
    business tool handlers, or caller credentials.
    """

    def __init__(
        self,
        tools: Sequence[BusinessTool],
        model: DeepSeekModel | OpenAIModel | ScriptedModel,
        principal: Principal,
        *,
        max_model_calls: int = 8,
        timeout: float = 60.0,
        check_access: CheckAccess | None = None,
        allowed_plugin_tools: Sequence[str] = (),
    ):
        self._principal = identity(principal)
        if type(max_model_calls) is not int or max_model_calls < 1:
            raise AppError("INVALID_INPUT", "Expected positive max_model_calls")
        if type(timeout) not in (int, float) or not 0 < float(timeout) <= 2_147_483.647:
            raise AppError("INVALID_INPUT", "Expected positive timeout")
        if check_access is not None and not callable(check_access):
            raise AppError("INVALID_INPUT", "Expected callable check_access")
        if not isinstance(model, (DeepSeekModel, OpenAIModel, ScriptedModel)):
            raise AppError("INVALID_INPUT", "Unsupported model for DSHBridgeServer")

        tool_map: dict[str, BusinessTool] = {}
        for item in tools:
            if not isinstance(item, BusinessTool) or item.name in tool_map:
                raise AppError("INVALID_INPUT", "Expected distinct BusinessTool instances")
            tool_map[item.name] = item
        self._tools = tuple(tools)
        self._tool_map = tool_map
        self._allowed_tools: frozenset[str] = frozenset(
            [*tool_map.keys(), *allowed_plugin_tools]
        )
        self._model = model
        self._max_model_calls = max_model_calls
        self._timeout = float(timeout)
        self._check_access = check_access

        self.tool_token: str = str(uuid.uuid4())
        self.model_token: str = str(uuid.uuid4())
        self._lock = threading.Lock()
        self._abort = threading.Event()
        self._receipts: list[str] = []
        self._model_calls = 0
        self._script_step = 0
        self._failure: AppError | None = None
        self._deadline: float | None = None
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        if self._server is None:
            raise RuntimeError("DSHBridgeServer is not running")
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}"

    @property
    def receipts(self) -> list[str]:
        with self._lock:
            return list(self._receipts)

    @property
    def model_calls(self) -> int:
        with self._lock:
            return self._model_calls

    @property
    def failure(self) -> AppError | None:
        with self._lock:
            return self._failure

    def abort(self) -> None:
        self._abort.set()

    def is_aborted(self) -> bool:
        if self._abort.is_set():
            return True
        if self._deadline is not None and monotonic() >= self._deadline:
            self._abort.set()
            return True
        return False

    def child_env(self) -> dict[str, str]:
        """Environment variables for a local DSH subprocess (real API key never leaves Python)."""
        bridge_url = self.url
        return {
            "APP_BRIDGE": bridge_url,
            "APP_TOKEN": self.tool_token,
            "APP_MODEL_TOKEN": self.model_token,
            "DEEPSEEK_API_KEY": self.model_token,
            "DEEPSEEK_BASE_URL": bridge_url,
        }

    def patch_config(self, bridge_js_path: str | None = None) -> list[dict[str, Any]]:
        """Build the DSH service.patch.yml payload matching TS runner.ts isolation rules."""
        patch: list[dict[str, Any]] = [
            {"id": tool_id, "disabled": True} for tool_id in _DISABLED_DSH_TOOLS
        ]
        insert: list[dict[str, Any]] = []
        if isinstance(self._model, OpenAIModel):
            insert.append(
                {
                    "id": "app-llm-pi-ai",
                    "name": "@deepseek-ai/dsh-llm-pi-ai",
                    "config": {
                        "providers": {
                            "app-gateway": {
                                "api": "openai-completions",
                                "baseURL": self.url + "/v1",
                                "apiKeyEnv": "APP_MODEL_TOKEN",
                                "models": [
                                    {
                                        "id": self._model.name,
                                        "name": self._model.name,
                                        "contextWindow": self._model.context_window,
                                        "maxTokens": self._model.max_tokens,
                                    }
                                ],
                                "retryPolicy": {"mode": "normal", "maxRetries": 0},
                                "compat": {
                                    "supportsStore": False,
                                    "maxTokensField": "max_tokens",
                                },
                            }
                        }
                    },
                }
            )
        if self._tools:
            entry: dict[str, Any] = {
                "id": "business-tools",
                "config": {
                    "tools": [
                        {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters,
                        }
                        for t in self._tools
                    ]
                },
            }
            if bridge_js_path is not None:
                entry["name"] = bridge_js_path
            insert.append(entry)
        if insert:
            patch.append({"insert": insert})
        return patch

    def start(self) -> DSHBridgeServer:
        if self._server is not None:
            return self
        self._deadline = monotonic() + self._timeout
        bridge = self

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:
                return

            def _send(self, status: int, content_type: str = "", body: bytes = b"") -> None:
                self.send_response(status)
                if content_type:
                    self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def _read_json(self, max_bytes: int) -> Any:
                raw_len = self.headers.get("Content-Length")
                if raw_len is not None:
                    try:
                        length = int(raw_len)
                    except ValueError:
                        raise AppError("INVALID_INPUT") from None
                    if length < 0 or length > max_bytes:
                        raise AppError("INVALID_INPUT")
                    raw = self.rfile.read(length)
                else:
                    raw = self.rfile.read(max_bytes + 1)
                    if len(raw) > max_bytes:
                        raise AppError("INVALID_INPUT")
                try:
                    return json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, ValueError):
                    raise AppError("INVALID_INPUT") from None

            def do_GET(self) -> None:
                self._send(404)

            def do_PUT(self) -> None:
                self._send(404)

            def do_DELETE(self) -> None:
                self._send(404)

            def do_POST(self) -> None:
                if bridge.is_aborted() or bridge.failure is not None:
                    self._send(404)
                    return
                try:
                    model_path = (
                        "/v1/chat/completions"
                        if isinstance(bridge._model, OpenAIModel)
                        else "/v1/messages"
                    )
                    if self.path == "/invoke":
                        auth = self.headers.get("Authorization") or ""
                        if not hmac.compare_digest(auth, "Bearer " + bridge.tool_token):
                            self._send(403)
                            return
                        payload = self._read_json(_MAX_INVOKE_BODY)
                        if not isinstance(payload, dict):
                            raise AppError("INVALID_INPUT")
                        name = payload.get("name")
                        args = payload.get("args")
                        tool_obj = bridge._tool_map.get(name) if isinstance(name, str) else None
                        if tool_obj is None or bridge.failure is not None:
                            raise AppError("DENIED")
                        bridge._run_check_access()
                        if bridge.is_aborted():
                            raise AppError("ABORTED")
                        ctx = ToolContext(
                            principal=bridge._principal,
                            cancelled=bridge.is_aborted,
                            check_access=bridge._check_access,
                        )
                        result_json = tool_obj.invoke(args, ctx)
                        if bridge.is_aborted():
                            raise AppError("ABORTED")
                        bridge._run_check_access()
                        if bridge.is_aborted():
                            raise AppError("ABORTED")
                        with bridge._lock:
                            bridge._receipts.append(tool_obj.name)
                        self._send(200, "application/json", result_json.encode("utf-8"))
                        return

                    if self.path == model_path:
                        if isinstance(bridge._model, OpenAIModel):
                            auth = self.headers.get("Authorization") or ""
                            ok = hmac.compare_digest(auth, "Bearer " + bridge.model_token)
                        else:
                            api_key_hdr = self.headers.get("x-api-key") or ""
                            ok = hmac.compare_digest(api_key_hdr, bridge.model_token)
                        if not ok:
                            self._send(403)
                            return
                        payload = self._read_json(_MAX_MODEL_BODY)
                        if not isinstance(payload, dict):
                            raise AppError("INVALID_INPUT")
                        bridge._run_check_access()
                        bridge._check_tool_inventory(payload)
                        if bridge.is_aborted():
                            raise AppError("ABORTED")
                        with bridge._lock:
                            if bridge._model_calls >= bridge._max_model_calls:
                                raise AppError("MODEL_LIMIT")
                            bridge._model_calls += 1
                            step = bridge._script_step
                            if isinstance(bridge._model, ScriptedModel):
                                bridge._script_step += 1
                        if isinstance(bridge._model, ScriptedModel):
                            raw_step = bridge._model.eval_raw(payload.get("messages", []), step)
                            body = _anthropic_script_frames(raw_step, step)
                            self._send(200, "text/event-stream", body)
                            return
                        content_type, raw_resp = bridge._proxy_upstream(payload, self.headers)
                        self._send(200, content_type, raw_resp)
                        return

                    self._send(403)
                except Exception as exc:
                    err = exc if isinstance(exc, AppError) else AppError("TOOL_FAILED")
                    with bridge._lock:
                        if bridge._failure is None:
                            bridge._failure = err
                    bridge._abort.set()
                    self._send(400)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name="dsh-bridge-loopback",
            daemon=True,
        )
        self._thread.start()
        return self

    def _run_check_access(self) -> None:
        if self._check_access is not None:
            try:
                _resolve_sync(self._check_access())
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED") from None

    def _check_tool_inventory(self, payload: dict[str, Any]) -> None:
        raw_tools = payload.get("tools")
        if raw_tools is None:
            return
        if not isinstance(raw_tools, list):
            raise AppError("UNEXPECTED_TOOL")
        seen: set[str] = set()
        for entry in raw_tools:
            if not isinstance(entry, dict):
                raise AppError("UNEXPECTED_TOOL")
            if isinstance(self._model, OpenAIModel):
                fn = entry.get("function")
                name = fn.get("name") if isinstance(fn, dict) else None
            else:
                name = entry.get("name")
            if not isinstance(name, str) or name not in self._allowed_tools or name in seen:
                raise AppError("UNEXPECTED_TOOL")
            seen.add(name)

    def _proxy_upstream(self, payload: dict[str, Any], incoming_headers: Any) -> tuple[str, bytes]:
        model = self._model
        assert isinstance(model, (DeepSeekModel, OpenAIModel))
        if payload.get("model") != model.name:
            raise AppError("DENIED")
        remaining = (
            max(0.05, self._deadline - monotonic()) if self._deadline is not None else self._timeout
        )
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "Accept": incoming_headers.get("Accept") or "application/json",
        }
        if isinstance(model, OpenAIModel):
            if model.api_key:
                headers["Authorization"] = "Bearer " + model.api_key
        else:
            if not model.api_key.strip():
                raise AppError("NOT_CONFIGURED")
            headers["x-api-key"] = model.api_key
            headers["anthropic-version"] = "2023-06-01"
            beta = incoming_headers.get("anthropic-beta")
            if isinstance(beta, str) and beta:
                headers["anthropic-beta"] = beta
        conn_cls = HTTPSConnection if model._secure else HTTPConnection
        conn = conn_cls(model._host, model._port, timeout=remaining)
        try:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            conn.request("POST", model._path, body=body, headers=headers)
            with conn.getresponse() as resp:
                if 300 <= resp.status < 400:
                    raise AppError("MODEL_UNAVAILABLE", "Redirect refused")
                raw = resp.read(_MAX_UPSTREAM_RESPONSE + 1)
                if len(raw) > _MAX_UPSTREAM_RESPONSE:
                    raise AppError("INVALID_OUTPUT")
                if resp.status < 200 or resp.status >= 300:
                    raise AppError("MODEL_UNAVAILABLE", f"HTTP {resp.status}")
                ctype = resp.headers.get("Content-Type") or "application/json"
                return ctype, raw
        except AppError:
            raise
        except TimeoutError:
            raise AppError("ABORTED") from None
        except (OSError, HTTPException, IncompleteRead):
            raise AppError("MODEL_UNAVAILABLE") from None
        finally:
            conn.close()

    def close(self) -> None:
        self._abort.set()
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=5.0)
            self._thread = None

    def __enter__(self) -> DSHBridgeServer:
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()
