"""Offline end-to-end example of the pure-Python in-process Agent SDK (zero gateway, zero Node.js)."""

from __future__ import annotations

import json

from dsh_app_sdk import (
    AppError,
    MemoryCheckpointStore,
    Principal,
    Review,
    ScriptedModel,
    ask_knowledge,
    create_agent,
    durable_workflow,
    markdown_knowledge,
    skill,
    tool,
)


def main() -> None:
    alice = Principal(tenant="acme", user="alice")
    approver = Principal(tenant="acme", user="manager-bob")

    # 1. Authorized in-process business tool (strict input/output schemas + tenant check)
    orders = {
        ("acme", "A41"): {"order_id": "A41", "status": "shipped", "days_since_delivery": 5},
    }

    lookup_order = tool(
        name="lookup_order",
        description="Look up an order belonging to the caller's tenant.",
        input_schema={
            "type": "object",
            "properties": {"order_id": {"type": "string", "minLength": 1}},
            "required": ["order_id"],
            "additionalProperties": False,
        },
        output_schema={
            "type": "object",
            "properties": {
                "order_id": {"type": "string"},
                "status": {"type": "string"},
                "days_since_delivery": {"type": "integer"},
            },
            "required": ["order_id", "status", "days_since_delivery"],
            "additionalProperties": False,
        },
        authorize=lambda who, data: who.tenant == "acme" and data["order_id"].startswith("A"),
        execute=lambda data, ctx: orders[(ctx.principal.tenant, data["order_id"])],
    )

    # 2. Pure in-process Agent (zero Node.js, deterministic ScriptedModel offline)
    support_skill = skill(
        name="returns-assistant",
        description="Check order status before answering return inquiries.",
        instructions="Always call lookup_order before quoting delivery timelines.",
    )
    agent = create_agent(
        tools=[lookup_order],
        model=ScriptedModel(
            {"tool": "lookup_order", "args": {"order_id": "A41"}},
            "Order A41 was delivered 5 days ago and is eligible for return.",
        ),
        required_tools=["lookup_order"],
        skills=[support_skill],
    )
    run_result = agent.run("Check order A41", alice)
    print("[agent]", run_result.text)
    print("[agent receipts]", run_result.receipts, "model_calls:", run_result.model_calls)

    # 3. In-process Markdown knowledge (tenant + reader ACL + Han bigram tokenization) & cited Q&A
    kb = markdown_knowledge()
    kb.upsert(
        {
            "tenant": "acme",
            "id": "returns-policy",
            "revision": "rev-1",
            "readers": ["alice", "manager-bob"],
            "markdown": "# Return Policy\n\nItems may be returned within 30 days of delivery. 退货期限为签收后30天。",
        }
    )

    qa_agent = create_agent(
        model=ScriptedModel(
            json.dumps(
                {"answer": "Items may be returned within 30 days of delivery.", "citations": [1]}
            )
        ),
    )
    answer = ask_knowledge(
        agent=qa_agent,
        knowledge=kb,
        query="退货期限",
        question="How long do I have to return an item?",
        principal=alice,
        validate_answer=lambda candidate: "30 days" in candidate.answer,
    )
    print("[knowledge]", answer["answer"], answer["citations"])

    # 4. In-process durable workflow with human approval gate & receipt reconciliation
    store = MemoryCheckpointStore(tenant="acme")
    refund_receipts: dict[str, dict[str, object]] = {}
    attempts = {"charge": 0}

    def issue_refund(state: dict[str, object], ctx) -> dict[str, object]:
        attempts["charge"] += 1
        # Simulate a transient failure after downstream already recorded the refund receipt.
        refund_receipts[ctx.idempotency_key] = {
            "refund_id": f"ref-{state['order_id']}",
            "amount": state["amount"],
        }
        if attempts["charge"] == 1:
            raise RuntimeError("network timeout after commit")
        return refund_receipts[ctx.idempotency_key]

    def read_refund_receipt(ctx):
        rec = refund_receipts.get(ctx.idempotency_key)
        return {"status": "completed", "output": rec} if rec else None

    flow = (
        durable_workflow(
            name="order-refund",
            version="1",
            store=store,
            authorize=lambda access: access["owner"].tenant == "acme",
        )
        .step(
            "prepare",
            lambda data, _ctx: {"order_id": data["order_id"], "amount": data["amount"]},
        )
        .approval(
            "manager_signoff",
            lambda state, review: (
                review["reviewer"].user == "manager-bob" and state["amount"] <= 500
            ),
        )
        .step(
            "execute_refund",
            issue_refund,
            reconcile_on_error=True,
            read_receipt=read_refund_receipt,
        )
    )

    p1 = flow.start("run-41", {"order_id": "A41", "amount": 99}, alice)
    assert p1.status == "pending" and p1.step == "manager_signoff"

    # Approve -> execute_refund hits simulated error and stays running awaiting reconciliation.
    p2 = flow.review(
        "run-41",
        alice,
        Review(step="manager_signoff", reviewer=approver, decision="approve"),
    )
    assert p2.status == "running" and p2.step == "execute_refund"

    # Reconcile authoritative receipt without blindly retrying side effects!
    p3 = flow.reconcile("run-41", alice, {"step": "execute_refund", "attempt": 1})
    assert p3.status == "completed"
    final_output = flow.result("run-41", alice)
    print("[durable]", p3, final_output)

    # Verify cross-tenant isolation
    try:
        flow.status("run-41", Principal(tenant="other", user="eve"))
    except AppError as exc:
        assert exc.code == "DENIED"
        print("[isolation] cross-tenant blocked:", exc.code)


if __name__ == "__main__":
    main()
