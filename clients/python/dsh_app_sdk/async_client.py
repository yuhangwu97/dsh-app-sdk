"""Asynchronous Python client for the DSH App SDK HTTP gateway."""

from __future__ import annotations

import asyncio
import contextvars
import email
import inspect
import re
import ssl
from collections.abc import Sequence
from functools import partial
from http.client import HTTPMessage, IncompleteRead
from time import monotonic
from typing import Any, Callable, TypeVar

from ._composed import (
    AppEvent,
    AppOutcome,
    AsyncAppEventCallback,
    _AppStream,
    _app_body,
    _app_outcome,
    _error_event,
    _final_events,
    _validate_cards_option,
)
from ._conversations import (
    ConversationAnswers,
    ConversationDecision,
    ConversationList,
    ConversationSnapshot,
    ConversationTurn,
    _conversation_list,
    _conversation_request,
    _conversation_turn,
)
from ._inbox import InboxDecision, InboxItem, InboxPage, InboxView, _inbox_item, _inbox_list
from ._model_bills import (
    ModelBillBatch,
    ModelBillDecision,
    ModelBillItem,
    _import_model_bills,
    _read_model_bill_batch,
    _resolve_model_difference,
)
from ._model_costs import (
    ModelCostRef,
    ModelCostRow,
    ModelCostSummary,
    _model_cost_receipt,
    _model_cost_summary,
    _reconcile_model_cost,
)
from ._protocol import (
    Answer,
    AsyncStatusCallback,
    ClientError,
    KnowledgeChange,
    Passage,
    RunResult,
    SyncReport,
    _answer,
    _changes,
    _decode,
    _encode_post_body,
    _endpoint,
    _extract_request_id,
    _failure,
    _health_result,
    _passages,
    _resolve_callback,
    _run_result,
    _SyncContext,
    _sync_report,
    _validate_client_config,
    _validate_metrics_token,
    _validate_request_id,
)
from ._tasks import TaskResult, TaskSnapshot, _task_read, _task_result, _task_start

__all__ = ["AsyncDshClient", "AsyncStatusCallback"]

_Result = TypeVar("_Result")
_MAX_HEADER_BYTES = 65_536
_HEX_RE = re.compile(rb"^[0-9a-fA-F]+$")
_STATUS_LINE_RE = re.compile(rb"^HTTP/1\.[01] ([0-9]{3})(?: .*)?$")


async def _read_line_bounded(
    reader: asyncio.StreamReader,
    deadline: float,
    status: int | None,
    request_id: str | None,
) -> bytes:
    rem = deadline - monotonic()
    if rem <= 0:
        raise TimeoutError()
    try:
        return await asyncio.wait_for(reader.readline(), timeout=rem)
    except asyncio.LimitOverrunError:
        raise ClientError(status, "RESPONSE_TOO_LARGE", request_id=request_id) from None


class _AsyncBodyReader:
    """Incrementally decode chunked, Content-Length, or EOF-delimited HTTP/1.1 bodies."""

    def __init__(
        self,
        reader: asyncio.StreamReader,
        *,
        chunked: bool,
        length: int | None,
        deadline: float,
        status: int,
        request_id: str | None,
    ):
        self._reader = reader
        self._chunked = chunked
        self._remaining = length
        self._deadline = deadline
        self._status = status
        self._request_id = request_id
        self._buf = bytearray()
        self._eof = False
        self._chunk_remaining = 0

    def _timeout(self) -> float:
        rem = self._deadline - monotonic()
        if rem <= 0:
            raise TimeoutError()
        return rem

    async def _fill(self) -> bool:
        if self._eof:
            return False
        if self._chunked:
            if self._chunk_remaining == 0:
                line = await _read_line_bounded(
                    self._reader, self._deadline, self._status, self._request_id
                )
                if not line or not line.endswith(b"\n"):
                    raise IncompleteRead(b"")
                size_bytes = line.rstrip(b"\r\n").split(b";", 1)[0].strip()
                if not size_bytes or not _HEX_RE.fullmatch(size_bytes):
                    raise ClientError(self._status, "INVALID_RESPONSE", request_id=self._request_id)
                chunk_size = int(size_bytes, 16)
                if chunk_size == 0:
                    while True:
                        trailer = await _read_line_bounded(
                            self._reader, self._deadline, self._status, self._request_id
                        )
                        if not trailer:
                            raise IncompleteRead(b"")
                        if trailer in (b"\r\n", b"\n"):
                            break
                    self._eof = True
                    return False
                self._chunk_remaining = chunk_size
            data = await asyncio.wait_for(
                self._reader.read(min(self._chunk_remaining, 8192)),
                timeout=self._timeout(),
            )
            if not data:
                raise IncompleteRead(b"")
            self._buf.extend(data)
            self._chunk_remaining -= len(data)
            if self._chunk_remaining == 0:
                crlf = await _read_line_bounded(
                    self._reader, self._deadline, self._status, self._request_id
                )
                if crlf not in (b"\r\n", b"\n"):
                    raise ClientError(self._status, "INVALID_RESPONSE", request_id=self._request_id)
            return True

        if self._remaining is not None:
            if self._remaining == 0:
                self._eof = True
                return False
            data = await asyncio.wait_for(
                self._reader.read(min(self._remaining, 8192)),
                timeout=self._timeout(),
            )
            if not data:
                raise IncompleteRead(b"")
            self._buf.extend(data)
            self._remaining -= len(data)
            return True

        data = await asyncio.wait_for(self._reader.read(8192), timeout=self._timeout())
        if not data:
            self._eof = True
            return False
        self._buf.extend(data)
        return True

    async def readline(self, limit: int) -> bytes:
        while True:
            nl = self._buf.find(b"\n", 0, limit)
            if nl != -1:
                end = nl + 1
                line = bytes(self._buf[:end])
                del self._buf[:end]
                return line
            if len(self._buf) >= limit:
                line = bytes(self._buf[:limit])
                del self._buf[:limit]
                return line
            if not await self._fill():
                line = bytes(self._buf)
                self._buf.clear()
                return line

    async def read_chunk(self) -> bytes:
        if not self._buf and not await self._fill():
            return b""
        chunk = bytes(self._buf)
        self._buf.clear()
        return chunk

    async def read_all(self, limit: int) -> bytes:
        out = bytearray()
        while True:
            if self._buf:
                out.extend(self._buf)
                self._buf.clear()
                if len(out) > limit:
                    raise ClientError(
                        self._status, "RESPONSE_TOO_LARGE", request_id=self._request_id
                    )
            if not await self._fill():
                return bytes(out)


async def _async_events(
    body: _AsyncBodyReader,
    callback: AsyncStatusCallback,
    limit: int,
    deadline: float,
    request_id: str | None,
    sync_context: _SyncContext | None,
) -> Any:
    """Read one non-composed SSE stream with the browser client's terminal rules.

    The first frame must be {"status": "processing"}; heartbeats may follow. A
    response is provisional until a clean EOF, so any extra frame, stray field
    or unterminated tail after it is a protocol error. An error frame resolves
    immediately with its allowlisted code after the processing frame. Comments
    and blank lines are ignored anywhere.
    """
    event: bytes | None = None
    data = bytearray()
    first = True
    started = False
    has_result = False
    result: Any = None

    def fail(code: str) -> ClientError:
        return ClientError(200, code, request_id=request_id)

    while True:
        if monotonic() >= deadline:
            raise fail("TIMEOUT")
        line = await body.readline(limit + 1)
        if not line:
            # The browser client reports a missing terminal frame before tail errors.
            if not has_result:
                raise fail("INCOMPLETE_STREAM")
            if event is not None or data:
                raise fail("INVALID_RESPONSE")
            return result
        limit -= len(line)
        if limit < 0:
            raise fail("RESPONSE_TOO_LARGE")
        if first:
            line = line.removeprefix(b"\xef\xbb\xbf")
            first = False
        try:
            line.decode("utf-8")
        except UnicodeDecodeError:
            raise fail("INVALID_RESPONSE") from None
        if not line.endswith(b"\n"):
            # A final line without a terminator is an unterminated tail, never a frame.
            if not has_result:
                raise fail("INCOMPLETE_STREAM")
            raise fail("INVALID_RESPONSE")
        line = line.rstrip(b"\r\n")
        if line.startswith(b":"):
            continue
        if line:
            if has_result:
                raise fail("INVALID_RESPONSE")
            key, _, value = line.partition(b":")
            value = value.removeprefix(b" ")
            if key == b"event":
                if event is not None:
                    raise fail("INVALID_RESPONSE")
                event = value
            elif key == b"data":
                data.extend(value + b"\n")
            else:
                raise fail("INVALID_RESPONSE")
            continue
        if event is None and not data:
            continue
        if not event or not data:
            raise fail("INVALID_RESPONSE")
        name, event = event, None
        payload = _decode(bytes(data), 200, request_id=request_id)
        data.clear()
        if not started:
            if name != b"status" or not isinstance(payload, dict) or payload.get("status") != "processing":
                raise fail("INVALID_RESPONSE")
            started = True
            res = callback("processing")
            if inspect.isawaitable(res):
                await res
            continue
        if name == b"heartbeat":
            if payload != {}:
                raise fail("INVALID_RESPONSE")
            res = callback("heartbeat")
            if inspect.isawaitable(res):
                await res
        elif name == b"error":
            raise _failure(200, payload, request_id=request_id, sync_context=sync_context)
        elif name == b"response":
            result = payload
            has_result = True
        else:
            raise fail("INVALID_RESPONSE")


async def _notify_app(stream: _AppStream, event: AppEvent) -> None:
    sent = stream.emit(event)
    if inspect.isawaitable(sent):
        await sent


class AsyncDshClient:
    """Async HTTP/SSE client using only the Python standard library. No redirects or retries."""

    def __init__(
        self,
        base_url: str,
        session: str,
        *,
        timeout: float = 65.0,
        max_response_bytes: int = 4 * 1024 * 1024,
        cards: bool = False,
    ):
        self._host, self._port, self._prefix, self._secure = _endpoint(base_url, session)
        _validate_client_config(timeout, max_response_bytes)
        self._cards = _validate_cards_option(cards)
        self._session = session
        self._timeout = timeout
        self._limit = max_response_bytes
        self._closed = False
        self._active_writers: set[asyncio.StreamWriter] = set()
        self._last_request_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
            f"dsh_async_last_request_id_{id(self)}", default=None
        )

    @property
    def last_request_id(self) -> str | None:
        """The X-Request-Id returned by the most recent call in the current async context."""
        return self._last_request_id.get()

    async def __aenter__(self) -> AsyncDshClient:
        if self._closed:
            raise RuntimeError("Client is closed")
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        """Close any active connections and mark the client closed."""
        self._closed = True
        writers = list(self._active_writers)
        self._active_writers.clear()
        for writer in writers:
            writer.close()
        for writer in writers:
            try:
                await writer.wait_closed()
            except BaseException:
                pass

    async def run_app(
        self,
        input: str,
        *,
        thread: str | None = None,
        query: str | None = None,
        on_event: AsyncAppEventCallback | None = None,
        request_id: str | None = None,
    ) -> AppOutcome:
        """Call /v1/app once, awaiting any SSE callback in delivery order."""
        stream = _AppStream(on_event, self._limit) if on_event is not None else None
        try:
            result = await self._post(
                "app", _app_body(input, thread, query), stream,
                partial(_app_outcome, cards_enabled=self._cards),
                request_id=request_id,
            )
        except ClientError as exc:
            if stream is not None:
                await _notify_app(stream, _error_event(exc))
            raise
        if stream is not None:
            for event in _final_events(result, bool(stream.preview)):
                await _notify_app(stream, event)
        return result

    async def list_conversations(self, *, request_id: str | None = None) -> ConversationList:
        """List recent threads visible to the current session."""
        return await self._post(*_conversation_list(), request_id=request_id)

    async def read_conversation(
        self, thread: str, *, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Refresh the original thread after a disconnect or an uncertain write."""
        return await self._post(
            *_conversation_request("read", thread, cards_enabled=self._cards), request_id=request_id,
        )

    async def read_conversation_turn(
        self, thread: str, turn_id: str, *, request_id: str | None = None,
    ) -> ConversationTurn | None:
        """Read one turn once. None means the turn was absent, so delivery may still be uncertain."""
        return await self._post(
            *_conversation_turn(thread, turn_id, cards_enabled=self._cards), request_id=request_id,
        )

    async def send_conversation(
        self, thread: str, input: str, *, turn_id: str | None = None, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Send one turn. Supply a turn ID to record it before dispatch."""
        return await self._post(
            *_conversation_request("send", thread, cards_enabled=self._cards, turn_id=turn_id, input=input),
            request_id=request_id,
        )

    async def answer_conversation(
        self, thread: str, turn_id: str, answers: ConversationAnswers, *,
        question_id: str, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Submit answers to the current question on the given turn."""
        return await self._post(
            *_conversation_request(
                "answer", thread, cards_enabled=self._cards, turn_id=turn_id,
                question_id=question_id, answers=answers,
            ),
            request_id=request_id,
        )

    async def cancel_conversation(
        self, thread: str, turn_id: str, *, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Request cancellation of one turn."""
        return await self._post(
            *_conversation_request("cancel", thread, cards_enabled=self._cards, turn_id=turn_id),
            request_id=request_id,
        )

    async def review_conversation(
        self, thread: str, turn_id: str, decision: ConversationDecision, *,
        owner: str, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Use a separate authorized reviewer session. The result has no turns."""
        return await self._post(
            *_conversation_request(
                "review", thread, cards_enabled=self._cards, turn_id=turn_id,
                owner=owner, decision=decision,
            ),
            request_id=request_id,
        )

    async def read_model_cost_receipt(
        self, period: str, ref: ModelCostRef, *, request_id: str | None = None,
    ) -> ModelCostRow:
        """Read one receipt using a trusted backend session."""
        return await self._post(*_model_cost_receipt(period, ref), request_id=request_id)

    async def summarize_model_costs(
        self, period: str, *, app: str | None = None, request_id: str | None = None,
    ) -> ModelCostSummary:
        """Read period totals for all apps or one app using a trusted backend session."""
        return await self._post(*_model_cost_summary(period, app), request_id=request_id)

    async def reconcile_model_cost(
        self, period: str, ref: ModelCostRef, bill_id: str, billed: int, *,
        provider_request_id: str | None = None, request_id: str | None = None,
    ) -> ModelCostRow:
        """Submit one verified bill using the original receipt's provider request ID, if present."""
        return await self._post(
            *_reconcile_model_cost(period, ref, bill_id, billed, provider_request_id),
            request_id=request_id,
        )

    async def import_model_bills(
        self, period: str, app: str, batch_id: str, items: Sequence[ModelBillItem],
        *, request_id: str | None = None,
    ) -> ModelBillBatch:
        """Submit a batch once using a dedicated backend accounting session."""
        return await self._post(
            *_import_model_bills(period, app, batch_id, items), request_id=request_id,
        )

    async def read_model_bill_batch(
        self, period: str, app: str, batch_id: str, *, request_id: str | None = None,
    ) -> ModelBillBatch:
        """Read the current batch, including after an uncertain write."""
        return await self._post(
            *_read_model_bill_batch(period, app, batch_id), request_id=request_id,
        )

    async def resolve_model_difference(
        self, period: str, app: str, batch_id: str, bill_id: str, decision: ModelBillDecision, note: str,
        *, request_id: str | None = None,
    ) -> ModelBillBatch:
        """Accept or reject one difference with a trimmed note."""
        return await self._post(
            *_resolve_model_difference(period, app, batch_id, bill_id, decision, note), request_id=request_id,
        )

    async def list_inbox(
        self,
        *,
        view: InboxView | None = None,
        cursor: str | None = None,
        limit: int | None = None,
        request_id: str | None = None,
    ) -> InboxPage:
        """List one inbox page. Follow its cursor even when items is empty."""
        return await self._post(*_inbox_list(view, cursor, limit), request_id=request_id)

    async def get_inbox(self, run_id: str, *, request_id: str | None = None) -> InboxItem:
        """Read an existing inbox order by its run ID."""
        return await self._post(*_inbox_item("get", run_id), request_id=request_id)

    async def review_inbox(
        self,
        run_id: str,
        decision: InboxDecision,
        *,
        comment: str | None = None,
        expected_revision: str | None = None,
        request_id: str | None = None,
    ) -> InboxItem:
        """Send one explicit review decision for an order."""
        return await self._post(
            *_inbox_item(
                "review", run_id, decision=decision, comment=comment, expected_revision=expected_revision
            ),
            request_id=request_id,
        )

    async def assign_inbox(
        self,
        run_id: str,
        assignee: str,
        *,
        expected_revision: str | None = None,
        request_id: str | None = None,
    ) -> InboxItem:
        """Transfer a pending order to another eligible reviewer."""
        return await self._post(
            *_inbox_item("assign", run_id, assignee=assignee, expected_revision=expected_revision),
            request_id=request_id,
        )

    async def withdraw_inbox(
        self, run_id: str, *, expected_revision: str | None = None, request_id: str | None = None
    ) -> InboxItem:
        """Withdraw a pending order as its requester."""
        return await self._post(
            *_inbox_item("withdraw", run_id, expected_revision=expected_revision), request_id=request_id
        )

    async def run(
        self,
        input: str,
        *,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        cb = _resolve_callback(on_status, on_event)
        return await self._post("run", {"input": input}, cb, _run_result, request_id=request_id)

    async def chat(
        self,
        thread: str,
        input: str,
        *,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        cb = _resolve_callback(on_status, on_event)
        return await self._post(
            "chat", {"thread": thread, "input": input}, cb, _run_result, request_id=request_id
        )

    async def team(
        self,
        input: str,
        *,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        cb = _resolve_callback(on_status, on_event)
        return await self._post("team", {"input": input}, cb, _run_result, request_id=request_id)

    async def search(
        self,
        query: str,
        limit: int = 5,
        *,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> list[Passage]:
        cb = _resolve_callback(on_status, on_event)
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ClientError(None, "INVALID_INPUT")
        rows = await self._post(
            "search", {"query": query, "limit": limit}, cb, _passages, request_id=request_id
        )
        if len(rows) > limit:
            raise ClientError(200, "INVALID_RESPONSE", request_id=self.last_request_id)
        return rows

    async def ask(
        self,
        query: str,
        question: str,
        *,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> Answer:
        cb = _resolve_callback(on_status, on_event)
        return await self._post(
            "ask", {"query": query, "question": question}, cb, _answer, request_id=request_id
        )

    async def ask_question(
        self,
        question: str,
        *,
        query: str | None = None,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> Answer:
        """Ask a question, using it as the search query by default."""
        return await self.ask(
            question if query is None else query,
            question,
            on_event=on_event,
            on_status=on_status,
            request_id=request_id,
        )

    async def sync(
        self,
        changes: Sequence[KnowledgeChange],
        *,
        dry_run: bool = False,
        report_partial: bool = False,
        on_event: AsyncStatusCallback | None = None,
        on_status: AsyncStatusCallback | None = None,
        request_id: str | None = None,
    ) -> SyncReport:
        """Preview or apply 1–100 changes. Writes are atomic per document."""
        cb = _resolve_callback(on_status, on_event)
        if type(dry_run) is not bool or type(report_partial) is not bool:
            raise ClientError(None, "INVALID_INPUT")
        batch = _changes(changes)
        body: dict[str, Any] = {"changes": batch, "dryRun": dry_run}
        if report_partial:
            body["reportPartial"] = True
        ctx = _SyncContext(batch, dry_run, report_partial)
        return await self._post(
            "sync",
            body,
            cb,
            lambda data: _sync_report(data, batch, dry_run),
            request_id=request_id,
            sync_context=ctx,
        )

    async def start_task(
        self,
        task_id: str,
        input: str,
        *,
        thread: str | None = None,
        query: str | None = None,
        request_id: str | None = None,
    ) -> TaskSnapshot:
        """Submit once with a caller-owned task ID. Reconnect with task_status."""
        return await self._post(
            *_task_start(task_id, input, thread, query), request_id=request_id
        )

    async def task_status(self, task_id: str, *, request_id: str | None = None) -> TaskSnapshot:
        """Read the current task and approval state without resubmitting work."""
        return await self._post(*_task_read("status", task_id), request_id=request_id)

    async def cancel_task(self, task_id: str, *, request_id: str | None = None) -> TaskSnapshot:
        """Request cancellation and return the actual state reported by the host."""
        return await self._post(*_task_read("cancel", task_id), request_id=request_id)

    async def task_result(self, task_id: str, *, request_id: str | None = None) -> TaskResult:
        """Read the authorized text of a completed task."""
        return await self._post(*_task_result(task_id), request_id=request_id)

    async def healthz(self, *, request_id: str | None = None) -> bool:
        """Query GET /healthz. Returns True on 200 ok, False on 503 unhealthy."""
        status, data, req_id = await self._get_json("/healthz", request_id=request_id)
        return _health_result(
            status, data, expected_ok="ok", expected_fail="unhealthy", request_id=req_id
        )

    async def readyz(self, *, request_id: str | None = None) -> bool:
        """Query GET /readyz. Returns True on 200 ready, False on 503 not_ready."""
        status, data, req_id = await self._get_json("/readyz", request_id=request_id)
        return _health_result(
            status, data, expected_ok="ready", expected_fail="not_ready", request_id=req_id
        )

    async def metrics(
        self,
        token: str | None = None,
        *,
        request_id: str | None = None,
    ) -> str:
        """Query GET /metrics with an optional Bearer token and return Prometheus exposition text."""
        checked_token = _validate_metrics_token(token)
        checked_req_id = _validate_request_id(request_id)
        headers: dict[str, str] = {"Accept": "text/plain; version=0.0.4, application/json"}
        if checked_token is not None:
            headers["Authorization"] = "Bearer " + checked_token
        if checked_req_id is not None:
            headers["X-Request-Id"] = checked_req_id
        return await self._send(
            "GET",
            self._prefix + "/metrics",
            headers,
            payload=None,
            mode="metrics",
            callback=None,
            sync_context=None,
        )

    async def _get_json(
        self,
        route: str,
        *,
        request_id: str | None,
    ) -> tuple[int, Any, str | None]:
        checked_req_id = _validate_request_id(request_id)
        headers: dict[str, str] = {"Accept": "application/json"}
        if checked_req_id is not None:
            headers["X-Request-Id"] = checked_req_id
        return await self._send(
            "GET",
            self._prefix + route,
            headers,
            payload=None,
            mode="probe",
            callback=None,
            sync_context=None,
        )

    async def _post(
        self,
        path: str,
        body: dict[str, Any],
        callback: AsyncStatusCallback | _AppStream | None,
        parse: Callable[[Any], _Result],
        *,
        request_id: str | None,
        sync_context: _SyncContext | None = None,
    ) -> _Result:
        checked_req_id = _validate_request_id(request_id)
        payload = _encode_post_body(path, body)
        headers: dict[str, str] = {
            "Authorization": "Bearer " + self._session,
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if callback is not None else "application/json",
        }
        if checked_req_id is not None:
            headers["X-Request-Id"] = checked_req_id
        if self._cards and path in ("app", "conversations"):
            headers["X-DSH-App-Cards"] = "1"
        data = await self._send(
            "POST",
            self._prefix + "/v1/" + path,
            headers,
            payload=payload,
            mode="post",
            callback=callback,
            sync_context=sync_context,
        )
        req_id = self.last_request_id
        try:
            return parse(data)
        except ClientError as exc:
            if exc.request_id is None and req_id is not None:
                exc.request_id = req_id
            raise
        except (KeyError, TypeError):
            raise ClientError(200, "INVALID_RESPONSE", request_id=req_id) from None

    async def _send(
        self,
        method: str,
        target: str,
        headers: dict[str, str],
        *,
        payload: bytes | None,
        mode: str,
        callback: AsyncStatusCallback | _AppStream | None,
        sync_context: _SyncContext | None,
    ) -> Any:
        if self._closed:
            raise RuntimeError("Client is closed")
        self._last_request_id.set(None)
        deadline = monotonic() + self._timeout
        status: int | None = None
        response_request_id: str | None = None
        writer: asyncio.StreamWriter | None = None
        try:
            rem = deadline - monotonic()
            if rem <= 0:
                raise TimeoutError()
            ssl_ctx = ssl.create_default_context() if self._secure else None
            server_hostname = self._host if self._secure else None
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(
                    self._host, self._port, ssl=ssl_ctx, server_hostname=server_hostname
                ),
                timeout=rem,
            )
            self._active_writers.add(writer)

            host_header = f"[{self._host}]" if ":" in self._host else self._host
            default_port = 443 if self._secure else 80
            if self._port != default_port:
                host_header = f"{host_header}:{self._port}"
            req_lines = [f"{method} {target} HTTP/1.1", f"Host: {host_header}", "Connection: close"]
            for key, val in headers.items():
                req_lines.append(f"{key}: {val}")
            if payload is not None:
                req_lines.append(f"Content-Length: {len(payload)}")
            writer.write(("\r\n".join(req_lines) + "\r\n\r\n").encode("ascii"))
            if payload:
                writer.write(payload)
            rem = deadline - monotonic()
            if rem <= 0:
                raise TimeoutError()
            await asyncio.wait_for(writer.drain(), timeout=rem)

            # Status line
            status_line = await _read_line_bounded(reader, deadline, None, None)
            if not status_line:
                raise ClientError(None, "TRANSPORT_ERROR")
            match = _STATUS_LINE_RE.match(status_line.rstrip(b"\r\n"))
            if not match:
                raise ClientError(None, "INVALID_RESPONSE")
            status = int(match.group(1))
            if not 100 <= status <= 599:
                raise ClientError(None, "INVALID_RESPONSE")

            # Headers
            header_buf = bytearray()
            while True:
                hline = await _read_line_bounded(reader, deadline, status, None)
                if not hline:
                    raise IncompleteRead(b"")
                if hline in (b"\r\n", b"\n"):
                    break
                header_buf.extend(hline)
                if len(header_buf) > _MAX_HEADER_BYTES:
                    raise ClientError(status, "RESPONSE_TOO_LARGE")
            resp_headers: HTTPMessage = email.message_from_bytes(
                bytes(header_buf), _class=HTTPMessage
            )
            response_request_id = _extract_request_id(resp_headers)
            self._last_request_id.set(response_request_id)

            if 300 <= status < 400:
                raise ClientError(status, "REDIRECT_REFUSED", request_id=response_request_id)

            kind = resp_headers.get_content_type()
            te_values = resp_headers.get_all("Transfer-Encoding") or []
            chunked = any("chunked" in v.lower() for v in te_values)
            length: int | None = None
            if not chunked:
                cl_values = resp_headers.get_all("Content-Length") or []
                if len(cl_values) > 1:
                    raise ClientError(status, "INVALID_RESPONSE", request_id=response_request_id)
                if len(cl_values) == 1:
                    raw_cl = cl_values[0].strip()
                    if not raw_cl.isdigit():
                        raise ClientError(status, "INVALID_RESPONSE", request_id=response_request_id)
                    length = int(raw_cl)
                    if length > self._limit:
                        raise ClientError(
                            status, "RESPONSE_TOO_LARGE", request_id=response_request_id
                        )

            body = _AsyncBodyReader(
                reader,
                chunked=chunked,
                length=length,
                deadline=deadline,
                status=status,
                request_id=response_request_id,
            )

            if mode == "post":
                if status == 200 and callback is not None and kind == "text/event-stream":
                    if isinstance(callback, _AppStream):
                        while chunk := await body.read_chunk():
                            for event in callback.feed(chunk):
                                await _notify_app(callback, event)
                        result = callback.finish()
                    else:
                        result = await _async_events(
                            body, callback, self._limit, deadline, response_request_id, sync_context
                        )
                elif kind == "application/json":
                    raw = await body.read_all(self._limit)
                    result = _decode(raw, status, request_id=response_request_id)
                    if status != 200:
                        raise _failure(
                            status,
                            result,
                            request_id=response_request_id,
                            sync_context=sync_context,
                        )
                    if callback is not None:
                        raise ClientError(
                            status, "INVALID_RESPONSE", request_id=response_request_id
                        )
                else:
                    raise _failure(status, None, request_id=response_request_id)
            elif mode == "probe":
                if kind != "application/json":
                    raise _failure(status, None, request_id=response_request_id)
                raw = await body.read_all(self._limit)
                parsed = _decode(raw, status, request_id=response_request_id)
                result = (status, parsed, response_request_id)
            else:  # metrics
                if status == 200 and kind == "text/plain":
                    raw = await body.read_all(self._limit)
                    try:
                        result = raw.decode("utf-8")
                    except UnicodeDecodeError:
                        raise ClientError(
                            status, "INVALID_RESPONSE", request_id=response_request_id
                        ) from None
                elif kind == "application/json" and status != 200:
                    raw = await body.read_all(self._limit)
                    parsed = _decode(raw, status, request_id=response_request_id)
                    raise _failure(status, parsed, request_id=response_request_id)
                else:
                    raise _failure(status, None, request_id=response_request_id)

            if monotonic() >= deadline:
                raise ClientError(status, "TIMEOUT", request_id=response_request_id)
            return result
        except asyncio.CancelledError:
            raise
        except ClientError as exc:
            if exc.request_id is None and response_request_id is not None:
                exc.request_id = response_request_id
            raise
        except (TimeoutError, asyncio.TimeoutError):
            raise ClientError(status, "TIMEOUT", request_id=response_request_id) from None
        except IncompleteRead:
            code = "INCOMPLETE_STREAM" if callback is not None else "INVALID_RESPONSE"
            raise ClientError(status, code, request_id=response_request_id) from None
        except OSError:
            raise ClientError(status, "TRANSPORT_ERROR", request_id=response_request_id) from None
        finally:
            if writer is not None:
                self._active_writers.discard(writer)
                writer.close()
                try:
                    await writer.wait_closed()
                except BaseException:
                    pass
