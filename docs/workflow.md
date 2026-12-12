# Read-only workflows

Use ordinary functions to decide which business operations must run. The SDK runs these steps in the Node.js application. A step may call an Agent, query a knowledge source or return a value without starting DSH.

## Try a delivery estimate

From the repository root, run `npm run build` and `node examples/workflow.mjs`. The [sample](../examples/workflow.mjs) checks the request and tenant, reads stock and shipping times concurrently, then selects one response. With two units in stock, a request for one unit receives a delivery estimate. A request for three receives a restock response.

## Compose a typed workflow

```ts
import { workflow } from '@yuhangwu97/dsh-app-sdk'

type Request = { orderId: string; units: number }
const estimate = workflow<Request>()
  .parallel(
    {
      inStock: async (order) => order.units <= 2,
      days: () => 3,
    },
    { concurrency: 2 },
  )
  .branch(
    (info) => info.inStock,
    (info) => info.days,
    () => 'check_restock' as const,
  )

const result: number | 'check_restock' = await estimate.run(
  { orderId: 'A41', units: 3 },
  { tenant: 'demo', user: 'lin' },
)
```

- `step(fn)` passes the previous result to the next function.
- `parallel(tasks, options)` gives every named function the same input. Treat the input as read-only. The output has the same keys, each with its own awaited result type. The limit defaults to four active functions per group per run. Set `concurrency` to a positive safe integer.
- `branch(test, onTrue, onFalse)` awaits a boolean and invokes exactly one handler with the previous result. A non-boolean predicate fails with `INVALID_OUTPUT`. The next step receives the union of the two output types.

All functions receive a second argument with `principal` and `signal`. Supply a principal from an authenticated request and apply resource permissions at each data source.

## Failure and cancellation

Pass an optional `AbortSignal` to `run(input, principal, signal)`. Forward each step's own `ctx.signal` to downstream work, including `fetch` and `agent.run`. On the first failure in a parallel group, the SDK signals active siblings, skips queued tasks and waits for started functions to settle before propagating the original failure. External cancellation follows the same cleanup path. Steps that ignore the signal may delay completion indefinitely.

A failed step stops the workflow. The SDK does not retry, compensate for side effects or persist checkpoints. Keep writes out of parallel reads and authorize any eventual state change in the host application.
