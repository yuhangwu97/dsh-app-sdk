# Dependency graphs

[中文说明](#中文说明) · [Order support example](../examples/dag.mjs) · [Regression tests](../test/dag.test.mjs)

Use `dag()` (advanced, low-level API exported from `@yuhangwu97/dsh-app-sdk/orchestration`) when different steps need different inputs from earlier steps. For a sequence, conditional branch, parallel group or durable approval run, prefer [`workflow()` / `workflow({ durable })`](workflow.md); many pipelines that used a DAG only for fan-out are simpler with `workflow().parallel(...)` and `workflow().branch(...)`.

Run `npm run build` and `node examples/dag.mjs`. The example reads an order and a return policy independently. A simulated busy response causes one read to retry. The calculation can proceed as soon as the order arrives. Drafting waits for both the estimate and the policy. The second request demonstrates an access denial.

## Build a graph

```ts
import { dag, DagError } from '@yuhangwu97/dsh-app-sdk/orchestration'

type Request = { units: number }
const delivery = dag<Request>({ concurrency: 2 })
  .node('stock', [], ({ input }) => input.units <= 2)
  .node('shipping', [], async () => ({ days: 3 }))
  .node('estimate', ['stock', 'shipping'], ({ deps }) =>
    deps.stock ? deps.shipping.days : null
  )

try {
  const { results, trace } = await delivery.run({ units: 1 }, { tenant: 'shop', user: 'lin' })
  const days: number | null = results.estimate
  console.table(trace)
} catch (error) {
  if (error instanceof DagError) console.table(error.trace)
  throw error
}
```

Each `.node(name, dependencies, execute, options?)` returns a new graph. TypeScript infers the awaited result for every node and exposes only declared dependencies under `deps`. Declare parents first. Names start with an ASCII letter, followed by letters, digits, underscores or hyphens, up to 64 characters. Use fixed names because they appear in traces.

The builder rejects duplicate names or dependencies and invalid options. At run time it checks the entire graph for missing nodes and cycles before starting any work. Independent nodes run concurrently as soon as their dependencies finish. Each run has its own scheduler and a maximum of four active nodes by default. Configure a positive integer `concurrency` to change this.

Callbacks receive `{ input, deps, principal, signal, attempt }`. Use a trusted, authenticated principal and enforce current permissions in each data source. Forward the signal to downstream reads, including `agent.run(prompt, principal, signal)`. Treat the input and upstream values as read-only. The graph freezes the dependency map but shares the values.

## Retries and cancellation

Retries are off by default. A node can declare a bounded retry policy as its fourth argument.

```ts
const options = {
  retry: {
    idempotentRead: true,
    on: ['TENANT_BUSY'],
    maxAttempts: 2,
    delayMs: 100,
  },
} as const
```

Use the policy only for reads the application knows are safe to repeat. Only matching SDK `AppError` instances qualify. The allowed codes are `TENANT_BUSY` and `MODEL_UNAVAILABLE`. Choose 2–5 total attempts, including the first. The fixed delay defaults to 100 ms and keeps the node's concurrency slot. Other nodes never repeat as part of a retry. The application is responsible for verifying idempotence. Avoid retrying any node that can write data or call a mutating tool. Repeated model calls may incur extra charges.

An unrecoverable failure aborts the signal for active siblings, interrupts retry delays and skips queued work. Pass an optional signal as the third argument of `run` for caller cancellation. The graph waits for started callbacks to settle. A callback that ignores cancellation can delay completion indefinitely. There is no rollback. For a separate durable approval step see [checkpoints](checkpoint.md).

## Read the outcome

Success returns `{ results, trace }`. The results include all node outputs and may contain private data. Expose only the fields the caller may see. A failed run throws `DagError` with a trace and the first SDK error code. Unexpected node exceptions become `RUNTIME_FAILED`. Caller cancellation produces `ABORTED`.

Trace entries are ordered by declaration. Each includes only `name`, `status`, `attempts` and `durationMs`. Duration includes any retry delay and excludes queue time. A `succeeded` node completed, a `failed` node stopped the run, a `cancelled` node was interrupted and a `skipped` node never started. The graph keeps no persistent execution log.

## 中文说明

当多个步骤分别依赖不同的上游结果时，用 `dag()` 建图（高级、低层 API，从 `@yuhangwu97/dsh-app-sdk/orchestration` 导出）。顺序步骤、条件分支、并行组或需要持久化审批的运行，优先使用 [`workflow()` / `workflow({ durable })`](workflow.zh-CN.md)。运行 `node examples/dag.mjs` 可查看订单查询和政策查询并发执行、单个节点重试、汇总草稿和越权拒绝的完整示例。首次运行前执行 `npm run build`。

按上游到下游的顺序使用 `.node(名称, 依赖名称数组, 执行函数, 可选策略)`。TypeScript 推导每个节点的返回值，`deps` 只包含声明过的依赖。执行前会检查缺失依赖和循环。每次运行默认最多有 4 个活跃节点，依赖已就绪的节点无需等待其他分支。

重试默认关闭。仅对已确认幂等的读取配置 `idempotentRead: true`，明确选择 `TENANT_BUSY` 或 `MODEL_UNAVAILABLE`。总尝试次数为 2 至 5 次，包含首次调用。等待期间占用并发名额，默认间隔 100 毫秒。涉及写操作的工具请勿重试。模型重复调用可能额外计费。

通过 `run(input, principal, signal)` 传入可信身份和可选取消信号。业务节点要在数据源复核授权，并向下游传递自己的 `signal`。失败时会通知其他节点取消，等待在途操作结束，跳过未启动节点。已完成的业务操作不会自动回滚。

成功时按需读取 `results` 中的节点输出，失败时从 `DagError.trace` 获取执行记录。记录按声明顺序排列，只包含节点名、状态、尝试次数和耗时。节点名称使用固定标识，避免写入客户名称、订单号或提示词。
