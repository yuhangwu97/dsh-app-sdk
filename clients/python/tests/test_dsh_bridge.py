"""Unit tests for the local DSH loopback bridge (host-child secret & tool isolation)."""

from __future__ import annotations

import json
import threading
import unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlsplit

from dsh_app_sdk import (
    AppError,
    DSHBridgeServer,
    DeepSeekModel,
    OpenAIModel,
    Principal,
    ScriptedModel,
    tool,
)


def _post(url: str, path: str, body: dict[str, Any], headers: dict[str, str]) -> tuple[int, str, bytes]:
    parsed = urlsplit(url)
    conn = HTTPConnection(parsed.hostname or "127.0.0.1", parsed.port or 80, timeout=5.0)
    try:
        raw = json.dumps(body).encode("utf-8")
        hdrs = {"Content-Type": "application/json", **headers}
        conn.request("POST", path, body=raw, headers=hdrs)
        with conn.getresponse() as resp:
            return resp.status, resp.headers.get("Content-Type", ""), resp.read()
    finally:
        conn.close()


class DSHBridgeTests(unittest.TestCase):
    def test_invoke_and_scripted_model_sse_isolation(self) -> None:
        alice = Principal("acme", "alice")
        lookup = tool(
            name="lookup_order",
            description="Lookup order",
            input_schema={"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
            authorize=lambda who, data: who.tenant == "acme" and data["id"] == "A41",
            execute=lambda data, ctx: {"order": data["id"], "owner": ctx.principal.user},
        )
        model = ScriptedModel({"tool": "lookup_order", "args": {"id": "A41"}}, "Done!")

        with DSHBridgeServer([lookup], model, alice, max_model_calls=2) as bridge:
            env = bridge.child_env()
            self.assertEqual(env["APP_BRIDGE"], bridge.url)
            self.assertEqual(env["APP_TOKEN"], bridge.tool_token)
            self.assertEqual(env["APP_MODEL_TOKEN"], bridge.model_token)
            self.assertEqual(env["DEEPSEEK_API_KEY"], bridge.model_token)
            self.assertNotEqual(bridge.tool_token, bridge.model_token)

            patch = bridge.patch_config("/tmp/bridge.js")
            disabled_ids = [entry["id"] for entry in patch if entry.get("disabled") is True]
            self.assertIn("persistent-bash", disabled_ids)
            self.assertIn("tool-fs", disabled_ids)

            # Wrong bearer token -> 403
            status, _, _ = _post(
                bridge.url,
                "/invoke",
                {"name": "lookup_order", "args": {"id": "A41"}},
                {"Authorization": "Bearer wrong-token"},
            )
            self.assertEqual(status, 403)

            # Valid /invoke dispatches directly into Python tool.invoke
            status, ctype, raw = _post(
                bridge.url,
                "/invoke",
                {"name": "lookup_order", "args": {"id": "A41"}},
                {"Authorization": "Bearer " + bridge.tool_token},
            )
            self.assertEqual(status, 200)
            self.assertEqual(ctype, "application/json")
            self.assertEqual(json.loads(raw.decode("utf-8")), {"order": "A41", "owner": "alice"})
            self.assertEqual(bridge.receipts, ["lookup_order"])

            # Scripted /v1/messages returns Anthropic SSE frames
            status, ctype, raw = _post(
                bridge.url,
                "/v1/messages",
                {"model": "deepseek-v4-flash", "tools": [{"name": "lookup_order"}], "messages": []},
                {"x-api-key": bridge.model_token},
            )
            self.assertEqual(status, 200)
            self.assertEqual(ctype, "text/event-stream")
            text = raw.decode("utf-8")
            self.assertIn("event: message_start", text)
            self.assertIn('"name": "lookup_order"', text)
            self.assertEqual(bridge.model_calls, 1)

            # Second call succeeds; third hits MODEL_LIMIT
            status2, _, raw2 = _post(
                bridge.url,
                "/v1/messages",
                {"model": "deepseek-v4-flash", "tools": [{"name": "lookup_order"}], "messages": []},
                {"x-api-key": bridge.model_token},
            )
            self.assertEqual(status2, 200)
            self.assertIn("Done!", raw2.decode("utf-8"))

            status3, _, _ = _post(
                bridge.url,
                "/v1/messages",
                {"model": "deepseek-v4-flash", "tools": [{"name": "lookup_order"}], "messages": []},
                {"x-api-key": bridge.model_token},
            )
            self.assertEqual(status3, 400)
            self.assertIsNotNone(bridge.failure)
            self.assertEqual(bridge.failure.code, "MODEL_LIMIT")  # type: ignore[union-attr]

    def test_model_proxy_keeps_real_api_key_in_python_and_rejects_unexpected_tools(self) -> None:
        alice = Principal("acme", "alice")
        real_secret = "sk-real-server-secret-never-sent-to-child"
        upstream_seen: list[dict[str, str]] = []

        class _UpstreamHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length)
                upstream_seen.append(dict(self.headers.items()))
                out = json.dumps(
                    {"choices": [{"message": {"content": "proxied-ok"}, "finish_reason": "stop"}]}
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

        upstream = ThreadingHTTPServer(("127.0.0.1", 0), _UpstreamHandler)
        thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        thread.start()
        try:
            port = upstream.server_address[1]
            oai = OpenAIModel(f"http://127.0.0.1:{port}/v1", "gpt-test", api_key=real_secret)
            with DSHBridgeServer([], oai, alice) as bridge:
                env = bridge.child_env()
                for v in env.values():
                    self.assertNotIn(real_secret, v)

                # Proxy call succeeds using ephemeral model_token; upstream receives real_secret
                status, _, raw = _post(
                    bridge.url,
                    "/v1/chat/completions",
                    {"model": "gpt-test", "messages": [{"role": "user", "content": "hi"}]},
                    {"Authorization": "Bearer " + bridge.model_token},
                )
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(raw.decode("utf-8"))["choices"][0]["message"]["content"], "proxied-ok")
                self.assertEqual(upstream_seen[0].get("Authorization"), "Bearer " + real_secret)

                # Unexpected tool in payload rejected with UNEXPECTED_TOOL
                status2, _, _ = _post(
                    bridge.url,
                    "/v1/chat/completions",
                    {
                        "model": "gpt-test",
                        "tools": [{"type": "function", "function": {"name": "bash"}}],
                        "messages": [],
                    },
                    {"Authorization": "Bearer " + bridge.model_token},
                )
                self.assertEqual(status2, 400)
                self.assertEqual(bridge.failure.code, "UNEXPECTED_TOOL")  # type: ignore[union-attr]

            # DeepSeek model proxy also isolates real API key & rejects wrong model name
            ds = DeepSeekModel(api_key=real_secret, name="deepseek-v4-flash", base_url=f"http://127.0.0.1:{port}")
            with DSHBridgeServer([], ds, alice) as bridge:
                status, _, _ = _post(
                    bridge.url,
                    "/v1/messages",
                    {"model": "different-model", "messages": []},
                    {"x-api-key": bridge.model_token},
                )
                self.assertEqual(status, 400)
                self.assertEqual(bridge.failure.code, "DENIED")  # type: ignore[union-attr]
        finally:
            upstream.shutdown()
            upstream.server_close()
            thread.join(timeout=2)

    def test_invoke_toctou_denial_and_zero_leakage(self) -> None:
        alice = Principal("acme", "alice")
        revoked = {"flag": False}

        def check_access() -> None:
            if revoked["flag"]:
                raise AppError("DENIED")

        def boom(data: dict[str, Any], ctx: Any) -> dict[str, Any]:
            revoked["flag"] = True
            return {"ok": True}

        t = tool(
            name="sensitive",
            description="Sensitive",
            input_schema={"type": "object", "properties": {}},
            authorize=lambda who, data: True,
            execute=boom,
        )
        with DSHBridgeServer([t], ScriptedModel("ok"), alice, check_access=check_access) as bridge:
            status, _, raw = _post(
                bridge.url,
                "/invoke",
                {"name": "sensitive", "args": {}},
                {"Authorization": "Bearer " + bridge.tool_token},
            )
            self.assertEqual(status, 400)
            self.assertEqual(raw, b"")
            self.assertEqual(bridge.receipts, [])
            self.assertEqual(bridge.failure.code, "DENIED")  # type: ignore[union-attr]


if __name__ == "__main__":
    unittest.main()
