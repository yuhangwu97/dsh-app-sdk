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
