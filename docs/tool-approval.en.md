# Require human approval for a tool

A [composed application](composed-app.en.md) can save a proposed tool call and pause before writing. A second authorized user reviews the saved arguments. Resuming executes the approved action without calling the model again or appending the write result to conversation memory.

Approval is **conditional**: `approval.required` can be a predicate over the parsed input. When it returns `false`, the write executes directly (no durable record, no suspension) using a deterministic idempotency key and run id; when it returns `true`, the run pauses as `pending_approval`. Use `summary` (or its alias `message`) for the requester-visible text, and give exactly one receipt lookup via top-level `readReceipt`, `approval.reconcile` or top-level `reconcile`.

Build the current checkout with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) as described in the [application guide](composed-app.en.md). The [refund example](../examples/tool-approval.mjs) uses synthetic sessions and in-memory storage. Run each scenario separately.

```sh
node examples/tool-approval.mjs auto        # below the threshold: direct execution, no approval
node examples/tool-approval.mjs approve
node examples/tool-approval.mjs reject
node examples/tool-approval.mjs lost-reply
```

## tool

Provide a resource authorization check, an approval policy, an execution handler and a downstream receipt reader. In this example the host supplies those callbacks and the checkpoint store. A conditional approval tool executes directly outside an approval scope only when its `required` predicate returns `false`; otherwise it fails closed with `NOT_CONFIGURED` (`approval`).

```ts
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const SMALL_LIMIT_CENTS = 5_000

const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision',
  input: z.object({ id: z.string(), revision: z.int().positive(), amountCents: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: canAccessOrder,
  approval: {
    // Optional: defaults to true. false executes the write directly (no record, no suspension).
    required: ({ amountCents }) => amountCents > SMALL_LIMIT_CENTS,
    // Business idempotency key for direct writes (for example an order id); absent → args-hash fallback + dev warning.
    idempotencyKey: ({ id }) => id,
    // Exactly one of `summary` (canonical) or `message` (alias).
    summary: ({ id, revision, amountCents }) =>
      'Refund order ' + id + ' at revision ' + revision + ' for ' + amountCents + ' cents',
    reviewer: (who, order, review) => canReview(who, order, review.owner),
    // Alias of top-level `readReceipt`: exactly one of readReceipt / approval.reconcile / reconcile.
    reconcile: readRefundReceipt,
  },
  execute: submitRefund,
})

const app = await createApp({
  tenant, authenticate, model, tools: [refund],
  approvals: { name: 'returns', version: '1', store },
})

const result = await app.run(session, 'Request a refund for order A41')
if (result.status === 'pending_approval') {
  await showReviewRequest(result.runId, result.approval)
}
```

### `approval` options

| Option | Rules |
| --- | --- |
| `required` | Optional. Defaults to `true` (always suspend). Accepts literal `true` or a predicate `(input) => boolean | Promise<boolean>`; any other value fails with `INVALID_INPUT`. The predicate runs on the parsed, non-transforming input snapshot after `authorize`/`checkAccess`, and only on the initial invocation — never on finalize, `approvalStatus`, `resume` or `reconcile` (a suspended request always executes the approved snapshot). A predicate that throws or returns a non-boolean fails with `INVALID_INPUT`. |
| `summary` / `message` | Exactly one. `summary` is the canonical name; `message` is kept as an alias. Accepts a non-blank string or a function of the parsed input returning a redacted summary of up to 2,048 characters. It is visible to the requester; render it as plain text. |
| `reviewer` | Required. `(who, input, { owner, decision, runId }) => boolean | Promise<boolean>`; verifies that the reviewer can make this decision. Re-checked after a restart. |
| receipt lookup | Exactly one of top-level `readReceipt`, `approval.reconcile`, or top-level `reconcile`. All have the same `(context: ApprovalContext) => { status: 'completed', output } | { status: 'failed' } | null` signature. Top-level `readReceipt` / `reconcile` are rejected without `approval`; `readReceipt` inside `approval` is rejected. |

**When `required` returns `false`:**

- With an `approvals` scope: after `prepare` (when present), `authorize` and `checkAccess`, the write executes directly without a durable record or suspension. The output is validated against the output schema and encoded within the 64 KiB limit; the projected output is returned and the tool counts as a completed receipt for `requiredTools`.
- Without an approvals scope (`createAgent` or a gateway without `approvals`): the same order applies — `prepare` → `authorize` (policy check) → `checkAccess` → the `required` predicate → `checkAccess` again → direct execution. Unauthorized callers (`DENIED` from `authorize`) or revoked access (`checkAccess` throws) are rejected before the predicate runs, so the predicate and its side effects do not run and `NOT_CONFIGURED` is never returned for them; a `required: true` tool also returns `DENIED` for unauthorized callers. For authorized callers, `required: true` still fails closed with `NOT_CONFIGURED` (`approval`). A predicate can revoke access: the second `checkAccess` after the predicate blocks execution and no write runs. Invalid input, a throwing predicate or a non-boolean predicate still fail with `INVALID_INPUT`.
- Direct execution uses a business idempotency key: a write tool can declare `approval.idempotencyKey?: (input, who) => string | Promise<string>` (`who` = `{ tenant, user }`; input is a cloned parsed-input snapshot). The return value must be non-empty ≤256 chars, first char `[A-Za-z0-9]`, rest `[A-Za-z0-9._:@/#+-]` (for example `orderId`); invalid declaration/return/throw → `INVALID_INPUT` (`approval.idempotencyKey`), no write. The SDK derives `idempotencyKey = sha256(['business', tenant, scope, tool, businessKey])` (`approvalBusinessKey`) and a UUID-shaped `runId = sha256(['direct-run','business',tenant,scope,tool,businessKey])` (`approvalBusinessRunId`); `scope` is `approvals.name` when approvals are configured, otherwise the tool name; isolated by tenant/scope/tool; the raw business key is hashed and never passed downstream. A retry with the same business key maps to the same key/runId; a different business key with the same args is a separate write. Legacy tools without the callback keep the args-hash fallback (`tenant + scope + tool + canonical args`) and emit a dev warning `DSH_APP_APPROVAL_IDEMPOTENCY_FALLBACK` once per (scope, tool) via `process.emitWarning` (message names tool/scope, never echoes args; silent when `NODE_ENV === 'production'`). Suspended approval writes keep the durable run-scoped key shared by execute and reconcile/readReceipt (the `idempotencyKey` callback is validated but not invoked); business-key dedupe across separate suspended approval runs is NOT implemented.

- Connector/business approvals (`defineConnector` / `BusinessGateway` / `businessTools` / `businessBindings`) also support a connector-level `idempotencyKey`: pass top-level `idempotencyKey` / `required`, or nested `approval: { required?, idempotencyKey? }` (`idempotencyKey(input, who)` follows the same key rules above and is forwarded to tool approval). `required` defaults to `true`, so the default approval flow is unchanged; only a `required` predicate returning `false` enables direct conditional writes that use the business-key-derived direct key/runId, and the downstream dedupes retries by `Idempotency-Key` while different business keys with the same args remain separate. Suspended approval writes keep the run-scoped key and do not provide business-key dedupe across separate suspended approval runs. The `procurement-feishu` template passes `idempotencyKey: ({ quoteId }) => quoteId`; invalid or conflicting config returns `INVALID_INPUT`. See [connector mapping](connector-mapping.en.md) and [ERP 30-minute integration](erp-integration-30min.md).

When `required` returns `true` (or is omitted), the existing suspend → `pending_approval` → `review`/`resume` → `reconcile` flow applies.

Custom planner routes (`approvals.router` with a `plan` callback) must also declare `planRoute`; a `plan` without an explicit `planRoute` now fails with `INVALID_INPUT` (the legacy implicit `replenishStock` fallback was removed). The built-in replenishment preset binds its own `planRoute` and trigger.

The SDK accepts the first pending call in a turn. Other `requiredTools` must already have returned successfully. Ordinary tools may run concurrently, so gate every action with side effects. [Generated OpenAPI POST tools](openapi-tools.en.md) use the same approval mechanism.

- `authorize(owner, input)` must recheck the original requester's account and resource permissions. `reviewer(who, input, { owner, decision, runId })` must verify that the reviewer can make this decision. Both callbacks can run repeatedly. Keep them free of side effects.
- The requester and reviewer must be different users in the same tenant. Bind the review page to the stored request. Present all material transaction details from trusted records. Ignore browser-supplied replacements for the requester, tool, amount or other inputs.
- `summary` (or `message`) can be static text or a function returning a redacted summary of up to 2,048 characters. It is visible to the requester. Render it as plain text.
- Arguments must survive a JSON round trip unchanged. Avoid schemas that coerce or insert values. Protect stored arguments and review records with appropriate access, encryption and retention policies.

## app.approvalStatus

In v0.7.0, the original requester can check progress on the server using the same application and approval store.

```ts
const progress = await app.approvalStatus(ownerSession, runId, signal)
if (progress.status === 'completed') {
  // Recheck order access and project only authorized fields in the host.
  return orders.readReceiptFor(ownerSession, runId)
}
return progress
```

The method returns `{ runId, status }` and adds `canResume: true` when approval was saved before execution was claimed. This flag tells the requester that the original reviewer can resume the action. The requester's access remains read-only. The SDK rechecks the requester's session and access to the original tool input, plus the original reviewer's permissions once a decision exists. Reads follow the application's `run` permission, concurrency and audit policies without consuming execution quota. To watch a background task, see [task polling](task-client.en.md#followapproval).

- `pending_approval` requires an independent reviewer. The requester cannot self-approve.
- `running` covers an approved request before the outcome is known. Reading progress never dispatches, retries or reconciles a write. The reviewer follows the recovery rules below.
- `completed`, `rejected` and `failed` distinguish success, rejection and confirmed failure. Tool inputs, reviewer identity and receipt contents remain private.

## app.resume

Authenticate the reviewer in a separate server request. Use the original `runId` and the reviewer's explicit decision.

```ts
const state = await app.resume(reviewerSession, runId, { decision: 'approve' })
if (state.status === 'running') {
  await flagForReconciliation(state.runId)
}
```

Use `decision: 'reject'` to decline. If an approval request stopped before returning a response, the original reviewer can recover the same run. The server reads its saved state to decide whether to dispatch or check the receipt. The client never needs to send `canResume`.

```ts
const recovered = await app.resume(reviewerSession, runId, { decision: 'reconcile' })
```

| Status | Next action |
| --- | --- |
| `pending_approval` | The application saved a proposal. Request an independent decision. |
| `rejected` | The decision is recorded. No gated write ran. |
| `completed` | The tool returned a valid result or a receipt confirmed success. Read business details through an authorized service. |
| `running` with `canResume: true` | The decision was saved before execution was claimed. The original reviewer can send `reconcile` or repeat `approve`. The SDK rechecks permissions and atomically claims the first dispatch of the saved request. |
| Other `running` | Execution has been claimed and its outcome is uncertain. Use `reconcile` to check the receipt only. Repeating `approve` cannot dispatch another write. |
| `failed` | The downstream receipt confirmed terminal failure. The SDK does not retry the write. |

`resume` returns the run ID and status. Keep the original run ID until the result is known. A pending request still requires an explicit approval or rejection.

### Concurrent hosts and recovery

For built-in tool approvals, use the same workflow name, version and tool definitions across hosts. Share a store with strongly consistent reads and atomic compare-and-swap. If the same reviewer submits the same decision concurrently, only the host that claims execution can invoke the tool. Other hosts return current progress after verifying the session, requester access, original reviewer and stored decision. A different reviewer or a conflicting decision is denied. A custom `router` must enforce these rules itself.

- If a host stops after recording approval and before claiming execution, the original reviewer can repeat `approve` or send `reconcile` with the same run ID. Only one request can claim dispatch. Other requests may still see `canResume: true`.
- After a claim, other hosts cannot take over. Confirm the original call has stopped before reconciling. Concurrent reconciliations may query the receipt more than once. Only one can commit the outcome. A missing receipt leaves the run in `running`, even if the downstream service has no record of the call.
- After a checkpoint storage error or lost response, check the original run. Checkpoint errors still reach the caller and do not establish whether a business write committed.

## Persist decisions and receipts

Use a durable [CheckpointStore](durable.md) with atomic compare-and-swap operations, such as [postgresCheckpointStore](postgres.md). Choose a unique application name per tenant. Change the version when tool semantics change and retain the previous version for existing requests.

`execute(input, ctx)` receives the original `principal`, `runId`, `idempotencyKey`, `signal` and `checkAccess()`. Recheck access just before dispatch. The downstream service must verify ownership, eligibility and revision, apply the write and save a receipt under the same key in one transaction.

`readReceipt(ctx)` (or its aliases `approval.reconcile` / `reconcile`) looks up that key and returns `{ status: 'completed', output }`, `{ status: 'failed' }` or `null`. Return `failed` only if the service confirms the write cannot still commit. Return `null` while the outcome is unknown. The SDK validates successful receipts and direct results against the same output schema. A lost response or an invalid receipt does not establish failure.

For new integrations, [createBusinessReceiptConnector](business-receipt-connector.md) checks both dispatch keys and a business binding before accepting a terminal receipt. See the [two-host walkthrough](artifact-registry.md) for Go and Python.

### Verify terminal failures with createReceiptConnector

Import `createReceiptConnector` from `@yuhangwu97/dsh-app-sdk/app`. An adapter can supply `verifyFailure(request, receipt, context)` for both `dispatch` and `lookup`. Without this hook the SDK sends receipts to the existing `verify` callback without interpreting business fields.

- Verify that the receipt belongs to the original business request and confirms irrevocable failure. Return exactly `{ runId, idempotencyKey }` from the receipt. For a definitive rejection tied to a synchronous request, verify the persisted binding of both keys and the business inputs before using any keys from `context`. The SDK compares them with the original pair. For a potential success, return `null` so `verify` can validate the result and project the output.
- For an unknown outcome, return `null` from `dispatch` or `lookup`. Throw if a receipt cannot be verified. Timeouts, missing records and mismatched keys leave the claim open.
- The journal must atomically compare both keys and the original request snapshot when changing `running` to `failed` or `completed`. Keep terminal records immutable. Concurrent updates must agree exactly. Subsequent `readReceipt` calls return `{ status: 'failed' }` for a recorded failure.
- Bind the connector's `execute` and `readReceipt` directly to the tool. If dispatch verifies and persists a terminal failure, `execute` throws a dedicated `TOOL_FAILED` error and approval confirms failure through that step's own `readReceipt` before returning `failed`. Ordinary errors, replacing the execution context or wrapping this error leave approval `running` until the original reviewer reconciles the receipt.
