"""Python client (sync and async) for the DSH App SDK HTTP gateway."""

from __future__ import annotations

import threading
from collections.abc import Sequence
from functools import partial
from http.client import HTTPConnection, HTTPException, HTTPResponse, HTTPSConnection, IncompleteRead
from time import monotonic
from typing import Any, Callable, TypeVar

from ._composed import (
    AppApproval,
    AppEvent,
    AppEventCallback,
    AppOutcome,
    AsyncAppEventCallback,
    CardValue,
    ChatCard,
    CompletedRun,
    PendingApproval,
    _AppStream,
    _app_body,
    _app_outcome,
    _error_event,
    _final_events,
    _validate_cards_option,
)
from ._conversations import (
    ConversationAnswers,
    ConversationApproval,
    ConversationBudget,
    ConversationDecision,
    ConversationList,
    ConversationMetering,
    ConversationQuestion,
    ConversationReceipt,
    ConversationSnapshot,
    ConversationStatus,
    ConversationTurn,
    QuestionField,
    QuestionFieldType,
    QuestionOption,
    _conversation_list,
    _conversation_request,
    _conversation_turn,
    validate_conversation_answers,
)
from ._inbox import (
    InboxAction,
    InboxDecision,
    InboxEvent,
    InboxItem,
    InboxPage,
    InboxStatus,
    InboxView,
    _inbox_item,
    _inbox_list,
)
from ._model_bills import (
    ModelBillBatch,
    ModelBillDecision,
    ModelBillItem,
    ModelBillLine,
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
    Citation,
    ClientError,
    GatewayError,
    KnowledgeChange,
    Passage,
    Remove,
    RunResult,
    StatusCallback,
    StatusEvent,
    SyncConflictError,
    SyncReport,
    SyncResult,
    Upsert,
    Usage,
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
from ._tasks import (
    TaskApprovalStatus,
    TaskResult,
    TaskSnapshot,
    TaskStatus,
    _task_read,
    _task_result,
    _task_start,
)
from .agent import (
    Agent,
    AgentResult,
    DeepSeekModel,
    ModelResponse,
    OpenAIModel,
    ScriptedModel,
    Skill,
    ToolCall,
    create_agent,
    skill,
)
from .async_client import AsyncDshClient
from .dsh_bridge import DSHBridgeServer
from .durable import (
    CheckpointStore,
    DurableAction,
    DurableContext,
    DurableProgress,
    DurableStatus,
    DurableWorkflow,
    MemoryCheckpointStore,
    Review,
    ReviewDecision,
    durable_workflow,
)
from .knowledge import (
    AnswerCandidate,
    DocumentRevisionConflict,
    Knowledge,
    MarkdownDocument,
    MarkdownKnowledge,
    TextDocument,
    TextKnowledge,
    aask_knowledge,
    ask_knowledge,
    assert_sources,
    keywords,
    markdown_knowledge,
    scan_markdown,
    text_knowledge,
)
from .runtime import (
    AppError,
    BusinessTool,
    ErrorCode,
    Principal,
    ToolContext,
    identity,
    tool,
)
from .workflow import AsyncWorkflow, Step, StepError, Workflow

__all__ = [
    # HTTP Gateway Client & Local Workflows
    "Client",
    "AsyncDshClient",
    "ClientError",
    "GatewayError",
    "SyncConflictError",
    "AppApproval",
    "AppEvent",
    "AppEventCallback",
    "AppOutcome",
    "AsyncAppEventCallback",
    "CardValue",
    "ChatCard",
    "CompletedRun",
    "PendingApproval",
    "ConversationAnswers",
    "ConversationApproval",
    "ConversationBudget",
    "ConversationDecision",
    "ConversationList",
    "ConversationMetering",
    "ConversationQuestion",
    "ConversationReceipt",
    "ConversationSnapshot",
    "ConversationStatus",
    "ConversationTurn",
    "QuestionField",
    "QuestionFieldType",
    "QuestionOption",
    "validate_conversation_answers",
    "ModelBillBatch",
    "ModelBillDecision",
    "ModelBillItem",
    "ModelBillLine",
    "ModelCostRef",
    "ModelCostRow",
    "ModelCostSummary",
    "InboxAction",
    "InboxDecision",
    "InboxEvent",
    "InboxItem",
    "InboxPage",
    "InboxStatus",
    "InboxView",
    "RunResult",
    "Usage",
    "Passage",
    "Citation",
    "Answer",
    "StatusEvent",
    "StatusCallback",
    "AsyncStatusCallback",
    "KnowledgeChange",
    "Upsert",
    "Remove",
    "SyncResult",
    "SyncReport",
    "TaskStatus",
    "TaskApprovalStatus",
    "TaskSnapshot",
    "TaskResult",
    "Step",
    "StepError",
    "Workflow",
    "AsyncWorkflow",
    # In-Process Runtime & Business Tools
    "AppError",
    "ErrorCode",
    "Principal",
    "identity",
    "ToolContext",
    "BusinessTool",
    "tool",
    # In-Process Models, Agent & Local DSH Bridge
    "DeepSeekModel",
    "OpenAIModel",
    "ScriptedModel",
    "ToolCall",
    "ModelResponse",
    "Skill",
    "skill",
    "AgentResult",
    "Agent",
    "create_agent",
    "DSHBridgeServer",
    # In-Process Knowledge & Cited Q&A
    "Knowledge",
    "DocumentRevisionConflict",
    "TextDocument",
    "TextKnowledge",
    "text_knowledge",
    "MarkdownDocument",
    "MarkdownKnowledge",
    "markdown_knowledge",
    "keywords",
    "scan_markdown",
    "AnswerCandidate",
    "assert_sources",
    "ask_knowledge",
    "aask_knowledge",
    # In-Process Durable Workflows
    "CheckpointStore",
    "MemoryCheckpointStore",
    "DurableAction",
    "DurableStatus",
    "ReviewDecision",
    "Review",
    "DurableProgress",
    "DurableContext",
    "DurableWorkflow",
    "durable_workflow",
]

_Result = TypeVar("_Result")


def _events(
    response: HTTPResponse,
    callback: StatusCallback,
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
        line = response.readline(limit + 1)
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
            callback("processing")
            continue
        if name == b"heartbeat":
            if payload != {}:
                raise fail("INVALID_RESPONSE")
            callback("heartbeat")
        elif name == b"error":
            raise _failure(200, payload, request_id=request_id, sync_context=sync_context)
        elif name == b"response":
            result = payload
            has_result = True
        else:
            raise fail("INVALID_RESPONSE")


class Client:
    """Make one direct request per call. No redirects, environment proxies or retries."""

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
        self._local = threading.local()

    @property
    def last_request_id(self) -> str | None:
        """The X-Request-Id returned by the most recent call on the current thread."""
        return getattr(self._local, "last_request_id", None)

    def run_app(
        self,
        input: str,
        *,
        thread: str | None = None,
        query: str | None = None,
        on_event: AppEventCallback | None = None,
        request_id: str | None = None,
    ) -> AppOutcome:
        """Call /v1/app once. An event callback selects SSE and receives terminal events."""
        stream = _AppStream(on_event, self._limit) if on_event is not None else None
        try:
            result = self._post(
                "app", _app_body(input, thread, query), stream,
                partial(_app_outcome, cards_enabled=self._cards),
                request_id=request_id,
            )
        except ClientError as exc:
            if stream is not None:
                stream.emit(_error_event(exc))
            raise
        if stream is not None:
            for event in _final_events(result, bool(stream.preview)):
                stream.emit(event)
        return result

    def list_conversations(self, *, request_id: str | None = None) -> ConversationList:
        """List recent threads visible to the current session."""
        return self._post(*_conversation_list(), request_id=request_id)

    def read_conversation(
        self, thread: str, *, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Refresh the original thread after a disconnect or an uncertain write."""
        return self._post(
            *_conversation_request("read", thread, cards_enabled=self._cards), request_id=request_id,
        )

    def read_conversation_turn(
        self, thread: str, turn_id: str, *, request_id: str | None = None,
    ) -> ConversationTurn | None:
        """Read one turn once. None means the turn was absent, so delivery may still be uncertain."""
        return self._post(
            *_conversation_turn(thread, turn_id, cards_enabled=self._cards), request_id=request_id,
        )

    def send_conversation(
        self, thread: str, input: str, *, turn_id: str | None = None, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Send one turn. Supply a turn ID to record it before dispatch."""
        return self._post(
            *_conversation_request("send", thread, cards_enabled=self._cards, turn_id=turn_id, input=input),
            request_id=request_id,
        )

    def answer_conversation(
        self, thread: str, turn_id: str, answers: ConversationAnswers, *,
        question_id: str, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Submit answers to the current question on the given turn."""
        return self._post(
            *_conversation_request(
                "answer", thread, cards_enabled=self._cards, turn_id=turn_id,
                question_id=question_id, answers=answers,
            ),
            request_id=request_id,
        )

    def cancel_conversation(
        self, thread: str, turn_id: str, *, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Request cancellation of one turn."""
        return self._post(
            *_conversation_request("cancel", thread, cards_enabled=self._cards, turn_id=turn_id),
            request_id=request_id,
        )

    def review_conversation(
        self, thread: str, turn_id: str, decision: ConversationDecision, *,
        owner: str, request_id: str | None = None,
    ) -> ConversationSnapshot:
        """Use a separate authorized reviewer session. The result has no turns."""
        return self._post(
            *_conversation_request(
                "review", thread, cards_enabled=self._cards, turn_id=turn_id,
                owner=owner, decision=decision,
            ),
            request_id=request_id,
        )

    def read_model_cost_receipt(
        self, period: str, ref: ModelCostRef, *, request_id: str | None = None,
    ) -> ModelCostRow:
        """Read one receipt using a trusted backend session."""
        return self._post(*_model_cost_receipt(period, ref), request_id=request_id)

    def summarize_model_costs(
        self, period: str, *, app: str | None = None, request_id: str | None = None,
    ) -> ModelCostSummary:
        """Read period totals for all apps or one app using a trusted backend session."""
        return self._post(*_model_cost_summary(period, app), request_id=request_id)

    def reconcile_model_cost(
        self, period: str, ref: ModelCostRef, bill_id: str, billed: int, *,
        provider_request_id: str | None = None, request_id: str | None = None,
    ) -> ModelCostRow:
        """Submit one verified bill using the original receipt's provider request ID, if present."""
        return self._post(
            *_reconcile_model_cost(period, ref, bill_id, billed, provider_request_id),
            request_id=request_id,
        )

    def import_model_bills(
        self, period: str, app: str, batch_id: str, items: Sequence[ModelBillItem],
        *, request_id: str | None = None,
    ) -> ModelBillBatch:
        """Submit a batch once using a dedicated backend accounting session."""
        return self._post(
            *_import_model_bills(period, app, batch_id, items), request_id=request_id,
        )

    def read_model_bill_batch(
        self, period: str, app: str, batch_id: str, *, request_id: str | None = None,
    ) -> ModelBillBatch:
        """Read the current batch, including after an uncertain write."""
        return self._post(
            *_read_model_bill_batch(period, app, batch_id), request_id=request_id,
        )

    def resolve_model_difference(
        self, period: str, app: str, batch_id: str, bill_id: str, decision: ModelBillDecision, note: str,
        *, request_id: str | None = None,
    ) -> ModelBillBatch:
        """Accept or reject one difference with a trimmed note."""
        return self._post(
            *_resolve_model_difference(period, app, batch_id, bill_id, decision, note), request_id=request_id,
        )

    def list_inbox(
        self,
        *,
        view: InboxView | None = None,
        cursor: str | None = None,
        limit: int | None = None,
        request_id: str | None = None,
    ) -> InboxPage:
        """List one inbox page. Follow its cursor even when items is empty."""
        return self._post(*_inbox_list(view, cursor, limit), request_id=request_id)

    def get_inbox(self, run_id: str, *, request_id: str | None = None) -> InboxItem:
        """Read an existing inbox order by its run ID."""
        return self._post(*_inbox_item("get", run_id), request_id=request_id)

    def review_inbox(
        self,
        run_id: str,
        decision: InboxDecision,
        *,
        comment: str | None = None,
        expected_revision: str | None = None,
        request_id: str | None = None,
    ) -> InboxItem:
        """Send one explicit review decision for an order."""
        return self._post(
            *_inbox_item(
                "review", run_id, decision=decision, comment=comment, expected_revision=expected_revision
            ),
            request_id=request_id,
        )

    def assign_inbox(
        self,
        run_id: str,
        assignee: str,
        *,
        expected_revision: str | None = None,
        request_id: str | None = None,
    ) -> InboxItem:
        """Transfer a pending order to another eligible reviewer."""
        return self._post(
            *_inbox_item("assign", run_id, assignee=assignee, expected_revision=expected_revision),
            request_id=request_id,
        )

    def withdraw_inbox(
        self, run_id: str, *, expected_revision: str | None = None, request_id: str | None = None
    ) -> InboxItem:
        """Withdraw a pending order as its requester."""
        return self._post(
            *_inbox_item("withdraw", run_id, expected_revision=expected_revision), request_id=request_id
        )

    def run(
        self,
        input: str,
        *,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        cb = _resolve_callback(on_status, on_event)
        return self._post("run", {"input": input}, cb, _run_result, request_id=request_id)

    def chat(
        self,
        thread: str,
        input: str,
        *,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        cb = _resolve_callback(on_status, on_event)
        return self._post(
            "chat", {"thread": thread, "input": input}, cb, _run_result, request_id=request_id
        )

    def team(
        self,
        input: str,
        *,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
        request_id: str | None = None,
    ) -> RunResult:
        cb = _resolve_callback(on_status, on_event)
        return self._post("team", {"input": input}, cb, _run_result, request_id=request_id)

    def search(
        self,
        query: str,
        limit: int = 5,
        *,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
        request_id: str | None = None,
    ) -> list[Passage]:
        cb = _resolve_callback(on_status, on_event)
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ClientError(None, "INVALID_INPUT")
        rows = self._post(
            "search", {"query": query, "limit": limit}, cb, _passages, request_id=request_id
        )
        if len(rows) > limit:
            raise ClientError(200, "INVALID_RESPONSE", request_id=self.last_request_id)
        return rows

    def ask(
        self,
        query: str,
        question: str,
        *,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
        request_id: str | None = None,
    ) -> Answer:
        cb = _resolve_callback(on_status, on_event)
        return self._post(
            "ask", {"query": query, "question": question}, cb, _answer, request_id=request_id
        )

    def ask_question(
        self,
        question: str,
        *,
        query: str | None = None,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
        request_id: str | None = None,
    ) -> Answer:
        """Ask a question, using it as the search query by default."""
        return self.ask(
            question if query is None else query,
            question,
            on_status=on_status,
            on_event=on_event,
            request_id=request_id,
        )

    def sync(
        self,
        changes: Sequence[KnowledgeChange],
        *,
        dry_run: bool = False,
        report_partial: bool = False,
        on_status: StatusCallback | None = None,
        on_event: StatusCallback | None = None,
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
        return self._post(
            "sync",
            body,
            cb,
            lambda data: _sync_report(data, batch, dry_run),
            request_id=request_id,
            sync_context=ctx,
        )

    def start_task(
        self,
        task_id: str,
        input: str,
        *,
        thread: str | None = None,
        query: str | None = None,
        request_id: str | None = None,
    ) -> TaskSnapshot:
        """Submit once with a caller-owned task ID. Reconnect with task_status."""
        return self._post(
            *_task_start(task_id, input, thread, query), request_id=request_id
        )

    def task_status(self, task_id: str, *, request_id: str | None = None) -> TaskSnapshot:
        """Read the current task and approval state without resubmitting work."""
        return self._post(*_task_read("status", task_id), request_id=request_id)

    def cancel_task(self, task_id: str, *, request_id: str | None = None) -> TaskSnapshot:
        """Request cancellation and return the actual state reported by the host."""
        return self._post(*_task_read("cancel", task_id), request_id=request_id)

    def task_result(self, task_id: str, *, request_id: str | None = None) -> TaskResult:
        """Read the authorized text of a completed task."""
        return self._post(*_task_result(task_id), request_id=request_id)

    def healthz(self, *, request_id: str | None = None) -> bool:
        """Query GET /healthz. Returns True on 200 ok, False on 503 unhealthy."""
        status, data, req_id = self._get_json("/healthz", request_id=request_id)
        return _health_result(
            status, data, expected_ok="ok", expected_fail="unhealthy", request_id=req_id
        )

    def readyz(self, *, request_id: str | None = None) -> bool:
        """Query GET /readyz. Returns True on 200 ready, False on 503 not_ready."""
        status, data, req_id = self._get_json("/readyz", request_id=request_id)
        return _health_result(
            status, data, expected_ok="ready", expected_fail="not_ready", request_id=req_id
        )

    def metrics(self, token: str | None = None, *, request_id: str | None = None) -> str:
        """Query GET /metrics with an optional Bearer token and return Prometheus exposition text."""
        checked_token = _validate_metrics_token(token)
        checked_req_id = _validate_request_id(request_id)
        headers: dict[str, str] = {"Accept": "text/plain; version=0.0.4, application/json"}
        if checked_token is not None:
            headers["Authorization"] = "Bearer " + checked_token
        if checked_req_id is not None:
            headers["X-Request-Id"] = checked_req_id
        return self._send_get(self._prefix + "/metrics", headers, expect_metrics=True)

    def _get_json(self, route: str, *, request_id: str | None) -> tuple[int, Any, str | None]:
        checked_req_id = _validate_request_id(request_id)
        headers: dict[str, str] = {"Accept": "application/json"}
        if checked_req_id is not None:
            headers["X-Request-Id"] = checked_req_id
        return self._send_get(self._prefix + route, headers, expect_metrics=False)

    def _send_get(self, target: str, headers: dict[str, str], *, expect_metrics: bool) -> Any:
        self._local.last_request_id = None
        connection = HTTPSConnection if self._secure else HTTPConnection
        conn = connection(self._host, self._port, timeout=self._timeout)
        conn.set_debuglevel(0)
        deadline = monotonic() + self._timeout
        status: int | None = None
        response_request_id: str | None = None
        try:
            conn.request("GET", target, headers=headers)
            with conn.getresponse() as response:
                status = response.status
                response_request_id = _extract_request_id(response.headers)
                self._local.last_request_id = response_request_id
                kind = response.headers.get_content_type()
                if 300 <= status < 400:
                    raise ClientError(status, "REDIRECT_REFUSED", request_id=response_request_id)
                if response.length is not None and response.length > self._limit:
                    raise ClientError(status, "RESPONSE_TOO_LARGE", request_id=response_request_id)
                length = response.length
                raw = response.read(self._limit + 1)
                if len(raw) > self._limit:
                    raise ClientError(status, "RESPONSE_TOO_LARGE", request_id=response_request_id)
                if length is not None and length != len(raw):
                    raise _failure(status, None, request_id=response_request_id)
                if monotonic() >= deadline:
                    raise ClientError(status, "TIMEOUT", request_id=response_request_id)
                if expect_metrics:
                    if status == 200 and kind == "text/plain":
                        try:
                            return raw.decode("utf-8")
                        except UnicodeDecodeError:
                            raise ClientError(
                                status, "INVALID_RESPONSE", request_id=response_request_id
                            ) from None
                    if kind == "application/json" and status != 200:
                        data = _decode(raw, status, request_id=response_request_id)
                        raise _failure(status, data, request_id=response_request_id)
                    raise _failure(status, None, request_id=response_request_id)
                if kind != "application/json":
                    raise _failure(status, None, request_id=response_request_id)
                data = _decode(raw, status, request_id=response_request_id)
                return status, data, response_request_id
        except ClientError as exc:
            if exc.request_id is None and response_request_id is not None:
                exc.request_id = response_request_id
            raise
        except TimeoutError:
            raise ClientError(status, "TIMEOUT", request_id=response_request_id) from None
        except IncompleteRead:
            raise ClientError(status, "INVALID_RESPONSE", request_id=response_request_id) from None
        except (OSError, HTTPException):
            raise ClientError(status, "TRANSPORT_ERROR", request_id=response_request_id) from None
        finally:
            conn.close()

    def _post(
        self,
        path: str,
        body: dict[str, Any],
        callback: StatusCallback | _AppStream | None,
        parse: Callable[[Any], _Result],
        *,
        request_id: str | None = None,
        sync_context: _SyncContext | None = None,
    ) -> _Result:
        if callback is not None and not isinstance(callback, _AppStream) and not callable(callback):
            raise ValueError("Expected a status callback")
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
        self._local.last_request_id = None
        connection = HTTPSConnection if self._secure else HTTPConnection
        conn = connection(self._host, self._port, timeout=self._timeout)
        conn.set_debuglevel(0)
        deadline = monotonic() + self._timeout
        status: int | None = None
        response_request_id: str | None = None
        try:
            conn.request("POST", self._prefix + "/v1/" + path, payload, headers)
            with conn.getresponse() as response:
                status = response.status
                response_request_id = _extract_request_id(response.headers)
                self._local.last_request_id = response_request_id
                kind = response.headers.get_content_type()
                if 300 <= status < 400:
                    raise ClientError(status, "REDIRECT_REFUSED", request_id=response_request_id)
                if response.length is not None and response.length > self._limit:
                    raise ClientError(status, "RESPONSE_TOO_LARGE", request_id=response_request_id)
                if status == 200 and callback is not None and kind == "text/event-stream":
                    if isinstance(callback, _AppStream):
                        while chunk := response.read1(8192):
                            if monotonic() >= deadline:
                                raise ClientError(200, "TIMEOUT")
                            for event in callback.feed(chunk):
                                callback.emit(event)
                        if response.length:
                            raise ClientError(200, "INCOMPLETE_STREAM")
                        data = callback.finish()
                    else:
                        data = _events(
                            response, callback, self._limit, deadline, response_request_id, sync_context
                        )
                elif kind == "application/json":
                    length = response.length
                    raw = response.read(self._limit + 1)
                    if len(raw) > self._limit:
                        raise ClientError(
                            status, "RESPONSE_TOO_LARGE", request_id=response_request_id
                        )
                    if length is not None and length != len(raw):
                        raise _failure(status, None, request_id=response_request_id)
                    data = _decode(raw, status, request_id=response_request_id)
                    if status != 200:
                        raise _failure(
                            status,
                            data,
                            request_id=response_request_id,
                            sync_context=sync_context,
                        )
                    if callback is not None:
                        raise ClientError(
                            status, "INVALID_RESPONSE", request_id=response_request_id
                        )
                else:
                    raise _failure(status, None, request_id=response_request_id)
                if monotonic() >= deadline:
                    raise ClientError(status, "TIMEOUT", request_id=response_request_id)
        except ClientError as exc:
            if exc.request_id is None and response_request_id is not None:
                exc.request_id = response_request_id
            raise
        except TimeoutError:
            raise ClientError(status, "TIMEOUT", request_id=response_request_id) from None
        except IncompleteRead:
            code = "INCOMPLETE_STREAM" if callback is not None else "INVALID_RESPONSE"
            raise ClientError(status, code, request_id=response_request_id) from None
        except (OSError, HTTPException):
            raise ClientError(status, "TRANSPORT_ERROR", request_id=response_request_id) from None
        finally:
            conn.close()
        try:
            return parse(data)
        except ClientError as exc:
            if exc.request_id is None and response_request_id is not None:
                exc.request_id = response_request_id
            raise
        except (KeyError, TypeError):
            raise ClientError(status, "INVALID_RESPONSE", request_id=response_request_id) from None
