"""Shared request validation and public projections for POST /v1/inbox."""

from __future__ import annotations

import re
from functools import partial
from typing import Any, Callable, Literal, TypeVar, TypedDict, cast, get_args

from ._composed import _app_count as _safe_count
from ._protocol import ClientError, _items

InboxView = Literal["mine", "pending", "handled"]
InboxDecision = Literal["approve", "reject", "reconcile"]
InboxAction = InboxDecision | Literal["assign", "withdraw"]
InboxStatus = Literal["pending_approval", "running", "completed", "failed", "rejected", "withdrawn"]


class _EventFields(TypedDict, total=False):
    role: str
    comment: str
    assignee: str


class InboxEvent(_EventFields):
    user: str
    at: int
    action: InboxAction


class _ItemFields(TypedDict, total=False):
    stage: str
    canResume: bool
    reference: str
    assignee: str
    revision: str


class InboxItem(_ItemFields):
    runId: str
    tool: str
    owner: str
    message: str
    createdAt: int
    status: InboxStatus
    overdue: bool
    history: list[InboxEvent]


class _PageFields(TypedDict, total=False):
    cursor: str


class InboxPage(_PageFields):
    items: list[InboxItem]


_Result = TypeVar("_Result")
_Choice = TypeVar("_Choice", bound=str)
_InboxPost = tuple[Literal["inbox"], dict[str, Any], None, Callable[[Any], _Result]]
_VIEWS: tuple[InboxView, ...] = get_args(InboxView)
_DECISIONS: tuple[InboxDecision, ...] = get_args(InboxDecision)
_ACTIONS: tuple[InboxAction, ...] = (*_DECISIONS, "assign", "withdraw")
_STATUSES: tuple[InboxStatus, ...] = get_args(InboxStatus)
_DEFAULT_LIMIT = 20
_MAX_LIMIT = 100
_MAX_HISTORY = 128
_MAX_REVISION = 128
_UUID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
    r"|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff"
)
# Match the gateway's JavaScript /\S/ and UTF-16 string limits.
_WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
    "\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def _invalid_input() -> ClientError:
    return ClientError(None, "INVALID_INPUT")


def _invalid_response() -> ClientError:
    return ClientError(200, "INVALID_RESPONSE")


def _bounded_text(
    value: Any, limit: int = 256, *, invalid: Callable[[], ClientError] = _invalid_response
) -> str:
    if (
        not isinstance(value, str)
        or len(value) > limit
        or not value.strip(_WHITESPACE)
        or len(value.encode("utf-16-le", "surrogatepass")) > 2 * limit
    ):
        raise invalid()
    return value


def _uuid(value: Any, *, invalid: Callable[[], ClientError] = _invalid_response) -> str:
    if not isinstance(value, str) or not _UUID.fullmatch(value):
        raise invalid()
    return value


def _choice(
    value: Any, options: tuple[_Choice, ...], *, invalid: Callable[[], ClientError] = _invalid_response
) -> _Choice:
    if not isinstance(value, str) or value not in options:
        raise invalid()
    return cast(_Choice, value)


def _record(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or "error" in value:
        raise _invalid_response()
    return value


def _project_event(value: Any) -> InboxEvent:
    if not isinstance(value, dict):
        raise _invalid_response()
    event: InboxEvent = {
        "user": _bounded_text(value.get("user")),
        "at": _safe_count(value.get("at")),
        "action": _choice(value.get("action"), _ACTIONS),
    }
    if "role" in value:
        event["role"] = _bounded_text(value["role"])
    if "comment" in value:
        event["comment"] = _bounded_text(value["comment"], 2048)
    if "assignee" in value:
        event["assignee"] = _bounded_text(value["assignee"])
    return event


def _project_item(value: Any, *, run_id: str | None = None) -> InboxItem:
    raw = _record(value)
    item_id = _uuid(raw.get("runId"))
    status = _choice(raw.get("status"), _STATUSES)
    overdue = raw.get("overdue")
    history = _items(raw.get("history"))
    if (
        (run_id is not None and item_id != run_id)
        or type(overdue) is not bool
        or len(history) > _MAX_HISTORY
    ):
        raise _invalid_response()
    item: InboxItem = {
        "runId": item_id,
        "tool": _bounded_text(raw.get("tool")),
        "owner": _bounded_text(raw.get("owner")),
        "message": _bounded_text(raw.get("message"), 2048),
        "createdAt": _safe_count(raw.get("createdAt")),
        "status": status,
        "overdue": overdue,
        "history": [_project_event(event) for event in history],
    }
    if "stage" in raw:
        item["stage"] = _bounded_text(raw["stage"])
    if "reference" in raw:
        item["reference"] = _bounded_text(raw["reference"])
    if "assignee" in raw:
        item["assignee"] = _bounded_text(raw["assignee"])
    if "revision" in raw:
        item["revision"] = _bounded_text(raw["revision"], _MAX_REVISION)
    if "canResume" in raw:
        can_resume = raw["canResume"]
        if status != "running" or type(can_resume) is not bool:
            raise _invalid_response()
        item["canResume"] = can_resume
    return item


def _project_page(value: Any, *, cursor: str | None, limit: int) -> InboxPage:
    raw = _record(value)
    rows = _items(raw.get("items"))
    if len(rows) > limit:
        raise _invalid_response()
    items = [_project_item(row) for row in rows]
    if len({item["runId"].lower() for item in items}) != len(items):
        raise _invalid_response()
    page: InboxPage = {"items": items}
    if "cursor" in raw:
        next_cursor = _uuid(raw["cursor"])
        if cursor is not None and next_cursor.lower() <= cursor.lower():
            raise _invalid_response()
        page["cursor"] = next_cursor
    return page


def _inbox_list(
    view: InboxView | None, cursor: str | None, limit: int | None
) -> _InboxPost[InboxPage]:
    body: dict[str, Any] = {"op": "list"}
    if view is not None:
        body["view"] = _choice(view, _VIEWS, invalid=_invalid_input)
    if cursor is not None:
        body["cursor"] = _uuid(cursor, invalid=_invalid_input)
    if limit is not None:
        if type(limit) is not int or not 1 <= limit <= _MAX_LIMIT:
            raise _invalid_input()
        body["limit"] = limit
    page_limit = _DEFAULT_LIMIT if limit is None else limit
    return "inbox", body, None, partial(_project_page, cursor=cursor, limit=page_limit)


def _inbox_item(
    op: Literal["get", "review", "assign", "withdraw"],
    run_id: str,
    *,
    decision: InboxDecision | None = None,
    comment: str | None = None,
    assignee: str | None = None,
    expected_revision: str | None = None,
) -> _InboxPost[InboxItem]:
    body = {"op": op, "runId": _uuid(run_id, invalid=_invalid_input)}
    if op == "review":
        body["decision"] = _choice(decision, _DECISIONS, invalid=_invalid_input)
        if comment is not None:
            body["comment"] = _bounded_text(comment, 2048, invalid=_invalid_input)
    elif op == "assign":
        body["assignee"] = _bounded_text(assignee, invalid=_invalid_input)
    if op != "get" and expected_revision is not None:
        body["expectedRevision"] = _bounded_text(expected_revision, _MAX_REVISION, invalid=_invalid_input)

    def parse(value: Any) -> InboxItem:
        item = _project_item(value, run_id=run_id)
        if op == "assign" and (
            item.get("assignee") != body["assignee"] or item["status"] != "pending_approval"
        ):
            raise _invalid_response()
        if op == "withdraw" and item["status"] != "withdrawn":
            raise _invalid_response()
        return item

    return "inbox", body, None, parse
