When teams design an agent runtime, two requirements tend to collide: application teams want composable cross-cutting policies (retries, caching, redaction, fallbacks, parallel dispatch, progress streaming), while platform teams must enforce one non-negotiable invariant—**neither middleware nor a parallel scheduler may silently retry or bypass approval checks on a side-effecting write**.

`dsh-app-sdk` separates these concerns into two clean, bounded runtime modules: [`src/runtime/middleware.ts`](../../src/runtime/middleware.ts) and [`src/runtime/tool-execution.ts`](../../src/runtime/tool-execution.ts).

## 1. Why `wrapTool` Disables `retry` and `cache` on Writes by Default

In ordinary RPC wrappers, wrapping every handler in `retry()` and `cache()` is harmless. In an AI runtime, blindly wrapping an unannotated or write-capable tool with generic retry middleware undermines idempotency and surprises downstream systems.

[`wrapTool`](../../src/runtime/middleware.ts) encodes write classification directly into option validation:

- **Write-classified by default**: Unless a tool is explicitly wrapped with `readOnly: true`, `wrapTool` treats it as write-classified.
- **Approval-gated tools cannot opt into `readOnly`**: Passing `readOnly: true` when `tool.requiresApproval === true` throws `Approval-gated tools must be write-classified`.
- **Generic `retry()` and `cache()` stay inactive on writes**: Retry and cache middlewares check tool classification and remain inert for writes unless explicitly overridden, while `timeout`, `validate`, `redact`, `metrics`, and `mock` continue to apply cleanly without replacing `authorize` or approval/receipt semantics.

Every built-in policy enforces hard runtime bounds:

| Constant | Limit / Default | Purpose |
| :--- | :--- | :--- |
| `MIDDLEWARE_MAX_RETRIES` | `5` | Maximum retries for eligible read or explicitly opted-in calls |
| `MIDDLEWARE_MAX_BACKOFF_MS` | `5000 ms` | Upper bound on retry delay |
| `MIDDLEWARE_DEFAULT_TIMEOUT_MS` / `MAX` | `15_000` / `60_000 ms` | Bounded per-call and per-model execution timeouts |
| `MIDDLEWARE_MAX_CACHE_ENTRIES` / `TTL` | `1000` / `3_600_000 ms` | Bounded in-memory cache (default TTL `30_000 ms`) |

On the model side, [`wrapModel`](../../src/runtime/middleware.ts) provides `fallback`, `routing`, `retryModel`, `cacheModel`, `repairJson`, `metricsModel`, and `timeoutModel` so resilience and malformed-JSON repair stay out of prompt logic.

## 2. Bounded Parallelism & Streaming: `executeTools` and `streamTools`

Models frequently emit multiple independent tool calls in a single turn. Serial execution inflates latency, while unbounded `Promise.all` risks exhausting connections and memory.

[`executeTools`](../../src/runtime/tool-execution.ts) (aliased as `runTools`) and async generator [`streamTools`](../../src/runtime/tool-execution.ts) (aliased as `executeToolStream`) put explicit caps on every dimension of a tool batch:

- **Bounded batch size and concurrency**: Up to `TOOL_EXECUTION_MAX_CALLS = 64` calls per plan and `TOOL_EXECUTION_MAX_CONCURRENCY = 8` concurrent workers (defaulting to sequential `1`).
- **Per-call timeouts and batch deadlines**: Per-call timeout caps at `TOOL_EXECUTION_MAX_TIMEOUT_MS = 300_000 ms` and batch `deadlineMs` caps at `TOOL_EXECUTION_MAX_DEADLINE_MS = 600_000 ms`. On external `AbortSignal`, deadline expiration, or `continueOnError: false`, in-flight calls are aborted and queued calls finish immediately as `'aborted'` or `'skipped'`.
- **Configurable `abortGraceMs`**: Defaults to `TOOL_EXECUTION_DEFAULT_ABORT_GRACE_MS = 25 ms` (up to `1000 ms`), giving started async handles a brief cleanup window after abort/timeout without letting a wedged call block completion forever.

## 3. Redacted Event Payloads vs. Unmodified Caller Output

Streaming schedulers often introduce a subtle leak: forwarding raw tool arguments or multi-megabyte outputs verbatim into progress/UI events exposes secrets and bloats SSE streams.

`streamTools` intentionally separates the event feed from the caller return value:

1. **Deterministic event sequence**: Emits monotonically sequenced (`seq`) `tool:start`, `tool:progress`, `tool:result`, `tool:error`, and terminal `run:complete` events.
2. **Bounded, redacted events**: Caps `onProgress` at `TOOL_EXECUTION_DEFAULT_PROGRESS_LIMIT = 32` per call (`256` max), and redacts/bounds event `progress` and `output` strings to `maxEventBytes` (default `4096`, max `65_536`), recording `outputBytes` and `outputTruncated`.
3. **Full result preserved for the authorized caller**: `ToolExecutionResult` keeps the complete string returned by the tool so downstream reasoning does not lose data.

## 4. The `approvalScope` Fail-Closed Boundary

Before any tool executes inside `runOne`, `tool-execution.ts` checks `tool.requiresApproval === true`. If the batch options do not provide an `approvalScope` (or `executeApproved` callback), the scheduler **never falls back to calling `tool.invoke()` directly**—it fails closed immediately with `status: 'failed'` and `error: { code: 'NOT_CONFIGURED' }`, matching the behavior of single-tool invocation without approvals.

References in the repo:
- [Middleware composition `src/runtime/middleware.ts`](../../src/runtime/middleware.ts)
- [Parallel & streaming tool execution `src/runtime/tool-execution.ts`](../../src/runtime/tool-execution.ts)
- [Middleware documentation `docs/middleware.md`](../../docs/middleware.md)
- [Tool execution documentation `docs/tool-execution.md`](../../docs/tool-execution.md)
- [Parallel & streaming tests `test/tool-parallel-streaming.test.mjs`](../../test/tool-parallel-streaming.test.mjs)
