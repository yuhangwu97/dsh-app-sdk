# 只读工作流

用 `workflow()` 把一条明确的业务规则写成普通函数。以配送预估为例，先校验订单，再并行读取库存和配送时长，最后只返回一个结论。整个流程在 Node.js 应用中运行。只有步骤主动调用 Agent 时才需要启动对应的 DSH 运行时。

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
  .step((order, { principal }) => {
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
| `step(fn)` | 上一步输出，第一步拿到 `run` 的输入 | 函数返回的值，异步结果会先等待完成 |
| `parallel(tasks, options)` | 所有具名任务共享同一个输入，按只读数据处理 | 按任务名汇总结果，例如 `{ available: false, days: 1 }` |
| `branch(test, onTrue, onFalse)` | 条件函数和选中的分支都拿到同一份上一步输出 | 仅执行一个分支，输出类型是两种返回类型的联合 |

每个回调的第二个参数提供 `principal` 和 `signal`。`concurrency` 限制单次运行中这一组的并行任务数，默认 4。空任务组、非函数任务或非正安全整数的并发值会触发 `INVALID_INPUT`。分支条件必须返回布尔值，返回数字或字符串会触发 `INVALID_OUTPUT`。

## 取消请求与处理失败

调用方可用第三个参数向 `estimate.run(input, principal, signal)` 传递取消信号。接入真实服务时，始终把**步骤自己的** `ctx.signal` 传给下游，例如 `fetch(url, { signal: ctx.signal })`。这样同一并行组的其他任务失败时，下游也能收到取消通知。

1. 任一步失败后，后续步骤停止执行。
2. 并行组有任务失败时，SDK 通知仍在运行的任务取消，跳过尚未启动的任务。
3. 已启动的任务全部结束后，调用方才会收到原始失败。外部取消也会等待清理。忽略信号的服务可能使整个请求一直等待。

这个流程不自动重试、补偿写入或保存进度。把扣库存等写操作交给有权限校验的业务服务。不同步骤要分别等待多个前置结果时用[依赖图](dag.md#中文说明)，需要人工决定时用[审批检查点](checkpoint.zh-CN.md)，需要跨进程恢复多步进度时用[持久化工作流](durable.md#中文说明)。
