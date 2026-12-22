# 工作流：进程内步骤与持久化运行

用 `workflow()` 把一条明确的业务规则写成普通函数。同一个流式构建器覆盖两种模式：

- **`workflow()`** 在进程内运行：支持具名或匿名 `.step()`、`.parallel()`、`.branch()` 和 `.run()`。不保存检查点、不重试，也不因审批暂停。在普通 `workflow()` 上调用 `.approval(...)` 会抛出 `NOT_CONFIGURED`，提示为 `approval requires workflow({ durable })`。
- **`workflow({ durable: { name, version, store, authorize?, authorizePending? } })`** 在相同构建器上增加持久化、审批门、显式重试与回执对账。持久化语义委托给 [`durableWorkflow`](durable.md#中文说明)（原子 CAS 状态转换、计划哈希、不自动重试）。低层的 `durableWorkflow` 与 `dag` 仍从 `@yuhangwu97/dsh-app-sdk/orchestration` 导出，供高级用法使用；现有 `workflow()` 代码无需改动。

只有步骤主动调用 Agent 时才需要启动对应的 DSH 运行时。

## 跑通配送预估

通过 npm 安装了完整版 SDK 的项目可以直接运行包内示例。

```sh
node node_modules/@yuhangwu97/dsh-app-sdk/examples/workflow.mjs
```

企业工作空间 ZIP 只带精简运行包。使用源码仓库时，安装依赖后在仓库根目录运行 `npm run build` 和 `node examples/workflow.mjs`。

[配送示例](../examples/workflow.mjs)中，租户 `demo` 的商品 `A41` 库存为 2 件，本地配送需要 1 天。程序按顺序处理两次请求，无需模型密钥，也不会扣减库存。

| 购买数量 | 返回字段 | 决策依据 |
| --- | --- | --- |
| 1 件 | `status: 'in_stock'`，`estimatedDays: 1` | 有货，返回本地配送天数 |
| 3 件 | `status: 'check_restock'` | 库存不足，转到补货查询分支 |

## 用 TypeScript 组装步骤

下面的精简版只处理一个租户和一种商品。业务系统应从登录会话取得身份，并在库存和物流服务各自校验资源权限。

```ts
import { AppError, workflow } from '@yuhangwu97/dsh-app-sdk'

type Order = { sku: string; quantity: number }

const estimate = workflow<Order>()
  .step('validate', (order, { principal }) => {
    if (principal.tenant !== 'demo') throw new AppError('DENIED')
    if (order.sku !== 'A41' || !Number.isSafeInteger(order.quantity) || order.quantity < 1)
      throw new AppError('INVALID_INPUT')
    return order
  })
  .parallel(
    {
      available: async order => order.quantity <= 2,
      days: () => 1,
    },
    { concurrency: 2 },
  )
  .branch(
    info => info.available,
    info => info.days,
    () => 'check_restock' as const,
  )

const answer: number | 'check_restock' = await estimate.run(
  { sku: 'A41', quantity: 3 },
  { tenant: 'demo', user: 'lin' },
)
console.log(answer) // check_restock
```

| 方法 | 收到什么 | 交给下一步什么 |
| --- | --- | --- |
| `step(fn)` / `step(name, fn, options?)` | 上一步输出，第一步拿到 `run` 的输入；普通 `workflow()` 会校验名称（ASCII 字母开头，最多 64 个字母/数字/下划线/连字符）但不用于标识，并忽略持久化选项 | 函数返回的值，异步结果会先等待完成 |
| `parallel(tasks, options)` | 所有具名任务共享同一个输入，按只读数据处理 | 按任务名汇总结果，例如 `{ available: false, days: 1 }` |
| `branch(test, onTrue, onFalse)` | 条件函数和选中的分支都拿到同一份上一步输出 | 仅执行一个分支，输出类型是两种返回类型的联合 |

每个回调的第二个参数提供 `principal` 和 `signal`。`concurrency` 限制单次运行中这一组的并行任务数，默认 4。空任务组、非函数任务或非正安全整数的并发值会触发 `INVALID_INPUT`。分支条件必须返回布尔值，返回数字或字符串会触发 `INVALID_OUTPUT`。

## 取消请求与处理失败

调用方可用第三个参数向 `estimate.run(input, principal, signal)` 传递取消信号。接入真实服务时，始终把**步骤自己的** `ctx.signal` 传给下游，例如 `fetch(url, { signal: ctx.signal })`。这样同一并行组的其他任务失败时，下游也能收到取消通知。

1. 任一步失败后，后续步骤停止执行。
2. 并行组有任务失败时，SDK 通知仍在运行的任务取消，跳过尚未启动的任务。
3. 已启动的任务全部结束后，调用方才会收到原始失败。外部取消也会等待清理。忽略信号的服务可能使整个请求一直等待。

这个流程不自动重试、补偿写入或保存进度。把扣库存等写操作交给有权限校验的业务服务。

## 用 `workflow({ durable })` 运行持久化流程

给 `workflow()` 传入持久化配置，即可在相同流式 API 上获得检查点存储、审批门与恢复能力：

```ts
import { workflow } from '@yuhangwu97/dsh-app-sdk'
import { postgresCheckpointStore } from '@yuhangwu97/dsh-app-sdk/postgres'

const store = postgresCheckpointStore({ tenant: 'shop', pool: workflowPool })
const flow = workflow<{ orderId: string }>({
  durable: {
    name: 'return-label',
    version: '1',
    store,
    // 可选；默认只允许 owner.tenant === 'local'。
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
// 仅当 status === 'completed' 时才包含 output。
if (started.status === 'pending') {
  // 由独立请求中的审批人执行：
  await flow.review(started.runId, owner, { step: 'release', reviewer, decision: 'approve' })
}
```

`workflow({ durable })` 的构建方法：

| 方法 | 行为 |
| --- | --- |
| `step(fn)` / `step(name, fn, { idempotent?, reconcileOnError?, readReceipt? })` | 添加持久化步骤。省略名称时步骤 ID 为 `step_<n>`；显式名称必须唯一，以 ASCII 字母开头，最多 64 个字母、数字、下划线或连字符。 |
| `parallel(tasks, { concurrency?, name?, idempotent? })` | 添加一个复合步骤（默认名 `parallel_<n>`），运行具名任务并返回 `{ taskName: result }`。`concurrency` 默认 4。`idempotent` 默认 `false`：已准备的并行组除非声明幂等，否则不可重试。 |
| `branch(test, onTrue, onFalse, { name?, idempotent? })` | 添加一个复合步骤（默认名 `branch_<n>`），等待布尔条件并只运行一个分支。`idempotent` 默认 `false`。 |
| `approval(name, authorize)` | 添加审批门。`authorize(value, review)` 收到 `{ name, version, runId, owner, reviewer, decision, step }`，必须返回布尔值；重启后会重新校验。 |
| `run(input, who, signal?)` | 生成 UUID 运行 ID 并启动运行，返回 `{ runId, status, step, attempt, retryable?, output? }`；只有完成时才带 `output`。`pending`、`failed`、`running`、`rejected` 需要后续处理。 |
| `start(runId, input, owner, signal?)` | 使用调用方指定的运行 ID 启动（同租户同流程名内一次性）。 |
| `resume`、`review`、`retry`、`reconcile`、`status`、`result` | 与 [`durableWorkflow`](durable.md#中文说明) 相同的签名与恢复规则。 |

持久化配置接受 `name`、`version`、`store`（[CheckpointStore](durable.md#中文说明)，如 `memoryCheckpointStore` 或 `postgresCheckpointStore`），以及可选的 `authorize` / `authorizePending` 回调。未提供 `authorize` 时只允许 `owner.tenant === 'local'`；真实租户请显式传入。持久化构建器保留全部[持久化恢复规则](durable.md#中文说明)：原子比较交换、不自动接管或重试、仅显式重试幂等步骤，以及结果不确定时用 `readReceipt` / `reconcile` 核对。最多 32 个节点；修改 `version` 时保留旧实现处理历史运行。

## 选择 API

| 需求 | 使用 |
| --- | --- |
| 进程内只读序列、分支或并行组 | `workflow()`（根导出） |
| 需要审批门、重试或回执对账的持久化运行 | `workflow({ durable })`（根导出） |
| 低层持久化构建器或显式控制运行 ID | `@yuhangwu97/dsh-app-sdk/orchestration` 的 `durableWorkflow`（[持久化流程](durable.md#中文说明)） |
| 各节点依赖不同上游输入的依赖图 | `@yuhangwu97/dsh-app-sdk/orchestration` 的 `dag`（[依赖图](dag.md#中文说明)，高级用法） |
| 不需要多步流程的单次人工决定 | `approvalCheckpoint`（[审批检查点](checkpoint.zh-CN.md)） |

`workflow` 仍是根入口 18 个运行时导出之一。新的持久化构建器类型（`DurableWorkflowBuilder`、`DurableConfig`、`DurableRunResult`、`DurableStepOptions`、`DurableApprovalReview`、`DurableParallelOptions`、`DurableBranchOptions`）从 `@yuhangwu97/dsh-app-sdk/orchestration` 导出。
