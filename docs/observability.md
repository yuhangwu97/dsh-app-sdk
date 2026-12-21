# Production Observability & Operational Probes

[中文说明](#中文说明) · [HTTP handler](http.md) · [Model usage](model-usage.md) · [Observability tests](../test/ops-observability.test.mjs)

`dsh-app-sdk` provides zero-dependency operational endpoints and telemetry adapters designed for Kubernetes, OpenTelemetry (OTLP/JSON v1), and Prometheus/Grafana without leaking prompts, tool arguments, or user PII.

## 1. HTTP Health, Readiness, Metrics & Request Correlation

Operational endpoints on `createHttpHandler` are **opt-in (disabled by default)** so existing deployments keep identical routing. Every HTTP response automatically attaches an `X-Request-Id` header—echoing a validated incoming `X-Request-Id` (`^[a-zA-Z0-9._:/-]{1,128}$`) or generating a UUIDv4.

| Route | Method | Enabled by | Success | Failure |
| --- | --- | --- | --- | --- |
| `/healthz` | `GET` | `healthChecks` | `200 {"status":"ok"}` | `503 {"status":"unhealthy"}` |
| `/readyz` | `GET` | `healthChecks` | `200 {"status":"ready"}` | `503 {"status":"not_ready"}` |
| `/metrics` | `GET` | `metrics` (+ optional `metricsToken`) | `200 text/plain; version=0.0.4; charset=utf-8` | `401` missing/malformed Bearer, `403` wrong token |

Probe callbacks (`healthChecks.live`, `healthChecks.ready`) run under a strict timeout (`healthChecks.timeoutMs`, default `5000` ms) and never expose thrown errors or stack traces. When `metricsToken` is set, `GET /metrics` verifies `Authorization: Bearer <token>` using SHA-256 + `crypto.timingSafeEqual`.

```ts
import { createServer } from 'node:http'
import { createHttpHandler, createTenantGateway } from '@yuhangwu97/dsh-app-sdk/gateway'
import { createOtelTraceSink, createPrometheusCollector } from '@yuhangwu97/dsh-app-sdk/governance'

const metrics = createPrometheusCollector({
  defaultLabels: { service: 'support-gateway' },
})

const otelSink = createOtelTraceSink({
  serviceName: 'support-gateway',
  environment: 'production',
  endpoint: 'https://otel-collector.internal:4318/v1/traces',
  headers: { Authorization: `Bearer ${process.env.OTLP_TOKEN}` },
  maxQueueSize: 1_000,
  maxBatchSize: 64,
  flushIntervalMs: 5_000,
})

const gateway = createTenantGateway<string>({
  authenticate,
  tenants: [
    {
      tenant: 'demo',
      onAudit: (event) => metrics.recordGatewayEvent(event),
      agent: {
        model,
        onTrace: (trace) => {
          metrics.recordTrace(trace)
          otelSink(trace)
        },
      },
    },
  ],
})

const handler = createHttpHandler(gateway, {
  healthChecks: {
    live: () => true,
    ready: async () => await checkDatabaseReady(),
    timeoutMs: 3_000,
  },
  metrics: () => metrics.render(),
  metricsToken: process.env.METRICS_TOKEN,
})

const server = createServer(handler).listen(8787, '127.0.0.1')

process.on('SIGTERM', async () => {
  server.close()
  await otelSink.shutdown()
})
```

## 2. OpenTelemetry OTLP/JSON v1 Trace Export

`createOtelTraceSink(options)` returns a `TraceSink` function with `.flush()`, `.shutdown()`, `.pending`, and `.dropped`:

- **PII-free projection**: Only allowlisted `RunTrace` metadata (trace/span IDs, durations, role, status, token counts, model calls, optional estimated cost, and safe operation/tool identifiers) enters OTLP spans. Prompts, tool arguments, and user identifiers are never read or emitted.
- **Nested operation spans**: Each `trace.operations` entry (`model` or `tool`) is emitted as a child span linked via `parentSpanId` with relative nanosecond timestamps.
- **Transport safety**: `endpoint` enforces HTTPS (`https://`) or loopback HTTP (`127.0.0.1`, `localhost`, `[::1]`), rejects embedded credentials and redirects, bounds memory with `maxQueueSize`, and isolates export errors via `onError` so telemetry never breaks agent runs.
- **Pluggable callback**: Pass `export(payload)` to pipe OTLP/JSON `ExportTraceServiceRequest` objects into custom loggers, queues, or test harnesses.

## 3. Prometheus & Grafana Wiring

`createPrometheusCollector(options)` exposes `recordGatewayEvent(event)`, `recordTrace(trace)`, `render()`, and `reset()`, emitting four standard Prometheus 0.0.4 metric families:

| Metric | Type | Labels |
| --- | --- | --- |
| `dsh_gateway_requests_total` | `counter` | `operation`, `status` |
| `dsh_gateway_request_duration_ms` | `histogram` | `operation`, `le` |
| `dsh_agent_tokens_total` | `counter` | `role`, `type` (`input` \| `output` \| `cache_read`) |
| `dsh_agent_model_calls_total` | `counter` | `role`, `status` |

Example Prometheus scrape config:

```yaml
scrape_configs:
  - job_name: dsh-gateway
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /var/run/secrets/dsh/metrics-token
    static_configs:
      - targets: ['dsh-gateway.internal:8787']
```

Useful PromQL queries for Grafana panels:

```promql
# Gateway p95 latency by operation (ms)
histogram_quantile(0.95, sum by (le, operation) (rate(dsh_gateway_request_duration_ms_bucket[5m])))

# Gateway error & throttle rate
sum by (status) (rate(dsh_gateway_requests_total{status!="succeeded"}[5m]))

# Token throughput by type
sum by (type) (rate(dsh_agent_tokens_total[5m]))
```

---

## 中文说明

`dsh-app-sdk` 内置零外部依赖的生产可观测与运维探测能力，可直接对接 Kubernetes 探针、OpenTelemetry（OTLP/JSON v1）和 Prometheus / Grafana，同时严格保证不泄露提示词、工具参数或用户敏感信息。

### 1. 健康检查、指标端点与请求关联

`createHttpHandler` 的运维端点默认关闭（按需启用，对既有部署零破坏）。所有响应均附带 `X-Request-Id` 响应头：合法的入站 `X-Request-Id` 会被安全回显，非法或缺失时自动生成 UUIDv4，便于端到端日志与链路关联。

- `GET /healthz`：启用 `healthChecks` 后开放，健康返回 `200 {"status":"ok"}`，失败或超时返回 `503 {"status":"unhealthy"}`。
- `GET /readyz`：启用 `healthChecks` 后开放，就绪返回 `200 {"status":"ready"}`，未就绪或超时返回 `503 {"status":"not_ready"}`。探针受 `healthChecks.timeoutMs`（默认 5 秒）严格限制，永不泄漏异常堆栈。
- `GET /metrics`：配置 `metrics` 回调后开放，返回 `text/plain; version=0.0.4; charset=utf-8`。若同时配置 `metricsToken`，强制校验 `Authorization: Bearer <token>`（使用 SHA-256 与 `timingSafeEqual` 常量时间比对，缺失返回 `401`，错误返回 `403`）。

### 2. OpenTelemetry 链路导出（OTLP/JSON v1）

`createOtelTraceSink(options)` 返回可直接传给 `agent.onTrace` 的 `TraceSink`，并附带 `flush()`、`shutdown()`、`pending` 与 `dropped`：

- 将 `RunTrace` 及其嵌套 `operations`（模型调用与工具调用）转换为标准 OTLP/JSON v1 `ExportTraceServiceRequest`，自动建立父子 Span 关联。
- 仅采集安全元数据（Span ID、耗时、状态、角色、Token 用量、模型调用次数与安全工具名），绝不输出提示词、对话内容或工具入参。
- 支持自定义 `export(payload)` 回调或批量 HTTP OTLP 上报；HTTP 端点强制要求 HTTPS 或本机回环地址，内置有界队列（`maxQueueSize`）与错误隔离（`onError`），进程退出前调用 `await otelSink.shutdown()` 刷新缓冲。

### 3. Prometheus 与 Grafana 接入

`createPrometheusCollector(options)` 在内存中维护轻量计数器与累计直方图：

- 在租户 `onAudit` 中调用 `metrics.recordGatewayEvent(event)`，记录 `dsh_gateway_requests_total` 与 `dsh_gateway_request_duration_ms`。
- 在代理 `onTrace` 中调用 `metrics.recordTrace(trace)`，记录 `dsh_agent_tokens_total` 与 `dsh_agent_model_calls_total`。
- 在 `createHttpHandler` 中配置 `metrics: () => metrics.render()` 与 `metricsToken`，即可通过上方 Prometheus `scrape_configs` 安全拉取并在 Grafana 中绘制 P95 延迟、错误率与 Token 速率面板。
