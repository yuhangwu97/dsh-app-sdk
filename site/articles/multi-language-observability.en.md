Most enterprise backends are not pure Node.js. Core order and billing services often run in Go, data pipelines and internal platforms run in Python, and other internal systems integrate over OpenAPI. Handing every service its own LLM API key, RAG credentials, and duplicated authorization checks multiplies the blast radius: one missed revocation check in any service opens a lateral access hole.

`dsh-app-sdk` gives polyglot backends two symmetric integration paths:

1. **In-process native mode (zero Node.js):** Both Go (1.22+) and Python (3.10+) ship pure-stdlib, zero-dependency in-process runtimes—running host-authorized business tools, native tool-calling agents, tenant/ACL knowledge with TOCTOU citation reloads, durable approval workflows with receipt reconciliation, and an optional ephemeral loopback DSH subprocess bridge (`StartDSHBridge` / `RunWithDSHBridge` in Go; `DSHBridgeServer` in Python) directly inside your service.
2. **Shared tenant gateway mode (HTTP + SSE + OpenAPI 3.1):** When multiple services prefer a single credential boundary, one Node.js tenant gateway owns model credentials, database pools, and continuous re-authorization while Go and Python clients carry only a business session bearer token and keep full protocol parity on SSE streaming, partial conflict receipts, bounded parallel workflows, request correlation, and operational probes. See [client compatibility](../../docs/client-compatibility.md) and [production observability](../../docs/observability.md) for the full reference matrices.

## A narrow gateway contract: non-Node services never hold model keys

[`src/gateway/http.ts`](../../src/gateway/http.ts) exposes exactly six `POST` routes, formally specified in [OpenAPI 3.1](../../docs/openapi.json) and the [HTTP handler guide](../../docs/http.md):

- `/v1/run`, `/v1/chat`, `/v1/team`: single-agent execution, server-managed conversation memory threads, and bounded supervisor/specialist delegation.
- `/v1/search`, `/v1/ask`: caller-scoped passage retrieval and citation-reloaded Q&A.
- `/v1/sync`: incremental knowledge ingestion, disabled by default until explicitly enabled and authorized on the host.

The handler enforces four hard boundaries at ingress: exact paths with no query strings, a single `Authorization: Bearer <session>` header and uncompressed UTF-8 `application/json` capped at `65_536` bytes by default, zero trust in client identity hints such as `X-User`, and strict Zod output projection (stripping traces, delegation details, and memory snapshots). Failures map exclusively to an allowlisted `error.code` taxonomy with zero raw backend stack traces.

| Capability | TypeScript host | [Go SDK](../../clients/go/README.md) | [Python SDK](../../clients/python/README.md) | [OpenAPI 3.1](../../docs/openapi.json) |
| --- | --- | --- | --- | --- |
| In-process runtime (zero ext. deps) | `tool` / `createAgent` / `askKnowledge` / `workflow` (durable mode) | `NewTool` / `NewAgent` / `AskKnowledge` / `NewDurableWorkflow` / `StartDSHBridge` | `tool` / `create_agent` / `ask_knowledge` / `durable_workflow` / `DSHBridgeServer` | N/A (gateway wire spec) |
| Six gateway ops | Hosts & in-process APIs | `Run`, `Chat`, `Team`, `Search`, `Ask`, `Sync` | Sync `Client` + zero-dep `AsyncDshClient` | Full `POST` request/response schemas |
| SSE progress & post-200 errors | Emits `status`, `heartbeat`, `response`, `error` | `ProgressFunc` + `readEvents` | Sync/async `on_event` callback | Documented terminal event contract |
| 409 partial sync receipts | `reportPartial: true` + `SyncConflictError` | `ReportPartial: true` + `AsSyncConflict` | `report_partial=True` + `SyncConflictError` | `SyncConflict` response schema |
| Local & durable workflows | [`workflow({ durable })`](../../docs/workflow.md) + `dag()` (low-level [`durableWorkflow`](../../docs/durable.md)) | `Workflow` + `Parallel` + `NewDurableWorkflow` | `Workflow` / `AsyncWorkflow.parallel` + `durable_workflow` | Caller-owned orchestration |
| Probes & correlation | `/healthz`, `/readyz`, `/metrics`, `X-Request-Id` | `Healthz`, `Readyz`, `Metrics`, `WithRequestID` | `healthz`, `readyz`, `metrics`, `request_id` | Standard headers & error codes |

In in-process mode, both Go ([`clients/go/durable.go`](../../clients/go/durable.go)) and Python ([`clients/python/dsh_app_sdk/durable.py`](../../clients/python/dsh_app_sdk/durable.py)) natively run durable approval workflows with CAS checkpoints, SHA-256 plan digests, historical approval rechecks, and `reconcileOnError` receipt lookup. In shared gateway mode, cross-service PostgreSQL checkpoints and model credentials stay centralized on the gateway host while caller processes use stateless `Workflow` / `Parallel` orchestration.

## Two protocol edges that separate real parity from thin wrappers

Achieving true polyglot parity is less about serializing JSON and more about getting failure semantics identical across languages.

### 1. Post-HTTP-200 SSE `error` frames

When a client sends `Accept: text/event-stream` to any of the six routes, `createHttpHandler` flushes `HTTP 200` and `event: status` (`{"status":"processing"}`) as soon as transport validation passes, followed by periodic `event: heartbeat` frames (`heartbeatMs`, default 15s). Authentication, quota checks, or tool calls can still fail afterward—and once HTTP 200 is on the wire, the gateway can only terminate the stream with an `error` frame:

```text
event: status
data: {"status":"processing"}

event: error
data: {"error":{"code":"REVISION_CONFLICT","completed":[{"id":"old","status":"removed"}]}}
```

Both Go ([`clients/go/events.go`](../../clients/go/events.go)) and Python ([`clients/python/dsh_app_sdk/async_client.py`](../../clients/python/dsh_app_sdk/async_client.py)) never treat HTTP 200 alone as success. Callbacks receive only validated `"processing"` and `"heartbeat"` events; an `error` frame raises a typed error preserving status `200`, the allowlisted code, and `request_id`; and EOF before a terminal `response` or `error` frame raises `INCOMPLETE_STREAM` so callers reconcile rather than blindly retrying writes.

### 2. HTTP 409 `reportPartial` prefix receipts on `/v1/sync`

A sync batch carries up to 100 document changes committed atomically per document. Opting into `reportPartial: true` (see [conflict receipts](../../docs/sync.md#conflict-receipts)) splits `REVISION_CONFLICT` into two actionable states:

- **Preflight conflict:** `completed` is omitted—zero documents were written.
- **Mid-batch write race:** `completed` holds the exact committed prefix in input order, pinpointing `changes[completed.length]` as the conflicting item.

The server ([`src/gateway/http.ts`](../../src/gateway/http.ts)), Go ([`clients/go/sync.go`](../../clients/go/sync.go)), and Python ([`clients/python/dsh_app_sdk/_protocol.py`](../../clients/python/dsh_app_sdk/_protocol.py)) all independently validate prefix length, ID alignment, and status/revision invariants, downgrading any malformed receipt to `INVALID_RESPONSE`.

Here is the Go client combining `X-Request-Id` propagation, streaming `Sync` with `AsSyncConflict`, and bounded `Parallel` fan-out ([`clients/go/parallel.go`](../../clients/go/parallel.go)):

```go
ctx := dshapp.WithRequestID(r.Context(), "req-sync-42")
report, err := client.Sync(ctx, dshapp.SyncRequest{
	Changes:       batch,
	ReportPartial: true,
}, func(status string) { log.Printf("sse=%s", status) })

if conflict, ok := dshapp.AsSyncConflict(err); ok {
	// conflict.Completed == nil on preflight; otherwise reconcile batch[len(conflict.Completed)]
	reconcileFrom(conflict.Completed, conflict.RequestID)
}

results, err := dshapp.Parallel(ctx, "order-A41", 2,
	dshapp.Task[string, any]{Name: "policy", Run: func(c context.Context, _ string) (any, error) {
		return client.Search(c, "returns", 3)
	}},
	dshapp.Task[string, any]{Name: "agent", Run: func(c context.Context, id string) (any, error) {
		return client.Run(c, "Check "+id)
	}},
)
```

Python mirrors the exact same contract using stdlib-only `asyncio` in `AsyncDshClient` and `AsyncWorkflow` ([`clients/python/dsh_app_sdk/workflow.py`](../../clients/python/dsh_app_sdk/workflow.py)) with zero third-party runtime dependencies:

```python
from dsh_app_sdk import AsyncDshClient, AsyncWorkflow, SyncConflictError

async with AsyncDshClient("https://gateway.internal", session) as client:
    try:
        await client.sync(
            changes,
            report_partial=True,
            on_event=lambda ev: print("sse:", ev),
            request_id="req-sync-42",
        )
    except SyncConflictError as err:
        # err.completed is None (preflight) or a tuple[SyncResult, ...] prefix
        reconcile(err.completed, request_id=err.request_id)

    flow = AsyncWorkflow().parallel(
        {
            "policy": lambda q: client.search(q, limit=3),
            "answer": lambda q: client.ask(q, "How long for returns?"),
        },
        concurrency=2,
    )
    bundle = await flow.run("returns")
```

## End-to-end `X-Request-Id` and hardened operational probes

Every response emitted by [`src/gateway/http.ts`](../../src/gateway/http.ts)—JSON, error, SSE, or probe—carries `X-Request-Id`: a validated incoming value matching `^[a-zA-Z0-9._:/-]{1,128}$`, or a freshly generated UUIDv4. Go propagates IDs via `WithRequestID`, `WithResponseRequestID`, and `APIError.RequestID`; Python isolates per-task response IDs in a `contextvars.ContextVar` (`last_request_id`) and attaches them to `ClientError.request_id`.

Operational endpoints are opt-in (disabled by default to keep existing deployments unchanged):

- `GET /healthz` and `GET /readyz`: callbacks race against a strict `healthChecks.timeoutMs` deadline (default `5_000` ms) in `runHealthProbe`, suppressing late rejections and stack traces while returning `200 {"status":"ok"|"ready"}` or `503 {"status":"unhealthy"|"not_ready"}`.
- `GET /metrics`: serves Prometheus 0.0.4 exposition text. When `metricsToken` is configured, incoming `Authorization: Bearer <token>` headers are hashed with SHA-256 and compared via `crypto.timingSafeEqual` (`401` when missing/malformed, `403` on mismatch).

## PII-free, zero-dependency OpenTelemetry and Prometheus

Pulling in the full `@opentelemetry/*` dependency tree and auto-instrumentation hooks is often a non-starter for lean, security-reviewed gateways. [`src/governance/otel.ts`](../../src/governance/otel.ts) implements both adapters in pure Node.js with zero external packages:

1. **`createOtelTraceSink(options)`:** Conforms to `TraceSink` and translates each `RunTrace` plus its nested `operations` into standard OTLP/JSON v1 `ExportTraceServiceRequest` payloads. Only allowlisted metadata crosses the wire—`dsh.role`, `dsh.status`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read_input_tokens`, optional `dsh.usage.estimated_cost`, and validated `dsh.op.model` / `dsh.op.tool.<name>` child spans linked by deterministic `deriveChildSpanId`. **Prompts, tool arguments, and user identifiers are never read or emitted.** Transport enforces HTTPS or loopback HTTP only, `redirect: 'error'`, a bounded in-memory queue (`maxQueueSize`, default `1_000`) with a `.dropped` counter, an `unref()`ed flush timer, and isolated `onError` reporting so collector outages never break agent runs.
2. **`createPrometheusCollector(options)`:** Tracks four fixed-cardinality metric families (`dsh_gateway_requests_total`, `dsh_gateway_request_duration_ms`, `dsh_agent_tokens_total`, `dsh_agent_model_calls_total`) keyed only by bounded enums (`operation`, `status`, `role`, `type`), preventing tenant or user IDs from triggering time-series cardinality explosions.

Wiring both collectors into the gateway takes ~20 lines:

```ts
const metrics = createPrometheusCollector({ defaultLabels: { service: 'support-gateway' } })
const otelSink = createOtelTraceSink({
  serviceName: 'support-gateway',
  environment: 'production',
  endpoint: 'https://otel-collector.internal:4318/v1/traces',
  headers: { Authorization: `Bearer ${process.env.OTLP_TOKEN}` },
})

const gateway = createTenantGateway<string>({
  authenticate,
  tenants: [{
    tenant: 'demo',
    onAudit: (event) => metrics.recordGatewayEvent(event),
    agent: { model, onTrace: (trace) => { metrics.recordTrace(trace); otelSink(trace) } },
  }],
})

const handler = createHttpHandler(gateway, {
  healthChecks: { live: () => true, ready: () => checkDbReady(), timeoutMs: 3_000 },
  metrics: () => metrics.render(),
  metricsToken: process.env.METRICS_TOKEN,
})
// Call `await otelSink.shutdown()` on SIGTERM to drain the bounded span queue.
```

## Honest trade-offs and local verification

Every zero-dependency and safety choice comes with concrete trade-offs:

- **Progress SSE, not token deltas:** `/v1/ask` must reload passages and run `validateAnswer` before releasing text. Streaming unverified tokens would violate the evidence boundary, so SSE focuses on liveness and proxy keep-alive rather than partial drafts.
- **OTLP/JSON over HTTP instead of gRPC/protobuf:** The built-in sink speaks native OTLP HTTP (`4318/v1/traces`) without auto-instrumenting third-party DB or HTTP drivers. Hosts with an existing OpenTelemetry SDK can plug into the `export(payload)` callback instead.
- **No connection pooling or HTTP/2 in Python `AsyncDshClient`:** Staying zero-dependency on stdlib `asyncio` means bounded HTTP/1.1 framing over per-request connections—trading connection reuse for minimal supply-chain surface and strict response byte caps.

Verify the operational endpoints, OpenAPI contract, and both Go and Python suites offline from the repo root (including [`test/ops-observability.test.mjs`](../../test/ops-observability.test.mjs)):

```sh
npm run build
node --test test/ops-observability.test.mjs test/openapi.test.mjs
npm run test:clients
cd clients/go && go test -race -v ./...
cd clients/python && python3 -m unittest discover -s tests -v
```
