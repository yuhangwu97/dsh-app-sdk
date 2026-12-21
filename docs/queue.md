# Task queue and dead letters

Submit a report or a pre-approval job for asynchronous execution against a published app. Keep the task ID to retrieve its request ID, status and optional approval ID. Outputs stay in the business application. The queue does not expose model responses.

## Try a job

1. Install the amount routing template (申请金额分流) in [Studio](studio.md) with ID `intake`. Publish it.
2. As an administrator, open 任务队列 and submit a job for member `yan` with input `{"amount":1800}` and no delay. Use `employee` in the local Docker stack. Keep the task ID.
3. Refresh after a few seconds. Open the request ID in [Runs](runs.md) to see the high-value route. Submit `{}` with a new ID to request human review.
4. Submit `{"amount":"pending"}` with a third ID. The numeric comparison fails. Reconcile the dead letter, record a ticket reference, and submit corrected data with a new ID.

![Queue receipt and request ID](assets/studio-queue.png)

## createStudioQueue

Workers must share each tenant’s durable store, application configuration, authorization source and keys. Merge these top-level fields into the protected `.studio/sessions.json` in the workspace. Keep existing SSO and application grants. Run `openssl rand -hex 32` twice to replace the placeholders with independent 64-character lowercase hex keys.

```json
{
  "recovery": "<checkpoint key>",
  "queue": { "key": "<queue key>", "concurrency": 2, "maxAttempts": 3 }
}
```

For a custom host, use the provisioned [workflow pool](onboarding.md), the existing `studio` adapters and a live entitlement service. Reuse your console instance if already configured. Memory storage is for demos only.

```js
import { createEnterpriseConsole, createStudioQueue } from '@yuhangwu97/dsh-app-sdk/tooling'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const tenant = 'east'
const store = postgresCheckpointStore({ tenant, pool: workflowPool })
const instance = createEnterpriseConsole({
  tenant, store, studio: { ...studio, recovery: process.env.RECOVERY_KEY },
})
const queue = createStudioQueue({
  console: instance, store,
  config: { key: process.env.QUEUE_KEY, concurrency: 2, maxAttempts: 3 },
  allow: (who, app, signal) => entitlements.canRun(who, app, signal),
  onError: error => console.error(error.code),
})
const stop = queue.start()
```

## queue.manage

Supply an authenticated administrator and a session guard that throws on revocation. On the management origin, `POST /api/queue` accepts the second argument as JSON with an administrator Bearer session, `Content-Type: application/json` and matching `X-Console-Tenant`. Enqueue also accepts the current console `version`.

```js
const receipt = await queue.manage(admin, {
  type: 'enqueue', id: 'invoice_457', app: 'intake', user: 'yan',
  input: JSON.stringify({ amount: 1800 }), delaySeconds: 0,
}, checkSession)
console.log(receipt.requestId, receipt.status)
```

- `id` is a tenant-scoped idempotency key with 1–64 letters, digits, underscores or hyphens. Repeat the same parameters as the same submitter to recover the receipt. Changing input or delay with the same ID returns 409. After a timeout, reconcile the original request before submitting anything new.
- `input` accepts 1–2000 characters after trimming. Delay is 0–604800 seconds. Enqueue pins the stable or canary version for that member. Execution rechecks the owner, member, tenant, plugin and application grants. A changed release cannot silently replace the pinned version.
- Published flows with `agent`, `team` or `knowledgeAnswer` steps, including inside a subflow, also pin the app's effective [model route](model-center.md), its version and any checkpoint binding. If the release is otherwise current, enqueue returns `NOT_CONFIGURED` for a disabled or missing route and `DENIED` for a route that disallows the app. A host using a custom `studio.agent` with no Model Center routes can still enqueue its agent flows.
- Manual actions require `queueVersion`, separate from console `version`. On 409 refresh the queue and inspect the current state.

| Command | Allowed state | Effect |
| --- | --- | --- |
| `queueCancel` | waiting, retry | Stop future attempts and clear input. Existing side effects remain. |
| `queueRetry` | dead | Recheck access and start a fresh retry cycle with the original request and checkpoint. Keep cumulative attempts. |
| `queueResolve` | dead, review | Record a ticket or compensation `reference`, clear input and close. |

```js
const { version: queueVersion } = await queue.view(admin)
await queue.manage(admin, {
  type: 'queueResolve', id: 'invoice_457', queueVersion, reference: 'OPS-781',
}, checkSession)
```

Jobs in review cannot be replayed directly. Reconcile [checkpoints](recovery.md), runs, business records and provider invoices first. Perform any refund or correction idempotently against the original transaction in your business system. Recording the reference does not initiate a refund.

## Upgrading with existing jobs

Before upgrading, let queued model jobs finish once you verify their intended routes and reconcile any work still in flight. Jobs that used a Model Center route and were queued before the upgrade lack the route binding and can enter `review` when picked up after the upgrade. Workers recheck the original fingerprint before execution and checkpoint resumption. Switching an app's effective route or disabling and re-enabling it can invalidate queued jobs and checkpoints, even when the route ID is restored. A call already sent to a provider may still incur charges.

Use the original task and request IDs to check the queue receipt, checkpoint, run, approval, business records and provider charges. Hold any resubmission until the original outcome is reconciled.

## queue.view

`await queue.view(admin)` and the `queue` field of `GET /api/state` expose current jobs, the last 500 transitions and configured limits. They omit encrypted inputs, secrets and lease tokens. Each tenant accepts up to 256 open jobs and displays the last 100 closed jobs. Older independent receipts continue to deduplicate by ID. The host manages retention and archival. Removing a receipt removes its deduplication protection.

## queue.tick

`await queue.tick(signal)` claims a batch with a tenant-scoped atomic compare-and-swap. Each process handles 1–8 concurrent jobs per batch. Execution has a 60-second deadline and a 90-second lease. After a crash, a worker checks the checkpoint, reconciles committed work and puts unknown outcomes into `review`. Before dispatch or at a safe checkpoint, contention, throttling, provider unavailability and confirmed write conflicts can retry with exponential backoff starting at five seconds. Each cycle allows 1–6 attempts, default 3. Other errors go to `dead` or `review`.

## queue.start

`queue.start(2000)` polls every two seconds by default. Call `await stop()` before closing the pool. The workspace already starts workers via `host.startWorkers()`. Use `host.queueFor(tenant)` to obtain an instance. Multiple processes can share PostgreSQL. Load-test your workload since writers contend for a single bounded partition per tenant. External side effects still require idempotency. Back up both keys with checkpoints and jobs. Drain pending work and plan migration of historical deduplication keys before rotation.
