# Tool and model middleware

Tool and model middleware wrap a tool or a host model with composable before/after/around behavior. **Status (Unreleased on `main`; no version bump):** library in tree, `/runtime` exports; root exports stay 18. Docs and tests live in this repository; the 0.13.0 release-candidate branch predates the middleware batch.

## 1. What it is

- **Tool middleware:** `wrapTool(tool, mw1, mw2, ...)` or `wrapTool(tool, { middlewares, readOnly?, write?, idempotencyKey? })` wraps a `BusinessTool` in an onion: each middleware can run before/after, transform the result, recover `onError`, or `wrap` the next call. Context: `{ tool, args, principal?, signal, idempotencyKey?, readOnly, metadata }`.
- **Model middleware:** `wrapModel(model, mw1, mw2, ...)` or `wrapModel(model, { middlewares, principal? })` wraps a host model (`protocol: 'host'`, including `scripted(...)` and legacy `{ script: HostModel }`), running before/after each host step. Usage is preserved. Native/API DSH models are not wrapped.
- **Safe defaults:** tools are treated as **writes** unless declared `readOnly: true`; retry/cache are inactive for writes unless explicitly opted in (`retryWrites: true` / `allowWrites: true`). Middleware `before` runs before authorization.
- **Approval-gated tools:** wrapping preserves `requiresApproval` and classifies approval-gated tools as writes, but `approvalPolicy` stays bound to the original `invoke` — **passing wrapped approval tools to `createToolApprovals` is not supported** (follow-up; use direct tools or wrap at the policy/adapter layer).

## 2. Tool middleware factories (`@yuhangwu97/dsh-app-sdk/runtime`)

| Factory | Behavior |
| --- | --- |
| `retry({ retries?, backoffMs?, retryWrites? })` | Retries only `DshError` errors with `retryable` (never `ABORTED`); bounded retries/backoff (`MIDDLEWARE_MAX_RETRIES` 5, `MIDDLEWARE_MAX_BACKOFF_MS` 5000). Read-only default; writes need `retryWrites: true`. |
| `cache({ ttlMs?, maxEntries?, allowWrites? })` | In-memory TTL/maxEntries cache keyed by tool/args/principal/idempotency; read-only default; writes need `allowWrites: true`; bounded (`MIDDLEWARE_MAX_CACHE_ENTRIES` 1000, default TTL 30 s, max 1 h). |
| `redact({ keys?, fields? })` | Redacts **logs only** — the tool result is unchanged; secret-like keys/fields; errors keep the error code only. `redactMiddlewareValue` is exported for custom middleware. |
| `timeout({ timeoutMs? })` | Aborts slow calls with `ABORTED` (`MIDDLEWARE_DEFAULT_TIMEOUT_MS` 15 s, max 60 s) without waiting for the full tool. |
| `metrics({ sink?, onEvent? })` | Bounded `ToolMetricEvent` (no args/output/secrets); sinks are best-effort. |
| `validate({ input?, output? })` | Schema validation → `INVALID_INPUT`/`INVALID_OUTPUT`; fails closed. |
| `mock(resultOrOptions)` | Skips the core tool execution but keeps outer hooks; validates configuration. |

Unknown middleware/configuration → `INVALID_INPUT`; `DshError` codes propagate unchanged.

## 3. Model middleware factories

| Factory | Behavior |
| --- | --- |
| `fallback({ models, ... })` | Selects a fallback host model on retryable model-step failures; usage preserved. |
| `routing({ route, models, ... })` | Routes host steps to a host model; usage preserved. |
| `retryModel({ retries?, backoffMs? })` | Retries only model-step `retryable` errors (never tool execution/`ABORTED`); usage preserved. |
| `cacheModel({ ttlMs?, maxEntries? })` | Opt-in cache for deterministic host models only. |
| `repairJson({ strict?, ... })` | Strips code fences / optional first-JSON extraction; invalid repaired JSON → `INVALID_OUTPUT`; plain text unchanged unless `strict`. |
| `metricsModel({ sink?, onEvent? })` | Bounded `ModelMetricEvent` (no prompts/results/secrets). |
| `timeoutModel({ timeoutMs? })` | Aborts slow host steps with `ABORTED`. |

## 4. Example

```js
import { createAgent } from '@yuhangwu97/dsh-app-sdk'
import { wrapTool, wrapModel, retry, cache, redact, metrics, timeout, fallback, repairJson } from '@yuhangwu97/dsh-app-sdk/runtime'

const lookup = wrapTool(lookupBase, { readOnly: true }, retry({ retries: 2 }), cache({ ttlMs: 30_000 }), redact(), metrics({ onEvent: recordMetric }), timeout({ timeoutMs: 5_000 }))
const model = wrapModel(hostModel, fallback({ models: [primary, backup] }), repairJson(), timeoutModel({ timeoutMs: 30_000 }))
const agent = createAgent({ instructions, tools: [lookup], model })
```

## 5. Limitations

- Host/API DSH models are not wrapped; `wrapModel` supports `protocol: 'host'` models (including `scripted(...)` and legacy `{ script: HostModel }`).
- Retry/fallback/repair never re-execute tool writes; a write's retry safety is the host's responsibility (business idempotency key + downstream transaction).
- Cache is in-memory (per process; no shared/distributed cache); redaction covers logs only (not the result or downstream storage); metrics/timeout are bounded.
- Middleware does not add approval semantics: it preserves `requiresApproval` and runs before authorization; approval-gated wrapped tools cannot be passed to `createToolApprovals` (use direct tools or wrap at policy/adapter layer).
- `test/middleware.test.mjs` (13 tests); see also [Agent API](agent-api.md) · [Tool approval](tool-approval.md) · [Testing](testing.md).
