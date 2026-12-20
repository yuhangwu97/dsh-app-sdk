"""Request validation and public projections for model bill batches."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Sequence
from functools import partial
from typing import Any, Literal, TypedDict

from ._composed import _app_count
from ._conversations import _invalid_input, _invalid_response
from ._model_costs import (
    ModelCostRef,
    _BILL_KEY,
    _KEY,
    _ModelCostPost,
    _cost_text,
    _matches,
    _project_ref,
)
from ._protocol import ClientError, _WHITESPACE

ModelBillDecision = Literal["accept", "reject"]


class _BillFields(TypedDict):
    ref: ModelCostRef
    billId: str
    billed: int


class ModelBillItem(_BillFields, total=False):
    """One imported bill, with its amount in millionths of CNY."""

    providerRequestId: str


class _LineReview(TypedDict, total=False):
    reviewedBy: str | None


class ModelBillLine(_BillFields, _LineReview):
    """Current reconciliation outcome for one imported bill."""

    providerRequestId: str | None
    estimated: int | None
    delta: int | None
    status: Literal["matched", "pending_review", "difference", "conflict", "accepted", "rejected"]
    reason: Literal[
        "MISSING_RECEIPT", "NOT_DISPATCHED", "IN_PROGRESS",
        "PROVIDER_MISMATCH", "BILL_CONFLICT", "PENDING_DIFFERENCE",
    ] | None
    note: str | None


class _BatchReview(TypedDict, total=False):
    """Read-only metadata required together for two-person settlement."""

    importedBy: str
    pendingReview: int
    statementSha256: str
    supplier: str
    account: str
    currency: Literal["CNY"]


class ModelBillBatch(_BatchReview):
    """Batch totals and outcomes, with billed counting matched and accepted lines."""

    period: str
    app: str
    batchId: str
    matched: int
    differences: int
    conflicts: int
    accepted: int
    rejected: int
    billed: int
    items: list[ModelBillLine]


def _unique_bills(items: Sequence[_BillFields]) -> bool:
    bill_ids = {item["billId"] for item in items}
    refs = {
        (ref["app"], ref["requestId"], ref["nodeId"], ref["revision"])
        for ref in (item["ref"] for item in items)
    }
    return len(bill_ids) == len(refs) == len(items)


def _bill_item(raw: Any, app: str) -> ModelBillItem:
    if not isinstance(raw, dict) or raw.keys() - {"providerRequestId"} != {"ref", "billId", "billed"}:
        raise _invalid_input()
    ref_raw, bill_id = raw["ref"], raw["billId"]
    if (
        not isinstance(ref_raw, dict)
        or ref_raw.keys() != {"app", "requestId", "nodeId", "revision"}
        or not _matches(bill_id, _BILL_KEY)
    ):
        raise _invalid_input()
    try:
        ref = _project_ref(ref_raw)
        billed = _app_count(raw["billed"])
    except ClientError:
        raise _invalid_input() from None
    if ref["app"] != app or "\0" in ref["nodeId"]:
        raise _invalid_input()
    item: ModelBillItem = {"ref": ref, "billId": bill_id, "billed": billed}
    if "providerRequestId" in raw:
        provider_request_id = raw["providerRequestId"]
        if not _matches(provider_request_id, _BILL_KEY):
            raise _invalid_input()
        item["providerRequestId"] = provider_request_id
    return item


def _bill_text(value: Any, limit: int = 256) -> bool:
    return _cost_text(value, limit) and "\0" not in value and value == value.strip(_WHITESPACE)


def _project_bill_line(raw: Any, app: str, imported_by: str | None) -> ModelBillLine:
    if not isinstance(raw, dict):
        raise _invalid_response()
    ref = _project_ref(raw.get("ref"))
    bill_id, provider_request_id = raw["billId"], raw["providerRequestId"]
    if (
        ref["app"] != app
        or "\0" in ref["nodeId"]
        or not _matches(bill_id, _BILL_KEY)
        or (imported_by is not None and provider_request_id is None)
        or (provider_request_id is not None and not _matches(provider_request_id, _BILL_KEY))
    ):
        raise _invalid_response()

    billed = _app_count(raw["billed"])
    estimated = None if raw["estimated"] is None else _app_count(raw["estimated"])
    delta = raw["delta"]
    if delta != (None if estimated is None else billed - estimated) or (
        delta is not None and type(delta) is not int
    ):
        raise _invalid_response()

    status, reason, note = raw["status"], raw["reason"], raw["note"]
    if status not in ("matched", "pending_review", "difference", "conflict", "accepted", "rejected"):
        raise _invalid_response()
    if status == "pending_review" and (imported_by is None or delta != 0):
        raise _invalid_response()
    if status == "difference" and delta == 0:
        raise _invalid_response()
    if status == "conflict":
        if reason not in (
            "MISSING_RECEIPT", "NOT_DISPATCHED", "IN_PROGRESS",
            "PROVIDER_MISMATCH", "BILL_CONFLICT", "PENDING_DIFFERENCE",
        ):
            raise _invalid_response()
    elif reason is not None:
        raise _invalid_response()
    decided = status in ("accepted", "rejected")
    if (decided and not _bill_text(note)) or (not decided and note is not None):
        raise _invalid_response()

    line: ModelBillLine = {
        "ref": ref,
        "billId": bill_id,
        "billed": billed,
        "providerRequestId": provider_request_id,
        "estimated": estimated,
        "delta": delta,
        "status": status,
        "reason": reason,
        "note": note,
    }
    if imported_by is not None:
        reviewer = raw["reviewedBy"]
        if decided and (not _bill_text(reviewer) or reviewer == imported_by):
            raise _invalid_response()
        if not decided and reviewer is not None:
            raise _invalid_response()
        line["reviewedBy"] = reviewer
    elif "reviewedBy" in raw:
        raise _invalid_response()
    return line


def _project_bill_batch(raw: Any, *, body: dict[str, Any]) -> ModelBillBatch:
    if not isinstance(raw, dict) or "error" in raw or any(
        raw.get(key) != body[key] for key in ("period", "app", "batchId")
    ):
        raise _invalid_response()
    rows = raw.get("items")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 200:
        raise _invalid_response()
    imported_by = raw.get("importedBy")
    if raw.keys() & {"importedBy", "pendingReview", "statementSha256", "supplier", "account", "currency"}:
        if (
            not _bill_text(imported_by)
            or not _bill_text(raw.get("supplier"), 160)
            or not _bill_text(raw.get("account"), 160)
            or not isinstance(raw.get("statementSha256"), str)
            or not re.fullmatch(r"[a-f0-9]{64}", raw["statementSha256"])
            or raw.get("currency") != "CNY"
        ):
            raise _invalid_response()
    items = [_project_bill_line(row, body["app"], imported_by) for row in rows]
    if not _unique_bills(items) or sum(item["billed"] for item in items) > 2**53 - 1:
        raise _invalid_response()

    counts = Counter(item["status"] for item in items)
    billed = sum(item["billed"] for item in items if item["status"] in ("matched", "accepted"))
    if (
        _app_count(raw.get("matched")) != counts["matched"]
        or (imported_by is not None and _app_count(raw.get("pendingReview")) != counts["pending_review"])
        or _app_count(raw.get("differences")) != counts["difference"]
        or _app_count(raw.get("conflicts")) != counts["conflict"]
        or _app_count(raw.get("accepted")) != counts["accepted"]
        or _app_count(raw.get("rejected")) != counts["rejected"]
        or _app_count(raw.get("billed")) != billed
    ):
        raise _invalid_response()

    if body["op"] == "import":
        submitted = body["items"]
        if len(submitted) != len(items) or any(
            actual["ref"] != expected["ref"]
            or actual["billId"] != expected["billId"]
            or actual["billed"] != expected["billed"]
            or actual["providerRequestId"] != expected.get("providerRequestId")
            for actual, expected in zip(items, submitted)
        ):
            raise _invalid_response()
    elif body["op"] == "resolve":
        status = "accepted" if body["decision"] == "accept" else "rejected"
        if not any(
            item["billId"] == body["billId"] and item["status"] == status and item["note"] == body["note"]
            for item in items
        ):
            raise _invalid_response()

    batch: ModelBillBatch = {
        "period": body["period"],
        "app": body["app"],
        "batchId": body["batchId"],
        "matched": counts["matched"],
        "differences": counts["difference"],
        "conflicts": counts["conflict"],
        "accepted": counts["accepted"],
        "rejected": counts["rejected"],
        "billed": billed,
        "items": items,
    }
    if imported_by is not None:
        batch["importedBy"] = imported_by
        batch["pendingReview"] = counts["pending_review"]
        batch["statementSha256"] = raw["statementSha256"]
        batch["supplier"] = raw["supplier"]
        batch["account"] = raw["account"]
        batch["currency"] = "CNY"
    return batch


def _batch_body(
    op: Literal["import", "batch", "resolve"], period: str, app: str, batch_id: str,
) -> dict[str, Any]:
    if not _cost_text(period, 160) or not _matches(app, _KEY) or not _matches(batch_id, _BILL_KEY):
        raise _invalid_input()
    return {"op": op, "period": period, "app": app, "batchId": batch_id}


def _batch_post(body: dict[str, Any]) -> _ModelCostPost[ModelBillBatch]:
    return "model-costs", body, None, partial(_project_bill_batch, body=body)


def _import_model_bills(
    period: str, app: str, batch_id: str, items: Sequence[ModelBillItem],
) -> _ModelCostPost[ModelBillBatch]:
    body = _batch_body("import", period, app, batch_id)
    if not isinstance(items, Sequence) or not 1 <= len(items) <= 200:
        raise _invalid_input()
    batch_items = [_bill_item(item, app) for item in items]
    if not _unique_bills(batch_items) or sum(item["billed"] for item in batch_items) > 2**53 - 1:
        raise _invalid_input()
    body["items"] = batch_items
    return _batch_post(body)


def _read_model_bill_batch(period: str, app: str, batch_id: str) -> _ModelCostPost[ModelBillBatch]:
    return _batch_post(_batch_body("batch", period, app, batch_id))


def _resolve_model_difference(
    period: str, app: str, batch_id: str, bill_id: str, decision: ModelBillDecision, note: str,
) -> _ModelCostPost[ModelBillBatch]:
    body = _batch_body("resolve", period, app, batch_id)
    if not _matches(bill_id, _BILL_KEY) or decision not in ("accept", "reject") or not isinstance(note, str):
        raise _invalid_input()
    note = note.strip(_WHITESPACE)
    if not _cost_text(note, 256) or "\0" in note:
        raise _invalid_input()
    body.update(billId=bill_id, decision=decision, note=note)
    return _batch_post(body)
