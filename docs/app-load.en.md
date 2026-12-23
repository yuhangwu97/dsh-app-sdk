# Sustained load for composed applications

The [sampler](../examples/app-load.mjs) uses `createClient({ mode: 'app' })` against [POST /v1/app](composed.openapi.json). It starts a loopback gateway by default. Use explicit authorization to target an HTTPS deployment. The existing [reliability checks](production-reliability.md) cover two-tenant retrieval and cross-host recovery.

## Measure locally

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) in the checkout root. Skip the first two commands if dependencies and the build are current.

```sh
npm ci --ignore-scripts
npm run build:core
node examples/app-load.mjs --seconds 300 --rps 4 --concurrency 3
```

This schedules 1,200 slots. The client and gateway share a Node process and use an ephemeral loopback port. Each call exercises authentication, the composed handler and the DSH runtime with a scripted seven-day reply. No model key is required. Remote environment variables alone cannot change the destination.

| Option | Default | Meaning |
| --- | --- | --- |
| `--seconds` | 30 | 1–3600 seconds of arrivals. Outstanding calls drain or time out afterwards |
| `--rps` | 4 | 1–128 slots per second. Remote launches also observe a sliding one-second limit |
| `--concurrency` | 3 | 1–64 in-flight calls. The loopback gateway uses the same concurrency limit |
| `--timeout-ms` | 10000 | 100–90000 ms for a whole request, including the SSE stream |
| `--transport` | `mixed` | `json`, `sse`, or alternate starting with JSON |

## Connect a local model

Start a dedicated credential-free loopback service with streaming Chat Completions support. Choose its port and model name and pass `--local-model`. This mode accepts only `http://127.0.0.1:PORT/v1`, rejects a nonempty `DSH_APP_API_KEY`, forwards no model credentials and cannot run alongside remote mode.

```sh
DSH_APP_BASE_URL=http://127.0.0.1:18593/v1 DSH_APP_MODEL=default_model \
  node examples/app-load.mjs --local-model --seconds 12 --rps 1 --concurrency 2
```

The example shows the local model defaults. Limits are 1–2 slots per second, 1–2 concurrent requests and 30 slots in total. Each application request permits one model call with `max_tokens=64`. The sampler counts completed responses through the same gateway. Evaluate answer quality separately.

## Measure an approved deployment

1. Choose a dedicated HTTPS deployment and an authorized load window. Start with an isolated production-like environment. Use a synthetic identity and a read-only application without memory or write tools. Check that the model, tools and logs can receive the fixed Chinese return-window question.
2. Inject `DSH_LOAD_URL` and `DSH_LOAD_SESSION` from trusted configuration. Use a DNS-based HTTPS service URL including any proxy prefix, without `/v1/app`. Provide a short-lived raw session token without Bearer. Keep credentials out of source, command lines and reports. Restrict egress. The client refuses redirects.
3. Set hard rate and cost limits on the gateway and provider. Confirm permission for load, possible paid model calls and the total request budget. Start small. The command below permits at most ten application requests. Each can trigger multiple model calls.

```sh
node examples/app-load.mjs --remote --allow-load --allow-paid --max-requests 10 \
  --seconds 10 --rps 1 --concurrency 2 --timeout-ms 30000
```

Remote mode requires all three flags and the maximum request count. It rejects a plan when `seconds × rps` exceeds that budget. Check authorization, usage and monitoring before raising traffic. Ctrl+C stops the run. Pending approval, denial, exhausted quota, HTTP 401/403/429 or five consecutive failures stop scheduling and abort in-flight calls. The sampler never retries or approves actions. Downstream services may still process requests already received.

## Interpret the report

JSON contains timing, load parameters and aggregates. The tool omits hostnames, credentials, questions, answers, tool arguments and raw errors. Measurements include cold starts. Keep models, limits, transport and machine resources comparable across runs.

| Field | Meaning |
| --- | --- |
| `planned`, `started`, `completed`, `failures` | Scheduled slots, attempts, valid completed outcomes and failures. Inspect `errors` by code |
| `skippedBusy`, `skippedLate`, `unscheduled` | Slots lost to client concurrency, dispatch lag or early termination. Skipped slots are never replayed. Check coverage even with zero errors |
| `peakConcurrency`, `completedPerSecond` | Highest in-flight count and successful completions per second including drain time |
| `latencyMs.all/json/sse` | End-to-end latency for successful requests. Nearest-rank P50, P95, P99, maximum and sample count. Empty groups are `null` |
| `latencyMs.firstText` | Time to first `text.delta` for completed SSE calls. Protected applications may withhold text until validation, so provider token latency can differ |

Success requires a completed outcome, including a valid terminal frame and clean EOF for SSE. Exit code 0 means every slot launched and succeeded. Code 1 means interruption, request failure or no completed samples. Code 2 indicates invalid setup or a runtime failure. Code 3 indicates successful attempts with skipped slots. Compare with server CPU, memory, queue depth, throttling, provider usage and business SLOs.

Local results cover one machine and a synthetic identity without business tools or a database. For production acceptance record the approved deployment version and resources, representative traffic, measurement window, tail latency goal and error budget separately.

## Local observations

The [redacted JSON report](app-load-results.json) records timestamps, settings, errors and latency distributions for three independent runs on macOS arm64 with 14 logical CPUs and Node.js 24.22.3. The first two runs used a scripted reply with at most three in-flight requests. The third used local MLX Qwen3-1.7B-4bit with at most two. All runs used mixed transport and a ten-second timeout.

| Model | Seconds | Target RPS | Slots | Started | Completed | Failed | Skipped | Peak in flight | Completed/s | P50 ms | P95 ms | P99 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Script | 300 | 4 | 1200 | 1200 | 1200 | 0 | 0 | 3 | 4 | 366.51 | 394.8 | 455.09 |
| Script | 15 | 12 | 180 | 105 | 105 | 0 | 75 | 3 | 6.87 | 362.42 | 412.38 | 839.27 |
| MLX | 12 | 1 | 12 | 12 | 12 | 0 | 0 | 1 | 1 | 557.06 | 642.03 | 642.03 |

The first run measured sustained traffic. The second used `--seconds 15 --rps 12` with the same concurrency limit. Skipped slots never reached the gateway. Use the observed completion rate when comparing throughput.
The third run alternated six JSON and six SSE calls. SSE time to first text had a P95 of 515.96 ms. For only 12 calls, P95 and P99 both equal the maximum. This small sample stayed below the concurrency cap.
