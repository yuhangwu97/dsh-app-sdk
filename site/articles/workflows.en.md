The carrier issued a return label for order A41, but the support service never got the receipt. Restarting the workflow could issue a second label. To design a recovery path, decide which operations can run in parallel, who can approve a write and what evidence will tell you how far the last attempt got.

## Run the graph in your language

In the [builder](https://yuhangwu97.github.io/dsh-app-sdk/en/preview/workflow/), compare `退货` (return) and `换货` (exchange). Inspect the policy reference and routing decision, then choose Go, Python or Node.js. The ZIP includes the saved graph, client and SDK lockfile. Install the indicated toolchain and Node.js `^24.22.3 || >=26.13.1`（DSH 运行时需要；核心/宿主模式支持 Node.js 22+）, then run the following in the extracted directory.

```sh
npm run quickstart
npm start -- "换货"
```

Go and Python pass input over stdin to a local Node.js SDK process. The returned JSON contains node results and a trace. No gateway is required. The editor uses local examples. Connect your business APIs and approval rules separately.

## Run four experiments

Start at the root of the SDK checkout with Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+). The examples use synthetic orders and scripted models. They require no model key and send no orders to a carrier. The first example runs the DSH plugins pinned in the project.

```sh
npm ci --ignore-scripts
npm run demo:support
node examples/dag.mjs
node examples/checkpoint.mjs
node examples/durable.mjs
```

The support command builds the SDK first. Each program explores a different decision in a returns process. They run in separate processes and share no state.

## Make steps wait only for the data they need

The [support workflow](../../examples/service-team.mjs) starts by remembering order A41 in a conversation. When the specialist calls the order tool, the host checks the tenant, user and order ID before returning the number of days since delivery.

| Node | Dependencies | What it does |
| --- | --- | --- |
| `policy` | None | Retrieves a policy the customer can read, including a citation |
| `delivery` | None | Calls `lookup_order` and calculates the remaining days with `evaluate_expression` |
| `draft` | Both branches | Combines the answers and the policy citation for a support rep |

With `dag({ concurrency: 2 })`, both branches can start together. Look for **4 days left** and a citation to `returns#p1`, revision 1. The branches are independent because the [scripted model](../../examples/server.mjs) already has the expression `7-3`. If the deadline depends on the latest policy, add a calculation node that waits for both the order and the policy. Cite the same policy revision used in the calculation.

### Why a lookup can be unsafe to repeat

In the [second example](../../examples/dag.mjs), the read-only `policy` node deliberately throws `TENANT_BUSY` on its first attempt. The fourth argument to that node configures retries.

```js
const options = {
  retry: {
    idempotentRead: true,
    on: ['TENANT_BUSY'],
    maxAttempts: 2,
    delayMs: 10,
  },
}
```

The limit includes the first attempt. In the first trace, only `policy` should report two attempts. The example then queries the order as a different user. Expect `DENIED` and a `skipped` draft. This is the access check working as intended.

In the support workflow, `gateway.chat` can update conversation memory. Repeating the entire branch can change state even if the button says “Look up order.” Leave automatic retries off for that branch. An unrecoverable failure signals active siblings to cancel. Any writes that already completed will remain in effect.

## Bind approval to what the reviewer saw

For a single decision before a write, use an [approval checkpoint](../../examples/checkpoint.mjs). Call `pause(runId, draft, owner)` to save a JSON snapshot of the order and quantity. The example returns `pending`. Another request recreates the checkpoint with the same store and calls `resume(runId, owner, { reviewer, decision })`. Approval leads to `completed`.

Resolve the owner from the original request and the reviewer from the active, authenticated session. Show the saved snapshot on the review screen. The example permits only a `lead` other than the applicant to approve a quantity of one. If the quantity changes to two, allocate a new run ID and request a fresh review. Reusing the original decision would authorize terms the reviewer never saw.

## Resume, review or retry?

The [return label example](../../examples/durable.mjs) separates preparation, approval, quoting and label issuance. It uses `workflow({ durable })` (the low-level `durableWorkflow` export from `/orchestration` drives the same engine). Here `resume` advances only a `ready` step. The single checkpoint API uses that same method name for submitting an approval decision.

| Progress | Next action |
| --- | --- |
| `pending` | Submit the current step, reviewer and decision with `review`. Rejection ends the run |
| `ready` | Call `resume` to advance from the next unclaimed step |
| `running` | Wait for the active worker. Check downstream receipts if the worker disappears |
| `failed` | Check `retryable`. Explicitly retry only an operation you have established is safe to repeat |
| `completed` | Call `result` for a separately authorized read of the output |

After approval, the example deliberately fails the first quote. It prints `step: 'quote'`, `attempt: 1` and `retryable: true`. Calling `resume` returns the same failure. Once an operator decides to retry, the command targets that exact failed attempt.

```js
const completed = await open().retry(runId, owner, {
  step: failed.step,
  attempt: failed.attempt,
})
```

The final reference is `LABEL-A41`. If two authorized operators retry the same failure concurrently, only one can claim execution. On `INVALID_INPUT`, read `status` again.

## When the carrier succeeds and the worker crashes

The workflow atomically claims the step as `running`, calls the carrier, then saves the result. The carrier commits its own change independently. A label can exist while the step still reads `running`.

1. Call `checkAccess()` before the write and verify current eligibility in the order system.
2. Send `idempotencyKey` to a carrier that supports deduplication. Keep a record linking the key, request and receipt. The key remains stable across attempts for the same step in the same run.
3. If a receipt goes missing, check workflow progress and look up the carrier's record by key. Reconcile an existing label through the business system. If the outcome is uncertain, preserve the record and avoid issuing another label under a new run ID.

Both the example's `Map` and `memoryCheckpointStore()` disappear when the process exits. For restart recovery, share a [PostgreSQL workflow store](../../docs/postgres.md#durable-approval) and retain the original workflow version and step definitions. Use a [disposable database](../../docs/postgres.md#local-evaluation) to try the [cross-process approval and concurrent retry test](../../test/integration/durable-postgres.test.mjs). The test verifies which worker acquires a claim. The carrier still needs to deduplicate external writes.
