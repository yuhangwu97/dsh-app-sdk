"""Synchronous Python client for the DSH App SDK HTTP gateway."""

from __future__ import annotations

import ipaddress
import json
import re
from collections.abc import Sequence
from http.client import HTTPConnection, HTTPException, HTTPResponse, HTTPSConnection, IncompleteRead
from time import monotonic
from typing import Any, Callable, Literal, TypedDict, TypeVar
from urllib.parse import urlsplit

from .workflow import Step, StepError, Workflow

__all__ = [
    "Client", "ClientError", "RunResult", "Usage", "Passage", "Citation", "Answer", "StatusCallback",
    "KnowledgeChange", "Upsert", "Remove", "SyncResult", "SyncReport", "Step", "StepError", "Workflow",
]

StatusCallback = Callable[[Literal["processing", "heartbeat"]], None]
_Result = TypeVar("_Result")


class Usage(TypedDict):
    inputTokens: int
    outputTokens: int
    totalTokens: int
    cacheReadTokens: int | None


class RunResult(TypedDict):
    text: str
    receipts: list[str]
    executedTools: list[str]
    modelCalls: int
    usage: Usage | None


class Citation(TypedDict):
    id: str
    revision: str


class Passage(Citation):
    text: str


class Answer(TypedDict):
    answer: str
    citations: list[Citation]


class _NewDocument(TypedDict):
    op: Literal["upsert"]
    id: str
    markdown: str


class Upsert(_NewDocument, total=False):
    expectedRevision: str


class Remove(TypedDict):
    op: Literal["remove"]
    id: str
    expectedRevision: str


KnowledgeChange = Upsert | Remove


class _Outcome(TypedDict):
    id: str
    status: Literal["created", "updated", "unchanged", "removed"]


class SyncResult(_Outcome, total=False):
    revision: str


class SyncReport(TypedDict):
    dryRun: bool
    created: int
    updated: int
    unchanged: int
    removed: int
    results: list[SyncResult]


class ClientError(Exception):
    """Gateway or transport failure. A stream error can have HTTP status 200."""

    def __init__(self, status: int | None, code: str):
        self.status = status
        self.code = code
        super().__init__(f"HTTP {status} {code}" if status is not None else code)


# Never propagate an arbitrary upstream error body or reason phrase.
_PUBLIC_CODES = frozenset("""
    INVALID_INPUT DENIED MEMORY_CONFLICT INSUFFICIENT_EVIDENCE TENANT_BUSY QUOTA_EXCEEDED
    INVALID_OUTPUT MODEL_UNAVAILABLE MISSING_RECEIPT MODEL_LIMIT DELEGATION_LIMIT TOOL_FAILED
    NOT_CONFIGURED ABORTED NOT_FOUND METHOD_NOT_ALLOWED UNAUTHORIZED UNSUPPORTED_MEDIA_TYPE
    BODY_TOO_LARGE RUNTIME_FAILED TIMEOUT
""".split())


def _failure(status: int, value: Any) -> ClientError:
    error = value.get("error") if isinstance(value, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    if isinstance(code, str) and code in _PUBLIC_CODES:
        return ClientError(status, code)
    return ClientError(status, "INVALID_RESPONSE")


def _endpoint(base_url: str, session: str) -> tuple[str, int, str, bool]:
    if not isinstance(session, str) or not re.fullmatch(r"[a-zA-Z0-9._~+/-]+=*", session):
        raise ValueError("Invalid session")
    if not isinstance(base_url, str) or re.search(r"[\s\x00-\x1f\x7f\\?#@]", base_url):
        raise ValueError("Invalid base URL")
    try:
        url = urlsplit(base_url)
        host, port = url.hostname or "", url.port
    except ValueError:
        raise ValueError("Invalid base URL") from None
    authority = f"[{host}]" if ":" in host else host
    if port is not None:
        authority += f":{port}"
    if (
        not host
        or port == 0
        or authority != url.netloc.lower()
        or "%" in host
        or url.scheme not in ("http", "https")
        or not url.path.isascii()
    ):
        raise ValueError("Invalid base URL")
    # Pin localhost to loopback regardless of local DNS or proxy settings.
    if host == "localhost":
        host = "127.0.0.1"
    try:
        local = ipaddress.ip_address(host).is_loopback
    except ValueError:
        local = False
    if not local and (url.scheme != "https" or session in ("demo-session", "demo-editor")):
        raise ValueError("Plain HTTP and demo credentials are limited to loopback")
    secure = url.scheme == "https"
    return host, port or (443 if secure else 80), url.path.rstrip("/"), secure


def _decode(raw: bytes | bytearray, status: int) -> Any:
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        raise _failure(status, None) from None


def _events(response: HTTPResponse, callback: StatusCallback, limit: int, deadline: float) -> Any:
    event = b""
    data = bytearray()
    first = True
    while True:
        if monotonic() >= deadline:
            raise ClientError(200, "TIMEOUT")
        line = response.readline(limit + 1)
        if not line:
            raise ClientError(200, "INCOMPLETE_STREAM")
        limit -= len(line)
        if limit < 0:
            raise ClientError(200, "RESPONSE_TOO_LARGE")
        if first:
            line = line.removeprefix(b"\xef\xbb\xbf")
            first = False
        line = line.rstrip(b"\r\n")
        if line:
            key, _, value = line.partition(b":")
            value = value.removeprefix(b" ")
            if key == b"event":
                event = value
            elif key == b"data":
                data.extend(value + b"\n")
            continue
        if data or event:
            payload = _decode(data, 200)
            if event == b"response":
                return payload
            if event == b"error":
                raise _failure(200, payload)
            if event == b"status" and payload == {"status": "processing"}:
                callback("processing")
            elif event == b"heartbeat" and payload == {}:
                callback("heartbeat")
            else:
                raise ClientError(200, "INVALID_RESPONSE")
        event = b""
        data.clear()


def _text(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ClientError(200, "INVALID_RESPONSE")
    return value


def _count(value: Any, minimum: int = 0) -> int:
    if type(value) is not int or value < minimum:
        raise ClientError(200, "INVALID_RESPONSE")
    return value


def _items(value: Any) -> list[Any]:
    if not isinstance(value, list):
        raise ClientError(200, "INVALID_RESPONSE")
    return value


def _citation(item: Any) -> Citation:
    return {"id": _text(item["id"]), "revision": _text(item["revision"])}


def _run_result(value: Any) -> RunResult:
    usage = value["usage"]
    counts: Usage | None = None
    if usage is not None:
        read = usage["cacheReadTokens"]
        counts = {
            "inputTokens": _count(usage["inputTokens"]),
            "outputTokens": _count(usage["outputTokens"]),
            "totalTokens": _count(usage["totalTokens"]),
            "cacheReadTokens": None if read is None else _count(read),
        }
    return {
        "text": _text(value["text"]),
        "receipts": [_text(t) for t in _items(value["receipts"])],
        "executedTools": [_text(t) for t in _items(value["executedTools"])],
        "modelCalls": _count(value["modelCalls"], 1),
        "usage": counts,
    }


def _passages(value: Any) -> list[Passage]:
    return [{**_citation(item), "text": _text(item["text"])} for item in _items(value)]


def _answer(value: Any) -> Answer:
    citations = [_citation(item) for item in _items(value["citations"])]
    if not citations:
        raise ClientError(200, "INVALID_RESPONSE")
    return {"answer": _text(value["answer"]), "citations": citations}


def _changes(changes: Sequence[KnowledgeChange]) -> list[KnowledgeChange]:
    if not isinstance(changes, Sequence) or not 1 <= len(changes) <= 100:
        raise ClientError(None, "INVALID_INPUT")
    seen: set[str] = set()
    batch: list[KnowledgeChange] = []
    for item in changes:
        if not isinstance(item, dict):
            raise ClientError(None, "INVALID_INPUT")
        change = item.copy()
        keys = set(change)
        if change.get("op") == "upsert":
            keys.discard("expectedRevision")
            valid = keys == {"op", "id", "markdown"}
        else:
            valid = change.get("op") == "remove" and keys == {"op", "id", "expectedRevision"}
        if not valid or any(
            not isinstance(v, str) or not v.strip() or "\x00" in v for v in change.values()
        ) or change["id"] in seen:
            raise ClientError(None, "INVALID_INPUT")
        seen.add(change["id"])
        batch.append(change)
    return batch


def _sync_report(value: Any, changes: list[KnowledgeChange], dry_run: bool) -> SyncReport:
    rows = _items(value["results"])
    if value["dryRun"] is not dry_run or len(rows) != len(changes):
        raise ClientError(200, "INVALID_RESPONSE")
    counts = {"created": 0, "updated": 0, "unchanged": 0, "removed": 0}
    results: list[SyncResult] = []
    for change, row in zip(changes, rows):
        status = row["status"]
        expected = change.get("expectedRevision")
        if (
            row["id"] != change["id"] or status not in counts
            or (status == "removed") != (change["op"] == "remove")
            or (status == "created" and expected is not None)
            or (status == "updated" and expected is None)
        ):
            raise ClientError(200, "INVALID_RESPONSE")
        result: SyncResult = {"id": change["id"], "status": status}
        if status == "removed" or (dry_run and status != "unchanged"):
            if "revision" in row:
                raise ClientError(200, "INVALID_RESPONSE")
        else:
            revision = _text(row["revision"])
            if (
                "\x00" in revision or re.search(r"[\ud800-\udfff]", revision)
                or (status == "updated" and revision == expected)
                or (status == "unchanged" and expected is not None and revision != expected)
            ):
                raise ClientError(200, "INVALID_RESPONSE")
            result["revision"] = revision
        results.append(result)
        counts[status] += 1
    if any(_count(value[key]) != count for key, count in counts.items()):
        raise ClientError(200, "INVALID_RESPONSE")
    return {
        "dryRun": dry_run, "results": results, "created": counts["created"],
        "updated": counts["updated"], "unchanged": counts["unchanged"], "removed": counts["removed"],
    }


class Client:
    """Make one direct POST per call. No redirects, environment proxies or retries."""

    def __init__(self, base_url: str, session: str, *, timeout: float = 65.0,
                 max_response_bytes: int = 4 * 1024 * 1024):
        self._host, self._port, self._prefix, self._secure = _endpoint(base_url, session)
        if type(timeout) not in (int, float) or not 0 < timeout <= 2**31 - 1:
            raise ValueError("Expected a positive timeout in seconds")
        if type(max_response_bytes) is not int or not 0 < max_response_bytes < 2**63 - 1:
            raise ValueError("Expected a positive response limit in bytes")
        self._session = session
        self._timeout = timeout
        self._limit = max_response_bytes

    def run(self, input: str, *, on_status: StatusCallback | None = None) -> RunResult:
        return self._post("run", {"input": input}, on_status, _run_result)

    def chat(self, thread: str, input: str, *, on_status: StatusCallback | None = None) -> RunResult:
        return self._post("chat", {"thread": thread, "input": input}, on_status, _run_result)

    def team(self, input: str, *, on_status: StatusCallback | None = None) -> RunResult:
        return self._post("team", {"input": input}, on_status, _run_result)

    def search(self, query: str, limit: int = 5, *,
               on_status: StatusCallback | None = None) -> list[Passage]:
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ClientError(None, "INVALID_INPUT")
        rows = self._post("search", {"query": query, "limit": limit}, on_status, _passages)
        if len(rows) > limit:
            raise ClientError(200, "INVALID_RESPONSE")
        return rows

    def ask(self, query: str, question: str, *, on_status: StatusCallback | None = None) -> Answer:
        return self._post("ask", {"query": query, "question": question}, on_status, _answer)

    def sync(self, changes: Sequence[KnowledgeChange], *, dry_run: bool = False,
             on_status: StatusCallback | None = None) -> SyncReport:
        """Preview or apply 1–100 changes. Writes are atomic per document."""
        if type(dry_run) is not bool:
            raise ClientError(None, "INVALID_INPUT")
        batch = _changes(changes)
        return self._post(
            "sync", {"changes": batch, "dryRun": dry_run}, on_status,
            lambda data: _sync_report(data, batch, dry_run),
        )

    def _post(self, path: str, body: dict[str, Any], callback: StatusCallback | None,
              parse: Callable[[Any], _Result]) -> _Result:
        if callback is not None and not callable(callback):
            raise ValueError("Expected a status callback")
        if path != "sync" and any(not isinstance(v, str) for k, v in body.items() if k != "limit"):
            raise ClientError(None, "INVALID_INPUT")
        headers = {
            "Authorization": "Bearer " + self._session,
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if callback is not None else "application/json",
        }
        try:
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        except UnicodeEncodeError:
            raise ClientError(None, "INVALID_INPUT") from None
        connection = HTTPSConnection if self._secure else HTTPConnection
        conn = connection(self._host, self._port, timeout=self._timeout)
        conn.set_debuglevel(0)
        deadline = monotonic() + self._timeout
        status = None
        try:
            conn.request("POST", self._prefix + "/v1/" + path, payload, headers)
            with conn.getresponse() as response:
                status = response.status
                kind = response.headers.get_content_type()
                if 300 <= status < 400:
                    raise ClientError(status, "REDIRECT_REFUSED")
                if response.length is not None and response.length > self._limit:
                    raise ClientError(status, "RESPONSE_TOO_LARGE")
                if status == 200 and callback is not None and kind == "text/event-stream":
                    data = _events(response, callback, self._limit, deadline)
                elif kind == "application/json":
                    length = response.length
                    raw = response.read(self._limit + 1)
                    if len(raw) > self._limit:
                        raise ClientError(status, "RESPONSE_TOO_LARGE")
                    if length is not None and length != len(raw):
                        raise _failure(status, None)
                    data = _decode(raw, status)
                    if status != 200:
                        raise _failure(status, data)
                    if callback is not None:
                        raise ClientError(status, "INVALID_RESPONSE")
                else:
                    raise _failure(status, None)
                if monotonic() >= deadline:
                    raise ClientError(status, "TIMEOUT")
        except TimeoutError:
            raise ClientError(status, "TIMEOUT") from None
        except IncompleteRead:
            code = "INCOMPLETE_STREAM" if callback is not None else "INVALID_RESPONSE"
            raise ClientError(status, code) from None
        except (OSError, HTTPException):
            raise ClientError(status, "TRANSPORT_ERROR") from None
        finally:
            conn.close()
        try:
            return parse(data)
        except (KeyError, TypeError):
            raise ClientError(status, "INVALID_RESPONSE") from None
