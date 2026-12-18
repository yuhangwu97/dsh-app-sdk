"""Unit tests for in-process durable workflows, CAS checkpoints, approvals, and reconciliation."""

from __future__ import annotations

import asyncio
import hashlib
import json
import unittest
from concurrent.futures import ThreadPoolExecutor

from dsh_app_sdk import (
    AppError,
    MemoryCheckpointStore,
    Principal,
    Review,
    durable_workflow,
)


class DurableWorkflowTests(unittest.TestCase):
    def test_memory_store_cas_is_thread_safe(self) -> None:
        store = MemoryCheckpointStore(tenant="acme")

        def try_create(i: int) -> bool:
            return store.compare_and_swap("k1", None, f"val-{i}")

        with ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(pool.map(try_create, range(16)))
        self.assertEqual(outcomes.count(True), 1)
        self.assertIsNotNone(store.read("k1"))

    def test_plan_digest_idempotency_key_and_approval_recheck_on_resume(self) -> None:
        store = MemoryCheckpointStore(tenant="acme")
        alice = Principal("acme", "alice")
        bob = Principal("acme", "bob")
        bob_is_manager = {"ok": True}
        seen_keys: list[str] = []

        flow = (
            durable_workflow(
                name="payout",
                version="v1",
                store=store,
                authorize=lambda access: access["owner"].tenant == "acme",
            )
            .step("draft", lambda data, ctx: {"amount": data["amount"], "key": ctx.idempotency_key})
            .approval(
                "manager",
                lambda state, review: bob_is_manager["ok"] and review["reviewer"].user == "bob",
            )
            .step(
                "send",
                lambda state, ctx: (seen_keys.append(ctx.idempotency_key), {"sent": state["amount"]})[1],
            )
        )

        # Verify plan digest matches TS SHA-256 layout
        expected_plan = hashlib.sha256(
            json.dumps(
                [
                    ["draft", "step", False],
                    ["manager", "approval", False],
                    ["send", "step", False],
                ],
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        self.assertEqual(flow.plan, expected_plan)

        p1 = flow.start("run-1", {"amount": 250}, alice)
        self.assertEqual(p1.status, "pending")
        self.assertEqual(p1.step, "manager")

        # Cross-tenant reviewer denied
        with self.assertRaises(AppError) as ctx:
            flow.review(
                "run-1",
                alice,
                Review(step="manager", reviewer=Principal("other", "bob"), decision="approve"),
            )
        self.assertEqual(ctx.exception.code, "DENIED")

        # Approve advances through 'send' to completion
        p2 = flow.review(
            "run-1",
            alice,
            Review(step="manager", reviewer=bob, decision="approve"),
        )
        self.assertEqual(p2.status, "completed")
        self.assertEqual(flow.result("run-1", alice), {"sent": 250})

        expected_idem = hashlib.sha256(
            json.dumps(
                ["acme", "payout", "v1", "run-1", "alice", "send"],
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        self.assertEqual(seen_keys, [expected_idem])

        # Historical approval recheck: revoking bob's manager role blocks subsequent resume/result!
        bob_is_manager["ok"] = False
        with self.assertRaises(AppError) as ctx:
            flow.result("run-1", alice)
        self.assertEqual(ctx.exception.code, "DENIED")
        with self.assertRaises(AppError) as ctx:
            flow.resume("run-1", alice)
        self.assertEqual(ctx.exception.code, "DENIED")

    def test_retry_idempotent_vs_non_idempotent_and_rejection(self) -> None:
        store = MemoryCheckpointStore()
        alice = Principal("acme", "alice")
        bob = Principal("acme", "bob")
        calls = {"n": 0}

        def flaky(state, ctx):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("transient")
            return {"ok": True, "attempt": ctx.attempt}

        idem_flow = durable_workflow(
            name="idem-job",
            version="1",
            store=store,
            authorize=lambda access: True,
        ).step("flaky", flaky, idempotent=True)

        p1 = idem_flow.start("r1", {"v": 1}, alice)
        self.assertEqual(p1.status, "failed")
        self.assertTrue(p1.retryable)
        self.assertEqual(p1.attempt, 1)

        p2 = idem_flow.retry("r1", alice, {"step": "flaky", "attempt": 1})
        self.assertEqual(p2.status, "completed")
        self.assertEqual(idem_flow.result("r1", alice), {"ok": True, "attempt": 2})

        # Non-idempotent step cannot be retried
        non_idem = durable_workflow(
            name="once-job",
            version="1",
            store=store,
            authorize=lambda access: True,
        ).step("boom", lambda state, ctx: (_ for _ in ()).throw(RuntimeError("fail")))
        pf = non_idem.start("r2", {"v": 1}, alice)
        self.assertEqual(pf.status, "failed")
        self.assertFalse(pf.retryable)
        with self.assertRaises(AppError) as ctx:
            non_idem.retry("r2", alice, {"step": "boom", "attempt": 1})
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Rejection stops at rejected
        rej_flow = (
            durable_workflow("rej", "1", store, lambda access: True)
            .approval("gate", lambda state, review: True)
            .step("finish", lambda state, ctx: state)
        )
        pr0 = rej_flow.start("r3", {"x": 1}, alice)
        self.assertEqual(pr0.status, "pending")
        pr1 = rej_flow.review("r3", alice, {"step": "gate", "reviewer": bob, "decision": "reject"})
        self.assertEqual(pr1.status, "rejected")
        with self.assertRaises(AppError) as ctx:
            rej_flow.result("r3", alice)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

    def test_reconcile_on_error_and_async_workflow(self) -> None:
        store = MemoryCheckpointStore(tenant="acme")
        alice = Principal("acme", "alice")
        downstream: dict[str, dict[str, object] | None] = {"receipt": None}
        step2_calls = {"n": 0}

        async def charge(state, ctx):
            await asyncio.sleep(0)
            raise RuntimeError("socket dropped after send")

        async def read_receipt(ctx):
            await asyncio.sleep(0)
            return downstream["receipt"]

        async def notify(state, ctx):
            await asyncio.sleep(0)
            step2_calls["n"] += 1
            return {**state, "notified": True}

        flow = (
            durable_workflow("billing", "1", store, lambda access: True)
            .step("charge", charge, reconcile_on_error=True, read_receipt=read_receipt)
            .step("notify", notify)
        )

        async def run_scenario() -> None:
            p1 = await flow.astart("bill-1", {"cents": 500}, alice)
            self.assertEqual(p1.status, "running")
            self.assertEqual(p1.step, "charge")
            self.assertEqual(p1.attempt, 1)

            # Uncertain receipt (None) keeps run running
            p2 = await flow.areconcile("bill-1", alice, {"step": "charge", "attempt": 1})
            self.assertEqual(p2.status, "running")

            # Confirmed receipt moves cursor to notify/ready WITHOUT dispatching notify!
            downstream["receipt"] = {"status": "completed", "output": {"tx": "tx-9"}}
            p3 = await flow.areconcile("bill-1", alice, {"step": "charge", "attempt": 1})
            self.assertEqual(p3.status, "ready")
            self.assertEqual(p3.step, "notify")
            self.assertEqual(step2_calls["n"], 0)

            # Explicit resume runs notify and finishes
            p4 = await flow.aresume("bill-1", alice)
            self.assertEqual(p4.status, "completed")
            self.assertEqual(step2_calls["n"], 1)
            self.assertEqual(await flow.aresult("bill-1", alice), {"tx": "tx-9", "notified": True})

        asyncio.run(run_scenario())

    def test_corrupt_record_and_non_json_state_rejected(self) -> None:
        store = MemoryCheckpointStore()
        alice = Principal("acme", "alice")
        flow = durable_workflow("check", "1", store, lambda access: True).step("s", lambda x, c: x)

        # Non-JSON state rejected
        with self.assertRaises(AppError) as ctx:
            flow.start("bad-1", {"bad": float("nan")}, alice)
        self.assertEqual(ctx.exception.code, "INVALID_INPUT")

        # Tampered store record -> RUNTIME_FAILED
        flow.start("good-1", {"ok": True}, alice)
        key = "durable.v1." + hashlib.sha256(
            json.dumps(["acme", "check", "good-1"], separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        store._rows[key] = "{corrupt"
        with self.assertRaises(AppError) as ctx:
            flow.status("good-1", alice)
        self.assertEqual(ctx.exception.code, "RUNTIME_FAILED")


if __name__ == "__main__":
    unittest.main()
