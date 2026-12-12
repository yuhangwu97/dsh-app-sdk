# Model token usage

Read `usage` alongside `modelCalls` after a successful `agent.run()`. A tool round trip can
require multiple calls. Counts cover all calls in that run and exclude the separate local
`ready()` probe.

```js
const { modelCalls, usage } = await agent.run(prompt, principal)
console.log({ modelCalls, usage })
```

| Field | Meaning |
| --- | --- |
| `inputTokens` | Sum of uncached input, cache reads and cache writes |
| `outputTokens` | Generated tokens, including any reasoning tokens in the reported count |
| `totalTokens` | Input plus output |
| `cacheReadTokens` | Portion of input served from cache, or `null` if any call omitted this counter |

For example, 10 uncached tokens, 7 cache reads, 3 cache writes and 5 generated tokens
give 20 input tokens and 25 total tokens. The 7 cache reads are already in that total.
An explicit zero for cache reads is preserved. Some adapters omit zero counts, so
only compute a hit rate when `usage?.cacheReadTokens != null`.

The SDK reads DSH's completed `assistant/message` events without parsing the response
stream again. The entire `usage` value is `null` if an event is missing, interrupted,
has zero aggregate input or output for a completed message, has invalid or inconsistent
counts, or the number of assistant messages differs from the number of model calls.
The answer remains available. Keep missing observations separate when averaging runs.

Only numeric counts and nulls appear in `usage`. Avoid logging the full run result if
responses contain sensitive data. Scripted tests use synthetic token counts. For billing,
reconcile against the provider's records, including any failed attempts.

## Trace an agent or team

Pass `onTrace` to `createAgent` or `createAgentTeam` to receive a copy of each completed
or failed run trace. Successful calls also return `trace`. A team has one supervisor
span and one child span for each specialist invocation. Join them by `traceId`,
`spanId` and `parentSpanId`. The supervisor's duration includes time spent waiting for
specialists. Adding the durations together double-counts that time.

Each trace describes one member's model calls and host business tools, including timing
and status. It omits the probe operations, prompts, arguments, text results, tenant
IDs and error details. Total elapsed time includes startup. Use fixed tool and specialist
names. DSH-native plugin calls are tracked separately in `executedTools` and may have
no host tool span. A trace can report a successful model call even when an authorization
check later blocks delivery. The observer is best-effort and the SDK does not await it.
Use a separate durable audit mechanism for business decisions.

```js
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk'

// Example rates in one currency per million tokens, supplied by the application.
const rates = { inputPerMillion: 2, cachedInputPerMillion: 1, outputPerMillion: 4 }
const estimate = estimateTokenCost(result.usage, rates)
```

For a team, the top-level usage already includes every member. Missing usage on any
member gives a null total. When cached input has a different rate and the cache
count is unknown, the estimate is also null. The helper charges cache writes at
the input rate. If members use different prices, apply their respective rates to
individual traces and report any incomplete estimates separately.

## 模型用量、调用追踪和费用估算

独立 Agent 和团队均可配置 `onTrace`，成功时也可直接读取 `result.trace`。按
`traceId` 关联同一请求，按 `parentSpanId` 找到主管。主管耗时已经包含等待专家的时间。
追踪只保留模型与宿主工具的调用顺序、耗时、状态、用量和静态名称等信息。原生插件
调用另见 `executedTools`。工具和专家名称不要包含客户数据。回调失败不影响运行，需可靠
审计的业务操作应单独记录。模型执行成功后，交付或留存仍可能因权限变化而失败。

`inputTokens` 已含缓存读写，`outputTokens` 包含上游报告的推理用量。团队顶层
`usage` 已汇总主管和专家，调用价格相同时只计算一次。不同模型价格不同时，分别按成员的
追踪记录计算。费率按相同币种、每百万 Token 传入，缓存写入按普通输入计价。用量缺失，
或缓存有折扣但缺少命中数时，估算返回 `null`。最终账单以服务商记录为准。
