"""Request validation and public projections for POST /v1/conversations."""

from __future__ import annotations

import re
from calendar import monthrange
from functools import partial
from typing import Any, Callable, Literal, TypeGuard, TypeVar, TypedDict, get_args
from uuid import uuid4

from ._composed import ChatCard, _app_count, _card_key, _project_card, _RUN_ID
from ._protocol import (
    Citation,
    ClientError,
    Usage,
    _SURROGATE_RE,
    _UUID,
    _WHITESPACE,
    _utf16_length,
)

ConversationAnswers = dict[str, str | list[str]]
ConversationDecision = Literal["approve", "reject", "reconcile"]
ConversationStatus = Literal[
    "running", "waiting_input", "pending_approval", "completed", "cancelled", "failed", "rejected",
]
QuestionFieldType = Literal["text", "textarea", "select", "multiselect", "date", "confirm", "file"]


class QuestionOption(TypedDict):
    value: str
    label: str


class _QuestionFieldOptions(TypedDict, total=False):
    options: list[QuestionOption]


class QuestionField(_QuestionFieldOptions):
    name: str
    label: str
    type: QuestionFieldType
    required: bool


class ConversationQuestion(TypedDict):
    id: str
    title: str
    fields: list[QuestionField]


class ConversationApproval(TypedDict):
    status: Literal["pending", "approved", "reconciling", "completed", "failed_final", "rejected"]
    nextAction: Literal["review", "resume", "reconcile", "none"]
    canResume: bool


class _ReceiptFields(TypedDict, total=False):
    reference: str
    digest: str
    target: str
    code: str


class ConversationReceipt(_ReceiptFields):
    status: Literal["completed", "failed_final"]


class ConversationBudget(TypedDict):
    """Amount in millionths of CNY. A definitively unsent request is billed zero."""

    status: Literal["held", "estimated", "billed"]
    amount: int


class _MeteringFields(TypedDict, total=False):
    usage: Usage
    budget: ConversationBudget


class ConversationMetering(_MeteringFields):
    requestId: str
    model: str


class _TurnFields(TypedDict, total=False):
    question: ConversationQuestion
    cards: list[ChatCard]
    citations: list[Citation]
    runId: str
    taskId: str
    approval: ConversationApproval
    receipt: ConversationReceipt
    metering: ConversationMetering


class ConversationTurn(_TurnFields):
    id: str
    input: str
    status: ConversationStatus
    text: str


class ConversationList(TypedDict):
    threads: list[str]


class ConversationSnapshot(TypedDict):
    thread: str
    turns: list[ConversationTurn]


_Result = TypeVar("_Result")
_ConversationPost = tuple[Literal["conversations"], dict[str, Any], None, Callable[[Any], _Result]]
_Operation = Literal["read", "send", "answer", "cancel", "review"]
_TURN_ID = re.compile(r"[a-zA-Z0-9_-]{1,128}")
_DATE = re.compile(r"([0-9]{4})-(0[1-9]|1[0-2])-([0-9]{2})")
_FIELD_TYPES = get_args(QuestionFieldType)
_STATUSES = get_args(ConversationStatus)
_DECISIONS = get_args(ConversationDecision)
_APPROVAL_STATES = {
    "pending_approval": (
        ("pending", "review", False),
        ("approved", "resume", True),
        ("reconciling", "reconcile", False),
    ),
    "completed": (("completed", "none", False),),
    "failed": (("failed_final", "none", False),),
    "rejected": (("rejected", "none", False),),
}
_RECEIPT_FIELDS: tuple[Literal["reference", "digest", "target", "code"], ...] = (
    "reference", "digest", "target", "code",
)


def _invalid_input() -> ClientError:
    return ClientError(None, "INVALID_INPUT")


def _invalid_response() -> ClientError:
    return ClientError(200, "INVALID_RESPONSE")


def _bounded_text(value: Any, limit: int) -> TypeGuard[str]:
    return (
        isinstance(value, str)
        and len(value) <= limit
        and bool(value.strip(_WHITESPACE))
        and _utf16_length(value) <= limit
    )


def _valid_input(value: Any) -> TypeGuard[str]:
    return _bounded_text(value, 4096) and not value.lstrip(_WHITESPACE).startswith("/")


def _label(value: Any) -> str:
    if not _bounded_text(value, 512):
        raise _invalid_response()
    return value


def _project_question(raw: Any) -> ConversationQuestion:
    if not isinstance(raw, dict):
        raise _invalid_response()
    question_id, rows = raw.get("id"), raw.get("fields")
    if not isinstance(question_id, str) or not _UUID.fullmatch(question_id):
        raise _invalid_response()
    if not isinstance(rows, list) or not 1 <= len(rows) <= 16:
        raise _invalid_response()
    names: set[str] = set()
    fields: list[QuestionField] = []
    for row in rows:
        if not isinstance(row, dict):
            raise _invalid_response()
        name, kind, required = row.get("name"), row.get("type"), row.get("required", False)
        if not _card_key(name) or name in names or kind not in _FIELD_TYPES or type(required) is not bool:
            raise _invalid_response()
        names.add(name)
        field: QuestionField = {
            "name": name, "label": _label(row.get("label")), "type": kind, "required": required,
        }
        if kind in ("select", "multiselect"):
            options = row.get("options")
            if not isinstance(options, list) or not 1 <= len(options) <= 32:
                raise _invalid_response()
            projected: list[QuestionOption] = []
            values: set[str] = set()
            for option in options:
                if not isinstance(option, dict):
                    raise _invalid_response()
                value = _label(option.get("value"))
                if value in values:
                    raise _invalid_response()
                values.add(value)
                projected.append({"value": value, "label": _label(option.get("label"))})
            field["options"] = projected
        elif "options" in row:
            raise _invalid_response()
        fields.append(field)
    return {"id": question_id, "title": _label(raw.get("title")), "fields": fields}


def _wire_answers(raw: Any) -> ConversationAnswers:
    if not isinstance(raw, dict) or len(raw) > 16:
        raise _invalid_input()
    answers: ConversationAnswers = {}
    for name, value in raw.items():
        if not _card_key(name):
            raise _invalid_input()
        if isinstance(value, str):
            if value and (not _bounded_text(value, 2048) or _SURROGATE_RE.search(value)):
                raise _invalid_input()
            answers[name] = value
        elif isinstance(value, list):
            if len(value) > 32 or any(
                not _bounded_text(item, 512) or _SURROGATE_RE.search(item) for item in value
            ) or len(set(value)) != len(value):
                raise _invalid_input()
            answers[name] = list(value)
        else:
            raise _invalid_input()
    return answers


def _valid_date(value: str) -> bool:
    match = _DATE.fullmatch(value)
    if match is None:
        return False
    year, month, day = map(int, match.groups())
    return 1 <= day <= monthrange(year, month)[1]


def validate_conversation_answers(
    question: ConversationQuestion, answers: ConversationAnswers,
) -> ConversationAnswers:
    """Return answers validated against the displayed form. The gateway validates again."""
    try:
        form = _project_question(question)
    except ClientError:
        raise _invalid_input() from None
    fields = {field["name"]: field for field in form["fields"]}
    checked = _wire_answers(answers)
    if checked.keys() - fields.keys():
        raise _invalid_input()
    result: ConversationAnswers = {}
    for name, field in fields.items():
        value = checked.get(name)
        if not value:
            if field["required"]:
                raise _invalid_input()
            continue
        kind = field["type"]
        options = {option["value"] for option in field.get("options", [])}
        if kind == "multiselect":
            if not isinstance(value, list) or any(item not in options for item in value):
                raise _invalid_input()
        elif (
            not isinstance(value, str)
            or not value.strip(_WHITESPACE)
            or (kind == "select" and value not in options)
            or (kind == "date" and not _valid_date(value))
            or (kind == "confirm" and value != "true")
            or (kind == "file" and (
                _utf16_length(value) > 256 or value.lstrip(_WHITESPACE).lower().startswith("data:")
            ))
        ):
            raise _invalid_input()
        result[name] = value
    return result


def _project_approval(raw: Any, turn_status: ConversationStatus) -> ConversationApproval:
    if not isinstance(raw, dict):
        raise _invalid_response()
    status, next_action, can_resume = raw.get("status"), raw.get("nextAction"), raw.get("canResume")
    if type(can_resume) is not bool or (status, next_action, can_resume) not in _APPROVAL_STATES.get(turn_status, ()):
        raise _invalid_response()
    return {"status": status, "nextAction": next_action, "canResume": can_resume}


def _project_receipt(raw: Any, status: Literal["completed", "failed_final"]) -> ConversationReceipt:
    if not isinstance(raw, dict) or raw.get("status") != status:
        raise _invalid_response()
    receipt: ConversationReceipt = {"status": status}
    for key in _RECEIPT_FIELDS:
        if key in raw:
            value = raw[key]
            if (key == "code") != (status == "failed_final") or not _bounded_text(value, 1024):
                raise _invalid_response()
            receipt[key] = value
    return receipt


def _project_usage(raw: Any) -> Usage:
    if not isinstance(raw, dict) or "cacheReadTokens" not in raw:
        raise _invalid_response()
    input_tokens = _app_count(raw.get("inputTokens"))
    output_tokens = _app_count(raw.get("outputTokens"))
    total_tokens = _app_count(raw.get("totalTokens"))
    cached = raw["cacheReadTokens"]
    cache_read_tokens = None if cached is None else _app_count(cached)
    if total_tokens != input_tokens + output_tokens or (
        cache_read_tokens is not None and cache_read_tokens > input_tokens
    ):
        raise _invalid_response()
    return {
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "totalTokens": total_tokens,
        "cacheReadTokens": cache_read_tokens,
    }


def _project_metering(raw: Any) -> ConversationMetering:
    if not isinstance(raw, dict):
        raise _invalid_response()
    request_id, model = raw.get("requestId"), raw.get("model")
    if not _bounded_text(request_id, 128) or not _bounded_text(model, 128):
        raise _invalid_response()
    metering: ConversationMetering = {"requestId": request_id, "model": model}
    if "usage" in raw:
        metering["usage"] = _project_usage(raw["usage"])
    if "budget" in raw:
        budget = raw["budget"]
        if not isinstance(budget, dict) or budget.get("status") not in ("held", "estimated", "billed"):
            raise _invalid_response()
        metering["budget"] = {"status": budget["status"], "amount": _app_count(budget.get("amount"))}
    return metering


def _project_turn(row: Any, cards_enabled: bool) -> ConversationTurn:
    if not isinstance(row, dict):
        raise _invalid_response()
    turn_id, turn_input, status, text = (row.get(key) for key in ("id", "input", "status", "text"))
    if (
        not isinstance(turn_id, str) or not _TURN_ID.fullmatch(turn_id)
        or not _valid_input(turn_input) or status not in _STATUSES or not isinstance(text, str)
    ):
        raise _invalid_response()
    turn: ConversationTurn = {"id": turn_id, "input": turn_input, "status": status, "text": text}
    if "runId" in row:
        run_id = row["runId"]
        if not isinstance(run_id, str) or not _RUN_ID.fullmatch(run_id):
            raise _invalid_response()
        turn["runId"] = run_id
    if "taskId" in row:
        task_id = row["taskId"]
        if not isinstance(task_id, str) or not task_id.strip(_WHITESPACE):
            raise _invalid_response()
        turn["taskId"] = task_id
    approval_status = None
    if "approval" in row:
        if "runId" not in turn or not _UUID.fullmatch(turn["runId"]):
            raise _invalid_response()
        approval = _project_approval(row["approval"], status)
        turn["approval"] = approval
        approval_status = approval["status"]
    if approval_status == "completed" or approval_status == "failed_final":
        turn["receipt"] = _project_receipt(row.get("receipt"), approval_status)
    elif "receipt" in row:
        raise _invalid_response()
    if "metering" in row:
        turn["metering"] = _project_metering(row["metering"])
    if status == "waiting_input":
        turn["question"] = _project_question(row.get("question"))
    if cards_enabled and "cards" in row:
        cards = row["cards"]
        if not isinstance(cards, list) or len(cards) > 8:
            raise _invalid_response()
        projected_cards: list[ChatCard] = []
        for raw in cards:
            card = _project_card(raw)
            if card is None:
                raise _invalid_response()
            projected_cards.append(card)
        turn["cards"] = projected_cards
    if "citations" in row:
        citations = row["citations"]
        if not isinstance(citations, list):
            raise _invalid_response()
        references: list[Citation] = []
        for item in citations:
            if not isinstance(item, dict):
                raise _invalid_response()
            citation_id, revision = item.get("id"), item.get("revision")
            if any(not isinstance(value, str) or not value.strip(_WHITESPACE) for value in (citation_id, revision)):
                raise _invalid_response()
            references.append({"id": citation_id, "revision": revision})
        turn["citations"] = references
    return turn


def _project_list(data: Any) -> ConversationList:
    if not isinstance(data, dict) or "error" in data:
        raise _invalid_response()
    threads = data.get("threads")
    if (
        not isinstance(threads, list) or len(threads) > 32
        or any(not _bounded_text(thread, 128) for thread in threads)
        or len(set(threads)) != len(threads)
    ):
        raise _invalid_response()
    return {"threads": list(threads)}


def _project_snapshot(
    data: Any, *, thread: str, review: bool, cards_enabled: bool,
    target_id: str | None, sent_input: str | None,
) -> ConversationSnapshot:
    if not isinstance(data, dict) or "error" in data or data.get("thread") != thread:
        raise _invalid_response()
    rows = data.get("turns")
    if not isinstance(rows, list) or len(rows) > 32 or (review and rows):
        raise _invalid_response()
    turns = [_project_turn(row, cards_enabled) for row in rows]
    if len({turn["id"] for turn in turns}) != len(turns):
        raise _invalid_response()
    if target_id is not None:
        target = next((turn for turn in turns if turn["id"] == target_id), None)
        if target is None or (sent_input is not None and target["input"] != sent_input):
            raise _invalid_response()
    return {"thread": thread, "turns": turns}


def _conversation_list() -> _ConversationPost[ConversationList]:
    return "conversations", {"op": "list"}, None, _project_list


def _conversation_request(
    op: _Operation,
    thread: str,
    *,
    cards_enabled: bool,
    turn_id: str | None = None,
    input: str | None = None,
    question_id: str | None = None,
    answers: ConversationAnswers | None = None,
    decision: ConversationDecision | None = None,
    owner: str | None = None,
) -> _ConversationPost[ConversationSnapshot]:
    if not _bounded_text(thread, 128):
        raise _invalid_input()
    body: dict[str, Any] = {"op": op, "thread": thread}
    if op != "read":
        if op == "send" and turn_id is None:
            turn_id = str(uuid4())
        if not isinstance(turn_id, str) or not _TURN_ID.fullmatch(turn_id):
            raise _invalid_input()
        body["turnId"] = turn_id
    if op == "send":
        if not _valid_input(input):
            raise _invalid_input()
        body["input"] = input
    elif op == "answer":
        if not isinstance(question_id, str) or not _UUID.fullmatch(question_id):
            raise _invalid_input()
        body.update(questionId=question_id, answers=_wire_answers(answers))
    elif op == "review":
        if not _bounded_text(owner, 128) or decision not in _DECISIONS:
            raise _invalid_input()
        body.update(owner=owner, decision=decision)
    return "conversations", body, None, partial(
        _project_snapshot, thread=thread, review=op == "review", cards_enabled=cards_enabled,
        target_id=turn_id if op in ("send", "answer", "cancel") else None,
        sent_input=input if op == "send" else None,
    )


def _conversation_turn(
    thread: str, turn_id: str, *, cards_enabled: bool,
) -> _ConversationPost[ConversationTurn | None]:
    if not isinstance(turn_id, str) or not _TURN_ID.fullmatch(turn_id):
        raise _invalid_input()
    path, body, callback, project = _conversation_request("read", thread, cards_enabled=cards_enabled)
    body["turnId"] = turn_id

    def parse(data: Any) -> ConversationTurn | None:
        turns = project(data)["turns"]
        if not turns:
            return None
        if len(turns) != 1 or turns[0]["id"] != turn_id:
            raise _invalid_response()
        return turns[0]

    return path, body, callback, parse
