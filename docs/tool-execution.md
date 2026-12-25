# Parallel and streaming tool execution

A host-runner helper to execute a plan of tool calls with bounded concurrency, per-call errors, timeouts/deadlines, progress/result events and an approval scope. **Status (Unreleased on `main`; no version bump):** library in tree, `/runtime` exports; root exports stay 18; **standalone helper — not wired into HostModel/DSH loops** (the host-runner remains one tool call per step); 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/runtime`)

- `executeTools(tools, calls, options)` / `runTools` alias: default **sequential** (concurrency 1..8 opt-in); deterministic results in input order; per-call errors captured (`continueOnError` default true; `false` fail-fast/skipped); `maxToolCalls` budget (64; `INVALID_INPUT` on exceed); per-tool `timeoutMs`/call override (`ABORTED` + `timedOut`); `deadlineMs`/external `signal` cancel (running/unstarted aborted); `principal`/`checkAccess`/signal passed to tools.
- Direct tools go through `tool.invoke`, preserving `authorize`/receipts/idempotency/`wrapTool` middleware. **Approval-gated (`requiresApproval`) tools never call `invoke` directly** — the host must pass `approvalScope: { execute(call, tool, context) }` (or `executeApproved` alias), otherwise `NOT_CONFIGURED`. Conditional approval tools also need a host approval scope in this helper.
- No implicit retry/cache/dedupe: duplicate calls execute separately; duplicate call ids are invalid; an unknown tool is a per-call `NOT_FOUND`; events/results never contain args or error detail (code only).
- `streamTools` / `executeToolStream`: async generator yielding ordered events and returning the same `ToolExecutionResult` (iterator return value); breaking aborts/awaits; optional `onEvent`.
- Events: `tool:start`, `tool:progress` (extra `context.onProgress`; secret-key redacted; per-call cap default 32; bounded `maxEventBytes`), `tool:result` (`output` redacted/bounded in the event: `output`, `outputBytes`, `outputTruncated`; the returned result keeps the full exact output), `tool:error` (`errorCode`, `timedOut?`, status failed/aborted), `run:complete` (summary); `seq` increasing; async `onEvent` ordered/best-effort; stream queue bounded.
- Bounds/constants: `TOOL_EXECUTION_MAX_CALLS` 64, `MAX_CONCURRENCY` 8, `MAX_TIMEOUT_MS` 300000, `MAX_DEADLINE_MS` 600000, `MAX_EVENT_BYTES` 65536, `DEFAULT_EVENT_BYTES` 4096, `DEFAULT_PROGRESS_LIMIT` 32, `MAX_PROGRESS_LIMIT` 256, `DEFAULT_ABORT_GRACE_MS` 25, `MAX_ABORT_GRACE_MS` 1000.

## 2. Example

```js
import { executeTools } from '@yuhangwu97/dsh-app-sdk/runtime'

const result = await executeTools(tools, [{ id: 'a', tool: 'lookup_order', args: { id: 'A41' } }], {
  concurrency: 4, principal, approvalScope: { execute: (call, tool, context) => approvalFlow(call, tool, context) },
  onEvent: (event) => log(event.seq, event.type),
})
```

## 3. Limitations

- Standalone helper, **not wired into HostModel/DSH loops**; hosts plan calls and pass them here; agent/DSH unchanged.
- JS promises cannot be force-cancelled: the helper aborts signals and awaits up to `abortGraceMs` (default 25 ms); non-cooperative tools may continue with handled rejections.
- Progress/output redaction is secret-key-pattern based and applies to **events only**; returned results keep full output.
- Approval-gated tools (and conditional approval tools) require a host `approvalScope` — never invoked directly; no implicit approval flow, retry, cache or dedupe.
- No new error codes (existing `DshError` codes); no cross-process/queue execution; event stream is in-process bounded.
- Tests: `test/tool-parallel-streaming.test.mjs` (12). See also [Middleware](middleware.md) · [Agent API](agent-api.md) · [Tool approval](tool-approval.md).
