# Approval checkpoints

A checkpoint saves one named decision between two pieces of host code. A [workflow](workflow.md) can prepare the input before suspension. After review, the continuation receives that exact snapshot. The SDK stores application data only. It does not serialize functions, DSH sessions, running threads or credentials.

Run `npm run build` and `node examples/checkpoint.mjs` for a [return-request example](../examples/checkpoint.mjs). The example recreates a gate over the same in-memory store, then reads back its completed result.

## Host responsibilities

1. Pick a stable checkpoint name, pin the workflow version, and allocate a new run ID for each request. Within a tenant and checkpoint name, a run ID is single-use across owners and versions.
2. Authenticate the owner before `pause(runId, state, owner)`. Use plain JSON state with the specific resource ID, action and reviewed parameters. Reviewers must see the saved values. If the action changes, start a new run.
3. Resolve the original owner from trusted host records and the reviewer from the current authenticated session. Never pass identities or decisions supplied by the model. Protect the approval endpoint against unauthorized submissions and replay.
4. Call `resume(runId, owner, { reviewer, decision })`, with decision `'approve'` or `'reject'`. The SDK verifies tenant and owner, run, name and version. Your `authorize` callback must explicitly return `true` before either action, including a repeat submission. Check current reviewer roles, ownership, expiry and any rule against self-approval here.
5. In `execute`, recheck mutable business restrictions at the data source and forward the supplied `idempotencyKey` to any external service. This deterministic SHA-256 digest identifies the operation, not the authority to execute it.
6. Allow only an authenticated owner to poll `status(runId, owner)`. This method trusts the host's owner identity, bypasses reviewer authorization and returns the state for a pending review or the result for a completed one. Enforce current read permissions before exposing either.

The callbacks accept sync or async functions. In TypeScript, use `approvalCheckpoint<State, Output>(options)` for explicit input and result types. Both the state and output must round-trip through ordinary JSON. Convert dates to strings, avoid undefined fields, and return a JSON acknowledgment even for a command that has no other result.

## Decision and failure semantics

| Status | What happened | Safe response |
| --- | --- | --- |
| `pending` | The input snapshot was saved. | Present it to an authorized reviewer. |
| `rejected` | A reviewer declined. No continuation ran. | Treat the decision as final. |
| `running` | An approval acquired the claim. Work is in progress or the final result is missing. | Poll, then reconcile long-running claims against the downstream system. |
| `completed` | The continuation returned a JSON result and it was recorded. | Reuse the stored output. |
| `failed` | The continuation threw or returned invalid JSON. An external effect might already have occurred. | Reconcile before any manual recovery. There is no automatic retry. |

A second authorized submission with the same reviewer and decision returns the stored status. A changed decision or reviewer cannot replace a claimed decision. A rejected authorization leaves a pending request untouched. Host authorization exceptions and store exceptions propagate to the host. Handle them privately. Continuation errors are recorded as `failed` without storing raw exceptions.

## Storage contract

`memoryCheckpointStore()` is for one process and loses all rows on restart. For restart recovery, share a [PostgreSQL checkpoint store](postgres.md#durable-approval) or implement the following contract. When the store declares a tenant, the gate also checks the owner against that binding.

- `read(key)` must return the exact stored string or `null`.
- `compareAndSwap(key, expected, next)` must atomically replace the row only when its value matches `expected` byte for byte. A null expectation means insert only if absent. Return `true` only for a successful committed write. A separate read followed by an unconditional update allows duplicate execution.
- Preserve the opaque strings unchanged. Use a unique key and a conditional write in a strongly consistent store. Protect sensitive state, restrict direct access and retain completed claims for the full duplicate-delivery window.

Only the successful claimant begins the continuation. Storage and external side effects are separate operations. A crash or store failure after the claim may leave a `running` row even if the downstream change succeeded. A lost response may hide an already completed row. Check status and business receipts before recovery. The SDK never automatically takes over a claimed run or guarantees exactly-once delivery.
