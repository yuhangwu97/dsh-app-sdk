# Require human approval for a tool

A [composed application](composed-app.en.md) can save a proposed tool call and pause before writing. A second authorized user reviews the saved arguments. Resuming executes the approved action without calling the model again or appending the write result to conversation memory.

Build the `v0.5.0` checkout with Node.js 24.9+ as described in the [application guide](composed-app.en.md). The [refund example](../examples/tool-approval.mjs) uses synthetic sessions and in-memory storage. Run each scenario separately.

```sh
node examples/tool-approval.mjs approve
node examples/tool-approval.mjs reject
node examples/tool-approval.mjs lost-reply
```

## tool

Provide a resource authorization check, a required approval policy, an execution handler and a downstream receipt reader. In this example the host supplies those callbacks and the checkpoint store. A tool that requires approval refuses direct invocation outside its approval scope.

```ts
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk/app'

const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision',
  input: z.object({ id: z.string(), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: canAccessOrder,
  approval: {
    required: true,
    message: ({ id, revision }) => 'Refund order ' + id + ' at revision ' + revision,
    reviewer: (who, order, review) => canReview(who, order, review.owner),
  },
  execute: submitRefund,
  readReceipt: readRefundReceipt,
})

const app = createApp({
  tenant, authenticate, model, tools: [refund],
  approvals: { name: 'returns', version: '1', store },
})

const proposal = await app.run(session, 'Request a refund for order A41')
if (proposal.status === 'pending_approval') {
  await showReviewRequest(proposal.runId, proposal.approval)
}
```

The SDK accepts the first pending call in a turn. Other `requiredTools` must already have returned successfully. Ordinary tools may run concurrently, so gate every action with side effects. [Generated OpenAPI POST tools](openapi-tools.en.md) use the same approval mechanism.

- `authorize(owner, input)` must recheck the original requester's account and resource permissions. `reviewer(who, input, { owner, decision, runId })` must verify that the reviewer can make this decision. Both callbacks can run repeatedly. Keep them free of side effects.
- The requester and reviewer must be different users in the same tenant. Bind the review page to the stored request. Present all material transaction details from trusted records. Ignore browser-supplied replacements for the requester, tool, amount or other inputs.
- `message` can be static text or a function returning a redacted summary of up to 2,048 characters. It is visible to the requester. Render it as plain text.
- Arguments must survive a JSON round trip unchanged. Avoid schemas that coerce or insert values. Protect stored arguments and review records with appropriate access, encryption and retention policies.

## app.approvalStatus

On `main`, the original requester can check progress on the server using the same application and approval store.

```ts
const progress = await app.approvalStatus(ownerSession, runId, signal)
if (progress.status === 'completed') {
  // Recheck order access and project only authorized fields in the host.
  return orders.readReceiptFor(ownerSession, runId)
}
return progress
```

The method returns only `{ runId, status }`. It rechecks the requester's session and access to the original tool input, plus the original reviewer's permissions once a decision exists. Reads follow the application's `run` permission, concurrency and audit policies without consuming execution quota. To watch a background task, see [task polling](task-client.en.md#followapproval).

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

Use `decision: 'reject'` to decline. Once the original attempt has stopped, the original reviewer can check its receipt without reissuing the write.

```ts
const recovered = await app.resume(reviewerSession, runId, { decision: 'reconcile' })
```

| Status | Next action |
| --- | --- |
| `pending_approval` | The application saved a proposal. Request an independent decision. |
| `rejected` | The decision is recorded. No gated write ran. |
| `completed` | The tool returned a valid result or a receipt confirmed success. Read business details through an authorized service. |
| `running` | Execution has been claimed and its outcome is uncertain. Keep the same run ID and check its receipt. |
| `failed` | The downstream receipt confirmed terminal failure. The SDK does not retry the write. |

`resume` returns only the run ID and status. If approval was recorded before the process stopped and execution was never claimed, the original reviewer can submit `approve` again. Once execution is claimed, a repeated approval cannot submit a second write.

## Persist decisions and receipts

Use a durable [CheckpointStore](durable.md) with atomic compare-and-swap operations, such as [postgresCheckpointStore](postgres.md). Choose a unique application name per tenant. Change the version when tool semantics change and retain the previous version for existing requests.

`execute(input, ctx)` receives the original `principal`, `runId`, `idempotencyKey`, `signal` and `checkAccess()`. Recheck access just before dispatch. The downstream service must verify ownership, eligibility and revision, apply the write and save a receipt under the same key in one transaction.

`readReceipt(ctx)` looks up that key and returns `{ status: 'completed', output }`, `{ status: 'failed' }` or `null`. Return `failed` only if the service confirms the write cannot still commit. Return `null` while the outcome is unknown. The SDK validates successful receipts and direct results against the same output schema. A lost response or an invalid receipt does not establish failure.
