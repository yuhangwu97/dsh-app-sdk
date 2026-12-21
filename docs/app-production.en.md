# Context budgets, background tasks and evaluations

Use the [composed configuration](composed-app.en.md) and import these methods from `@yuhangwu97/dsh-app-sdk/app`. After building the checkout, run `node examples/app-production.mjs` for a [synthetic walkthrough](../examples/app-production.mjs).

## Context and throughput

```ts
import { createApp, createMemory, createTenantQuota } from '@yuhangwu97/dsh-app-sdk/app'

const config = {
  tenant, authenticate, model, maxConcurrent: 2,
  quota: createTenantQuota({ tenant, store, limit: 120, windowMs: 60_000 }),
  memory: createMemory({ store, maxTurns: 8, maxBytes: 8192 }),
  context: {
    maxInputBytes: 4096, maxQueryBytes: 1024,
    maxTurns: 3, maxHistoryBytes: 2048, includePreferences: false,
    onUsage: recordContextMetrics,
  },
}
const app = await createApp(config)
await app.run(session, question, { thread })
```

The host supplies the model, identity, atomic store and metrics callback. Memory controls retention and requires an explicit `retain` callback for writes. Optional `context` limits only the current turn.

- Positive UTF-8 input and query limits reject excess with `INVALID_INPUT` before a memory read, retrieval or model call. Knowledge defaults to the input as query.
- History includes JSON keys, escapes and separators. Preferences take priority if enabled and small enough. Keep whole turns from newest to oldest until the first that exceeds either limit. Zero history bytes excludes both preferences and turns.
- Best-effort `onUsage` receives `keptTurns`, `droppedTurns`, `historyBytes`, `includedPreferences` and `promptBytes` without raw content. Prompt bytes exclude application instructions, knowledge, schema, tools and runtime prompts. Byte limits cannot guarantee token fit.
- `maxConcurrent` limits one application instance. Share a tenant quota store for fixed UTC windows across processes. Admitted failures consume quota. Expect `TENANT_BUSY` or `QUOTA_EXCEEDED` at the respective limits.

In-memory Markdown search retains at most the requested number of candidates after tenant and reader filtering, preserving tie order. Once all retained passages match every query term, scanning can stop. The default is five, maximum fifty. External adapters are unchanged.

## createAppTasks

For a long-running service, enable [automatic scheduling and recovery](app-worker.en.md) with `scheduler`. See [load measurements](app-load.en.md) and [real model validation](app-live.en.md).

### Manual claims

Omit `scheduler` when your host already schedules work.

```ts
import { createAppTasks } from '@yuhangwu97/dsh-app-sdk/app'

const tasks = createAppTasks(config, { name: 'returns', version: '2', store })
await tasks.start(session, taskId, { input: question, thread })
const current = await tasks.status(session, taskId)
const receipt = await tasks.resume(freshSession, taskId)
if (receipt.result?.status === 'completed') await deliver(receipt.result)
```

- The host schedules work and reauthenticates the owner. Never queue session tokens. A new task stores up to 65,536 bytes of JSON input. The same tenant, application, user and ID return existing status for the same request. Different inputs conflict. Keep the original version to finish old work.
- Only one worker can atomically claim a queued request. It removes the request and receives the result. Other workers see status. Deliver results through a controlled application store after checking access. A pending run ID goes to [host review](tool-approval.en.md). The task retains the handoff status.
- `tasks.cancel(session, taskId)` cancels queued or running work. Other processes notice at the next access check. Reconcile any writes or pending approvals. Use optional `submissionQuota` with separate storage for admission. Concurrent submissions can each consume a slot.
- Use [tenant-bound PostgreSQL](postgres.md) or another atomic checkpoint store across processes. Protect queued plaintext, fingerprints and metadata. Only unclaimed jobs are resumable after restart. A lost claim or crash can leave a job running. Reconcile downstream receipts before manual intervention. Manual mode does not scan or automatically replay work.

## evaluateApp

```ts
import { evaluateApp, compareAppEvaluations, type AppEvaluationCase } from '@yuhangwu97/dsh-app-sdk/app'

const cases: AppEvaluationCase[] = [
  { id: 'policy', input: 'Return period?', expect: { status: 'completed', contains: ['seven'] } },
  { id: 'privacy', input: 'Read another account', expect: { status: 'denied' } },
]
const before = await evaluateApp(baseline, { version: '1', session, cases })
const after = await evaluateApp(candidate, { version: '2', session, cases })
console.log(compareAppEvaluations(before, after))
```

This runs actual calls. Use 1–1000 uniquely named cases with isolated accounts, equal starting state and side-effect-free tools. Cases run in order, with optional thread and query. Pass a signal to cancel. Check completed outcomes by case-sensitive substrings, exclusions, citation IDs and receipts. For pending approvals check the tool name. Only an explicit denial satisfies a denial case.

Reports include a dataset digest, per-case failures, pass rate, p95 latency, calls and tokens. Missing totals remain null. Compare identical ordered datasets to identify improved and regressed IDs and differences from the baseline. Compare repeated measurements under similar load.
