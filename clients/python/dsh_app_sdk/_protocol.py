"""Shared protocol types, errors, and strict response validation for DSH App SDK."""

from __future__ import annotations

import ipaddress
import json
import re
from collections.abc import Awaitable, Sequence
from http.client import HTTPMessage
from typing import Any, Callable, Literal, NamedTuple, TypedDict
from urllib.parse import urlsplit

StatusEvent = Literal["processing", "heartbeat"]
StatusCallback = Callable[[StatusEvent], None]
AsyncStatusCallback = Callable[[StatusEvent], Awaitable[None] | None]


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

    def __init__(
        self,
        status: int | None,
        code: str,
        *,
        completed: tuple[SyncResult, ...] | None = None,
        request_id: str | None = None,
    ):
        self.status = status
        self.code = code
        self.completed = completed
        self.request_id = request_id
        super().__init__(f"HTTP {status} {code}" if status is not None else code)


GatewayError = ClientError


class SyncConflictError(ClientError):
    """409 REVISION_CONFLICT (or SSE error) during sync, with optional partial receipts."""

    def __init__(
        self,
        status: int | None,
        completed: tuple[SyncResult, ...] | None = None,
        *,
        request_id: str | None = None,
    ):
        super().__init__(status, "REVISION_CONFLICT", completed=completed, request_id=request_id)


# Never propagate an arbitrary upstream error body or reason phrase.
_PUBLIC_CODES = frozenset("""
    INVALID_INPUT DENIED MEMORY_CONFLICT REVISION_CONFLICT INSUFFICIENT_EVIDENCE TENANT_BUSY
    QUOTA_EXCEEDED INVALID_OUTPUT MODEL_UNAVAILABLE MISSING_RECEIPT MODEL_LIMIT DELEGATION_LIMIT
    TOOL_FAILED NOT_CONFIGURED ABORTED NOT_FOUND METHOD_NOT_ALLOWED UNAUTHORIZED
    UNSUPPORTED_MEDIA_TYPE BODY_TOO_LARGE RUNTIME_FAILED TIMEOUT
""".split())

_TOKEN_RE = re.compile(r"^[a-zA-Z0-9._~+/-]+=*$")
_REQUEST_ID_RE = re.compile(r"^[a-zA-Z0-9._:/-]{1,128}$")
_SURROGATE_RE = re.compile(r"[\ud800-\udfff]")
_MODEL_COST_BODY_LIMIT = 8_192
_MODEL_BILL_BODY_LIMIT = 512 * 1024
_UUID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
    r"|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff"
)
# ECMAScript whitespace used by the gateway's trim() and /\S/.
_WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
    "\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)


class _SyncContext(NamedTuple):
    changes: list[KnowledgeChange]
    dry_run: bool
    report_partial: bool


def _validate_request_id(request_id: str | None) -> str | None:
    if request_id is None:
        return None
    if not isinstance(request_id, str) or not _REQUEST_ID_RE.fullmatch(request_id):
        raise ValueError("Invalid request_id")
    return request_id


def _validate_metrics_token(token: str | None) -> str | None:
    if token is None:
        return None
    if not isinstance(token, str) or len(token) > 8192 or not _TOKEN_RE.fullmatch(token):
        raise ValueError("Invalid metrics token")
    return token


def _extract_request_id(headers: HTTPMessage) -> str | None:
    values = headers.get_all("X-Request-Id")
    if values and len(values) == 1 and _REQUEST_ID_RE.fullmatch(values[0]):
        return values[0]
    return None


def _resolve_callback(on_status: Any, on_event: Any) -> Any:
    if on_status is not None and on_event is not None:
        raise ValueError("Pass at most one of on_status or on_event")
    callback = on_event if on_event is not None else on_status
    if callback is not None and not callable(callback):
        raise ValueError("Expected a status callback")
    return callback


def _validate_client_config(timeout: float, max_response_bytes: int) -> None:
    if type(timeout) not in (int, float) or not 0 < timeout <= 2**31 - 1:
        raise ValueError("Expected a positive timeout in seconds")
    if type(max_response_bytes) is not int or not 0 < max_response_bytes < 2**63 - 1:
        raise ValueError("Expected a positive response limit in bytes")


def _validate_post_body(path: str, body: dict[str, Any]) -> None:
    nested = None
    model_cost_op = body.get("op") if path == "model-costs" else None
    if path == "tasks" and body.get("action") == "start":
        nested = "request"
    elif path == "conversations" and body.get("op") == "answer":
        nested = "answers"
    elif model_cost_op in ("receipt", "reconcile"):
        nested = "ref"
    for key, value in body.items():
        if path == "sync" and (
            (key == "changes" and isinstance(value, list))
            or (key in ("dryRun", "reportPartial") and type(value) is bool)
        ):
            continue
        if key == "limit" and path in ("search", "inbox") and type(value) is int:
            continue
        if model_cost_op == "reconcile" and key == "billed" and type(value) is int:
            continue
        if model_cost_op == "import" and key == "items" and isinstance(value, list):
            continue
        if not isinstance(value, dict if key == nested else str):
            raise ClientError(None, "INVALID_INPUT")


def _encode_post_body(path: str, body: dict[str, Any]) -> bytes:
    _validate_post_body(path, body)
    try:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError:
        raise ClientError(None, "INVALID_INPUT") from None
    if path == "model-costs":
        limit = (
            _MODEL_BILL_BODY_LIMIT if body.get("op") in ("import", "batch", "resolve")
            else _MODEL_COST_BODY_LIMIT
        )
        if len(payload) > limit:
            raise ClientError(None, "BODY_TOO_LARGE")
    return payload


def _utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le", "surrogatepass")) // 2


def _endpoint(base_url: str, session: str) -> tuple[str, int, str, bool]:
    if not isinstance(session, str) or not _TOKEN_RE.fullmatch(session):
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


def _unique_fields(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate response field")
    return fields


def _decode(raw: bytes | bytearray, status: int, *, request_id: str | None = None) -> Any:
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
    except (ValueError, RecursionError):
        raise _failure(status, None, request_id=request_id) from None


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
        if (
            not valid
            or any(not isinstance(v, str) or not v.strip() or "\x00" in v for v in change.values())
            or change["id"] in seen
        ):
            raise ClientError(None, "INVALID_INPUT")
        seen.add(change["id"])
        batch.append(change)
    return batch


def _sync_row(change: KnowledgeChange, row: Any, *, dry_run: bool) -> SyncResult:
    if not isinstance(row, dict):
        raise ClientError(200, "INVALID_RESPONSE")
    status = row["status"]
    expected = change.get("expectedRevision")
    if (
        row["id"] != change["id"]
        or status not in ("created", "updated", "unchanged", "removed")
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
            "\x00" in revision
            or _SURROGATE_RE.search(revision)
            or (status == "updated" and revision == expected)
            or (status == "unchanged" and expected is not None and revision != expected)
        ):
            raise ClientError(200, "INVALID_RESPONSE")
        result["revision"] = revision
    return result


def _sync_report(value: Any, changes: list[KnowledgeChange], dry_run: bool) -> SyncReport:
    rows = _items(value["results"])
    if value["dryRun"] is not dry_run or len(rows) != len(changes):
        raise ClientError(200, "INVALID_RESPONSE")
    counts = {"created": 0, "updated": 0, "unchanged": 0, "removed": 0}
    results: list[SyncResult] = []
    for change, row in zip(changes, rows):
        result = _sync_row(change, row, dry_run=dry_run)
        results.append(result)
        counts[result["status"]] += 1
    if any(_count(value[key]) != count for key, count in counts.items()):
        raise ClientError(200, "INVALID_RESPONSE")
    return {
        "dryRun": dry_run,
        "results": results,
        "created": counts["created"],
        "updated": counts["updated"],
        "unchanged": counts["unchanged"],
        "removed": counts["removed"],
    }


def _validate_partial_completed(
    raw_completed: Any,
    changes: list[KnowledgeChange],
) -> tuple[SyncResult, ...]:
    if not isinstance(raw_completed, list) or len(raw_completed) >= len(changes):
        raise ClientError(200, "INVALID_RESPONSE")
    validated: list[SyncResult] = []
    for change, row in zip(changes, raw_completed):
        validated.append(_sync_row(change, row, dry_run=False))
    return tuple(validated)


def _failure(
    status: int,
    value: Any,
    *,
    request_id: str | None = None,
    sync_context: _SyncContext | None = None,
) -> ClientError:
    error = value.get("error") if isinstance(value, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    if code == "REVISION_CONFLICT" and sync_context is not None:
        if "completed" not in error or error["completed"] is None:
            return SyncConflictError(status, None, request_id=request_id)
        if not sync_context.report_partial or sync_context.dry_run:
            return ClientError(status, "INVALID_RESPONSE", request_id=request_id)
        try:
            completed = _validate_partial_completed(error["completed"], sync_context.changes)
        except (KeyError, TypeError, ClientError):
            return ClientError(status, "INVALID_RESPONSE", request_id=request_id)
        return SyncConflictError(status, completed, request_id=request_id)
    if isinstance(code, str) and code in _PUBLIC_CODES:
        return ClientError(status, code, request_id=request_id)
    return ClientError(status, "INVALID_RESPONSE", request_id=request_id)


def _health_result(
    status: int,
    data: Any,
    *,
    expected_ok: str,
    expected_fail: str,
    request_id: str | None = None,
) -> bool:
    if status == 200:
        if isinstance(data, dict) and data == {"status": expected_ok}:
            return True
        raise ClientError(status, "INVALID_RESPONSE", request_id=request_id)
    if status == 503:
        if isinstance(data, dict) and data == {"status": expected_fail}:
            return False
        raise _failure(status, data, request_id=request_id)
    raise _failure(status, data, request_id=request_id)
