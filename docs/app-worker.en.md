# Automatic task scheduling and recovery

Use [createTaskClient and useDshTask](task-client.en.md) to restore or cancel tasks after a page reload. In v0.7.0, enable [followApproval](task-client.en.md#followapproval) to keep tracking a task through approval.

## createAppTasks

Configure one scheduler per worker process. It discovers scheduled work on startup. [Manual tasks](app-production.en.md#createapptasks) keep their existing behavior and are never claimed by the scanner.

```ts
import { createAppTasks } from '@yuhangwu97/dsh-app-sdk/app'

const tasks = createAppTasks(config, {
  name: 'returns', version: '3', store,
  scheduler: {
    concurrency: 2,
    session: ({ owner }) => sessions.issueFor(owner),
    deliver: ({ deliveryId, owner }, result, signal) =>
      orders.saveOnce(deliveryId, owner, result, signal),
    reconcile: ({ deliveryId, owner }) => orders.findReceipt(deliveryId, owner),
    onError: (code, ref) => metrics.record(code, ref?.attempt),
  },
})
await tasks.start(session, 'order-41', { input: question })
```

Provide your composed config, a checkpoint store and the host callbacks. Issue a fresh owner session, atomically save a result and receipt under the stable delivery ID, then query that receipt when a reply is lost. Keep the worker running. On shutdown, call `await tasks.close()` before closing the pool. It stops claiming new work and waits for active dispatches.

- `start` persists the request and routing metadata together. The same tenant, application, user and task ID deduplicate the same input. Keep the original version to drain old jobs.
- `status` shows the attempt starting at zero until first claim. Terminal status omits answers. Check access again before displaying stored results. Use the [host review flow](tool-approval.en.md#appresume) for pending approvals.
- `cancel` conditionally cancels queued or executing work. Delivery and reconciliation are read-only for cancellation. Cancellation cannot roll back external actions. Manual `resume` returns status on scheduled rows.
- `session(ref)` must authenticate the original owner. The scheduler checks identity and permissions during execution and before delivery. Store results idempotently in `deliver(ref, result, signal, knowledge?)`. Protected search-only sources provide `knowledge.query` for [result revalidation](task-client.en.md#protected-knowledge-results). Keep it in protected host storage. Respect the signal and preserve approval IDs.
- Optional `reconcile(ref)` only reads authoritative receipts. Return `{ status: 'completed' }`, `{ status: 'failed' }`, `{ status: 'pending_approval', runId }` or `null` for unknown. Never prescribe a new write here.

## Limits and recovery

The scanner reads 64 rows per page. Workers claim with compare-and-swap and renew every third of the lease. An expired owner cannot overwrite another worker’s claim. Synchronize clocks across hosts.

| Option | Default | Range |
| --- | --- | --- |
| `concurrency` | 1 | 1–64 per instance |
| `pollMs` | 1000 | 50–60000 |
| `leaseMs` | 30000 | 1000–3600000. Allow for database and event-loop delays |
| `callbackTimeoutMs` | 15000 | 100–600000. Configure driver timeouts too. Timed-out writes may still commit |
| `replay` | disabled | Set `'read-only'` only for side-effect-free applications with idempotent delivery. Tools, plugins, memory writes and approvals prevent opt-in |
| `maxAttempts` | 1, or 3 for read-only replay | Up to 8 including first claim. Only read-only replay may exceed one |
| `backoffMs` | 1000 | 100–600000, doubles per attempt up to ten minutes |

Read-only replay can retry a busy application, unavailable provider or aborted execution. Expired executions check available receipts first. Replays can incur model charges. Ensure retrieval and all custom callbacks are safe for replay.

Uncertain writes stay `running` with `recovery: 'review'` until a receipt resolves them. Alert operators if reconciliation is unavailable. The scheduler persists the delivery phase before calling the sink. A lost acknowledgement only allows reconciliation, including when read-only replay was enabled. A saved approval ID can restore pending status. Maintain your own mapping to downstream idempotency keys. There is no cross-system exactly-once guarantee.

Use `onError` for sanitized alerts. Keep the queued owner, task ID and input private. Read-only execution retains the input until delivery. Session tokens and answers are never persisted by the queue. Use encryption, retention controls and dedicated workflow logins. Removing records permits ID reuse.

## Walkthrough

After building, run [the example](../examples/app-worker.mjs) with `node examples/app-worker.mjs` or add `--lost-reply` to observe reconciliation. For a restart, use a dedicated [PostgreSQL](postgres.md) database with `postgresConsoleSchema`, a workflow login bound to `shop`, and `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` configured.

```sh
node examples/app-worker.mjs --postgres --task rehearsal-1 --slow
# Interrupt when running. In two terminals start observers with the same ID.
node examples/app-worker.mjs --postgres --task rehearsal-1 --observe
```

Observers never submit another task. Use a fresh ID each time. The example stores synthetic receipts only. On 2026-12-18 two local observers using Node 24.22.3 and PostgreSQL 18.3 recovered the interrupted task on attempt two, recording one delivery and two completed views. A separate lost acknowledgement recovered on attempt one without replay.

Both built-in stores implement `scanTasks(after, limit, group)`. Custom stores return up to `limit` exact `{ key, value }` strings in ascending key order after the exclusive cursor for matching scheduled rows under `app-task.v1.`. Fill each page until exhausted. Old stores without scanning continue to work in manual mode. Monitor scanning costs as history grows. A partial index can limit PostgreSQL reads to active rows.

```sql
CREATE INDEX CONCURRENTLY dsh_active_task_keys
ON dsh_app.checkpoints (tenant, key)
WHERE key LIKE 'app-task.v1.%' AND position('"job":' in value) > 0;
```

See [load measurements](app-load.en.md) and [live model evidence](app-live.en.md).

Cancellation during a separate synthetic approval handoff returned the current running state, then the task exposed the pending approval ID. No payment service was connected. The isolated database ended with eight completed rows, one pending approval and nine delivery receipts across all rehearsals and model observations. These counts measure delivery only.
