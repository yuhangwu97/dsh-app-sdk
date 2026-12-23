import asyncio
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from dsh_app_sdk import AsyncDshClient, ClientError, GatewayError, SyncConflictError

RUN = {
    "text": "签收后 7 天",
    "receipts": ["lookup"],
    "executedTools": ["lookup"],
    "modelCalls": 2,
    "usage": {
        "inputTokens": 12,
        "outputTokens": 4,
        "totalTokens": 16,
        "cacheReadTokens": 2,
    },
}
CITE = {"id": "returns#p1", "revision": "1"}
PROGRESS = b'event: status\r\ndata: {"status":"processing"}\r\n\r\n'
BEAT = b"event: heartbeat\ndata: {}\n\n"
SSE = "text/event-stream; charset=utf-8"


def encode(value):
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


class AsyncHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def _respond(self, method, parsed_body):
        fixture = self.server.fixture
        fixture.calls.append((method, self.path, self.headers, parsed_body))
        if fixture.on_request is not None:
            fixture.on_request(self, method, parsed_body)
            return
        self.send_response(fixture.status)
        self.send_header("Content-Type", fixture.media)
        self.send_header("Connection", "close")
        resp_req_id = fixture.response_request_id
        if resp_req_id is None and "X-Request-Id" in self.headers:
            resp_req_id = self.headers["X-Request-Id"]
        if resp_req_id is not None:
            self.send_header("X-Request-Id", resp_req_id)
        if 300 <= fixture.status < 400:
            self.send_header("Location", fixture.url + "/redirect")
        if fixture.chunked:
            self.send_header("Transfer-Encoding", "chunked")
        else:
            self.send_header("Content-Length", str(len(fixture.body)))
        self.end_headers()
        try:
            if fixture.delay:
                time.sleep(fixture.delay)
            if fixture.chunked:
                for i in range(0, len(fixture.body), 7):
                    piece = fixture.body[i:i + 7]
                    self.wfile.write(b"%x\r\n" % len(piece) + piece + b"\r\n")
                self.wfile.write(b"0\r\n\r\n")
            else:
                self.wfile.write(fixture.body)
        except OSError:
            pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        self._respond("POST", json.loads(body))

    def do_GET(self):
        self._respond("GET", None)


class AsyncDshClientTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), AsyncHandler)
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/api"
        thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)

    def setUp(self):
        self.server.fixture = self
        self.calls = []
        self.media = "application/json"
        self.body = encode(RUN)
        self.status = 200
        self.chunked = False
        self.delay = 0
        self.response_request_id = None
        self.on_request = None

    async def test_all_endpoints_json_and_sse_async_and_sync_callbacks(self):
        async with AsyncDshClient(self.url + "/", "private-session") as client:
            for name, args, expected_body, result in (
                ("run", ("订单",), {"input": "订单"}, RUN),
                ("team", ("delivery",), {"input": "delivery"}, dict(RUN, usage=None)),
                ("chat", ("case", "问"), {"thread": "case", "input": "问"}, RUN),
                ("search", ("q",), {"query": "q", "limit": 5}, [dict(CITE, text="7 days")]),
                ("ask", ("q", "why"), {"query": "q", "question": "why"},
                 {"answer": "7 天", "citations": [CITE]}),
            ):
                for mode in ("json", "sync_cb", "async_cb"):
                    with self.subTest(name=name, mode=mode):
                        events = []
                        stream = mode != "json"
                        self.chunked = stream
                        self.media = SSE if stream else "application/json"
                        self.body = encode(result)
                        if stream:
                            self.body = (
                                b"\xef\xbb\xbf" + PROGRESS + b": ping\n\n" + BEAT
                                + b"event: response\ndata: " + self.body + b"\n\n"
                            )

                        async def async_cb(ev):
                            await asyncio.sleep(0)
                            events.append(ev)

                        kwargs = {}
                        if mode == "sync_cb":
                            kwargs["on_event"] = events.append
                        elif mode == "async_cb":
                            kwargs["on_event"] = async_cb

                        value = await getattr(client, name)(*args, request_id="async-1", **kwargs)
                        self.assertEqual(value, result)
                        self.assertEqual(client.last_request_id, "async-1")
                        self.assertEqual(events, ["processing", "heartbeat"] if stream else [])
                        method, path, headers, sent = self.calls[-1]
                        self.assertEqual((method, path, sent), ("POST", "/api/v1/" + name, expected_body))
                        self.assertEqual(headers["Authorization"], "Bearer private-session")
                        self.assertEqual(headers["X-Request-Id"], "async-1")

    async def test_sync_and_partial_conflict_receipts(self):
        changes = [
            {"op": "upsert", "id": "a", "markdown": "alpha"},
            {"op": "upsert", "id": "b", "markdown": "beta", "expectedRevision": "r1"},
        ]
        report = {
            "dryRun": False, "created": 1, "updated": 1, "unchanged": 0, "removed": 0,
            "results": [
                {"id": "a", "status": "created", "revision": "r10"},
                {"id": "b", "status": "updated", "revision": "r2"},
            ],
        }
        async with AsyncDshClient(self.url, "private-session") as client:
            self.body = encode(report)
            self.assertEqual(await client.sync(changes), report)
            self.assertEqual(self.calls[-1][3], {"changes": changes, "dryRun": False})

            # 409 partial receipts over JSON
            self.status = 409
            self.response_request_id = "sync-conflict-1"
            self.body = encode({
                "error": {
                    "code": "REVISION_CONFLICT",
                    "completed": [{"id": "a", "status": "created", "revision": "r10"}],
                }
            })
            with self.assertRaises(SyncConflictError) as caught:
                await client.sync(changes, report_partial=True, request_id="sync-conflict-1")
            self.assertIsInstance(caught.exception, GatewayError)
            self.assertEqual(caught.exception.status, 409)
            self.assertEqual(caught.exception.request_id, "sync-conflict-1")
            self.assertEqual(
                caught.exception.completed,
                ({"id": "a", "status": "created", "revision": "r10"},),
            )

            # SSE conflict receipt (HTTP 200)
            self.status = 200
            self.media = SSE
            self.chunked = True
            self.response_request_id = "sync-conflict-sse"
            self.body = (
                PROGRESS
                + b"event: error\ndata: "
                + encode({"error": {"code": "REVISION_CONFLICT", "completed": []}})
                + b"\n\n"
            )
            seen = []
            with self.assertRaises(SyncConflictError) as caught:
                await client.sync(changes, report_partial=True, on_event=seen.append)
            self.assertEqual(seen, ["processing"])
            self.assertEqual(caught.exception.status, 200)
            self.assertEqual(caught.exception.completed, ())
            self.assertEqual(caught.exception.request_id, "sync-conflict-sse")

    async def test_healthz_readyz_and_metrics(self):
        async with AsyncDshClient(self.url, "private-session") as client:
            self.body = encode({"status": "ok"})
            self.assertTrue(await client.healthz(request_id="h-1"))
            self.assertEqual(client.last_request_id, "h-1")
            self.assertNotIn("Authorization", self.calls[-1][2])

            self.status = 503
            self.body = encode({"status": "unhealthy"})
            self.assertFalse(await client.healthz())

            self.status = 200
            self.body = encode({"status": "ready"})
            self.assertTrue(await client.readyz())

            self.status = 503
            self.body = encode({"status": "not_ready"})
            self.assertFalse(await client.readyz())

            prom = "# TYPE dsh_requests counter\ndsh_requests 9\n"
            self.status = 200
            self.media = "text/plain; version=0.0.4; charset=utf-8"
            self.body = prom.encode("utf-8")
            self.assertEqual(await client.metrics("scrape-tok", request_id="m-1"), prom)
            self.assertEqual(self.calls[-1][2]["Authorization"], "Bearer scrape-tok")
            self.assertEqual(client.last_request_id, "m-1")

            self.media = "application/json"
            self.status = 403
            self.body = encode({"error": {"code": "DENIED"}})
            with self.assertRaises(ClientError) as caught:
                await client.metrics("wrong")
            self.assertEqual((caught.exception.status, caught.exception.code), (403, "DENIED"))

    async def test_concurrent_request_id_isolation(self):
        def handle(handler, method, body):
            req_id = handler.headers["X-Request-Id"]
            time.sleep(0.03 if req_id == "req-slow" else 0.0)
            payload = encode(RUN)
            handler.send_response(200)
            handler.send_header("Content-Type", "application/json")
            handler.send_header("X-Request-Id", req_id)
            handler.send_header("Content-Length", str(len(payload)))
            handler.end_headers()
            handler.wfile.write(payload)

        self.on_request = handle
        async with AsyncDshClient(self.url, "private-session") as client:
            async def call(req_id):
                await client.run("hi", request_id=req_id)
                return client.last_request_id

            first, second = await asyncio.gather(call("req-slow"), call("req-fast"))
            self.assertEqual((first, second), ("req-slow", "req-fast"))

    async def test_terminal_frame_tail_and_processing_parity(self):
        self.media = SSE
        self.chunked = True
        response = b"event: response\ndata: " + encode(RUN) + b"\n\n"
        ok = PROGRESS + response
        cases = [
            ("valid single response", ok, None, ["processing"]),
            ("trailing blank lines and comment", ok + b"\n\n: note\n", None, ["processing"]),
            ("comment before status", b": note\n" + ok, None, ["processing"]),
            ("status with extra private field",
             b'event: status\ndata: {"status":"processing","draft":"private"}\n\n' + response,
             None, ["processing"]),
            ("multiline response data",
             PROGRESS + b"event: response\ndata: "
             + encode(RUN).replace(b",", b",\ndata: ", 1) + b"\n\n",
             None, ["processing"]),
            ("heartbeat between frames", PROGRESS + BEAT + response, None, ["processing", "heartbeat"]),
            ("extra frame after response", ok + BEAT, "INVALID_RESPONSE", ["processing"]),
            ("extra response after response", ok + response, "INVALID_RESPONSE", ["processing"]),
            ("error after response", ok + b'event: error\ndata: {"error":{"code":"DENIED"}}\n\n',
             "INVALID_RESPONSE", ["processing"]),
            ("unterminated tail after response", ok + b"partial", "INVALID_RESPONSE", ["processing"]),
            ("unterminated comment after response", ok + b": note", "INVALID_RESPONSE", ["processing"]),
            ("unterminated response frame",
             PROGRESS + b"event: response\ndata: " + encode(RUN) + b"\n",
             "INCOMPLETE_STREAM", ["processing"]),
            ("missing processing frame", response, "INVALID_RESPONSE", []),
            ("heartbeat before processing", BEAT + ok, "INVALID_RESPONSE", []),
            ("error before processing",
             b'event: error\ndata: {"error":{"code":"DENIED"}}\n\n', "INVALID_RESPONSE", []),
            ("unknown event before processing", b"event: token\ndata: private\n\n", "INVALID_RESPONSE", []),
            ("second status frame", PROGRESS + PROGRESS + response, "INVALID_RESPONSE", ["processing"]),
            ("status without processing", b'event: status\ndata: {"status":"done"}\n\n',
             "INVALID_RESPONSE", []),
            ("heartbeat with extra field",
             PROGRESS + b'event: heartbeat\ndata: {"private":1}\n\n', "INVALID_RESPONSE", ["processing"]),
            ("unknown field",
             PROGRESS + b"id: 1\nevent: response\ndata: " + encode(RUN) + b"\n\n",
             "INVALID_RESPONSE", ["processing"]),
            ("duplicate event field",
             PROGRESS + b"event: heartbeat\nevent: heartbeat\ndata: {}\n\n",
             "INVALID_RESPONSE", ["processing"]),
            ("data without event", PROGRESS + b"data: {}\n\n", "INVALID_RESPONSE", ["processing"]),
            ("event without data", PROGRESS + b"event: heartbeat\n\n", "INVALID_RESPONSE", ["processing"]),
            ("empty stream", b"", "INCOMPLETE_STREAM", []),
            ("status only", PROGRESS, "INCOMPLETE_STREAM", ["processing"]),
            ("terminal error",
             PROGRESS + b'event: error\ndata: {"error":{"code":"DENIED","message":"private"}}\n\n',
             "DENIED", ["processing"]),
            ("terminal error ignores tail",
             PROGRESS + b'event: error\ndata: {"error":{"code":"DENIED"}}\n\npartial',
             "DENIED", ["processing"]),
            ("malformed terminal error", PROGRESS + b"event: error\ndata: not-json\n\n",
             "INVALID_RESPONSE", ["processing"]),
            ("unknown event after processing", PROGRESS + b"event: token\ndata: private\n\n",
             "INVALID_RESPONSE", ["processing"]),
        ]
        async with AsyncDshClient(self.url + "/", "private-session") as client:
            for name, body, code, expected_events in cases:
                with self.subTest(name=name):
                    self.body = body
                    events = []
                    if code is None:
                        self.assertEqual(await client.run("x", on_event=events.append), RUN)
                    else:
                        with self.assertRaises(ClientError) as caught:
                            await client.run("x", on_event=events.append)
                        self.assertEqual((caught.exception.status, caught.exception.code), (200, code))
                        self.assertNotIn("private", str(caught.exception))
                    self.assertEqual(events, expected_events)

    async def test_clean_cancellation_during_sse_stream(self):
        started = threading.Event()
        release = threading.Event()

        def handle(handler, method, body):
            handler.send_response(200)
            handler.send_header("Content-Type", SSE)
            handler.send_header("Transfer-Encoding", "chunked")
            handler.end_headers()
            try:
                chunk = PROGRESS
                handler.wfile.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
                handler.wfile.flush()
                started.set()
                release.wait(timeout=2.0)
            except OSError:
                pass

        self.on_request = handle
        seen = []
        event_arrived = asyncio.Event()

        async def on_event(ev):
            seen.append(ev)
            event_arrived.set()

        try:
            async with AsyncDshClient(self.url, "private-session", timeout=5.0) as client:
                task = asyncio.create_task(client.run("slow", on_event=on_event))
                await asyncio.wait_for(event_arrived.wait(), timeout=2.0)
                t0 = time.monotonic()
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                elapsed = time.monotonic() - t0
                self.assertLess(elapsed, 0.5)
                self.assertEqual(seen, ["processing"])
                self.assertEqual(len(client._active_writers), 0)
        finally:
            release.set()

    async def test_closed_client_redirects_timeouts_and_size_limits(self):
        client = AsyncDshClient(self.url, "private-session", timeout=0.1, max_response_bytes=75)
        self.assertNotIn("private-session", repr(client))

        # Size limit (content-length, chunked, SSE)
        with self.assertRaises(ClientError) as caught:
            await client.run("x")
        self.assertEqual((caught.exception.status, caught.exception.code), (200, "RESPONSE_TOO_LARGE"))

        self.chunked = True
        with self.assertRaises(ClientError) as caught:
            await client.run("x")
        self.assertEqual((caught.exception.status, caught.exception.code), (200, "RESPONSE_TOO_LARGE"))

        self.media, self.body = SSE, PROGRESS + BEAT * 4
        with self.assertRaises(ClientError) as caught:
            await client.run("x", on_event=lambda _: None)
        self.assertEqual((caught.exception.status, caught.exception.code), (200, "RESPONSE_TOO_LARGE"))

        # Redirect refused
        self.status = 307
        self.chunked = False
        self.media, self.body = "application/json", b"{}"
        with self.assertRaises(ClientError) as caught:
            await client.run("x")
        self.assertEqual((caught.exception.status, caught.exception.code), (307, "REDIRECT_REFUSED"))

        # Timeout
        self.status = 200
        self.body = b"{}"
        self.delay = 0.4
        with self.assertRaises(ClientError) as caught:
            await client.run("x")
        self.assertEqual(caught.exception.code, "TIMEOUT")

        # Cannot pass both on_status and on_event
        with self.assertRaises(ValueError):
            await client.run("x", on_status=lambda _: None, on_event=lambda _: None)

        # Invalid request_id and metrics token rejected before dispatch
        with self.assertRaises(ValueError):
            await client.run("x", request_id="bad id")
        with self.assertRaises(ValueError):
            await client.metrics("bad token")

        # Incomplete SSE stream
        self.delay = 0
        self.media = SSE
        self.body = PROGRESS
        with self.assertRaises(ClientError) as caught:
            await client.run("x", on_status=lambda _: None)
        self.assertEqual((caught.exception.status, caught.exception.code), (200, "INCOMPLETE_STREAM"))

        # Rejects calls after aclose()
        await client.aclose()
        with self.assertRaises(RuntimeError):
            await client.run("x")


if __name__ == "__main__":
    unittest.main()
