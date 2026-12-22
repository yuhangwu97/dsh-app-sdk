# Durable workflows

[中文说明](#中文说明) · [Return label demo](../examples/durable.mjs) · [Unit tests](../test/durable.test.mjs) · [PostgreSQL restart test](../test/integration/durable-postgres.test.mjs)

Use `workflow({ durable: {...} })` for a sequence that can pause for human review and continue in another process. It keeps the same fluent builder as [`workflow()`](workflow.md) and adds persistence, approval gates, explicit retry and receipt reconciliation. The lower-level `durableWorkflow` builder remains exported from `@yuhangwu97/dsh-app-sdk/orchestration` for advanced use and has the same semantics and command signatures. Use [DAGs](dag.md) for in-process parallel work or [approval checkpoints](checkpoint.md) for a single decision.

Run `npm run build` and `node examples/durable.mjs`. The example recreates a workflow over one memory store, approves a return, explicitly retries a failed carrier quote and issues one label. The memory store loses all records when the process exits.

## Define and reopen a workflow

Use the same strongly consistent [PostgreSQL store](postgres.md) across workers. The following example assumes a workflow-only pool and host functions for authorization, quoting and issuing labels.

```ts
import { workflow } from '@yuhangwu97/dsh-app-sdk'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const store = postgresCheckpointStore({ tenant: 'shop', pool: workflowPool })
const flow = workflow<{ orderId: string }>({
  durable: {
    name: 'return-label', version: '1', store,
    authorize: ({ owner }) => canAccessRun(owner), // optional; default allows owner.tenant === 'local' only
  },
})
  .step('quote', (request, ctx) => quote(request.orderId, ctx.signal), { idempotent: true })
  .approval('release', (draft, review) => canReview(draft, review))
  .step('issue', async (draft, ctx) => {
    await ctx.checkAccess()
    const label = await issue(draft, ctx.idempotencyKey, ctx.signal)
    return { reference: label.reference }
  })

// .run() generates the run id; the run stops at the first approval gate.
const pending = await flow.run({ orderId: 'A41' }, owner)
// pending: { runId, status, step, attempt, retryable?, output? } — output only when completed
if (pending.status === 'pending') {
  await flow.review(pending.runId, owner, { step: 'release', reviewer, decision: 'approve' })
}
const state = await flow.status(pending.runId, owner)
if (state.status === 'completed') {
  const { reference } = await flow.result(pending.runId, owner)
}
```

`workflow({ durable })` accepts `.step(fn)` (auto id `step_<n>`) or `.step(name, fn, { idempotent?, reconcileOnError?, readReceipt? })`, `.parallel(tasks, { concurrency?, name?, idempotent? })` and `.branch(test, onTrue, onFalse, { name?, idempotent? })` as composite steps (names default to `parallel_<n>` / `branch_<n>`, `idempotent` defaults to `false`), `.approval(name, authorize)` gates, and `.run(input, who, signal?)` plus `start`, `resume`, `review`, `retry`, `reconcile`, `status` and `result`. See [Workflows](workflow.md) for the builder table and limits. `.run()` returns the same `{ status, step, attempt }` progress record as `start` plus the generated `runId` and, only when completed, `output`. To choose a run id yourself or to use the lowest-level builder, call `durableWorkflow({ name, version, store, authorize?, authorizePending? })` from `/orchestration` with the same fluent methods; everything below applies to both APIs.

## Low-level `durableWorkflow`

With the low-level `/orchestration` export, the same example uses an explicit run id:

```ts
import { durableWorkflow } from '@yuhangwu97/dsh-app-sdk/orchestration'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const store = postgresCheckpointStore({ tenant: 'shop', pool: workflowPool })
const flow = durableWorkflow<{ orderId: string }>({
  store, name: 'return-label', version: '1',
  authorize: scope => canAccessRun(scope),
})
  .step('quote', (request, ctx) => quote(request.orderId, ctx.signal), { idempotent: true })
  .approval('release', (draft, review) => canReview(draft, review))
  .step('issue', async (draft, ctx) => {
    await ctx.checkAccess()
    const label = await issue(draft, ctx.idempotencyKey, ctx.signal)
    return { reference: label.reference }
  })

const progress = await flow.start(runId, { orderId: 'A41' }, owner)
// In a separate, authenticated approval request, reopen the same workflow.
await flow.review(runId, owner, { step: 'release', reviewer, decision: 'approve' })
const state = await flow.status(runId, owner)
if (state.status === 'completed') {
  const { reference } = await flow.result(runId, owner)
}
```

Each step receives the previous result and a context containing `name`, `version`, `runId`, `owner`, `principal`, `step`, `attempt`, `signal`, `checkAccess` and `idempotencyKey`. An approval preserves the reviewed value. Give each node a unique static name, beginning with an ASCII letter and using up to 64 letters, digits, underscores or hyphens. Define up to 32 nodes and finish with a step that returns only the intended public result.

A run ID is single-use within its tenant and workflow name, across owners and versions. Register the same ordered steps, approval names, idempotence and recovery settings when reopening. Update the workflow version when code, policy or data semantics change. Keep the previous implementation available to finish prior runs. The SDK stores data only and cannot detect changes to callback code.

## Recovery rules

`start`, `resume`, `review`, `retry`, `reconcile` and `status` return only `{ status, step, attempt }` plus `retryable` on failure. The attempt count is zero before execution. Only `result` releases the completed output. Supply an optional final `AbortSignal` to any command that changes workflow state.

| State | Meaning and next action |
| --- | --- |
| `ready` | Prior progress is committed. Call `resume(runId, owner)` to start the unclaimed step. |
| `pending` | Call `review` with the exact step, authenticated reviewer and `approve` or `reject`. |
| `running` | A worker acquired the claim. Poll while it runs. If the worker disappeared, reconcile against downstream receipts. There is no automatic takeover. |
| `failed` | The callback threw or produced an invalid value under the default policy, or a receipt confirmed failure. Only a step declared `idempotent: true` permits `retry(runId, owner, { step, attempt })` for that exact failure. |
| `rejected` | Final. A new proposal needs a new run ID. |
| `completed` | Read the final value with `result(runId, owner)`. |

Every transition uses an atomic compare-and-swap. A duplicate or stale command can fail with `INVALID_INPUT`. Check current status before taking further action. Calling `resume` on any state other than `ready` returns the current progress without executing work.

Use `idempotent: true` only for repeatable operations. The step key stays stable across attempts, so a downstream system can deduplicate requests. Storage and business operations are separate transactions. A lost result write, revocation or cancellation after claiming work can leave a `running` record. The SDK neither retries it nor guarantees exactly-once external delivery. A lost acknowledgement can also hide a committed result.

## Reconcile an uncertain step

For steps with authoritative downstream receipts, configure a read-only host lookup. The caller supplies only the exact running step and attempt. The following example assumes a trusted receipt store that verifies scope, attempt and the original idempotency key.

```ts
const payments = durableWorkflow<{ cents: number }>({
  name: 'payments', version: '1', store, authorize: scope => canAccessRun(scope),
}).step('charge', submitCharge, {
  reconcileOnError: true,
  readReceipt: async ctx => {
    const receipt = await lookupVerifiedReceipt(ctx)
    if (receipt?.status === 'settled')
      return { status: 'completed', output: { reference: receipt.reference } }
    if (receipt?.status === 'definitively_failed') return { status: 'failed' }
    return null
  },
})

// Only after the original worker is known to have stopped.
await payments.reconcile(runId, owner, { step: 'charge', attempt: 1 })
```

Use `reconcileOnError: true` when the downstream write can commit before the caller sees a timeout or invalid response. It requires `readReceipt`. If the callback throws or returns an output that cannot be saved as JSON, the step stays `running` with the original attempt and key. Even an idempotent step cannot be retried until a receipt confirms failure. Lookup is always explicit. An exception on a step without this option still produces `failed` by default. Changing this option changes the workflow plan. Keep the original configuration for existing runs.

Restrict `reconcile` to authorized operators. The host must confirm that the original worker cannot issue another write. A timeout or a missing receipt does not prove failure. Return `null` if uncertain and keep the claim in place. A successful lookup must reconstruct exactly the original step's output schema. The SDK rechecks `execute`, `reconcile` and previous approvals around the lookup. Omitting `readReceipt` disables reconciliation for that step.

A confirmed outcome is committed only if the claim is unchanged. Read status again after a conflict. Reconciliation runs no business steps. Use a separate `resume` for the next ready step, `review` for an approval or `result` for the final output. A confirmed failure follows the existing retry rules. Keep an independent audit of the operator and receipt.

## Authorization and privacy

- Authenticate both identities in the host. Resolve the original owner from trusted records. Bind each approval request to the exact workflow version, run, step and reviewed business data. Show that data through an authorized host view. Never accept identities or approval decisions from a model.
- `authorize` receives the scope, an action (`start`, `resume`, `status`, `result`, `review`, `retry`, `reconcile` or `execute`) and the step when known. Before loading a record the step can be absent. Review, retry and reconciliation checks always refer to the requested step. Execution checks refer to the step being run. The host must explicitly return `true`. Check session validity, ownership, action rights and resource permissions.
- Each approval predicate receives a fresh copy of the reviewed value and the scope with `step`, `reviewer` and `decision`. Both kinds of predicates run repeatedly, including on later reads and around execution. Keep them side-effect free. Revoking a prior reviewer's rights can block subsequent output. Recheck authorization at the data source before any write.
- Persist only minimal plain JSON. Each input and output is limited to 65,536 UTF-8 bytes after JSON encoding. Values such as dates, `undefined`, nonfinite numbers and cyclic objects are rejected. The store contains the current value and reviewed snapshots with identities. Restrict access, encrypt storage and retain claims for the full duplicate-request window. The SDK validates the envelope. The host owns the application schema.
- The store must preserve opaque strings exactly and compare and write atomically. The PostgreSQL test uses a separate process to approve a run, then races two connections for the same retry. Use the [disposable database setup](postgres.md#local-evaluation) before running `npm run test:postgres`.

## 中文说明

运行 `npm run build` 和 `node examples/durable.mjs`，即可验证退货申请、人工审批、运费查询失败后显式重试和面单签发。示例在同一进程复用内存存储。跨进程恢复请使用 [PostgreSQL](postgres.md) 的工作流专用连接和 `postgresCheckpointStore`。

推荐用 `workflow({ durable: { name, version, store, authorize? } })` 定义有序步骤；它与 [`workflow()`](workflow.zh-CN.md) 共用流式 API，并增加持久化、审批门、显式重试和回执对账。低层的 `durableWorkflow` 仍从 `@yuhangwu97/dsh-app-sdk/orchestration` 导出，语义和方法签名相同，适合需要完全控制运行 ID 或更低层控制的高级用法。默认 `authorize` 只允许 `owner.tenant === 'local'`，真实租户请显式传入。`run(input, who, signal?)` 自动生成 UUID 运行 ID 并返回 `{ runId, status, step, attempt, retryable?, output? }`，仅完成时带 `output`；`start`、`resume`、`review`、`retry`、`reconcile`、`status`、`result` 与 `durableWorkflow` 相同。用 `workflow({ durable })` 定义有序步骤。每个 `.step` 接收上一步的输出，`.approval` 暂停并保持待审数据不变。最多 32 个节点，名称唯一，最后一步只返回允许交付的业务字段。重启后按原顺序、节点名、幂等与恢复设置和版本重新创建流程。回调实现或数据语义变更时更新版本，并保留旧版本处理历史请求。租户与流程名相同的情况下，运行 ID 只能使用一次。

| 状态 | 处理方式 |
| --- | --- |
| `ready` | 前一步已落盘，调用 `resume(runId, owner)` 接续尚未启动的步骤。 |
| `pending` | 由宿主核验审批人，调用 `review(runId, owner, { step, reviewer, decision })`。决定为 `approve` 或 `reject`。 |
| `running` | 已取得执行权。等待执行结束，若进程失联则核对下游回执。系统不会自动接管。 |
| `failed` | 仅当 `retryable` 为真，才可用 `retry(runId, owner, { step, attempt })` 指定本次失败重试。 |
| `rejected` | 审批拒绝，流程结束。修改申请需使用新的运行 ID。 |
| `completed` | 通过独立授权的 `result(runId, owner)` 读取最后一步输出。 |

`start`、`resume`、`review`、`retry`、`reconcile` 和 `status` 默认只返回进度。前五个方法的最后一个可选参数为取消信号。重复提交或竞争失败可返回 `INVALID_INPUT`，先查状态再决定下一步。已成功步骤不会重新执行。仅对真正幂等的操作声明 `idempotent: true`，同一步骤各次尝试使用相同 `idempotencyKey`。流程记录与外部业务操作分别提交，不能保证外部操作恰好执行一次。

宿主必须认证所有者与审批人，并向审批人展示绑定本次运行和步骤的真实业务数据。`authorize` 要在读取前及执行前后核对身份和权限。读取前可能尚无步骤名。审批权限还会按原始快照复核。两类回调都要允许重复调用，避免其中出现写操作。涉及实际写入时仍需在业务数据源复核权限。执行权取得之后发生撤权、取消或结果保存失败，流程可能保持 `running`，请根据下游凭据进行人工核对。

### 核对失联步骤

下游写入可能已提交，但调用方收到超时或无效结果时，可在步骤上同时配置 `reconcileOnError: true` 和 `readReceipt`。此时回调抛错或输出不符合持久化要求，会保留原尝试的 `running` 状态和幂等键，等待显式对账。即使步骤支持幂等重试，也必须先由回执确认失败。未启用该选项的步骤仍按原规则记为 `failed`。该选项属于流程定义，已有运行须保留原配置。

只有能查到权威下游回执的步骤才配置 `readReceipt(ctx)`，用法见上方示例。宿主先确认原工作进程已停止且不会再次写入，再由有权限的操作员调用 `reconcile(runId, owner, { step, attempt })`。宿主应独立记录操作员和回执。查询前后都会复核 `reconcile`、`execute` 权限和已有审批。

- 只读查询须核对租户、流程、步骤、本次尝试和原幂等键。确认成功后返回 `{ status: 'completed', output }`，输出须与原步骤约定一致。仅在确认最终失败时返回 `{ status: 'failed' }`。
- 超时或查不到回执时返回 `null`，保留执行中的记录。只有原执行记录未变化时才能写入已确认结果。发生竞争时重新读取状态。
- 对账不会自动重试或执行下一步。按返回状态调用 `resume`、`review` 或 `result`。失败后依然只允许显式重试已声明幂等的步骤。

单次输入或输出限 65,536 字节的普通 JSON。流程记录含当前状态、审批快照和身份，需最小化存储内容并保护读写权限。应用自行校验业务字段。按[专用数据库说明](postgres.md#local-evaluation)配置后运行 `npm run test:postgres`，可验证跨进程审批恢复和两个连接竞争同一次重试。
