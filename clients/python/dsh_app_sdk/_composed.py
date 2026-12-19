"""Public /v1/app projections shared by the synchronous and asyncio transports."""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable, Iterator
from sys import float_info
from typing import Any, Literal, TypeGuard, TypedDict

from ._protocol import (
    Citation,
    ClientError,
    Usage,
    _citation,
    _count,
    _decode,
    _failure,
    _items,
    _text,
    _utf16_length,
)


CardValue = str | int | float | bool | None


class ChatCard(TypedDict):
    tool: str
    data: dict[str, CardValue]


class _CompletedFields(TypedDict, total=False):
    cards: list[ChatCard]


class CompletedRun(_CompletedFields):
    status: Literal["completed"]
    text: str
    citations: list[Citation]
    receipts: list[str]
    modelCalls: int
    usage: Usage | None


class AppApproval(TypedDict):
    tool: str
    message: str


class PendingApproval(TypedDict):
    status: Literal["pending_approval"]
    runId: str
    approval: AppApproval


AppOutcome = CompletedRun | PendingApproval


class _EventFields(TypedDict, total=False):
    text: str
    name: str
    citation: Citation
    usage: Usage | None
    modelCalls: int
    result: AppOutcome
    code: str
    status: int | None
    requestId: str | None


class AppEvent(_EventFields):
    type: Literal[
        "run.start", "knowledge.search", "tool.start", "tool.result", "text.delta",
        "citation", "usage", "approval.required", "run.finish", "run.error",
    ]


AppEventCallback = Callable[[AppEvent], None]
AsyncAppEventCallback = Callable[[AppEvent], Awaitable[None] | None]
_TOOL = re.compile(r"[a-zA-Z][a-zA-Z0-9_]{0,63}")
_RESERVED_CARD_KEYS = frozenset(("constructor", "prototype", "toJSON"))
_RUN_ID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
_BREAK = re.compile(rb"\r\n|\r|\n")


def _validate_cards_option(cards: bool) -> bool:
    if type(cards) is not bool:
        raise ValueError("Expected cards to be a bool")
    return cards


def _card_key(value: Any) -> TypeGuard[str]:
    return isinstance(value, str) and bool(_TOOL.fullmatch(value)) and value not in _RESERVED_CARD_KEYS


def _project_card(row: Any) -> ChatCard | None:
    if not isinstance(row, dict):
        return None
    tool, fields = row.get("tool"), row.get("data")
    if not _card_key(tool) or not isinstance(fields, dict) or not 1 <= len(fields) <= 16:
        return None
    data: dict[str, CardValue] = {}
    for key, value in fields.items():
        if not _card_key(key):
            return None
        if value is None or type(value) is bool:
            data[key] = value
        elif isinstance(value, str) and _utf16_length(value) <= 1024:
            data[key] = value
        elif type(value) in (int, float) and -float_info.max <= value <= float_info.max:
            data[key] = value
        else:
            return None
    return {"tool": tool, "data": data}


def _app_body(input: str, thread: str | None, query: str | None) -> dict[str, Any]:
    body = {"input": input}
    if thread is not None:
        body["thread"] = thread
    if query is not None:
        body["query"] = query
    if any(not isinstance(v, str) or not v.strip() for v in body.values()):
        raise ClientError(None, "INVALID_INPUT")
    # The host measures the limit in UTF-16 code units.
    if thread is not None and _utf16_length(thread) > 256:
        raise ClientError(None, "INVALID_INPUT")
    return body


def _tool(value: Any) -> str:
    name = _text(value)
    if not _TOOL.fullmatch(name):
        raise ClientError(200, "INVALID_RESPONSE")
    return name


def _app_count(value: Any, minimum: int = 0) -> int:
    n = _count(value, minimum)
    if n > 2**53 - 1:
        raise ClientError(200, "INVALID_RESPONSE")
    return n


def _app_outcome(value: Any, *, cards_enabled: bool = False) -> AppOutcome:
    if not isinstance(value, dict) or "error" in value or "answer" in value:
        raise ClientError(200, "INVALID_RESPONSE")
    if value.get("status") == "pending_approval":
        run_id = _text(value["runId"])
        approval = value["approval"]
        message = _text(approval["message"])
        if not _RUN_ID.fullmatch(run_id) or _utf16_length(message) > 2048:
            raise ClientError(200, "INVALID_RESPONSE")
        return {
            "status": "pending_approval",
            "runId": run_id,
            "approval": {"tool": _tool(approval["tool"]), "message": message},
        }
    if value.get("status") != "completed":
        raise ClientError(200, "INVALID_RESPONSE")
    usage = value["usage"]
    counts: Usage | None = None
    if usage is not None:
        read = usage["cacheReadTokens"]
        counts = {
            "inputTokens": _app_count(usage["inputTokens"]),
            "outputTokens": _app_count(usage["outputTokens"]),
            "totalTokens": _app_count(usage["totalTokens"]),
            "cacheReadTokens": None if read is None else _app_count(read),
        }
    result: CompletedRun = {
        "status": "completed",
        "text": _text(value["text"]),
        "receipts": [_tool(name) for name in _items(value["receipts"])],
        "citations": [_citation(item) for item in _items(value["citations"])],
        "modelCalls": _app_count(value["modelCalls"], 1),
        "usage": counts,
    }
    if cards_enabled:
        rows = value.get("cards")
        if isinstance(rows, list) and len(rows) <= 8:
            cards = []
            for row in rows:
                card = _project_card(row)
                if card is not None and card["tool"] in result["receipts"]:
                    cards.append(card)
            if cards:
                result["cards"] = cards
    return result


def _final_events(result: AppOutcome, previewed: bool) -> Iterator[AppEvent]:
    if result["status"] == "pending_approval":
        yield {"type": "approval.required", "result": result}
        return
    if not previewed:
        yield {"type": "text.delta", "text": result["text"]}
    for citation in result["citations"]:
        yield {"type": "citation", "citation": citation}
    yield {"type": "usage", "usage": result["usage"], "modelCalls": result["modelCalls"]}
    yield {"type": "run.finish", "result": result}


def _error_event(exc: ClientError) -> AppEvent:
    return {
        "type": "run.error", "code": exc.code,
        "status": exc.status, "requestId": exc.request_id,
    }


class _AppStream:
    """Consume bounded byte chunks. Expose success only after a clean EOF."""

    def __init__(self, callback: Callable[[AppEvent], Any], limit: int):
        if not callable(callback):
            raise ValueError("Expected an app event callback")
        self.emit = callback
        self._remaining = limit
        self._line = bytearray()
        self._first = True
        self._skip_lf = False
        self._event = ""
        self._data = bytearray()
        self._started = False
        self._result: dict[str, Any] | None = None
        self.preview: list[str] = []

    def feed(self, chunk: bytes) -> Iterator[AppEvent]:
        self._remaining -= len(chunk)
        if self._remaining < 0:
            raise ClientError(200, "RESPONSE_TOO_LARGE")
        start = 1 if self._skip_lf and chunk.startswith(b"\n") else 0
        self._skip_lf = chunk.endswith(b"\r")
        for match in _BREAK.finditer(chunk, start):
            self._line.extend(chunk[start:match.start()])
            try:
                line = self._line.decode("utf-8")
            except UnicodeDecodeError:
                raise ClientError(200, "INVALID_RESPONSE") from None
            self._line.clear()
            start = match.end()
            if self._first:
                self._first = False
                line = line.removeprefix("\ufeff")
            part = self._consume(line)
            if part is not None:
                yield part
        self._line.extend(chunk[start:])

    def _consume(self, line: str) -> AppEvent | None:
        if line.startswith(":"):
            return None
        if line:
            if self._result is not None:
                raise ClientError(200, "INVALID_RESPONSE")
            field, _, value = line.partition(":")
            value = value.removeprefix(" ")
            if field == "event" and not self._event and value:
                self._event = value
            elif field == "data":
                self._data.extend(value.encode("utf-8") + b"\n")
            else:
                raise ClientError(200, "INVALID_RESPONSE")
            return None
        if not self._event and not self._data:
            return None
        event, self._event = self._event, ""
        payload = _decode(self._data, 200)
        self._data.clear()
        if not isinstance(payload, dict):
            raise ClientError(200, "INVALID_RESPONSE")
        if not self._started:
            if event != "status" or payload.get("status") != "processing":
                raise ClientError(200, "INVALID_RESPONSE")
            self._started = True
            return {"type": "run.start"}
        if event == "heartbeat" and not payload:
            return None
        if event == "error":
            raise _failure(200, payload)
        if event == "response":
            self._result = payload
            return None
        if event == "progress":
            kind = payload.get("type")
            if kind == "knowledge.search":
                return {"type": "knowledge.search"}
            if kind in ("tool.start", "tool.result"):
                return {"type": kind, "name": _tool(payload.get("name"))}
            text = payload.get("text")
            if kind == "text.delta" and isinstance(text, str) and text:
                self.preview.append(text)
                return {"type": "text.delta", "text": text}
        raise ClientError(200, "INVALID_RESPONSE")

    def finish(self) -> dict[str, Any]:
        if self._result is None:
            raise ClientError(200, "INCOMPLETE_STREAM")
        if self._line or self._event or self._data:
            raise ClientError(200, "INVALID_RESPONSE")
        if self.preview and (
            self._result.get("status") != "completed"
            or self._result.get("text") != "".join(self.preview)
        ):
            raise ClientError(200, "INVALID_RESPONSE")
        return self._result
