Finance just approved a $4,200 reimbursement voucher. The worker posts the entry to the ERP, and the network drops before the response comes back. In PostgreSQL the workflow still reads `running`, the caller sees a timeout, and nobody knows whether the ledger committed the journal entry or never received it. Most duplicate ledger postings, double charges, and twin shipping labels in production begin with the same instinct: blindly retrying an uncertain timeout.

## Why timeouts create an ambiguous state

A durable workflow checkpoint store (such as `dsh_app.checkpoints` in PostgreSQL) and a downstream ERP, payment gateway, or carrier commit in **separate transactions**. There is no distributed two-phase commit across them. Once a worker atomically claims a step as `running`, three distinct failures look identical to the caller:

1. The request was dropped or rejected before reaching the downstream service; no side effect occurred.
2. The downstream service committed the write, but the response timed out, failed validation, or hit a process crash.
3. The downstream call succeeded, yet the worker lost access (`checkAccess()`), received an `AbortSignal`, or failed to persist the final checkpoint.

Blind automatic retries turn cases 2 and 3 into duplicate side effects. Even when a step is labeled idempotent, automatically replaying it before confirming downstream deduplication and retention windows risks hiding a committed receipt—or double-posting when the external API treats retries loosely.

## Locking in-flight runs with plan digests, CAS, and deterministic keys

`workflow({ durable })` is the fluent API for the same durable engine (see [Workflows](../../docs/workflow.md)); this article uses the low-level [`durableWorkflow`](../../src/orchestration/durable.ts) export, which has the same recovery rules. Neither pretends to guarantee exactly-once external delivery. Instead, it enforces strict state-machine invariants across process restarts and concurrent workers:

- **Single-use run IDs and SHA-256 `plan` digests**: Each run maps to key `'durable.v1.' + sha256([owner.tenant, name, runId])`, preventing another version or owner from claiming an existing run ID. When a workflow chain is built, every node's `[name, kind, idempotent]` tuple (plus `'reconcileOnError'` when enabled) is hashed into a SHA-256 `plan` digest stored in the checkpoint row. Reopening an active run with reordered steps or altered recovery flags fails immediately with `DENIED`.
- **Optimistic CAS transitions**: Every state transition uses `store.compareAndSwap(key, expectedRaw, nextRaw)` (`INSERT ... ON CONFLICT DO NOTHING` or `UPDATE ... WHERE tenant=$1 AND key=$2 AND value=$4` in [`postgresCheckpointStore`](../../src/knowledge/adapters/postgres.ts)). Pre-claim races fail with `INVALID_INPUT`; finalization conflicts (`finalizing = true`) raise `RUNTIME_FAILED` (`durable finalization conflict`) so a late worker never silently overwrites another finalized state.
- **Deterministic `idempotencyKey`**: Each step context receives `sha256([owner.tenant, name, version, runId, owner.user, step])`—deliberately **excluding `attempt`**. Every explicit retry of the same step in the same run presents the exact same key for downstream deduplication.
- **Strict JSON snapshots and continuous approval re-verification**: `snapshot()` verifies that `JSON.parse(JSON.stringify(data))` is deeply and strictly equal to the original value within 65,536 UTF-8 bytes, rejecting `Date`, `undefined`, `NaN`, and cyclic structures. On every load, execution, and reconciliation—even after a process restart—`access()` re-runs `authorize` **and replays every historical `.approval` predicate** against a `structuredClone` of the original reviewed snapshot, while `validateCursor()` checks that the current pre-step state still matches the latest approved snapshot. Revoking a prior reviewer's permissions blocks subsequent execution and result reads with `DENIED`.

## Turning uncertain errors into explicit reconciliation

By default, an unhandled exception inside a step transitions the claim to `failed`. For external writes that might have committed before timing out, transitioning straight to `failed` is still unsafe—especially on an `idempotent: true` step where an operator might assume the write never happened and trigger `retry()`.

[`durableWorkflow`](../../src/orchestration/durable.ts) pairs `reconcileOnError: true` with a read-only `readReceipt(ctx)` lookup to hold uncertain claims in place:

```ts
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const ledger = durableWorkflow<{ voucherId: string; cents: number }>({
  name: 'erp-posting',
  version: '1',
  store: postgresCheckpointStore({ tenant: 'shop', pool: workflowPool }),
  authorize: (scope) => checkRunAccess(scope),
})
  .approval('finance', (draft, review) => canApproveVoucher(draft, review))
  .step(
    'post',
    async (draft, ctx) => {
      await ctx.checkAccess()
      const posted = await erpClient.postVoucher(draft, ctx.idempotencyKey, ctx.signal)
      return { entryId: posted.entryId }
    },
    {
      reconcileOnError: true,
      readReceipt: async (ctx) => {
        const receipt = await erpClient.getReceiptByKey(ctx.idempotencyKey)
        if (receipt?.state === 'POSTED') {
          return { status: 'completed', output: { entryId: receipt.entryId } }
        }
        if (receipt?.state === 'REJECTED_FINAL') {
          return { status: 'failed' }
        }
        // A timeout or missing receipt does not prove failure; keep the claim running.
        return null
      },
    },
  )

// Only after confirming the original worker stopped, reconcile the exact claim.
const progress = await ledger.reconcile(runId, owner, { step: 'post', attempt: 1 })
```

Setting `reconcileOnError: true` changes three behaviors:

1. **Plan-locked recovery policy**: Definition requires `readReceipt`, and `'reconcileOnError'` becomes part of the SHA-256 `plan` digest so existing runs cannot silently downgrade their recovery semantics on restart.
2. **Errors preserve the `running` claim**: If `post` throws or returns a non-JSON-safe value, `advance()` leaves the row in `running` with its original `attempt` and `idempotencyKey`. Even if `idempotent: true` is configured, `retry()` is refused until a receipt proves failure.
3. **Explicit, single-winner CAS reconciliation**: `reconcile(runId, owner, { step, attempt })` targets one exact `running` claim and rechecks `execute`, `reconcile`, and all historical approvals before and after invoking `readReceipt(ctx)`:
   - `{ status: 'completed', output }`: validates and snapshots `output`, then advances via CAS to `ready` (next step) or `completed`.
   - `{ status: 'failed' }`: commits `failed` via CAS; only then can an operator explicitly invoke `retry()` on an idempotent step.
   - `null`: leaves the `running` claim intact without guessing.

Reconciliation **never dispatches the next step**—the host calls `resume`, `review`, or `result` separately. If two operators (or a slow original worker and an operator) race to settle the same claim, only one CAS commits; the loser receives `INVALID_INPUT` (or `RUNTIME_FAILED` on worker finalization) and reloads `status`. The [PostgreSQL restart and reconciliation test](../../test/integration/durable-postgres.test.mjs) exercises this exact two-connection race and confirms the business write runs once.

## Partial conflict receipts and resumable batch sync

The same "never guess, return exact receipts" principle governs bulk knowledge ingestion in [`syncKnowledge`](../../src/knowledge/sync.ts) and [`createSyncBatches`](../../src/knowledge/sync-batch.ts). Because each document can trigger an out-of-transaction embedding call, **atomicity is per document**: the SDK preflights the whole batch first, then applies changes in input order.

Passing `reportPartial: true` to `syncKnowledge`, `gateway.sync`, or `POST /v1/sync` replaces generic HTTP 400 `INVALID_INPUT` conflict errors with `SyncConflictError` (HTTP 409 `REVISION_CONFLICT`, or a terminal SSE `error` event):

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "completed": [
      { "id": "policy-2025", "status": "removed" }
    ]
  }
}
```

- **Preflight conflicts omit `completed`**: zero documents were modified.
- **Write-race conflicts return the exact processed prefix in `completed`**: an empty array means the first document conflicted; otherwise `changes[completed.length]` hit a concurrent revision change and no later entries were attempted. The host's `checkWrite()` callback runs again before releasing partial receipts.
- **Storage, network, or embedding errors never fabricate receipts**: outcomes are uncertain, so the error propagates without a `completed` array.

For trusted Node.js ingestion jobs that must survive lost responses or worker crashes, [`createSyncBatches`](../../src/knowledge/sync-batch.ts) layers a checkpoint state machine over `postgresCheckpointStore`. Original Markdown documents stay in the host's source system; the store holds only `scope` and `digest` SHA-256 hashes, `status` (`ready` | `running` | `conflict` | `completed`), `total`, and the committed `completed` prefix:

| Batch status | Effect of replaying `apply` | Recovery action |
| --- | --- | --- |
| `completed` | Returns saved receipts without rewriting | Update the host source manifest from `completed` |
| `ready` | Skips committed prefix and applies remaining items | Call `apply` again with the original ordered input |
| `running` / `conflict` | Leaves state untouched; refuses blind replay | Confirm the prior writer stopped, then call `reconcile` for `changes[completed.length]` |

`batches.reconcile(batchId, changes, principal)` is strictly read-only: for a `remove`, it verifies the document ID is absent; for an `upsert`, it runs a `dryRun` fingerprint check across normalized Markdown, reader set, and embedding model/dimensions. Only when the index already matches the intended state does it record `{ id, status: 'verified', revision }` via CAS—proving the observed state without attributing an unknown write to a specific worker. See the [incremental sync guide](../../docs/sync.md) and [offline batch recovery example](../../examples/sync-batch.mjs).

## Operational boundaries and local verification

Explicit reconciliation eliminates blind retries, while leaving four operational responsibilities clearly owned by the host:

1. **Worker fencing before reconciling**: Call `reconcile` only after confirming the original worker has stopped or cannot emit a late write (process exit, lease expiry, or downstream lock). Otherwise a delayed packet can still arrive after reconciliation records `failed`.
2. **Real downstream deduplication**: The SDK guarantees a stable `idempotencyKey` across attempts, but the downstream API must enforce uniqueness on that key.
3. **Retention windows and independent audit trails**: Retain checkpoints and downstream idempotency records across the entire duplicate-request window, and log which operator invoked `reconcile` alongside the raw downstream receipt.
4. **Keep older workflow versions alive**: Bump `version` whenever step semantics or schemas change, and keep the previous workflow definition registered until historical runs drain.

Run the offline examples and unit tests first, then verify cross-process approvals and concurrent PostgreSQL `retry`/`reconcile` races against a disposable database configured via [local evaluation](../../docs/postgres.md#local-evaluation):

```sh
npm run build
node examples/durable.mjs
node examples/sync-batch.mjs
node --test test/durable.test.mjs test/sync.test.mjs
npm run test:postgres
```

Review the [durable workflow reference](../../docs/durable.md) and the two-connection reconciliation test in [`durable-postgres.test.mjs`](../../test/integration/durable-postgres.test.mjs): when two PostgreSQL connections race to reconcile the same stranded `running` claim, exactly one CAS commits and the underlying write count stays at 1.
