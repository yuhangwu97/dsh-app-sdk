# Eval and benchmark SDK

Offline evaluation for agent apps: define cases/expectations, run or replay an app, compare against a baseline and format a report. **Status (Unreleased on `main`; no version bump):** library in tree, `/testing` exports; root exports stay 18. The 0.13.0 release-candidate branch predates it.

## 1. API

- `defineEval(definition)` — strict validation (`INVALID_INPUT` on invalid definitions); definitions are host-authored ESM/JSON (`export default` / `eval` / `definition` for the CLI).
- `runEval(definition, options?)` — runs cases offline against an injectable `run` callback / host model (no built-in model or network); supports tool/receipt/text expectations, schema/text judges, usage/latency/tool-call limits, thresholds and baseline comparison.
- `compareEval(baselineReport, currentReport)` — case-level comparison against a prior baseline.
- `formatEvalReport(report, input?)` — `json`, `markdown`/`md` (or options); optional `includeInput`/`includeActual`/`includeDetails`/`redact`.
- Expectations: receipt/tool-call limits, text contains/equals/regex, schema, judge (host-injected `judge(context)`), thresholds (pass-rate/usage/latency) and baseline; judge and baseline are host-injected — no model/network built in.
- `runEvalWithBaseline` is the `runEval` alias with baseline helpers.

## 2. CLI

```sh
dsh-app eval <file> [--json | --markdown] [--output file] [--baseline file] [--save-baseline [file]]
  [--include-input] [--include-actual] [--include-details] [--redact secret]
```

The definition file is host-authored ESM/JSON and loads in a short-lived child process. Reports are deterministic JSON/Markdown; secrets are redacted (`--redact`); outputs are bounded.

## 3. Example

```js
import { defineEval, runEval, compareEval, formatEvalReport } from '@yuhangwu97/dsh-app-sdk/testing'

const evaluation = defineEval({ name: 'lookup', cases: [{ name: 'A41', input: 'A41', expect: { text: 'shipped', tools: ['lookup_order'] } }], thresholds: { passRate: 1 } })
const report = await runEval(evaluation, { run: async (input) => ({ text: 'shipped', receipts: ['lookup_order'] }) })
console.log(formatEvalReport(report, 'markdown'))
```

## 4. Limitations

- Judge and baseline are host-injected; the SDK ships no built-in model, LLM judge or network client.
- Eval runs are deterministic only when the injected `run` is deterministic (use `scripted`/cassette or a fake); real-model evals cost money and require server keys.
- No distributed runner/queue, no HTML dashboard and no hosted result store; reports are JSON/Markdown files.
- `dsh-app eval` runs host-authored code in a child process — review the definition before running (not a sandbox).
- Tests: `test/eval.test.mjs` (pending quality-ci landing; verify). See also [Testing](testing.md) · [Middleware](middleware.md) · [Agent API](agent-api.md).
