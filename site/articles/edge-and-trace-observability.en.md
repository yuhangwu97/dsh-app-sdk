Once an AI application leaves local prototyping, two operational questions surface together: how to run the gateway inside lightweight Web Fetch runtimes like Cloudflare Workers, Vercel Edge, or Deno Deploy without Node-only built-ins, and how to debug slow runs, regressions, and runaway costs without re-calling models or leaking raw PII into trace dumps.

`dsh-app-sdk` solves both with two self-contained modules: the zero-Node-builtin edge handler [`src/gateway/edge.ts`](../../src/gateway/edge.ts) and the offline trace replay, diff, and cost attribution engine [`src/runtime/observability.ts`](../../src/runtime/observability.ts).

## 1. Zero-Node-Builtin Edge Gateway: `createEdgeHandler`

Standard Node servers pull in `node:http`, `node:fs`, or `node:crypto`, which fail bundling in restricted V8 isolates. `src/gateway/edge.ts` imports **zero Node built-ins** and speaks solely in standard Web globals (`Request`, `Response`, `ReadableStream`, `TextEncoder`, `AbortController`, `URL`, and timers).

`createEdgeHandler(options)` exposes a compact stateless gateway subset:

- **Focused route surface**: Serves `POST /v1/app`, `/v1/ask`, `/v1/chat`, and `/v1/run` with strict `application/json` content-type validation, configurable CORS, and `204` `OPTIONS` preflight handling.
- **Drop-in runtime aliases**: Exports `createFetchHandler`, `createServerlessHandler`, `createVercelEdgeHandler`, `createCloudflareWorker`, `createDenoHandler`, and `createBunHandler`, all backed by the same request validation and JSON/SSE dispatch pipeline.
- **Fail-closed validation before streaming**: Route parsing and input bounds run *before* SSE stream creation (so invalid flags return a clean `400` rather than failing silently inside `200 text/event-stream`), execution races against both `timeoutMs` and `request.signal`, and unconfigured `/v1/app` deployments fail closed with `NOT_CONFIGURED`.

## 2. Recorded-State Time Travel Without Re-Calling Models

In many tooling setups, "replay" means calling the LLM again—costly, slow, and non-deterministic under concurrency.

[`src/runtime/observability.ts`](../../src/runtime/observability.ts) defines trace replay strictly as **pure, offline reconstruction over recorded traces**, with zero network or disk I/O:

- **`traceAt(trace, atMs)`**: Reconstructs exact operation state at any millisecond offset `atMs`—showing which operations are `running`, `completed`, `failed`, or `cancelled`, plus the active operation and index.
- **`createReplayTrace(trace).timeline({ stepMs })` / `replayTimeline(trace, options)`**: Samples automatically at every operation boundary and optional step interval to expose concurrency overlaps and idle gaps between model turns and tool calls.
- **Bounded memory invariants**: Enforces `MAX_TRACES = 1000`, `MAX_OPERATIONS_PER_TRACE = 20_000`, and `MAX_TOTAL_OPERATIONS = 50_000`, with `DEFAULT_MAX_OPERATIONS = 500` and top-5 slowest summaries (`DEFAULT_SLOWEST = 5`).

## 3. Safe-by-Default Trace Views, OTel Spans, and `compareTraces`

Across [`createTraceViewer`](../../src/runtime/observability.ts) (`viewTrace`), [`renderTraceTimeline`](../../src/runtime/observability.ts) (JSON or Markdown), and [`traceToOtelSpans`](../../src/runtime/observability.ts), sanitization happens during normalization rather than as an afterthought:

- Views retain structural metadata—`index`, `kind`, `tool`/`name`, `offsetMs`, `durationMs`, `status`, `role`, `specialist`, `model`, `traceId`, `spanId`, `parentSpanId`—and **never render raw prompt inputs, tool arguments, outputs, or secrets** by default.
- When evaluating a prompt change or model upgrade, [`compareTraces(baseline, current, options)`](../../src/runtime/observability.ts) (`diffTraces`) aligns spans and operations across runs, reporting `added / removed / changed / unchanged` status, `durationDeltaMs`, `offsetDeltaMs`, `tokensDelta`, `errorsDelta`, and explicit `regression` / `improvement` flags with reasons.

## 4. `attributeCost`: Return `null`, Never Fabricate `$0`

Production cost attribution breaks in two predictable ways: silently valuing an unpriced model at `$0` (under-reporting spend) or producing one global total with no way to break down spend by team or agent role.

[`attributeCost`](../../src/runtime/observability.ts), [`rollupCosts`](../../src/runtime/observability.ts), and [`formatCostReport`](../../src/runtime/observability.ts) enforce fail-closed accounting:

1. **Host-owned pricing**: Pricing tables are supplied explicitly by the host so the SDK never relies on stale hardcoded rates.
2. **Never invent zero**: Whenever pricing, token usage, or a tool cost is missing, total `cost` / `total` becomes `null` with `available: false` and the gap is recorded in `unpriced`—while preserving the partial verified spend in `knownTotal`.
3. **Nine attribution dimensions**: Aggregates cleanly across `tenant`, `user`, `model`, `tool`, `step`, `run`, `trace`, `role`, and `specialist`.

References in the repo:
- [Web Fetch edge gateway `src/gateway/edge.ts`](../../src/gateway/edge.ts)
- [Offline trace replay, diff & cost attribution `src/runtime/observability.ts`](../../src/runtime/observability.ts)
- [Edge serverless guide `docs/edge-serverless.md`](../../docs/edge-serverless.md)
- [Trace observability guide `docs/trace-observability.md`](../../docs/trace-observability.md)
- [Edge & observability tests `test/edge-serverless.test.mjs`](../../test/edge-serverless.test.mjs) / [`test/observability.test.mjs`](../../test/observability.test.mjs)
