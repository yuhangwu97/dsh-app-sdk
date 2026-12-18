"""Unit tests for in-process runtime: Principal, AppError, BusinessTool, Models, and Agent."""

from __future__ import annotations

import asyncio
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from dsh_app_sdk import (
    AgentResult,
    AppError,
    DeepSeekModel,
    OpenAIModel,
    Principal,
    ScriptedModel,
    ToolContext,
    create_agent,
    identity,
    skill,
    tool,
)


class IdentityAndErrorTests(unittest.TestCase):
    def test_identity_validates_and_rejects_blank(self) -> None:
        p = identity(Principal("acme", "alice"))
        self.assertEqual(p, Principal(tenant="acme", user="alice"))
        self.assertEqual(identity({"tenant": "acme", "user": "bob"}), Principal("acme", "bob"))

        for bad in (
            None,
            Principal("", "alice"),
            Principal("   ", "alice"),
            Principal("acme", ""),
            Principal("acme", "\t\n"),
            {"tenant": "acme"},
            {"tenant": "acme", "user": "alice", "extra": "x"},
            {"tenant": 123, "user": "alice"},
        ):
            with self.assertRaises(AppError) as ctx:
                identity(bad)  # type: ignore[arg-type]
            self.assertEqual(ctx.exception.code, "DENIED")

    def test_app_error_codes_and_formatting(self) -> None:
        for code in (
            "INVALID_INPUT",
            "INVALID_OUTPUT",
            "DENIED",
            "TOOL_FAILED",
            "MODEL_UNAVAILABLE",
            "MODEL_LIMIT",
            "MISSING_RECEIPT",
            "INSUFFICIENT_EVIDENCE",
            "ABORTED",
            "RUNTIME_FAILED",
            "REVISION_CONFLICT",
        ):
            err = AppError(code)  # type: ignore[arg-type]
            self.assertEqual(err.code, code)
            self.assertEqual(str(err), code)
        detailed = AppError("DENIED", "lookup")
        self.assertEqual(str(detailed), "DENIED · lookup")
        with self.assertRaises(ValueError):
            AppError("NOT_A_REAL_CODE")  # type: ignore[arg-type]


class BusinessToolTests(unittest.TestCase):
    def test_schema_validation_bounds_and_restrictions(self) -> None:
        noop_auth = lambda who, data: True
        noop_exec = lambda data, ctx: {"ok": True}

        with self.assertRaises(AppError) as ctx:
            tool("1bad", "desc", {"type": "object", "properties": {}}, noop_auth, noop_exec)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Open object rejected
        with self.assertRaises(AppError) as ctx:
            tool(
                "open_obj",
                "desc",
                {"type": "object", "properties": {}, "additionalProperties": True},
                noop_auth,
                noop_exec,
            )
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Unsupported JSON Schema keywords rejected
        for kw in ("$ref", "anyOf", "oneOf", "allOf", "not"):
            with self.assertRaises(AppError) as ctx:
                tool(
                    "bad_kw",
                    "desc",
                    {"type": "object", "properties": {"a": {"type": "string", kw: []}}},
                    noop_auth,
                    noop_exec,
                )
            self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Forbidden key names rejected
        for bad_key in ("__proto__", "constructor", "prototype"):
            with self.assertRaises(AppError) as ctx:
                tool(
                    "bad_key",
                    "desc",
                    {"type": "object", "properties": {bad_key: {"type": "string"}}},
                    noop_auth,
                    noop_exec,
                )
            self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Depth 4 nested object allowed; depth 5 nested object (> MAX_SCHEMA_DEPTH) rejected
        depth4: dict[str, Any] = {"type": "string"}
        for _ in range(5):
            depth4 = {"type": "object", "properties": {"n": depth4}, "additionalProperties": False}
        tool("depth_ok", "desc", depth4, noop_auth, noop_exec)

        depth5 = {"type": "object", "properties": {"n": depth4}, "additionalProperties": False}
        with self.assertRaises(AppError) as ctx:
            tool("too_deep", "desc", depth5, noop_auth, noop_exec)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # > 32 keys rejected
        too_many = {f"k{i}": {"type": "string"} for i in range(33)}
        with self.assertRaises(AppError) as ctx:
            tool("too_wide", "desc", {"type": "object", "properties": too_many}, noop_auth, noop_exec)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Circular schema rejected
        cyclic: dict[str, Any] = {"type": "object", "properties": {}, "additionalProperties": False}
        cyclic["properties"]["self"] = cyclic
        with self.assertRaises(AppError) as ctx:
            tool("cyclic", "desc", cyclic, noop_auth, noop_exec)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

    def test_sync_and_async_tool_invoke_toctou_output_cap_and_zero_leakage(self) -> None:
        alice = Principal("acme", "alice")
        nested_schema = {
            "type": "object",
            "properties": {
                "id": {"type": "string", "minLength": 1},
                "count": {"type": "integer", "minimum": 1},
                "tags": {"type": "array", "items": {"type": "string"}},
                "meta": {
                    "type": "object",
                    "properties": {"priority": {"type": "string", "enum": ["low", "high"]}},
                    "required": ["priority"],
                    "additionalProperties": False,
                },
            },
            "required": ["id", "count"],
            "additionalProperties": False,
        }
        t = tool(
            name="create_ticket",
            description="Create a ticket",
            input_schema=nested_schema,
            output_schema={
                "type": "object",
                "properties": {"id": {"type": "string"}, "user": {"type": "string"}},
                "required": ["id", "user"],
                "additionalProperties": False,
            },
            authorize=lambda who, data: who.tenant == "acme" and data["count"] <= 10,
            execute=lambda data, ctx: {"id": data["id"], "user": ctx.principal.user},
        )
        out = t.invoke(
            {"id": "T1", "count": 2, "tags": ["urgent"], "meta": {"priority": "high"}},
            alice,
        )
        self.assertEqual(json.loads(out), {"id": "T1", "user": "alice"})

        # Strict unknown keys & bool-as-int rejected
        with self.assertRaises(AppError) as ctx:
            t.invoke({"id": "T1", "count": 2, "unknown": 1}, alice)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")
        with self.assertRaises(AppError) as ctx:
            t.invoke({"id": "T1", "count": True}, alice)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Unauthorized rejected
        with self.assertRaises(AppError) as ctx:
            t.invoke({"id": "T1", "count": 50}, alice)
        self.assertEqual(ctx.exception.code, "DENIED")

        # TOCTOU check_access runs BEFORE and AFTER execute
        checks: list[str] = []
        revoke_after = {"flag": False}

        def check_access() -> None:
            checks.append("check")
            if revoke_after["flag"]:
                raise AppError("DENIED")

        def exec_then_revoke(data: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
            checks.append("exec")
            revoke_after["flag"] = True
            return {"id": data["id"], "user": ctx.principal.user}

        revoked_tool = tool(
            name="revoked_tool",
            description="Checks TOCTOU",
            input_schema={"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
            authorize=lambda who, data: True,
            execute=exec_then_revoke,
        )
        with self.assertRaises(AppError) as ctx:
            revoked_tool.invoke({"id": "X"}, ToolContext(principal=alice, check_access=check_access))
        self.assertEqual(ctx.exception.code, "DENIED")
        self.assertEqual(checks, ["check", "exec", "check"])

        # 64KB output cap enforced
        big_tool = tool(
            name="big_output",
            description="Too large",
            input_schema={"type": "object", "properties": {}},
            authorize=lambda who, data: True,
            execute=lambda data, ctx: {"blob": "x" * 65_000},
        )
        with self.assertRaises(AppError) as ctx:
            big_tool.invoke({}, alice)
        self.assertEqual(ctx.exception.code, "INVALID_OUTPUT")

        # Zero error detail leakage from handler exceptions
        leaky_tool = tool(
            name="leaky",
            description="Throws secret",
            input_schema={"type": "object", "properties": {}},
            authorize=lambda who, data: True,
            execute=lambda data, ctx: (_ for _ in ()).throw(RuntimeError("SECRET_DB_PASSWORD=12345")),
        )
        with self.assertRaises(AppError) as ctx:
            leaky_tool.invoke({}, alice)
        self.assertEqual(ctx.exception.code, "TOOL_FAILED")
        self.assertNotIn("SECRET_DB_PASSWORD", str(ctx.exception))

        # Async authorize & execute via both ainvoke and invoke
        async def async_auth(who: Principal, data: dict[str, Any]) -> bool:
            await asyncio.sleep(0)
            return who.user == "alice"

        async def async_exec(data: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
            await asyncio.sleep(0)
            return {"echo": data["msg"]}

        atool = tool(
            name="async_echo",
            description="Async echo",
            input_schema={"type": "object", "properties": {"msg": {"type": "string"}}, "required": ["msg"]},
            authorize=async_auth,
            execute=async_exec,
        )
        self.assertEqual(json.loads(atool.invoke({"msg": "hi"}, alice)), {"echo": "hi"})
        self.assertEqual(
            json.loads(asyncio.run(atool.ainvoke({"msg": "async"}, alice))),
            {"echo": "async"},
        )


class ModelAndAgentTests(unittest.TestCase):
    def test_openai_model_enforces_https_and_limits(self) -> None:
        with self.assertRaises(AppError) as ctx:
            OpenAIModel("http://example.com/v1", "gpt-4o", api_key="sk-test")
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        with self.assertRaises(AppError) as ctx:
            OpenAIModel("https://example.com/v1", "gpt-4o", api_key=None)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        with self.assertRaises(AppError) as ctx:
            OpenAIModel("https://example.com/v1", "gpt-4o", api_key="sk-test", context_window=100, max_tokens=200)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Loopback HTTP without API key is allowed
        local = OpenAIModel("http://127.0.0.1:8080/v1", "local-llm")
        self.assertEqual(local.context_window, 32768)
        self.assertEqual(local.max_tokens, 4096)

    def test_agent_run_and_arun_loop_allowlist_receipts_and_limits(self) -> None:
        alice = Principal("acme", "alice")
        seen_prompts: list[str] = []

        lookup = tool(
            name="lookup",
            description="Lookup order",
            input_schema={"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
            authorize=lambda who, data: who.tenant == "acme",
            execute=lambda data, ctx: {"order": data["id"], "status": "ok"},
        )

        def script_fn(messages: list[dict[str, Any]], step: int) -> Any:
            if step == 0:
                seen_prompts.append(messages[0]["content"])
                return {"tool": "lookup", "args": {"id": "A41"}}
            return "Order A41 is ok."

        my_skill = skill("orders", "Check orders", "Always inspect order status.")
        agent = create_agent(
            tools=[lookup],
            model=ScriptedModel(script_fn),
            required_tools=["lookup"],
            skills=[my_skill],
            max_model_calls=4,
        )

        res = agent.run("Check A41", alice)
        self.assertIsInstance(res, AgentResult)
        self.assertEqual(res.text, "Order A41 is ok.")
        self.assertEqual(res.receipts, ["lookup"])
        self.assertEqual(res.executed_tools, ["lookup"])
        self.assertEqual(res.model_calls, 2)
        self.assertEqual(res.usage, {"inputTokens": 20, "outputTokens": 10, "totalTokens": 30, "cacheReadTokens": None})
        self.assertIn("Apply these host-selected Agent Skills", seen_prompts[0])

        # Async run works identically
        ares = asyncio.run(agent.arun("Check A41", alice))
        self.assertEqual(ares.text, "Order A41 is ok.")
        self.assertEqual(ares.receipts, ["lookup"])

        # Missing required receipt -> MISSING_RECEIPT
        no_tool_agent = create_agent(
            tools=[lookup],
            model=ScriptedModel("Skipped tool."),
            required_tools=["lookup"],
        )
        with self.assertRaises(AppError) as ctx:
            no_tool_agent.run("Check A41", alice)
        self.assertEqual(ctx.exception.code, "MISSING_RECEIPT")

        # Unknown tool in allowlist -> DENIED
        rogue_agent = create_agent(
            tools=[lookup],
            model=ScriptedModel({"tool": "delete_all", "args": {}}, "done"),
        )
        with self.assertRaises(AppError) as ctx:
            rogue_agent.run("Check A41", alice)
        self.assertEqual(ctx.exception.code, "DENIED")

        # Exceeding max_model_calls -> MODEL_LIMIT
        loop_agent = create_agent(
            tools=[lookup],
            model=ScriptedModel(
                {"tool": "lookup", "args": {"id": "1"}},
                {"tool": "lookup", "args": {"id": "2"}},
                "never reached",
            ),
            max_model_calls=2,
        )
        with self.assertRaises(AppError) as ctx:
            loop_agent.run("Loop", alice)
        self.assertEqual(ctx.exception.code, "MODEL_LIMIT")

        # Slash command rejected
        with self.assertRaises(AppError) as ctx:
            agent.run("  /system", alice)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Cancellation -> ABORTED
        with self.assertRaises(AppError) as ctx:
            agent.run("Check A41", alice, cancelled=lambda: True)
        self.assertEqual(ctx.exception.code, "ABORTED")

    def test_openai_and_deepseek_loopback_http_roundtrip(self) -> None:
        alice = Principal("acme", "alice")
        calls = {"oai": 0, "ds": 0}
        seen_headers: list[dict[str, str]] = []

        class _MockModelHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = json.loads(self.rfile.read(length).decode("utf-8"))
                seen_headers.append(dict(self.headers.items()))
                if self.path == "/v1/chat/completions":
                    calls["oai"] += 1
                    if calls["oai"] == 1:
                        body = {
                            "choices": [
                                {
                                    "message": {
                                        "content": "",
                                        "tool_calls": [
                                            {
                                                "id": "tc_1",
                                                "type": "function",
                                                "function": {"name": "ping", "arguments": '{"x":"ok"}'},
                                            }
                                        ],
                                    },
                                    "finish_reason": "tool_calls",
                                }
                            ],
                            "usage": {"prompt_tokens": 12, "completion_tokens": 4, "total_tokens": 16},
                        }
                    else:
                        body = {
                            "choices": [{"message": {"content": "pong:ok"}, "finish_reason": "stop"}],
                            "usage": {"prompt_tokens": 20, "completion_tokens": 6, "total_tokens": 26},
                        }
                elif self.path == "/anthropic/v1/messages":
                    calls["ds"] += 1
                    if calls["ds"] == 1:
                        body = {
                            "content": [{"type": "tool_use", "id": "tu_1", "name": "ping", "input": {"x": "ds"}}],
                            "stop_reason": "tool_use",
                            "usage": {"input_tokens": 10, "output_tokens": 3, "cache_read_input_tokens": 2},
                        }
                    else:
                        body = {
                            "content": [{"type": "text", "text": "pong:ds"}],
                            "stop_reason": "end_turn",
                            "usage": {"input_tokens": 15, "output_tokens": 5, "cache_read_input_tokens": 4},
                        }
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                encoded = json.dumps(body).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

        server = ThreadingHTTPServer(("127.0.0.1", 0), _MockModelHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            ping = tool(
                name="ping",
                description="Ping",
                input_schema={"type": "object", "properties": {"x": {"type": "string"}}, "required": ["x"]},
                authorize=lambda who, data: True,
                execute=lambda data, ctx: {"pong": data["x"]},
            )
            oai_agent = create_agent(
                tools=[ping],
                model=OpenAIModel(f"http://127.0.0.1:{port}/v1", "mock-oai", api_key="k-oai"),
            )
            res_oai = oai_agent.run("say ping", alice)
            self.assertEqual(res_oai.text, "pong:ok")
            self.assertEqual(res_oai.receipts, ["ping"])
            self.assertEqual(res_oai.usage["totalTokens"], 42)  # type: ignore[index]

            ds_agent = create_agent(
                tools=[ping],
                model=DeepSeekModel(
                    api_key="k-ds",
                    name="deepseek-v4-flash",
                    base_url=f"http://127.0.0.1:{port}/anthropic",
                ),
            )
            res_ds = asyncio.run(ds_agent.arun("say ping", alice))
            self.assertEqual(res_ds.text, "pong:ds")
            self.assertEqual(res_ds.receipts, ["ping"])
            self.assertEqual(res_ds.usage["cacheReadTokens"], 6)  # type: ignore[index]
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
