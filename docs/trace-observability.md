# Trace observability: viewer, time travel, diff and cost attribution

Trace-based observability for agent runs: viewer/timeline, time travel, compare/diff, cost attribution and optional OTel spans. **Status (Unreleased on `main`):** library in tree, `/runtime` exports; 0.13.0 release-candidate branch predates this batch.

## 1. API (`@yuhangwu97/dsh-app-sdk/runtime`)

- `createTraceViewer`/`viewTrace`/`summarizeTraces`/`renderTraceTimeline`/`formatTrace` — trace viewer/timeline and summaries (JSON/Markdown); trace fields are safe (no args/PII).
- `traceAt` — trace-based time travel: reconstruct state at a timestamp from the recorded trace (not deterministic re-execution); `createReplayTrace`/`replayTrace`/`replayTimeline`.
- `compareTraces`/`diffTraces` — baseline/current comparison.
- Cost attribution per model/tool/tenant/user/step/run/trace with host-supplied pricing; cache tokens supported; missing pricing/usage fail closed; rollups/report formatting.
- `traceToOtelSpans` — optional safe OTel spans (structural; host exporter).

## 2. Limitations

- Trace-based state/time travel is not deterministic re-execution; it reconstructs from recorded data.
- No built-in pricing/provider: pricing/usage are host-supplied; missing pricing/usage fails closed; costs are estimates.
- Trace fields are safe/no args/PII; no full prompt/response logging; no hosted trace store/UI or retention policy.
- OTel spans are optional/structural; no built-in OTel exporter/collector; no distributed tracing across processes.
- Tests: `test/observability.test.mjs` (12). See also [Probes and monitoring](observability.md) · [Testing](testing.md) · [Middleware](middleware.md).
