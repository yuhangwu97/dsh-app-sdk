# Run one composed turn with a real model

The [example](../examples/app-live.mjs) sends one synthetic order question through [app.generate](composed-app.en.md#appgenerate). The model must call a read-only tool, use the returns policy and produce a typed answer. No customer records, plugins, personal profiles or scripted model are involved.

## Choose one route

Use Node.js `^24.22.3 || >=26.13.1` (DSH-backed runtime used here; core/host-only use supports Node.js 22+) from the `main` checkout. Run `npm ci --ignore-scripts` and `npm run build:core` first. Inject credentials through a trusted server environment. Keep keys out of shell history, source control and reports.

**Run only one command per turn.** Both routes may incur charges and require an explicit provider flag plus `--allow-paid`. The example calls the application once with up to two forwarded model requests, a requested `max_tokens=512` per call and a 90-second application timeout. Input, reasoning and failed requests may incur charges. Set spending limits with the provider. The example never resubmits a failed question.

### DeepSeek

Set `DEEPSEEK_API_KEY` in the host environment. This route uses `deepseek-v4-flash` and ignores compatible endpoint settings.

```sh
node examples/app-live.mjs --official --allow-paid
```

### Compatible Chat Completions service

Choose a trusted endpoint supporting streaming and tool calls. Set `DSH_APP_BASE_URL` and `DSH_APP_MODEL`. Remote endpoints require HTTPS and `DSH_APP_API_KEY`. Include any version prefix in the base URL and omit credentials. The SDK appends `/chat/completions`. Loopback accepts HTTP and an empty key. Clear any previous `DSH_APP_API_KEY` before switching destinations and supply only the intended key. This route ignores `DEEPSEEK_API_KEY`.

```sh
node examples/app-live.mjs --compatible --allow-paid
```

## Read the report

Look for exit code 0 and `passed: true` in the single JSON line. A fresh tracking number and return window are generated on every run. Once the answer passes Zod parsing, `evidence` describes four independent observations.

| Field | Meaning |
| --- | --- |
| `tracking` | The answer contains the tracking number returned by this turn’s tool. |
| `returnDays` | The number of days agrees with this turn’s policy. |
| `receipt` | Exactly one authorized `lookup_order` receipt was recorded. |
| `citation` | The cited passage is `returns#p1` at revision 7. |

`started` indicates application invocation. The upstream may still have failed. `durationMs` measures elapsed time. Missing `modelCalls` or `usage` values are null and cannot establish zero spend. The report omits the endpoint, question, model alias, answer, tool arguments and keys. Record a shareable model version and SDK commit separately when comparing runs.

- For `NOT_CONFIGURED` or `INVALID_INPUT`, check the environment, flags and endpoint syntax.
- For `MODEL_UNAVAILABLE`, check connectivity, provider access and quota. `MODEL_LIMIT` indicates the call budget was reached.
- For `MISSING_RECEIPT`, `INVALID_OUTPUT` or `INSUFFICIENT_EVIDENCE`, review tool selection, JSON formatting and citations. `CONTENT_MISMATCH` means a typed answer failed at least one content comparison.

The evidence covers only the selected service and scenario. Confirm the actual model deployed behind compatible routes separately. See [live model evaluation](live-evaluation.md) for more scenarios and [isolated evaluation](app-production.en.md#evaluateapp) for version comparisons. Avoid directing load traffic at paid models.

## Local observations

On 2026-12-18, MLX LM 0.32.2 served Qwen3-1.7B-4bit locally to Node 24.22.3. The initial field-only prompt yielded `INSUFFICIENT_EVIDENCE`. After adding an explicit JSON shape without weakening validation, three fresh turns passed all four checks. Each used two model calls. Durations were 1094, 1084 and 1037 ms. See the [sanitized report](app-live-results.json).

A separate [PostgreSQL worker](app-worker.en.md) delivered a completed response that incorrectly computed seven minus three as one. A follow-up moved arithmetic to the host, yielding four days, and used the model only for wording. Keep business calculations and authorization in trusted code. These samples do not establish business accuracy or official DeepSeek endpoint behavior.
