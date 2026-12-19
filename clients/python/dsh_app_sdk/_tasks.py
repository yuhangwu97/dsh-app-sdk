"""Request bodies and public projections shared by both /v1/tasks clients."""

from __future__ import annotations

import json
from typing import Any, Callable, Literal, TypeVar, TypedDict, get_args

from ._composed import _app_body, _app_count
from ._protocol import ClientError, _SURROGATE_RE

TaskStatus = Literal["queued", "running", "completed", "cancelled", "pending_approval", "failed"]
TaskApprovalStatus = Literal["running", "completed", "failed", "rejected"]


class _TaskFields(TypedDict, total=False):
    attempt: int
    recovery: Literal["review"]
    runId: str
    approvalStatus: TaskApprovalStatus


class TaskSnapshot(_TaskFields):
    taskId: str
    status: TaskStatus


class TaskResult(TypedDict):
    text: str


_Result = TypeVar("_Result")
_TaskPost = tuple[Literal["tasks"], dict[str, Any], None, Callable[[Any], _Result]]
_STATUSES = get_args(TaskStatus)
_APPROVALS = {
    "pending_approval": ("running",),
    "completed": ("completed",),
    "failed": ("failed", "rejected"),
}
_MAX_TEXT = 65_536


def _valid_text(value: Any, limit: int) -> bool:
    return (
        isinstance(value, str)
        and len(value) <= limit
        and bool(value.replace("\ufeff", "").strip())
        and not _SURROGATE_RE.search(value)
        and len(value.encode("utf-16-le")) <= 2 * limit
    )


def _snapshot(data: Any, task_id: str) -> TaskSnapshot:
    if not isinstance(data, dict) or "error" in data or data.get("taskId") != task_id:
        raise ClientError(200, "INVALID_RESPONSE")
    status = data.get("status")
    if status not in _STATUSES:
        raise ClientError(200, "INVALID_RESPONSE")
    state: TaskSnapshot = {"taskId": task_id, "status": status}
    if "attempt" in data:
        state["attempt"] = _app_count(data["attempt"])
    if "recovery" in data:
        if status != "running" or data["recovery"] != "review":
            raise ClientError(200, "INVALID_RESPONSE")
        state["recovery"] = "review"
    if status == "pending_approval":
        if not _valid_text(data.get("runId"), 256):
            raise ClientError(200, "INVALID_RESPONSE")
        state["runId"] = data["runId"]
    elif "runId" in data:
        raise ClientError(200, "INVALID_RESPONSE")
    if "approvalStatus" in data:
        if data["approvalStatus"] not in _APPROVALS.get(status, ()):
            raise ClientError(200, "INVALID_RESPONSE")
        state["approvalStatus"] = data["approvalStatus"]
    return state


def _task_read(action: Literal["status", "cancel"], task_id: str) -> _TaskPost[TaskSnapshot]:
    if action not in ("status", "cancel") or not _valid_text(task_id, 256):
        raise ClientError(None, "INVALID_INPUT")
    body = {"action": action, "taskId": task_id}
    return "tasks", body, None, lambda data: _snapshot(data, task_id)


def _task_start(
    task_id: str, input: str, thread: str | None = None, query: str | None = None
) -> _TaskPost[TaskSnapshot]:
    if (
        not _valid_text(task_id, 256)
        or not _valid_text(input, _MAX_TEXT)
        or input.replace("\ufeff", "").lstrip().startswith("/")
        or (thread is not None and not _valid_text(thread, 256))
        or (query is not None and not _valid_text(query, _MAX_TEXT))
    ):
        raise ClientError(None, "INVALID_INPUT")
    request = _app_body(input, thread, query)
    # The gateway also caps the compact JSON of the nested request in UTF-8 bytes.
    encoded = json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > _MAX_TEXT:
        raise ClientError(None, "INVALID_INPUT")
    body = {"action": "start", "taskId": task_id, "request": request}
    return "tasks", body, None, lambda data: _snapshot(data, task_id)


def _task_result(task_id: str) -> _TaskPost[TaskResult]:
    if not _valid_text(task_id, 256):
        raise ClientError(None, "INVALID_INPUT")

    def project(data: Any) -> TaskResult:
        if _snapshot(data, task_id)["status"] != "completed":
            raise ClientError(200, "INVALID_RESPONSE")
        result = data.get("result")
        if not isinstance(result, dict) or "error" in result or not _valid_text(result.get("text"), _MAX_TEXT):
            raise ClientError(200, "INVALID_RESPONSE")
        return {"text": result["text"]}

    return "tasks", {"action": "result", "taskId": task_id}, None, project
