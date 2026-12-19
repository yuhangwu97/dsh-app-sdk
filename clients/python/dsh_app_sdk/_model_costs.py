"""Request validation and public projections for POST /v1/model-costs."""

from __future__ import annotations

import re
from functools import partial
from typing import Any, Callable, Literal, TypeGuard, TypedDict, TypeVar

from ._composed import _app_count
from ._conversations import _invalid_input, _invalid_response, _project_usage
from ._protocol import ClientError, Usage, _SURROGATE_RE, _utf16_length


class ModelCostRef(TypedDict):
    """Identity of a model dispatch within an accounting period."""

    app: str
    requestId: str
    nodeId: str
    revision: int


class ModelCostRow(TypedDict):
    """One ledger receipt with amounts in millionths of CNY."""

    period: str
    ref: ModelCostRef
    provider: str
    model: str
    status: Literal["unknown", "not_dispatched", "estimated", "billed"]
    reserve: int
    usage: Usage | None
    estimated: int | None
    billed: int | None
    billId: str | None
    responseModel: str | None
    providerRequestId: str | None


class ModelCostSummary(TypedDict):
    """Ledger totals in millionths of CNY and aggregate model usage."""

    period: str
    count: int
    unknown: int
    notDispatched: int
    estimatedCount: int
    billedCount: int
    held: int
    estimated: int
    billed: int
    spent: int
    usage: Usage
    usageCount: int


_Result = TypeVar("_Result")
_ModelCostPost = tuple[Literal["model-costs"], dict[str, Any], None, Callable[[Any], _Result]]
_KEY = re.compile(r"[a-zA-Z0-9_-]{1,64}")
_BILL_KEY = re.compile(r"[a-zA-Z0-9_.:-]{1,160}")


def _matches(value: Any, pattern: re.Pattern[str]) -> TypeGuard[str]:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _cost_text(value: Any, limit: int) -> TypeGuard[str]:
    return (
        isinstance(value, str)
        and 0 < len(value) <= limit
        and _utf16_length(value) <= limit
        and _SURROGATE_RE.search(value) is None
    )


def _project_ref(raw: Any) -> ModelCostRef:
    if not isinstance(raw, dict):
        raise _invalid_response()
    app, request_id, node_id = raw.get("app"), raw.get("requestId"), raw.get("nodeId")
    if not _matches(app, _KEY) or not _matches(request_id, _KEY) or not _cost_text(node_id, 160):
        raise _invalid_response()
    return {
        "app": app,
        "requestId": request_id,
        "nodeId": node_id,
        "revision": _app_count(raw.get("revision"), 1),
    }


def _project_row(
    raw: Any, *, period: str, ref: ModelCostRef, bill_id: str | None = None,
    billed: int | None = None, provider_request_id: str | None = None,
) -> ModelCostRow:
    if not isinstance(raw, dict) or "error" in raw or raw.get("period") != period:
        raise _invalid_response()
    actual_ref = _project_ref(raw.get("ref"))
    provider, model, status = raw.get("provider"), raw.get("model"), raw.get("status")
    if actual_ref != ref or not _matches(provider, _KEY) or not _cost_text(model, 100):
        raise _invalid_response()

    # Nullable fields must still be present. The POST handler normalizes missing keys.
    actual_bill_id = raw["billId"]
    response_model = raw["responseModel"]
    actual_provider_request_id = raw["providerRequestId"]
    if (
        (actual_bill_id is not None and not _matches(actual_bill_id, _BILL_KEY))
        or (response_model is not None and not _cost_text(response_model, 100))
        or (actual_provider_request_id is not None and not _matches(actual_provider_request_id, _BILL_KEY))
    ):
        raise _invalid_response()
    estimated = None if raw["estimated"] is None else _app_count(raw["estimated"])
    actual_billed = None if raw["billed"] is None else _app_count(raw["billed"])
    if (
        status not in ("unknown", "not_dispatched", "estimated", "billed")
        or (status == "unknown" and (estimated is not None or actual_billed is not None))
        or (status == "not_dispatched" and (actual_billed != 0 or actual_bill_id is not None))
        or (status == "estimated" and (estimated is None or actual_billed is not None))
        or (status == "billed" and actual_billed is None)
    ):
        raise _invalid_response()
    if bill_id is not None and (
        status != "billed" or actual_bill_id != bill_id or actual_billed != billed
        or actual_provider_request_id != provider_request_id
    ):
        raise _invalid_response()

    return {
        "period": period,
        "ref": actual_ref,
        "provider": provider,
        "model": model,
        "status": status,
        "reserve": _app_count(raw.get("reserve")),
        "usage": None if raw["usage"] is None else _project_usage(raw["usage"]),
        "estimated": estimated,
        "billed": actual_billed,
        "billId": actual_bill_id,
        "responseModel": response_model,
        "providerRequestId": actual_provider_request_id,
    }


def _project_summary(raw: Any, *, period: str) -> ModelCostSummary:
    if not isinstance(raw, dict) or "error" in raw or raw.get("period") != period:
        raise _invalid_response()
    summary: ModelCostSummary = {
        "period": period,
        "count": _app_count(raw.get("count")),
        "unknown": _app_count(raw.get("unknown")),
        "notDispatched": _app_count(raw.get("notDispatched")),
        "estimatedCount": _app_count(raw.get("estimatedCount")),
        "billedCount": _app_count(raw.get("billedCount")),
        "held": _app_count(raw.get("held")),
        "estimated": _app_count(raw.get("estimated")),
        "billed": _app_count(raw.get("billed")),
        "spent": _app_count(raw.get("spent")),
        "usage": _project_usage(raw.get("usage")),
        "usageCount": _app_count(raw.get("usageCount")),
    }
    if (
        summary["count"] != summary["unknown"] + summary["notDispatched"]
        + summary["estimatedCount"] + summary["billedCount"]
        or summary["spent"] != summary["estimated"] + summary["billed"]
        or summary["usageCount"] > summary["count"]
        or (summary["usageCount"] == 0 and summary["usage"]["totalTokens"] != 0)
    ):
        raise _invalid_response()
    return summary


def _receipt_body(op: Literal["receipt", "reconcile"], period: str, ref: ModelCostRef) -> dict[str, Any]:
    if not _cost_text(period, 160):
        raise _invalid_input()
    try:
        return {"op": op, "period": period, "ref": _project_ref(ref)}
    except ClientError:
        raise _invalid_input() from None


def _model_cost_receipt(period: str, ref: ModelCostRef) -> _ModelCostPost[ModelCostRow]:
    body = _receipt_body("receipt", period, ref)
    return "model-costs", body, None, partial(_project_row, period=period, ref=body["ref"])


def _reconcile_model_cost(
    period: str, ref: ModelCostRef, bill_id: str, billed: int, provider_request_id: str | None,
) -> _ModelCostPost[ModelCostRow]:
    body = _receipt_body("reconcile", period, ref)
    if not _matches(bill_id, _BILL_KEY) or (
        provider_request_id is not None and not _matches(provider_request_id, _BILL_KEY)
    ):
        raise _invalid_input()
    try:
        billed = _app_count(billed)
    except ClientError:
        raise _invalid_input() from None
    body.update(billId=bill_id, billed=billed)
    if provider_request_id is not None:
        body["providerRequestId"] = provider_request_id
    return "model-costs", body, None, partial(
        _project_row, period=period, ref=body["ref"], bill_id=bill_id, billed=billed,
        provider_request_id=provider_request_id,
    )


def _model_cost_summary(period: str, app: str | None) -> _ModelCostPost[ModelCostSummary]:
    if not _cost_text(period, 160) or (app is not None and not _matches(app, _KEY)):
        raise _invalid_input()
    body = {"op": "summary", "period": period}
    if app is not None:
        body["app"] = app
    return "model-costs", body, None, partial(_project_summary, period=period)
