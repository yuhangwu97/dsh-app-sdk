# Workflows: in-process steps and durable runs

Use `workflow()` to express a sequence of business operations as ordinary functions. One fluent builder covers both modes:

- **`workflow()`** runs in-process: named or anonymous `.step()`, `.parallel()`, `.branch()` and `.run()`. It does not persist checkpoints, retry, or suspend for approvals. `.approval(...)` on a plain workflow throws `NOT_CONFIGURED` with the hint `approval requires workflow({ durable })`.
- **`workflow({ durable: { name, version, store, authorize?, authorizePending? } })`** adds persistence, approval gates, explicit retry and receipt reconciliation to the same builder. Durable semantics delegate to [`durableWorkflow`](durable.md) (atomic CAS transitions, plan hashes, no automatic retries). The lower-level `durableWorkflow` and `dag` APIs remain exported from `@yuhangwu97/dsh-app-sdk/orchestration` for advanced use, and existing `workflow()` code keeps working unchanged.

A step may call an Agent, query a knowledge source or return a value without starting DSH.

## Try a delivery estimate

From the repository root, run `npm run build` and `node examples/workflow.mjs`. The [sample](../examples/workflow.mjs) validates the request and tenant in a named step, reads stock and shipping times concurrently, then selects one response. With two units in stock, a request for one unit receives a delivery estimate. A request for three receives a restock response.

## Compose a typed workflow

```ts
import { AppError, workflow } from '@yuhangwu97/dsh-app-sdk'

type Request = { orderId: string; units: number }
const estimate = workflow<Request>()
  .step('validate', (order) => {
    if (order.units < 1) throw new AppError('INVALID_INPUT')
    return order
  })
  .parallel(
    {
      inStock: async (order) => order.units <= 2,
      days: () => 3,
    },
    { concurrency: 2 },
  )
  .branch(
    (info) => info.inStock,
    (info) => info.days,
    () => 'check_restock' as const,
  )

const result: number | 'check_restock' = await estimate.run(
  { orderId: 'A41', units: 3 },
  { tenant: 'demo', user: 'lin' },
)
```

- `step(fn)` / `step(name, fn, options?)`: passes the previous result to the next function. On a plain workflow the name is validated (ASCII letter start, up to 64 letters/digits/underscores/hyphens) but not used for identity, and durable options are ignored; on a durable workflow the name is the stable step id (default `step_<n>`).
- `parallel(tasks, options)` gives every named function the same input. Treat the input as read-only. The output has the same keys, each with its own awaited result type. The limit defaults to four active functions per group per run. Set `concurrency` to a positive safe integer.
- `branch(test, onTrue, onFalse)` awaits a boolean and invokes exactly one handler with the previous result. A non-boolean predicate fails with `INVALID_OUTPUT`. The next step receives the union of the two output types.

All functions receive a second argument with `principal` and `signal` (durable steps also receive the durable context below). Supply a principal from an authenticated request and apply resource permissions at each data source.

## Durable runs with `workflow({ durable })`

Pass a durable configuration to keep the same fluent API and add a checkpoint store, approval gates and recovery:

```ts
import { workflow } from '@yuhangwu97/dsh-app-sdk'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const store = postgresCheckpointStore({ tenant: 'shop', pool: workflowPool })
const flow = workflow<{ orderId: string }>({
  durable: {
    name: 'return-label',
    version: '1',
    store,
    // Optional; the default allows only owner.tenant === 'local'.
    authorize: ({ owner }) => canAccessRun(owner),
  },
})
  .step('quote', (request, ctx) => quote(request.orderId, ctx.signal), { idempotent: true })
  .approval('release', (draft, review) => canReview(draft, review))
  .step('issue', async (draft, ctx) => {
    await ctx.checkAccess()
    const label = await issue(draft, ctx.idempotencyKey, ctx.signal)
    return { reference: label.reference }
  })

const started = await flow.run({ orderId: 'A41' }, owner)
// started: { runId, status, step, attempt, retryable?, output? }
// output is present only when status === 'completed'.
if (started.status === 'pending') {
  // A separate authenticated request from the reviewer:
  await flow.review(started.runId, owner, { step: 'release', reviewer, decision: 'approve' })
}
```

Builder methods for `workflow({ durable })`:

| Method | Behavior |
| --- | --- |
| `step(fn)` / `step(name, fn, { idempotent?, reconcileOnError?, readReceipt? })` | Adds a durable step. Without a name the step id is `step_<n>`; an explicit name must be unique, start with an ASCII letter and use up to 64 letters, digits, underscores or hyphens. |
| `parallel(tasks, { concurrency?, name?, idempotent? })` | Adds one composite step (default name `parallel_<n>`) that runs the named tasks and returns `{ taskName: result }`. `concurrency` defaults to 4. `idempotent` defaults to `false`: a prepared parallel group is not retryable unless declared idempotent. |
| `branch(test, onTrue, onFalse, { name?, idempotent? })` | Adds one composite step (default name `branch_<n>`) that awaits a boolean condition and runs exactly one handler. `idempotent` defaults to `false`. |
| `approval(name, authorize)` | Adds an approval gate. `authorize(value, review)` receives `{ name, version, runId, owner, reviewer, decision, step }` and must return a boolean; it is re-checked after a restart. |
| `run(input, who, signal?)` | Generates a UUID run id and starts the run. Returns `{ runId, status, step, attempt, retryable?, output? }`; `output` is included only when the run completed. `pending`, `failed`, `running` and `rejected` need follow-up. |
| `start(runId, input, owner, signal?)` | Starts a run with a caller-chosen run id (single-use per tenant and workflow name). |
| `resume`, `review`, `retry`, `reconcile`, `status`, `result` | Same signatures and recovery rules as [`durableWorkflow`](durable.md#recovery-rules). |

The durable configuration accepts `name`, `version`, `store` (a [CheckpointStore](durable.md), such as `memoryCheckpointStore` or `postgresCheckpointStore`), and optional `authorize` / `authorizePending` callbacks. Without `authorize`, only `owner.tenant === 'local'` is allowed; pass an explicit callback for real tenants. The durable builder retains all [durable recovery rules](durable.md): atomic compare-and-swap transitions, no automatic takeover or retry, explicit `retry` only for idempotent steps, and `readReceipt` / `reconcile` for uncertain outcomes. Define at most 32 nodes and keep the previous implementation available when changing `version`.

## Choose the API

| Need | Use |
| --- | --- |
| In-process read-only sequence, branch or parallel group | `workflow()` (root export) |
| Persisted run with approval gates, retries or receipt reconciliation | `workflow({ durable })` (root export) |
| Low-level durable builder or explicit control over run ids | `durableWorkflow` from `@yuhangwu97/dsh-app-sdk/orchestration` ([durable workflows](durable.md)) |
| Dependency graph where nodes need different upstream inputs | `dag` from `@yuhangwu97/dsh-app-sdk/orchestration` ([DAGs](dag.md), advanced) |
| Single human decision without a multi-step run | `approvalCheckpoint` ([checkpoints](checkpoint.md)) |

`workflow` stays one of the 18 root runtime exports. New durable builder types (`DurableWorkflowBuilder`, `DurableConfig`, `DurableRunResult`, `DurableStepOptions`, `DurableApprovalReview`, `DurableParallelOptions`, `DurableBranchOptions`) are exported from `@yuhangwu97/dsh-app-sdk/orchestration`.

## Failure and cancellation

Pass an optional `AbortSignal` as the last argument to `run(input, principal, signal)` (or `start`/`resume`/`review` for durable runs). Forward each step's own `ctx.signal` to downstream work, including `fetch` and `agent.run`. On the first failure in a parallel group, the SDK signals active siblings, skips queued tasks and waits for started functions to settle before propagating the original failure. External cancellation follows the same cleanup path. Steps that ignore the signal may delay completion indefinitely.

A plain workflow fails the run on a failed step. It does not retry, compensate for side effects or persist checkpoints. For durable runs, failed and uncertain steps follow the [recovery rules](durable.md#recovery-rules): an unknown outcome stays `running` until the original receipt is reconciled, and only steps declared `idempotent: true` can be retried explicitly. Keep writes out of parallel reads and authorize any eventual state change in the host application.
