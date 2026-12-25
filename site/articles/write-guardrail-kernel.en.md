When teams take an LLM application to production, calling a tool is rarely the hard part. The hard part is guaranteeing that a state-changing write runs **exactly once across concurrency, retries, lost network replies, and multi-tenant boundaries**—without tying that guarantee to one specific agent framework.

`@yuhangwu97/dsh-app-guardrails` extracts that guarantee into a standalone kernel with zero dependency on the DSH runtime. Whether your app runs on Vercel AI SDK, LangGraph, MCP, or a custom loop, every write walks the same deterministic state machine: `authorize -> approve -> claim(CAS) -> execute(idempotencyKey) -> reconcile -> receipt/audit`.

## 1. Fail-Closed Classification Over Prompt Hints

Many integrations treat read vs. write as prompt text or trust an upstream MCP server's `annotations.readOnlyHint` blindly. When metadata is missing, contradictory, or overridden by a retry loop, a side-effecting call slips straight through.

The kernel classifies tools defensively at registration time (see [`validateTool`](../../guardrails/src/kernel.ts) and [`classifyMcpTool`](../../guardrails/src/mcp.ts)):

| Declaration | Kernel Classification | Enforcement |
| :--- | :--- | :--- |
| `readOnly: true && destructive !== true` | Read tool | Executes directly once `authorize` passes |
| Anything else (omitted, destructive, or ambiguous) | Write tool | Requires `approval.idempotencyKey`; approval-gated by default |
| MCP `readOnlyHint: true && destructiveHint: true` | Write tool | Contradictory MCP hints fail closed as write |
| Host `writeTools` / `readTools` policy | Policy wins | Host allow/write lists override remote MCP annotations |

Even when a host explicitly sets `approval.required` to return `false` for a low-risk write, the call still computes a deterministic `idempotencyKey`, claims a receipt via CAS, and records sanitized audit events. If `approval.required` throws or returns a non-boolean value, the kernel rejects with `INVALID_INPUT`.

## 2. Argument Fingerprinting (`argsHash`) and Separation of Duties

A subtle failure mode in idempotency systems is **reusing the same business key with different arguments**. Suppose a request gets approved to refund 50 CNY under `refund:ord-100`, times out, and a second call submits `refund:ord-100` with 5,000 CNY.

`createWriteGuardrail` snapshots normalized arguments and computes [`argsFingerprint`](../../guardrails/src/kernel.ts) (`argsHash`), attaching it to both `ApprovalRequest` and the durable `Receipt`:

1. On `call()`, if a receipt or pending request already exists for the same `receiptKey`, the kernel checks `existing.argsHash !== argsHash`.
2. Any mismatch emits a `deny` audit record and throws `GuardrailError('INVALID_INPUT', 'Idempotency key reuse with different arguments')`.
3. `executeApproved()` repeats the check right before dispatch so approved snapshots cannot drift between approval and execution.
4. Legacy receipts created without an `argsHash` preserve backwards-compatible replay; all new receipts bind strictly to the canonical argument snapshot.

In `decide()`, separation of duties and tenant isolation are equally strict: the request's `owner.user` can never approve their own request, and cross-tenant reviewers, receipt lookups, or audit queries fail closed.

## 3. Receipt CAS Claims and Explicit Lost-Reply Reconciliation

When a downstream API drops a response after a timeout, mapping that exception to "failed and retry" risks double execution.

Using atomic `compareAndSwap` on [`ReceiptStore`](../../guardrails/src/stores.ts) (Memory, File, or PostgreSQL backends), the kernel separates known failures from uncertain execution states:

```
approve ──▶ CAS(key, null -> { status: 'pending', revision: 0 })
               │
               ├── CAS lost ──▶ read receipt (replay completed/failed; pending requires reconcile)
               │
               └── CAS won  ──▶ execute(snapshot, { idempotencyKey, receiptKey, requestId })
                                   ├── returns output ──▶ validate size ──▶ CAS completed
                                   ├── GuardrailError(knownFailure=true) ──▶ CAS failed
                                   └── unknown error / timeout ──▶ stay pending + needsReconcile: true
```

- **Concurrent approvals cannot double-execute**: only one caller wins the `null -> pending` CAS transition; competing callers read the existing receipt.
- **Confirmed failures stay terminal**: `knownFailure: true` commits a `failed` receipt so retries replay the terminal failure without hitting the downstream API again.
- **Uncertain outcomes only reconcile**: lost replies keep the receipt `pending` and return `needsReconcile: true`, resolved strictly by a read-only `reconcile` check (or [`createReconcileWorker`](../../guardrails/src/reconcile.ts)), never by blind resubmission.

## 4. MCP Proxy, HTTP Sidecar, and 14 Write-Safe Invariants

[`@yuhangwu97/dsh-app-guardrails`](../../docs/guardrails-package.md) carries the exact same invariants across process boundaries:

- **MCP Approval Proxy ([`guardrails/src/mcp.ts`](../../guardrails/src/mcp.ts))**: Wraps Stdio or Streamable HTTP/SSE MCP servers behind the write guardrail kernel, adding SSRF protection (`isBlockedMcpHost` blocks localhost, private IPv4/IPv6 ranges, and cloud metadata endpoints unless `allowPrivate` is enabled), strict redirect handling, and per-tenant/per-tool fixed-window and concurrency rate limiting.
- **HTTP Sidecar Gateway ([`guardrails/src/http.ts`](../../guardrails/src/http.ts))**: Exposes `/v1/authorize`, `/v1/approve`, `/v1/execute`, `/v1/reconcile`, `/v1/receipts/:key`, and `/v1/audit`. `/v1/execute` remains strictly approval-gated—never a raw bypass—and missing auth configuration fails closed with `NOT_CONFIGURED`.
- **14-Invariant Conformance Suite ([`guardrails/src/conformance.ts`](../../guardrails/src/conformance.ts))**: `runWriteSafeConformance()` probes a kernel, MCP proxy, or live HTTP gateway across all 14 checks in `WRITE_SAFE_CONFORMANCE_CHECKS` (pre-dispatch auth, owner no-self-approve, `argsHash` mismatch detection, CAS concurrency, reconcile without resubmit, PII-free audit, tenant isolation, and all 26 error codes). Any check lacking a controlled fixture reports `skipped` rather than fabricating a pass.

References in the repo:
- [Write guardrail kernel `guardrails/src/kernel.ts`](../../guardrails/src/kernel.ts)
- [14-check conformance suite `guardrails/src/conformance.ts`](../../guardrails/src/conformance.ts)
- [Guardrails package documentation `docs/guardrails-package.md`](../../docs/guardrails-package.md)
- [Cross-framework adapter tests `guardrails/test/real-frameworks.mjs`](../../guardrails/test/real-frameworks.mjs)
