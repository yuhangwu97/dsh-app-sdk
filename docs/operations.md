# Observability center

Filter Studio runs by application and time to investigate errors, latency and model usage. Administrators and auditors can inspect run metrics. Only administrators see queue, schedule and webhook health.

## Trace a failure

1. Publish [amount routing](flow-controls.md) as `intake`. Submit `{"amount":1800}` and `{"amount":"pending"}` on the employee page with separate request IDs.
2. Open 可观测性中心, select the app and the last hour. With just these two runs, one of two failed, giving 50% success and an alert at the default 10% error threshold.
3. Open the failed request ID in [Runs](runs.md). Check the revision and failing node. For [queued jobs](queue.md), reconcile the original transaction before retrying.
4. This template does not call a model. Select an app with model calls to reconcile receipts in [Model center](model-center.md).

![Application success, latency and model usage](assets/studio-operations.png)

## studioMetrics

Reuse your `createEnterpriseConsole` instance with a freshly authenticated administrator. Pass only fresh server-side snapshots from the same tenant. Queue and schedule views are optional. For auditors, omit the third argument.

```js
import { studioMetrics } from '@yuhangwu97/dsh-app-sdk/tooling'

const snapshot = await instance.view(admin)
const report = studioMetrics(snapshot, {
  app: 'intake', window: '24h', errorRate: 10, slowMs: 5000,
}, {
  queue: await queue.view(admin),
  schedules: await scheduler.view(admin),
})
console.log(report.summary, report.alerts, report.issues[0]?.requestId)
```

On the management origin, send the second argument as JSON to `POST /api/observability`. Supply a console Bearer session, `Content-Type: application/json` and matching `X-Console-Tenant`. Omit `app` for all tenant apps. An optional `version` checks the console revision. Refresh and query again on 409.

| Option | Values | Meaning |
| --- | --- | --- |
| `window` | `1h`, `24h` (default), `7d` | Rolling window split into 12 buckets for the first two options and 7 for a week |
| `errorRate` | 0–100, default 10 | Alert when at least one request failed and the failure percentage reaches this value |
| `slowMs` | Integer 1–3600000, default 5000 | Alert on P95 at or above the threshold. Individual slow requests appear in issues |

## Reading the results

- `summary.total` includes successes and failures. Paused runs are counted separately. Success rate is a percentage. P50 and P95 are nearest-rank durations in milliseconds. Percentiles and success rate are null without completed runs.
- `trend` groups by time and `apps` by app. Use `issues` for request IDs, revisions, nodes and codes for failures, uncertain outcomes and slow requests.
- `costs` uses receipt timestamps independently. Token and estimated CNY totals sum known values only. Check `unknownUsage` and `unpriced` before interpreting zeroes.
- `health` reports current state filtered by app, independent of the time window. It counts waiting or retrying jobs, jobs over one minute past due, dead letters or jobs under review, notification issues and schedule issues. Running jobs use the lease expiry. Unavailable sources return `null`.
- `alerts` are query-time indicators with no outbound notifications. Filtering uses the last 100 runs and 500 model receipts. Check `capped` for potentially incomplete history. For long-term monitoring and external alerting see [gateway metrics and tracing](observability.md).
