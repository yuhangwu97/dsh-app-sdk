import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from dsh_app_sdk import Client, ClientError

RUN = {
    "text": "签收后 7 天",
    "receipts": ["lookup"],
    "executedTools": ["lookup"],
    "modelCalls": 2,
    "usage": {
        "inputTokens": 12,
        "outputTokens": 4,
        "totalTokens": 16,
        "cacheReadTokens": None,
    },
}
CITE = {"id": "returns#p1", "revision": "1"}
PROGRESS = b'event: status\r\ndata: {"status":"processing"}\r\n\r\n'
BEAT = b"event: heartbeat\ndata: {}\n\n"
SSE = "text/event-stream; charset=utf-8"


def encode(value):
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_POST(self):
        fixture = self.server.fixture
        body = self.rfile.read(int(self.headers["Content-Length"]))
        fixture.calls.append((self.path, self.headers, json.loads(body)))
        self.send_response(fixture.status)
        self.send_header("Content-Type", fixture.media)
        self.send_header("Connection", "close")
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
                # Split fields and UTF-8 characters across arbitrary HTTP chunks.
                for i in range(0, len(fixture.body), 7):
                    piece = fixture.body[i:i + 7]
                    self.wfile.write(b"%x\r\n" % len(piece) + piece + b"\r\n")
                self.wfile.write(b"0\r\n\r\n")
            else:
                self.wfile.write(fixture.body)
        except OSError:
            pass  # The client may close early on a size limit, timeout or redirect.


class ClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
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
        self.client = Client(self.url + "/", "private-session")

    def failure(self, status, code, operation):
        with self.assertRaises(ClientError) as caught:
            operation()
        self.assertEqual((caught.exception.status, caught.exception.code), (status, code))
        self.assertNotIn("private", str(caught.exception))

    def test_all_endpoints_json_and_sse(self):
        for name, args, body, result in (
            ("run", ("订单",), {"input": "订单"}, RUN),
            ("team", ("delivery",), {"input": "delivery"}, dict(RUN, usage=None)),
            ("chat", ("case", "问"), {"thread": "case", "input": "问"}, RUN),
            ("search", ("q",), {"query": "q", "limit": 5}, [dict(CITE, text="7 days")]),
            ("ask", ("q", "why"), {"query": "q", "question": "why"},
             {"answer": "7 天", "citations": [CITE]}),
        ):
            for stream in (False, True):
                with self.subTest(name=name, stream=stream):
                    progress = []
                    self.chunked = stream
                    self.media = SSE if stream else "application/json"
                    self.body = encode(result)
                    if stream:
                        self.body = (b"\xef\xbb\xbf" + PROGRESS + b": comment\n\n" + BEAT
                                     + b"event: response\ndata: " + self.body + b"\n\n")
                    value = getattr(self.client, name)(
                        *args, on_status=progress.append if stream else None
                    )
                    self.assertEqual(value, result)
                    self.assertEqual(progress, ["processing", "heartbeat"] if stream else [])
                    path, headers, sent = self.calls[-1]
                    self.assertEqual((path, sent), ("/api/v1/" + name, body))
                    self.assertEqual(headers["Authorization"], "Bearer private-session")
                    self.assertEqual(headers["Content-Type"], "application/json")
                    self.assertEqual(headers["Accept"], self.media.split(";")[0])
        self.assertEqual(len(self.calls), 10)

    def test_sync_previews_and_applies_immutable_request_snapshot(self):
        changes = [
            {"op": "upsert", "id": "a", "markdown": "新内容"},
            {"op": "upsert", "id": "b", "markdown": "updated", "expectedRevision": "1"},
            {"op": "upsert", "id": "c", "markdown": "unchanged", "expectedRevision": "2"},
            {"op": "remove", "id": "d", "expectedRevision": "3"},
        ]
        for dry in (False, True):
            report = {
                "dryRun": dry, "created": 1, "updated": 1, "unchanged": 1, "removed": 1,
                "results": [
                    {"id": "a", "status": "created"}, {"id": "b", "status": "updated"},
                    {"id": "c", "status": "unchanged", "revision": "2"},
                    {"id": "d", "status": "removed"},
                ],
            }
            if not dry:
                report["results"][0]["revision"] = "4"
                report["results"][1]["revision"] = "5"
            self.media = "application/json"
            self.body = encode(report)
            self.assertEqual(self.client.sync(changes, dry_run=dry), report)
            self.media = SSE
            self.body = PROGRESS + b"event: response\ndata: " + self.body + b"\n\n"
            batch = [dict(row) for row in changes]
            result = self.client.sync(batch, dry_run=dry, on_status=lambda _: batch[0].update(id="changed"))
            self.assertEqual(result, report)
            self.assertEqual(batch[0]["id"], "changed")
            for path, headers, body in self.calls[-2:]:
                self.assertEqual(path, "/api/v1/sync")
                self.assertEqual(headers["Authorization"], "Bearer private-session")
                self.assertEqual(body, {"changes": changes, "dryRun": dry})

    def test_sync_input_permissions_and_preconditions(self):
        change = {"op": "upsert", "id": "doc", "markdown": "text"}
        for batch in (
            [], [change] * 101, [change, change], [dict(change, op="unknown")],
            [dict(change, readers=["any"])], [dict(change, tenant="other")],
            [dict(change, source="other")], [dict(change, markdown=" ")],
            [dict(change, id="\x00")], [dict(change, expectedRevision=None)],
            [{"op": "remove", "id": "doc"}], [dict(change, op="remove", expectedRevision="1")],
        ):
            self.failure(None, "INVALID_INPUT", lambda: self.client.sync(batch))
        self.failure(None, "INVALID_INPUT", lambda: self.client.sync([change], dry_run=1))
        with self.assertRaises(ValueError):
            Client("https://gateway.example", "demo-editor")
        self.assertEqual(self.calls, [])

    def test_sync_mismatched_reports_and_permission_denial(self):
        change = {"op": "upsert", "id": "doc", "markdown": "text"}
        row = {"id": "doc", "status": "created", "revision": "1"}
        report = {
            "dryRun": False, "created": 1, "updated": 0, "unchanged": 0, "removed": 0,
            "results": [row],
        }
        for bad in (
            {"results": [row]}, dict(report, dryRun=0), dict(report, created=True),
            dict(report, results=[]), dict(report, results=[dict(row, id="different")]),
            dict(report, results=[dict(row, revision=None)]),
            dict(report, created=0, removed=1, results=[{"id": "doc", "status": "removed"}]),
        ):
            self.body = encode(bad)
            self.failure(200, "INVALID_RESPONSE", lambda: self.client.sync([change]))
        self.status = 403
        self.body = encode({"error": {"code": "DENIED"}})
        self.failure(403, "DENIED", lambda: self.client.sync([change]))

    def test_json_failure_before_stream_and_terminal_error_with_http_200(self):
        self.status = 409
        self.body = encode({"error": {"code": "MEMORY_CONFLICT", "message": "private"}})
        progress = []
        self.failure(409, "MEMORY_CONFLICT", lambda: self.client.chat("t", "x", on_status=progress.append))
        self.assertEqual(progress, [])
        self.status, self.media = 200, SSE
        self.body = PROGRESS + b'event: error\ndata: {"error":\ndata: {"code":"DENIED"}}\n\n'
        self.failure(200, "DENIED", lambda: self.client.team("x", on_status=progress.append))
        self.assertEqual(progress, ["processing"])

    def test_partial_stream_and_invalid_event(self):
        self.media = SSE
        for suffix in (b"", b"event: response\ndata: " + encode(RUN) + b"\n"):
            self.body = PROGRESS + suffix
            self.failure(200, "INCOMPLETE_STREAM", lambda: self.client.run("x", on_status=lambda _: None))
        self.body = b"event: status\ndata: private\n\n"
        self.failure(200, "INVALID_RESPONSE", lambda: self.client.run("x", on_status=lambda _: None))
        self.assertEqual(len(self.calls), 3)

    def test_rejects_redirect_without_forwarding_the_session_or_retrying(self):
        self.status = 307
        self.failure(307, "REDIRECT_REFUSED", lambda: self.client.run("x"))
        self.assertEqual(len(self.calls), 1)

    def test_error_messages_and_invalid_envelopes(self):
        self.assertNotIn("private", repr(self.client))
        self.status, self.body = 502, encode({"error": {"code": "private"}})
        self.failure(502, "INVALID_RESPONSE", lambda: self.client.run("x"))
        self.status = 200
        for invalid in (b"\xff", b"private", b"{}", encode(dict(RUN, modelCalls=True))):
            self.body = invalid
            self.failure(200, "INVALID_RESPONSE", lambda: self.client.run("x"))
        self.body = encode({"answer": "text", "citations": []})
        self.failure(200, "INVALID_RESPONSE", lambda: self.client.ask("q", "why"))
        self.body = encode(dict(RUN, trace="private"))
        self.assertEqual(self.client.run("x"), RUN)

    def test_size_limits_json_and_total_stream_including_heartbeats(self):
        client = Client(self.url, "private", max_response_bytes=75)
        self.failure(200, "RESPONSE_TOO_LARGE", lambda: client.run("x"))
        self.chunked = True
        self.failure(200, "RESPONSE_TOO_LARGE", lambda: client.run("x"))
        self.media, self.body = SSE, BEAT * 4
        self.failure(200, "RESPONSE_TOO_LARGE", lambda: client.run("x", on_status=lambda _: None))

    def test_timeout_does_not_retry(self):
        client = Client(self.url, "private", timeout=0.1)
        self.delay = 0.5
        self.failure(200, "TIMEOUT", lambda: client.run("x"))
        self.assertEqual(len(self.calls), 1)

    def test_limits_and_unexpected_json_in_place_of_stream(self):
        for limit in (0, True, 51):
            self.failure(None, "INVALID_INPUT", lambda: self.client.search("x", limit))
        self.assertEqual(self.calls, [])
        self.failure(200, "INVALID_RESPONSE", lambda: self.client.run("x", on_status=lambda _: None))
        self.body = encode([dict(CITE, text="7 days")] * 2)
        self.failure(200, "INVALID_RESPONSE", lambda: self.client.search("x", limit=1))

    def test_rejects_untrusted_endpoints_and_credentials_before_dispatch(self):
        for url in (
            "file:///tmp/example", "http://example.com", "http://localhost.example",
            "http://127.0.0.1@evil.test", "https://key:private@example.org",
            "http://127.0.0.1:0", "http://[::1]invalid", "https://host?private",
            "https://host/#private", "http://localhost\r\nx", "http://127.0.0.1\\evil",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                Client(url, "session")
        for session in ("", "x y", "a\nb", "a\r\nAuthorization: private"):
            with self.assertRaises(ValueError):
                Client(self.url, session)
        for kwargs in ({"timeout": 0}, {"timeout": float("nan")}, {"max_response_bytes": 0}):
            with self.assertRaises(ValueError):
                Client(self.url, "session", **kwargs)
        with self.assertRaises(ValueError):
            Client("https://gateway.example", "demo-session")
        Client("https://gateway.example/app", "session")
        Client("http://[::1]:8787", "session")
        Client("http://localhost:8787", "session")
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
