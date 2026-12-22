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
import { estimateTokenCost } from '@yuhangwu97/dsh-app-sdk/governance'

// Example rates in one currency per million tokens, supplied by the application.
const rates = { inputPerMillion: 2, cachedInputPerMillion: 1, outputPerMillion: 4 }
const estimate = estimateTokenCost(result.usage, rates)
```

For a team, the top-level usage already includes every member. Missing usage on any
member gives a null total. When cached input has a different rate and the cache
count is unknown, the estimate is also null. The helper charges cache writes at
the input rate. If members use different prices, apply their respective rates to
individual traces and report any incomplete estimates separately.

## Monitor one tenant

Run `node examples/usage-monitor.mjs` after building the SDK. The
[offline example](../examples/usage-monitor.mjs) makes two requests with a scripted
model, crosses a token threshold once and exports the counters.

```js
import { createTenantUsageMonitor } from '@yuhangwu97/dsh-app-sdk/governance'

const monitor = createTenantUsageMonitor({
  rates: { inputPerMillion: 2, outputPerMillion: 4 },
  specialistRates: { lookup: { inputPerMillion: 3, outputPerMillion: 6 } },
  thresholds: { failed: 5, maxDurationMs: 10000, knownCost: 10, unpricedCalls: 1 },
  onAlert: ({ metric, threshold, value }) => console.warn({ metric, threshold, value }),
})
// Set onTrace: monitor.onTrace in this tenant's agent and team configurations.
// Read monitor.snapshot() at any time. At the end of a window export monitor.drain().
```

Create one monitor per configured tenant in the host. The host binds the sink and
labels exports. Traces carry no tenant identity, so sharing a monitor combines all
its sources. Use only the SDK's `onTrace` delivery. Replaying traces or adding a
team's final totals will double count. No trace IDs, names, request bodies or
individual samples are retained in counters or emitted in alerts.

| Snapshot fields | Scope |
| --- | --- |
| `runs`, `succeeded`, `failed`, `cancelled` | Agent and supervisor outcomes. Gateway denials before a run and delivery after a run are outside these counters. |
| `totalDurationMs`, `meanDurationMs`, `maxDurationMs` | Root durations only. The mean is null before the first root finishes. |
| `modelCalls`, `inputTokens`, `outputTokens`, `totalTokens` | Per-member calls, including specialists, and reported tokens only. |
| `missingUsageCalls`, `unpricedCalls` | Calls in spans without usage, and calls in spans without a cost estimate. The latter includes the former and spans missing required cache details. |
| `knownCost`, `estimatedCost` | Sum of priced spans in one currency. The full estimate is null whenever any calls remain unpriced. |

Thresholds support `failed`, `cancelled`, `maxDurationMs`, `modelCalls`,
`totalTokens`, `unpricedCalls` and `knownCost`. Each positive threshold invokes the
configured observer once upon reaching or exceeding it. Exceptions or rejected
promises do not interrupt execution. Keep the callback fast. Alerts are best effort.

`drain()` returns a frozen snapshot and resets counters and thresholds. Rotation
is host-controlled. Spans count when they finish, so one team can straddle windows.
Counters use fixed space per monitor plus configured price overrides. Each process
has independent state that disappears on restart. Export periodically, enforce
quotas independently and reconcile costs against provider records.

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

### 按租户统计并告警

构建后运行 `node examples/usage-monitor.mjs`。示例用脚本模型执行两次调用，共 30 个
Token，达到 20 个 Token 的阈值时触发一次告警。宿主应为每个已配置的租户单独创建
`createTenantUsageMonitor`，在该租户的 Agent 和团队配置中绑定 `onTrace: monitor.onTrace`。
追踪没有租户身份，共用实例会混合不同租户的数据。只接收一次 SDK 追踪事件，避免额外累加团队结果。

成功、失败、取消和耗时按独立 Agent 或主管统计。模型调用、已知 Token 和费用按成员各自的
追踪统计，专家可用 `specialistRates` 覆盖默认费率。用量缺失的调用计入 `missingUsageCalls`。
`unpricedCalls` 还包含缺少计价所需缓存信息的调用。只要存在无法计价的调用，
`estimatedCost` 就是 `null`，可单独查看已计价部分 `knownCost`。

用 `snapshot()` 查看当前汇总，按业务周期调用 `drain()` 取回汇总并清零。每个阈值在一个
周期内达到或超过时触发一次，告警仅含指标、阈值和当前值。追踪按完成时间归入周期，
主管与专家可能跨周期。计数器仅保存在当前进程，重启后丢失。宿主应定期导出，另行执行
配额限制、持久审计及账单核对。
