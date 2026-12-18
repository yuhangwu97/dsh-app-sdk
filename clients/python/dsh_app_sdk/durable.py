"""In-process durable workflows with CAS checkpoints, approvals, and receipt reconciliation."""

from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import threading
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal, Protocol, runtime_checkable

from .runtime import (
    AppError,
    CancelCheck,
    Principal,
    _resolve_async,
    _resolve_sync,
    identity,
)

DurableAction = Literal[
    "start", "status", "result", "review", "resume", "retry", "execute", "reconcile"
]
DurableStatus = Literal["ready", "pending", "running", "failed", "rejected", "completed"]
ReviewDecision = Literal["approve", "reject"]

_STEP_NAME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_MAX_NODES = 32
_MAX_STATE_BYTES = 65_536
_MAX_RECORD_BYTES = 3_000_000
_MAX_ID_LEN = 256


@runtime_checkable
class CheckpointStore(Protocol):
    """Compare-and-swap persistence backend for durable workflows."""

    tenant: str | None

    def read(self, key: str) -> str | None | Awaitable[str | None]: ...

    def compare_and_swap(
        self,
        key: str,
        expected: str | None,
        next_value: str,
    ) -> bool | Awaitable[bool]: ...


class MemoryCheckpointStore:
    """Thread-safe in-memory CAS CheckpointStore."""

    def __init__(self, *, tenant: str | None = None):
        if tenant is not None and (not isinstance(tenant, str) or not tenant.strip()):
            raise AppError("INVALID_INPUT", "Invalid store tenant")
        self.tenant: str | None = tenant
        self._lock = threading.Lock()
        self._rows: dict[str, str] = {}

    def read(self, key: str) -> str | None:
        with self._lock:
            return self._rows.get(key)

    def compare_and_swap(self, key: str, expected: str | None, next_value: str) -> bool:
        with self._lock:
            current = self._rows.get(key)
            if current != expected:
                return False
            self._rows[key] = next_value
            return True


@dataclass(frozen=True)
class Review:
    """Approval gate decision submitted to durable_workflow.review()."""

    step: str
    reviewer: Principal
    decision: ReviewDecision


@dataclass(frozen=True)
class DurableProgress:
    """Current durable run cursor and status."""

    step: str
    attempt: int
    status: DurableStatus
    retryable: bool | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "step": self.step,
            "attempt": self.attempt,
            "status": self.status,
        }
        if self.status == "failed":
            out["retryable"] = bool(self.retryable)
        return out


@dataclass(frozen=True)
class DurableContext:
    """Execution context passed to durable steps and read_receipt callbacks."""

    name: str
    version: str
    run_id: str
    owner: Principal
    principal: Principal
    step: str
    attempt: int
    idempotency_key: str
    cancelled: CancelCheck | None
    check_access: Callable[[], Any]


@dataclass(frozen=True)
class _StepNode:
    name: str
    fn: Callable[[Any, DurableContext], Any]
    idempotent: bool
    reconcile_on_error: bool
    read_receipt: Callable[[DurableContext], Any] | None
    kind: Literal["step"] = "step"


@dataclass(frozen=True)
class _ApprovalNode:
    name: str
    allow: Callable[[Any, dict[str, Any]], Any]
    kind: Literal["approval"] = "approval"


_Node = _StepNode | _ApprovalNode


def _invalid() -> Any:
    raise AppError("INVALID_INPUT", "invalid durable workflow or transition")


def _compact_json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _sha256(parts: list[Any]) -> str:
    return hashlib.sha256(_compact_json(parts).encode("utf-8")).hexdigest()


def _valid_id(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip()) and len(value) <= _MAX_ID_LEN


def _strict_json_equal(a: Any, b: Any) -> bool:
    """Deep equality distinguishing bool vs int and matching JSON round-trip types."""
    if type(a) is not type(b):
        # Allow int/float comparison ONLY if exact same type; JSON never confuses bool/int.
        return False
    if a is None or isinstance(a, (bool, int, str)):
        return a == b
    if isinstance(a, float):
        return math.isfinite(a) and math.isfinite(b) and a == b and (
            math.copysign(1.0, a) == math.copysign(1.0, b) if a == 0.0 else True
        )
    if isinstance(a, list):
        return len(a) == len(b) and all(_strict_json_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict):
        if len(a) != len(b) or a.keys() != b.keys():
            return False
        return all(
            isinstance(k, str) and _strict_json_equal(a[k], b[k]) for k in a
        )
    return False


def _snapshot(data: Any) -> Any:
    """Validate plain JSON round-trip without silent loss or type coercion, max 65,536 bytes."""
    try:
        raw = _compact_json(data)
        if len(raw.encode("utf-8")) > _MAX_STATE_BYTES:
            _invalid()
        loaded = json.loads(raw)
        if not _strict_json_equal(loaded, data):
            _invalid()
        return loaded
    except AppError:
        raise
    except Exception:
        _invalid()


def _valid_person_dict(obj: Any) -> bool:
    return (
        isinstance(obj, dict)
        and set(obj.keys()) == {"tenant", "user"}
        and _valid_id(obj["tenant"])
        and _valid_id(obj["user"])
    )


def _valid_review_dict(obj: Any, *, with_state: bool) -> bool:
    expected_keys = {"step", "reviewer", "decision", "state"} if with_state else {
        "step",
        "reviewer",
        "decision",
    }
    if not isinstance(obj, dict) or set(obj.keys()) != expected_keys:
        return False
    if not isinstance(obj["step"], str) or not _STEP_NAME_RE.fullmatch(obj["step"]):
        return False
    if not _valid_person_dict(obj["reviewer"]):
        return False
    if obj["decision"] not in ("approve", "reject"):
        return False
    if with_state:
        try:
            raw = _compact_json(obj["state"])
            if len(raw.encode("utf-8")) > _MAX_STATE_BYTES:
                return False
        except Exception:
            return False
    return True


def _decode_record(raw: str) -> dict[str, Any]:
    try:
        if not isinstance(raw, str) or len(raw.encode("utf-8")) > _MAX_RECORD_BYTES:
            raise ValueError()
        row = json.loads(raw)
        expected_keys = {
            "name",
            "version",
            "runId",
            "owner",
            "plan",
            "index",
            "attempt",
            "status",
            "state",
            "reviews",
        }
        if not isinstance(row, dict) or set(row.keys()) != expected_keys:
            raise ValueError()
        if (
            not _valid_id(row["name"])
            or not _valid_id(row["version"])
            or not _valid_id(row["runId"])
            or not _valid_person_dict(row["owner"])
            or not isinstance(row["plan"], str)
            or not _SHA256_RE.fullmatch(row["plan"])
            or type(row["index"]) is not int
            or row["index"] < 0
            or type(row["attempt"]) is not int
            or row["attempt"] < 0
            or row["status"] not in ("ready", "pending", "running", "failed", "rejected", "completed")
            or not isinstance(row["reviews"], list)
            or len(row["reviews"]) > _MAX_NODES
            or not all(_valid_review_dict(r, with_state=True) for r in row["reviews"])
        ):
            raise ValueError()
        if len(_compact_json(row["state"]).encode("utf-8")) > _MAX_STATE_BYTES:
            raise ValueError()
        return row
    except Exception:
        raise AppError("RUNTIME_FAILED", "invalid durable record") from None


def _validate_cursor(row: dict[str, Any], nodes: tuple[_Node, ...]) -> None:
    idx = row["index"]
    if idx < 0 or idx >= len(nodes):
        raise AppError("RUNTIME_FAILED", "invalid durable cursor")
    current = nodes[idx]
    status = row["status"]
    gate = status in ("pending", "rejected")
    started = status != "ready" and not gate
    upto = idx + (1 if status == "rejected" else 0)
    gates = [n for n in nodes[:upto] if n.kind == "approval"]
    reviews = row["reviews"]
    if (
        gate != (current.kind == "approval")
        or started != (row["attempt"] > 0)
        or (current.kind == "step" and row["attempt"] > 1 and not current.idempotent)
        or (status == "completed" and idx != len(nodes) - 1)
        or len(gates) != len(reviews)
    ):
        raise AppError("RUNTIME_FAILED", "invalid durable cursor")
    for i, rev in enumerate(reviews):
        expected_decision = "reject" if (status == "rejected" and i == len(gates) - 1) else "approve"
        if (
            rev["step"] != gates[i].name
            or rev["reviewer"]["tenant"] != row["owner"]["tenant"]
            or rev["decision"] != expected_decision
        ):
            raise AppError("RUNTIME_FAILED", "invalid durable cursor")
    if (
        status != "completed"
        and idx > 0
        and nodes[idx - 1].kind == "approval"
        and (not reviews or not _strict_json_equal(reviews[-1]["state"], row["state"]))
    ):
        raise AppError("RUNTIME_FAILED", "invalid durable state")


def _parse_review_arg(review: Review | Mapping[str, Any]) -> dict[str, Any]:
    if isinstance(review, Review):
        reviewer = identity(review.reviewer)
        out = {
            "step": review.step,
            "reviewer": {"tenant": reviewer.tenant, "user": reviewer.user},
            "decision": review.decision,
        }
    elif isinstance(review, Mapping) and set(review.keys()) == {"step", "reviewer", "decision"}:
        raw_rev = review["reviewer"]
        reviewer = identity(raw_rev)
        out = {
            "step": review["step"],
            "reviewer": {"tenant": reviewer.tenant, "user": reviewer.user},
            "decision": review["decision"],
        }
    else:
        _invalid()
    if not _valid_review_dict(out, with_state=False):
        _invalid()
    return out


def _parse_attempt_arg(spec: Mapping[str, Any]) -> tuple[str, int]:
    if not isinstance(spec, Mapping) or set(spec.keys()) != {"step", "attempt"}:
        _invalid()
    step = spec["step"]
    attempt = spec["attempt"]
    if (
        not isinstance(step, str)
        or not _STEP_NAME_RE.fullmatch(step)
        or type(attempt) is not int
        or attempt < 1
    ):
        _invalid()
    return step, attempt


def _parse_receipt(receipt: Any) -> dict[str, Any]:
    if not isinstance(receipt, Mapping):
        _invalid()
    status = receipt.get("status")
    if status == "completed" and set(receipt.keys()) == {"status", "output"}:
        return {"status": "completed", "output": receipt["output"]}
    if status == "failed" and set(receipt.keys()) == {"status"}:
        return {"status": "failed"}
    _invalid()


def _check_aborted(cancelled: CancelCheck | None) -> None:
    if cancelled is not None and cancelled():
        raise AppError("ABORTED")


class DurableWorkflow:
    """Linear durable workflow with CAS checkpoints, approvals, and receipt reconciliation."""

    def __init__(
        self,
        *,
        name: str,
        version: str,
        store: CheckpointStore,
        authorize: Callable[[dict[str, Any]], Any],
        nodes: tuple[_Node, ...] = (),
    ):
        if (
            not _valid_id(name)
            or not _valid_id(version)
            or store is None
            or not callable(getattr(store, "read", None))
            or not callable(getattr(store, "compare_and_swap", None))
            or not callable(authorize)
        ):
            _invalid()
        self._name = name
        self._version = version
        self._store = store
        self._authorize = authorize
        self._nodes = nodes
        plan_items: list[list[Any]] = []
        for n in nodes:
            if n.kind == "step" and n.reconcile_on_error:
                plan_items.append([n.name, n.kind, n.idempotent, "reconcileOnError"])
            else:
                plan_items.append([n.name, n.kind, n.kind == "step" and n.idempotent])
        self._plan: str = _sha256(plan_items)

    @property
    def plan(self) -> str:
        """SHA-256 digest of the workflow definition."""
        return self._plan

    def _add(self, node: _Node) -> DurableWorkflow:
        if (
            not isinstance(node.name, str)
            or not _STEP_NAME_RE.fullmatch(node.name)
            or len(self._nodes) >= _MAX_NODES
            or any(n.name == node.name for n in self._nodes)
        ):
            _invalid()
        return DurableWorkflow(
            name=self._name,
            version=self._version,
            store=self._store,
            authorize=self._authorize,
            nodes=self._nodes + (node,),
        )

    def step(
        self,
        name: str,
        fn: Callable[[Any, DurableContext], Any],
        *,
        idempotent: bool = False,
        reconcile_on_error: bool = False,
        read_receipt: Callable[[DurableContext], Any] | None = None,
    ) -> DurableWorkflow:
        if (
            not callable(fn)
            or type(idempotent) is not bool
            or type(reconcile_on_error) is not bool
            or (reconcile_on_error and read_receipt is None)
            or (read_receipt is not None and not callable(read_receipt))
        ):
            _invalid()
        return self._add(
            _StepNode(
                name=name,
                fn=fn,
                idempotent=idempotent,
                reconcile_on_error=reconcile_on_error,
                read_receipt=read_receipt,
            )
        )

    def approval(
        self,
        name: str,
        allow: Callable[[Any, dict[str, Any]], Any],
    ) -> DurableWorkflow:
        if not callable(allow):
            _invalid()
        return self._add(_ApprovalNode(name=name, allow=allow))

    def _open_scope(self, run_id: str, who: Principal) -> tuple[Principal, dict[str, Any], str]:
        owner = identity(who)
        store_tenant = getattr(self._store, "tenant", None)
        if store_tenant is not None and owner.tenant != store_tenant:
            raise AppError("DENIED")
        if (
            not _valid_id(owner.tenant)
            or not _valid_id(owner.user)
            or not _valid_id(run_id)
            or not self._nodes
            or self._nodes[-1].kind != "step"
        ):
            _invalid()
        scope = {
            "name": self._name,
            "version": self._version,
            "run_id": run_id,
            "runId": run_id,
            "owner": owner,
        }
        key = "durable.v1." + _sha256([owner.tenant, self._name, run_id])
        return owner, scope, key

    def _progress(self, row: dict[str, Any]) -> DurableProgress:
        node = self._nodes[row["index"]]
        status: DurableStatus = row["status"]
        if status == "failed":
            return DurableProgress(
                step=node.name,
                attempt=row["attempt"],
                status="failed",
                retryable=node.kind == "step" and node.idempotent,
            )
        return DurableProgress(step=node.name, attempt=row["attempt"], status=status)

    def _next_row(
        self,
        owner: Principal,
        run_id: str,
        index: int,
        state: Any,
        reviews: list[dict[str, Any]],
    ) -> dict[str, Any]:
        return {
            "name": self._name,
            "version": self._version,
            "runId": run_id,
            "owner": {"tenant": owner.tenant, "user": owner.user},
            "plan": self._plan,
            "index": index,
            "attempt": 0,
            "status": "pending" if self._nodes[index].kind == "approval" else "ready",
            "state": state,
            "reviews": reviews,
        }

    def _completed_row(self, owner: Principal, run_id: str, row: dict[str, Any], state: Any) -> dict[str, Any]:
        if row["index"] + 1 == len(self._nodes):
            return {**row, "status": "completed", "state": state}
        return self._next_row(owner, run_id, row["index"] + 1, state, row["reviews"])

    def _make_context(
        self,
        owner: Principal,
        run_id: str,
        claim: dict[str, Any],
        cancelled: CancelCheck | None,
        check_access: Callable[[], Any],
    ) -> DurableContext:
        step = self._nodes[claim["index"]].name
        idem_key = _sha256(
            [owner.tenant, self._name, self._version, run_id, owner.user, step]
        )
        return DurableContext(
            name=self._name,
            version=self._version,
            run_id=run_id,
            owner=owner,
            principal=owner,
            step=step,
            attempt=claim["attempt"],
            idempotency_key=idem_key,
            cancelled=cancelled,
            check_access=check_access,
        )

    def _verify_loaded_row(self, raw: str | None, owner: Principal, run_id: str) -> dict[str, Any]:
        if raw is None:
            raise AppError("DENIED")
        row = _decode_record(raw)
        if (
            row["name"] != self._name
            or row["version"] != self._version
            or row["runId"] != run_id
            or row["plan"] != self._plan
            or row["owner"]["tenant"] != owner.tenant
            or row["owner"]["user"] != owner.user
        ):
            raise AppError("DENIED")
        _validate_cursor(row, self._nodes)
        return row

    # ---- Synchronous execution helpers ----

    def _check_sync(
        self,
        scope: dict[str, Any],
        action: DurableAction,
        operation: DurableAction,
        cancelled: CancelCheck | None,
        target: str | None,
        current: str | None = None,
    ) -> None:
        step = (target if target is not None else current) if operation == action else current
        _check_aborted(cancelled)
        try:
            ok = _resolve_sync(self._authorize({**scope, "action": operation, "step": step}))
        except AppError:
            raise
        except Exception:
            raise AppError("DENIED") from None
        if ok is not True:
            raise AppError("DENIED")
        _check_aborted(cancelled)

    def _access_sync(
        self,
        scope: dict[str, Any],
        action: DurableAction,
        row: dict[str, Any],
        cancelled: CancelCheck | None,
        target: str | None,
        operation: DurableAction | None = None,
    ) -> None:
        op = operation or action
        step = self._nodes[row["index"]].name
        self._check_sync(scope, action, op, cancelled, target, step)
        for rev in row["reviews"]:
            gate = next((n for n in self._nodes if n.name == rev["step"]), None)
            if gate is None or gate.kind != "approval":
                raise AppError("DENIED")
            rev_principal = identity(rev["reviewer"])
            try:
                ok = _resolve_sync(
                    gate.allow(
                        copy.deepcopy(rev["state"]),
                        {
                            **scope,
                            "step": gate.name,
                            "reviewer": rev_principal,
                            "decision": rev["decision"],
                        },
                    )
                )
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED") from None
            if ok is not True:
                raise AppError("DENIED")
        if row["reviews"]:
            self._check_sync(scope, action, op, cancelled, target, step)

    def _load_sync(
        self,
        owner: Principal,
        scope: dict[str, Any],
        key: str,
        run_id: str,
        action: DurableAction,
        cancelled: CancelCheck | None,
        target: str | None = None,
    ) -> tuple[str, dict[str, Any]]:
        self._check_sync(scope, action, action, cancelled, target)
        raw = _resolve_sync(self._store.read(key))
        row = self._verify_loaded_row(raw, owner, run_id)
        assert raw is not None
        self._access_sync(scope, action, row, cancelled, target)
        return raw, row

    def _save_sync(
        self,
        key: str,
        expected: str | None,
        row: dict[str, Any],
        cancelled: CancelCheck | None,
        *,
        finalizing: bool = False,
    ) -> tuple[str, dict[str, Any]]:
        raw = _compact_json(row)
        _check_aborted(cancelled)
        ok = _resolve_sync(self._store.compare_and_swap(key, expected, raw))
        if not ok:
            if finalizing:
                raise AppError("RUNTIME_FAILED", "durable finalization conflict")
            _invalid()
        return raw, row

    def _advance_sync(
        self,
        owner: Principal,
        scope: dict[str, Any],
        key: str,
        run_id: str,
        action: DurableAction,
        saved: tuple[str, dict[str, Any]],
        cancelled: CancelCheck | None,
        target: str | None = None,
    ) -> DurableProgress:
        raw, row = saved
        while row["status"] == "ready":
            node = self._nodes[row["index"]]
            if node.kind != "step":
                _invalid()
            attempt = row["attempt"] + 1

            def check_access(cur_row: dict[str, Any] = row) -> None:
                self._access_sync(scope, action, cur_row, cancelled, target, "execute")

            check_access()
            claim_raw, claim_row = self._save_sync(
                key, raw, {**row, "status": "running", "attempt": attempt}, cancelled
            )
            check_access()
            try:
                ctx = self._make_context(owner, run_id, claim_row, cancelled, check_access)
                out = _resolve_sync(node.fn(copy.deepcopy(row["state"]), ctx))
                state = _snapshot(out)
                result_row = self._completed_row(owner, run_id, claim_row, state)
            except AppError as exc:
                if exc.code == "ABORTED":
                    raise
                if node.reconcile_on_error:
                    check_access()
                    raw, row = claim_raw, claim_row
                    break
                result_row = {**claim_row, "status": "failed"}
            except Exception:
                if node.reconcile_on_error:
                    check_access()
                    raw, row = claim_raw, claim_row
                    break
                result_row = {**claim_row, "status": "failed"}
            check_access()
            raw, row = self._save_sync(key, claim_raw, result_row, cancelled, finalizing=True)
        self._access_sync(scope, action, row, cancelled, target)
        return self._progress(row)

    # ---- Public sync API ----

    def start(
        self,
        run_id: str,
        input_data: Any,
        owner: Principal,
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        who, scope, key = self._open_scope(run_id, owner)
        row = self._next_row(who, run_id, 0, _snapshot(input_data), [])
        self._check_sync(scope, "start", "start", cancelled, None, self._nodes[0].name)
        saved = self._save_sync(key, None, row, cancelled)
        return self._advance_sync(who, scope, key, run_id, "start", saved, cancelled)

    def status(self, run_id: str, owner: Principal) -> DurableProgress:
        who, scope, key = self._open_scope(run_id, owner)
        _, row = self._load_sync(who, scope, key, run_id, "status", None)
        return self._progress(row)

    def result(self, run_id: str, owner: Principal) -> Any:
        who, scope, key = self._open_scope(run_id, owner)
        _, row = self._load_sync(who, scope, key, run_id, "result", None)
        if row["status"] != "completed":
            _invalid()
        return copy.deepcopy(row["state"])

    def resume(
        self,
        run_id: str,
        owner: Principal,
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        who, scope, key = self._open_scope(run_id, owner)
        saved = self._load_sync(who, scope, key, run_id, "resume", cancelled)
        return self._advance_sync(who, scope, key, run_id, "resume", saved, cancelled)

    def review(
        self,
        run_id: str,
        owner: Principal,
        review: Review | Mapping[str, Any],
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        parsed = _parse_review_arg(review)
        who, scope, key = self._open_scope(run_id, owner)
        if parsed["reviewer"]["tenant"] != who.tenant:
            raise AppError("DENIED")
        raw, row = self._load_sync(who, scope, key, run_id, "review", cancelled, parsed["step"])
        if row["status"] != "pending" or parsed["step"] != self._nodes[row["index"]].name:
            _invalid()
        reviews = [*row["reviews"], {**parsed, "state": row["state"]}]
        if parsed["decision"] == "reject":
            updated = {**row, "status": "rejected", "reviews": reviews}
        else:
            updated = self._next_row(who, run_id, row["index"] + 1, row["state"], reviews)
        self._access_sync(scope, "review", updated, cancelled, parsed["step"])
        saved = self._save_sync(key, raw, updated, cancelled)
        return self._advance_sync(who, scope, key, run_id, "review", saved, cancelled, parsed["step"])

    def retry(
        self,
        run_id: str,
        owner: Principal,
        failed: Mapping[str, Any],
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        step, attempt = _parse_attempt_arg(failed)
        who, scope, key = self._open_scope(run_id, owner)
        raw, row = self._load_sync(who, scope, key, run_id, "retry", cancelled, step)
        node = self._nodes[row["index"]]
        if (
            row["status"] != "failed"
            or node.kind != "step"
            or not node.idempotent
            or step != node.name
            or attempt != row["attempt"]
        ):
            _invalid()
        return self._advance_sync(
            who, scope, key, run_id, "retry", (raw, {**row, "status": "ready"}), cancelled, step
        )

    def reconcile(
        self,
        run_id: str,
        owner: Principal,
        claim: Mapping[str, Any],
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        step, attempt = _parse_attempt_arg(claim)
        who, scope, key = self._open_scope(run_id, owner)
        raw, row = self._load_sync(who, scope, key, run_id, "reconcile", cancelled, step)
        node = self._nodes[row["index"]]
        if (
            row["status"] != "running"
            or node.kind != "step"
            or node.name != step
            or row["attempt"] != attempt
        ):
            _invalid()
        if node.read_receipt is None:
            raise AppError("NOT_CONFIGURED")

        def check_access() -> None:
            self._access_sync(scope, "reconcile", row, cancelled, step, "execute")
            self._check_sync(scope, "reconcile", "reconcile", cancelled, step)

        check_access()
        try:
            ctx = self._make_context(who, run_id, row, cancelled, check_access)
            receipt = _resolve_sync(node.read_receipt(ctx))
        except AppError as exc:
            if exc.code == "ABORTED":
                raise
            check_access()
            raise AppError("RUNTIME_FAILED", "receipt lookup failed") from None
        except Exception:
            check_access()
            raise AppError("RUNTIME_FAILED", "receipt lookup failed") from None
        check_access()
        if receipt is None:
            return self._progress(row)
        verified = _parse_receipt(receipt)
        if verified["status"] == "completed":
            result_row = self._completed_row(who, run_id, row, _snapshot(verified["output"]))
        else:
            result_row = {**row, "status": "failed"}
        # Never dispatch the next step during reconcile; caller calls resume().
        self._save_sync(key, raw, result_row, cancelled)
        self._access_sync(scope, "reconcile", result_row, cancelled, step)
        return self._progress(result_row)

    # ---- Asynchronous execution helpers ----

    async def _check_async(
        self,
        scope: dict[str, Any],
        action: DurableAction,
        operation: DurableAction,
        cancelled: CancelCheck | None,
        target: str | None,
        current: str | None = None,
    ) -> None:
        step = (target if target is not None else current) if operation == action else current
        _check_aborted(cancelled)
        try:
            ok = await _resolve_async(self._authorize({**scope, "action": operation, "step": step}))
        except AppError:
            raise
        except Exception:
            raise AppError("DENIED") from None
        if ok is not True:
            raise AppError("DENIED")
        _check_aborted(cancelled)

    async def _access_async(
        self,
        scope: dict[str, Any],
        action: DurableAction,
        row: dict[str, Any],
        cancelled: CancelCheck | None,
        target: str | None,
        operation: DurableAction | None = None,
    ) -> None:
        op = operation or action
        step = self._nodes[row["index"]].name
        await self._check_async(scope, action, op, cancelled, target, step)
        for rev in row["reviews"]:
            gate = next((n for n in self._nodes if n.name == rev["step"]), None)
            if gate is None or gate.kind != "approval":
                raise AppError("DENIED")
            rev_principal = identity(rev["reviewer"])
            try:
                ok = await _resolve_async(
                    gate.allow(
                        copy.deepcopy(rev["state"]),
                        {
                            **scope,
                            "step": gate.name,
                            "reviewer": rev_principal,
                            "decision": rev["decision"],
                        },
                    )
                )
            except AppError:
                raise
            except Exception:
                raise AppError("DENIED") from None
            if ok is not True:
                raise AppError("DENIED")
        if row["reviews"]:
            await self._check_async(scope, action, op, cancelled, target, step)

    async def _load_async(
        self,
        owner: Principal,
        scope: dict[str, Any],
        key: str,
        run_id: str,
        action: DurableAction,
        cancelled: CancelCheck | None,
        target: str | None = None,
    ) -> tuple[str, dict[str, Any]]:
        await self._check_async(scope, action, action, cancelled, target)
        raw = await _resolve_async(self._store.read(key))
        row = self._verify_loaded_row(raw, owner, run_id)
        assert raw is not None
        await self._access_async(scope, action, row, cancelled, target)
        return raw, row

    async def _save_async(
        self,
        key: str,
        expected: str | None,
        row: dict[str, Any],
        cancelled: CancelCheck | None,
        *,
        finalizing: bool = False,
    ) -> tuple[str, dict[str, Any]]:
        raw = _compact_json(row)
        _check_aborted(cancelled)
        ok = await _resolve_async(self._store.compare_and_swap(key, expected, raw))
        if not ok:
            if finalizing:
                raise AppError("RUNTIME_FAILED", "durable finalization conflict")
            _invalid()
        return raw, row

    async def _advance_async(
        self,
        owner: Principal,
        scope: dict[str, Any],
        key: str,
        run_id: str,
        action: DurableAction,
        saved: tuple[str, dict[str, Any]],
        cancelled: CancelCheck | None,
        target: str | None = None,
    ) -> DurableProgress:
        raw, row = saved
        while row["status"] == "ready":
            node = self._nodes[row["index"]]
            if node.kind != "step":
                _invalid()
            attempt = row["attempt"] + 1

            async def check_access(cur_row: dict[str, Any] = row) -> None:
                await self._access_async(scope, action, cur_row, cancelled, target, "execute")

            await check_access()
            claim_raw, claim_row = await self._save_async(
                key, raw, {**row, "status": "running", "attempt": attempt}, cancelled
            )
            await check_access()
            try:
                ctx = self._make_context(owner, run_id, claim_row, cancelled, check_access)
                out = await _resolve_async(node.fn(copy.deepcopy(row["state"]), ctx))
                state = _snapshot(out)
                result_row = self._completed_row(owner, run_id, claim_row, state)
            except AppError as exc:
                if exc.code == "ABORTED":
                    raise
                if node.reconcile_on_error:
                    await check_access()
                    raw, row = claim_raw, claim_row
                    break
                result_row = {**claim_row, "status": "failed"}
            except Exception:
                if node.reconcile_on_error:
                    await check_access()
                    raw, row = claim_raw, claim_row
                    break
                result_row = {**claim_row, "status": "failed"}
            await check_access()
            raw, row = await self._save_async(key, claim_raw, result_row, cancelled, finalizing=True)
        await self._access_async(scope, action, row, cancelled, target)
        return self._progress(row)

    # ---- Public async API ----

    async def astart(
        self,
        run_id: str,
        input_data: Any,
        owner: Principal,
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        who, scope, key = self._open_scope(run_id, owner)
        row = self._next_row(who, run_id, 0, _snapshot(input_data), [])
        await self._check_async(scope, "start", "start", cancelled, None, self._nodes[0].name)
        saved = await self._save_async(key, None, row, cancelled)
        return await self._advance_async(who, scope, key, run_id, "start", saved, cancelled)

    async def astatus(self, run_id: str, owner: Principal) -> DurableProgress:
        who, scope, key = self._open_scope(run_id, owner)
        _, row = await self._load_async(who, scope, key, run_id, "status", None)
        return self._progress(row)

    async def aresult(self, run_id: str, owner: Principal) -> Any:
        who, scope, key = self._open_scope(run_id, owner)
        _, row = await self._load_async(who, scope, key, run_id, "result", None)
        if row["status"] != "completed":
            _invalid()
        return copy.deepcopy(row["state"])

    async def aresume(
        self,
        run_id: str,
        owner: Principal,
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        who, scope, key = self._open_scope(run_id, owner)
        saved = await self._load_async(who, scope, key, run_id, "resume", cancelled)
        return await self._advance_async(who, scope, key, run_id, "resume", saved, cancelled)

    async def areview(
        self,
        run_id: str,
        owner: Principal,
        review: Review | Mapping[str, Any],
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        parsed = _parse_review_arg(review)
        who, scope, key = self._open_scope(run_id, owner)
        if parsed["reviewer"]["tenant"] != who.tenant:
            raise AppError("DENIED")
        raw, row = await self._load_async(
            who, scope, key, run_id, "review", cancelled, parsed["step"]
        )
        if row["status"] != "pending" or parsed["step"] != self._nodes[row["index"]].name:
            _invalid()
        reviews = [*row["reviews"], {**parsed, "state": row["state"]}]
        if parsed["decision"] == "reject":
            updated = {**row, "status": "rejected", "reviews": reviews}
        else:
            updated = self._next_row(who, run_id, row["index"] + 1, row["state"], reviews)
        await self._access_async(scope, "review", updated, cancelled, parsed["step"])
        saved = await self._save_async(key, raw, updated, cancelled)
        return await self._advance_async(
            who, scope, key, run_id, "review", saved, cancelled, parsed["step"]
        )

    async def aretry(
        self,
        run_id: str,
        owner: Principal,
        failed: Mapping[str, Any],
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        step, attempt = _parse_attempt_arg(failed)
        who, scope, key = self._open_scope(run_id, owner)
        raw, row = await self._load_async(who, scope, key, run_id, "retry", cancelled, step)
        node = self._nodes[row["index"]]
        if (
            row["status"] != "failed"
            or node.kind != "step"
            or not node.idempotent
            or step != node.name
            or attempt != row["attempt"]
        ):
            _invalid()
        return await self._advance_async(
            who, scope, key, run_id, "retry", (raw, {**row, "status": "ready"}), cancelled, step
        )

    async def areconcile(
        self,
        run_id: str,
        owner: Principal,
        claim: Mapping[str, Any],
        *,
        cancelled: CancelCheck | None = None,
    ) -> DurableProgress:
        step, attempt = _parse_attempt_arg(claim)
        who, scope, key = self._open_scope(run_id, owner)
        raw, row = await self._load_async(who, scope, key, run_id, "reconcile", cancelled, step)
        node = self._nodes[row["index"]]
        if (
            row["status"] != "running"
            or node.kind != "step"
            or node.name != step
            or row["attempt"] != attempt
        ):
            _invalid()
        if node.read_receipt is None:
            raise AppError("NOT_CONFIGURED")

        async def check_access() -> None:
            await self._access_async(scope, "reconcile", row, cancelled, step, "execute")
            await self._check_async(scope, "reconcile", "reconcile", cancelled, step)

        await check_access()
        try:
            ctx = self._make_context(who, run_id, row, cancelled, check_access)
            receipt = await _resolve_async(node.read_receipt(ctx))
        except AppError as exc:
            if exc.code == "ABORTED":
                raise
            await check_access()
            raise AppError("RUNTIME_FAILED", "receipt lookup failed") from None
        except Exception:
            await check_access()
            raise AppError("RUNTIME_FAILED", "receipt lookup failed") from None
        await check_access()
        if receipt is None:
            return self._progress(row)
        verified = _parse_receipt(receipt)
        if verified["status"] == "completed":
            result_row = self._completed_row(who, run_id, row, _snapshot(verified["output"]))
        else:
            result_row = {**row, "status": "failed"}
        await self._save_async(key, raw, result_row, cancelled)
        await self._access_async(scope, "reconcile", result_row, cancelled, step)
        return self._progress(result_row)


def durable_workflow(
    name: str,
    version: str,
    store: CheckpointStore,
    authorize: Callable[[dict[str, Any]], Any],
) -> DurableWorkflow:
    """Create a linear durable workflow backed by a CAS CheckpointStore."""
    return DurableWorkflow(name=name, version=version, store=store, authorize=authorize)
