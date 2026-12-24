# Testing agents and apps

中文说明: [testing.zh-CN.md](testing.zh-CN.md)

`@yuhangwu97/dsh-app-sdk/testing` is a small test toolkit for agent and app tests. It keeps `scripted` and `frames` and adds `cassetteModel`, `recordModel`, `replayModel` and `expectToolCall`. The subpath exposes six runtime values; replay, `scripted` and `dsh-app test` need no model key, network access or running server. Recording can optionally call a real DeepSeek or OpenAI-compatible model through `upstream` (or your own host model) and then be replayed offline and keyless.

```js
import { scripted, cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'
```

| Export | Purpose |
| --- | --- |
| `scripted(...steps)` | Host model (`protocol: 'host'`, `name: 'scripted'`) from a fixed `Step` list — text or `{ tool, args }` per call; pass `model: scripted(...)` (legacy `model: { script: scripted(...) }` accepted; raw `{ script: fn }` stays DSH) |
| `frames(step, index)` | Serialize one `Step` as a DeepSeek/Anthropic-compatible SSE response, for HTTP doubles |
| `cassetteModel(file, options?)` | Host model that records concrete steps to a JSON cassette (from a host model/step or a real DeepSeek/OpenAI-compatible model) or replays them offline |
| `recordModel(file, upstream)` | Shortcut for `cassetteModel(file, { mode: 'record', upstream })`; `upstream` may be `'deepseek'`, `'deepseek-<name>'`, a provider `Model`, or a host model/step |
| `replayModel(file)` | Shortcut for `cassetteModel(file, { mode: 'replay' })` |
| `expectToolCall(name)` | Assert that a completed run's host receipts include `name` |

Types exported by the subpath: `ModelRequest`, `Step`, `Script`, `HostModel`, `HostStep`, `CassetteMode`, `CassetteModelOptions`. `Step` is `string | { tool: string; args: Record<string, unknown> }`.

`scripted(...steps)` now returns a `HostModel` (`protocol: 'host'`, `name: 'scripted'`): pass `model: scripted(...)` directly (recommended). The legacy `model: { script: scripted(...) }` wrapper is still accepted via `parseHostModel`; a raw `{ script: fn }` remains the DSH path. Host/scripted steps are indexed by `results.length` (usage 10/5/15 in the suite); steps beyond the list yield `'No more scripted steps'`; an undeclared tool under host/scripted yields `UNEXPECTED_TOOL` (raw DSH scripted keeps `TOOL_FAILED`); a direct HostModel combined with DSH plugins is still `INVALID_INPUT`, while a `createAgent` wrapper + plugins keeps the DSH legacy path; the trace model label is `script`. No-DSH examples are verified (`tool-approval` auto/approve/reject/lost-reply; composed openapi-approval/stream/tenant/usage-monitor). Migration: write `model: scripted(...)`; the wrapper stays compatible.

## Choosing a test level

| Level | Use it when | Determinism | Network |
| --- | --- | --- | --- |
| `scripted(...)` | The exact model steps are known and hand-written | Highest | None |
| `cassetteModel` replay | Steps came from a real host model and should be replayed verbatim | High | None |
| `cassetteModel` record | Refresh a cassette from a real provider (`'deepseek'`/`'deepseek-<name>'`, an OpenAI-compatible `Model`, or your host model/step) | Not deterministic (record once) | Provider only while recording; none on replay |
| Host model directly | The test needs custom logic per request (`request.results`, `request.tools`, `request.signal`) | Yours | None |

A model with `protocol: 'host'` is an in-process adapter: `{ protocol: 'host', name, step }`. Each call returns either `{ text }` or `{ tool, args }`, with optional `usage`. The SDK validates tools, authorization and receipts around it. `cassetteModel` returns exactly such a host model, so it can be passed wherever a model is accepted: `createAgent({ model })`, a composed `createApp({ model })`, or an integrated preset.

## Record and replay

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { cassetteModel, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Look up an order and its delivery age',
  input: z.object({ id: z.string() }),
  output: z.object({ days: z.int() }),
  authorize: (who, args) => who.tenant === 'shop' && args.id === 'A41',
  execute: () => ({ days: 4 }),
})

// Record once from a real model: DeepSeek shorthand (reads DEEPSEEK_API_KEY), or
// { protocol: 'openai', baseURL, name, apiKey? }, or your own host model/step.
const recorder = createAgent({
  model: cassetteModel('test/cassettes/order.json', { mode: 'record', upstream: 'deepseek' }),
  tools: [lookup],
  requiredTools: ['lookup_order'],
})
const recorded = await recorder.run('Check order A41', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(recorded)
```

For an OpenAI-compatible endpoint, pass `{ protocol: 'openai', baseURL: 'https://api.example.com/v1', name: 'model-name', apiKey: process.env.MODEL_KEY }` as `upstream` (the client appends `/chat/completions`; `apiKey` may be omitted on loopback). A host model or step function (`{ protocol: 'host', name, step }` or `async (request) => ...`) still works as before.

Commit the cassette and replay it in every later run; no model key or network is required:

```js
const agent = createAgent({
  model: cassetteModel('test/cassettes/order.json'), // default mode: 'replay'
  tools: [lookup],
  requiredTools: ['lookup_order'],
})
const result = await agent.run('Check order A41', { tenant: 'shop', user: 'lin' })
expectToolCall('lookup_order')(result)
```

`model: cassetteModel(...)` works the same way in `createApp` configs, including composed apps with knowledge, memory or approvals.

### `cassetteModel(file, options?)`

`file` is a local path (resolved against `process.cwd()`) or a `file:` URL (a URL object or a `file:` string). Other URL schemes, empty paths and NUL bytes are rejected with `INVALID_INPUT`; a cassette is never fetched over the network.

| Option | Type | Behavior |
| --- | --- | --- |
| `mode` | `'replay' \| 'record' \| 'auto'` | Default `'replay'` |
| `upstream` | `HostModel \| HostStep \| 'deepseek' \| 'deepseek-<name>' \| Model` | Recording source: host model/step, DeepSeek shorthand (uses `DEEPSEEK_API_KEY`; `'deepseek-<name>'` selects the model name), or a non-host provider `Model` — DeepSeek `{ apiKey, name?, protocol?: 'deepseek' }` or OpenAI-compatible `{ protocol: 'openai', baseURL, name, apiKey?, contextWindow?, maxTokens? }`. Never called during replay. Scripted models (`{ script }`) and unknown strings/configs are rejected with `INVALID_INPUT`; a missing DeepSeek key fails with `NOT_CONFIGURED` when the model is constructed for `record`/`auto` (never on replay). |

Mode semantics:

- **`replay`** (default) — reads and strictly validates the cassette when `cassetteModel` is called and never calls an upstream. A missing cassette throws `NOT_CONFIGURED` with a record hint; a malformed or oversized cassette throws `INVALID_OUTPUT`. Passing `upstream` in replay mode is allowed but ignored.
- **`record`** — requires `upstream` (missing it throws `INVALID_INPUT`). Each successful upstream step is validated, appended and persisted; the file is **replaced** starting with the first recorded step. A failed run leaves the steps recorded so far, which makes partial recordings visible.
- **`auto`** — replays when the file exists; records (requiring `upstream`) when it does not. Without a file and without `upstream` it throws `NOT_CONFIGURED` with a hint. An existing cassette that is invalid always fails closed with `INVALID_OUTPUT`; `auto` never silently re-records over a corrupt file.

`recordModel(file, upstream)` and `replayModel(file)` are equivalent shortcuts. Newly created parent directories are created with mode `0700`; the cassette and its temporary file use mode `0600`, and every recorded step is written to a temporary file in the same directory and renamed into place.

### Errors and failure modes

`cassetteModel` uses `AppError` (the same class as `DshError`; see [Errors](errors.md)). `error.code` is stable; `error.message` carries the actionable detail.

| Situation | When | Code |
| --- | --- | --- |
| Cassette file missing (`replay`, or `auto` without `upstream`) | `cassetteModel(...)` | `NOT_CONFIGURED` |
| Not UTF-8 JSON, wrong `version`, empty `steps`, unknown keys, invalid step or usage, args not a JSON object | `cassetteModel(...)` for replay/auto; each recorded step for record | `INVALID_OUTPUT` |
| File is empty, not a regular file, or larger than 1 MiB | `cassetteModel(...)` for replay/auto | `INVALID_OUTPUT` |
| More recorded steps exist than the run requests | `step` call | `INVALID_OUTPUT` with a re-record detail |
| Recorded cassette would exceed 1 MiB | after the offending recorded step | `INVALID_OUTPUT`; the step is not kept |
| Bad `file`, `mode` or `upstream` handle (including `{ script }`, unknown shorthand or malformed provider config) | construction | `INVALID_INPUT` |
| Missing DeepSeek API key for `'deepseek'`/`'deepseek-<name>'` or a DeepSeek `Model` (record/auto only) | construction | `NOT_CONFIGURED` |
| Upstream returns something other than a step (text or tool+args, optional usage) | record step | `INVALID_OUTPUT` |
| Recording request aborted (`AbortSignal`) | record step | `ABORTED` |
| Provider endpoint unreachable, non-2xx response or network error | record step | `MODEL_UNAVAILABLE` (fixed message; no provider body, URL or key is forwarded) |
| Provider response is not JSON / not a valid text or tool-call response / larger than 4 MiB | record step | `INVALID_OUTPUT` |
| Cassette directory cannot be written | record step | `RUNTIME_FAILED` |

All validation of an existing cassette happens when the model is created, before any agent or app runs, so a bad cassette fails the test immediately with its hint. During a run, a host step that throws a `DshError`/`AppError` keeps its fixed code (for example a cassette replay overrun surfaces `INVALID_OUTPUT` with its hint); every other host-step failure is reported as `MODEL_UNAVAILABLE`, and other error details are never forwarded. Re-record the cassette when a run asks for more steps than it holds.

### Cassette format

A cassette is a small, strict JSON document:

```json
{
  "version": 1,
  "steps": [
    {
      "tool": "lookup_order",
      "args": { "id": "A41" },
      "usage": { "inputTokens": 10, "outputTokens": 5, "totalTokens": 15, "cacheReadTokens": null }
    },
    { "text": "Order A41 has 4 days left." }
  ]
}
```

Rules enforced on read, on record writes and by `recordModel`:

- Top level is exactly `{ version: 1, steps: [...] }`; unknown keys are rejected. `steps` holds **1–10,000** entries, and the file may be at most **1 MiB** of UTF-8 JSON.
- Each step is either `{ text }` or `{ tool, args }`, never both. `text` and `tool` must be nonblank strings; `args` must be a plain JSON object (JSON round-trips exactly; no functions, `undefined`, `NaN` or class instances).
- Optional `usage` is either absent or a complete `{ inputTokens, outputTokens, totalTokens, cacheReadTokens }` object: non-negative safe integers, `totalTokens === inputTokens + outputTokens`, `cacheReadTokens` is `null` or at most `inputTokens`. Zero-token usage is stored as absent, matching the host runtime.
- **Only model outputs are stored.** Prompts, request metadata, tool results, system instructions, API keys and environment values are never written. Replay returns the recorded text or tool call (and usage, when present), and nothing else.
- Tool arguments and final text are stored verbatim and may contain synthetic test data. Keep cassettes synthetic, review them before committing, and never put real credentials in tool arguments. A cassette copied into CI needs no secrets.

Recording writes the file after every successful step, so a crash still leaves a valid (possibly partial) cassette. Two agents or runs must not share one cassette model instance at the same time: treat each model as sequential — steps replay in recorded order.

## Assertions

### `expectToolCall(name)`

```js
const result = await agent.run('Check order A41', who)
expectToolCall('lookup_order')(result)
```

`expectToolCall(name)` returns a synchronous assertion function for any completed result that carries host `receipts` — an agent `run` result, `app.run`, or `app.generate` (`CompletedRun`). It requires `result.receipts` to be an array of strings (`INVALID_INPUT` otherwise), including for a pending approval that has not executed a tool yet. When the receipt is absent it throws `AppError` with code `MISSING_RECEIPT` and a message naming the expected tool and the receipts that were recorded. Receipts are host-side execution proof; prefer them to asserting only on model text.

```js
import assert from 'node:assert/strict'
assert.throws(() => expectToolCall('refund')(result), { code: 'MISSING_RECEIPT' })
```

## `dsh-app test`

```sh
dsh-app test [pattern] [--json]
```

`dsh-app test` discovers and runs agent tests with Node's built-in test runner, without model keys or network access.

**Discovery.** Starting at `process.cwd()`, it finds `**/*.agent.test.mjs`, `**/*.agent.test.js` and `**/*.agent.test.ts`, skipping `node_modules`, `dist`, `.git` and hidden files/directories. Files are sorted by path; at most 500 files are collected (a larger match fails with `INVALID_INPUT` — narrow the pattern), and traversal stops at depth 32. Only the exact `.agent.test.<ext>` suffix is run; ordinary `*.test.mjs` files and non-test helpers are ignored.

**Pattern.** With no pattern, every discovered file runs. A pattern without wildcards matches a substring of the relative POSIX path (`orders` runs `test/orders.agent.test.mjs`). A pattern with `*`, `**` or `?` is a simple anchored glob matched against the relative path or the file name (`tests/*.agent.test.mjs`, `**/orders*`).

**Execution.** Files run as `node --test --test-reporter=spec <files>` in a child process that inherits the environment except for Node's internal test-runner context variables (so `dsh-app test` also works when invoked from another `node --test` run). The child's output streams to **stderr**. Stdout carries exactly one JSON result, like every other CLI command:

```sh
$ dsh-app test --json
{"ok":true,"files":3}   # stdout; test details went to stderr
```

The result is `{ ok, files }` plus `pattern` when one was given, and a `hint` on failure or when no files exist. Exit codes:

| Situation | Exit | Result |
| --- | --- | --- |
| All discovered tests pass | `0` | `{ "ok": true, "files": n }` |
| Any test fails (or the runner is terminated) | `1` | `{ "ok": false, "files": n, "hint": "..." }` |
| No pattern, no agent tests found | `0` | `{ "ok": true, "files": 0, "hint": "Name agent tests ..." }` |
| Pattern given, nothing matched | `1` | `{ "ok": false, "files": 0, "pattern": "...", "hint": "..." }` |
| Invalid arguments (two patterns, a flag other than `--json`) | `1` | JSON error on stderr: `{ "ok": false, "code": "INVALID_INPUT", ... }` |

A pattern that matches nothing fails on purpose so a renamed or misspelled test cannot silently pass; a project with no agent tests yet succeeds with `files: 0` and a hint. `--json` selects compact JSON (the structure is the same without it). `.ts` tests rely on Node's built-in type stripping: Node.js 22+ runs erasable TypeScript (type annotations, interfaces, `import type`) without a build step, but not enums, namespaces, decorators or `tsconfig` path mappings — and imports resolve by Node's ESM rules.

Example `test/orders.agent.test.mjs`:

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted, expectToolCall } from '@yuhangwu97/dsh-app-sdk/testing'

test('order lookup cites its receipt', async () => {
  const lookup = tool({
    name: 'lookup_order',
    description: 'Look up an order',
    input: z.object({ id: z.string() }),
    output: z.object({ days: z.int() }),
    authorize: () => true,
    execute: () => ({ days: 4 }),
  })
  const agent = createAgent({
    model: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Four days left.'),
    tools: [lookup],
    requiredTools: ['lookup_order'],
  })
  const result = await agent.run('Check order A41', { tenant: 'shop', user: 'lin' })
  assert.equal(result.text, 'Four days left.')
  expectToolCall('lookup_order')(result)
})
```

Run it from the project root with `npx --no-install dsh-app test` (or `node dist/cli.js test` in this repository after `npm run build:core`).

### CI example

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24
- run: npm ci --ignore-scripts
- run: npm run build
- run: npx --no-install dsh-app test --json
```

The step needs no repository secrets: `scripted` steps and replayed cassettes are offline. Test output is printed on stderr; the JSON summary on stdout is safe to pipe to `jq`. Keep recording (`mode: 'record'`) out of CI and run it locally or in a separate, explicitly authorized job with the provider credentials your host model already uses.

## Recording from a real provider

`upstream` can be a real model, so you can record once and replay offline:

- `'deepseek'` or `'deepseek-<name>'` — DeepSeek shorthand. Reads `DEEPSEEK_API_KEY` at construction for `record`/`auto`; sends an Anthropic-compatible request (`x-api-key`, `anthropic-version: 2023-06-01`, `max_tokens` = the request limit or `4096`). `'deepseek-<name>'` selects that model name; `'deepseek'` uses the default.
- OpenAI-compatible `{ protocol: 'openai', baseURL, name, apiKey?, contextWindow?, maxTokens? }` — posts to `baseURL` + `/chat/completions` with `Authorization: Bearer <apiKey>` when a key is given (`apiKey` may be omitted for loopback endpoints); `max_tokens` comes from the request/model limits.
- Host model/step (`{ protocol: 'host', name, step }` or a step function) — unchanged, for custom or synthetic upstreams.

Recording reconstructs provider requests from the agent's host step: one user message with the input, then for each accumulated tool result an assistant tool-call message and a tool-result message, plus the tool definitions from the request. Only the model outputs are persisted (`{ text }`, `{ tool, args }` and optional `usage` — prompts, tool results, API keys and environment values are never stored). Provider usage is mapped into the cassette's four counters: Anthropic `input_tokens`/`output_tokens`/`cache_read_input_tokens` (cache writes are added to input) and OpenAI `prompt_tokens`/`completion_tokens`/`total_tokens` with optional `prompt_tokens_details.cached_tokens`; zero/inconsistent usage is omitted or rejected with `INVALID_OUTPUT`. `replay` never reads the key or calls the provider.

## Limitations

- **Host-mode agents only.** Cassettes replay as host models (`protocol: 'host'`). Host models cannot be combined with DSH plugins (`INVALID_INPUT`: host model cannot use DSH plugins), so record/replay works for host-mode agents and composed apps without DSH plugins; a DSH-backed run with plugins cannot be recorded this way. Use `scripted()` for fully synthetic DSH runs.
- **No prompts or keys in the cassette.** The cassette stores only outputs (text, tool name and arguments, optional usage). Replay does not compare prompts, system instructions, tool definitions, results or `maxTokens` against the recording, and provider streaming is not captured (each step is one non-streaming request).
- **Requests are not matched.** Replay returns steps in recorded order and ignores the prompt, tool list, `results` and `maxTokens`. Changing instructions, tools or authorization rules can therefore replay stale steps without an error — assert on receipts and citations, and re-record when prompts or tools change.
- **Not every step must be consumed.** A test that stops early (for example after an error) can leave trailing cassette steps unused; only running past the end fails.
- **Sequential only.** Steps are recorded and replayed in call order. Concurrent runs must not share one cassette model instance.
- **Bounded by design.** 1 MiB and 10,000 steps keep cassettes reviewable; use `scripted` or a host step for very large tool arguments.
- **No sandbox.** `dsh-app test` executes local test code with your environment; run only tests you trust.
- **Runtime error mapping.** Host-step `DshError`/`AppError` codes pass through unchanged (a cassette replay overrun surfaces `INVALID_OUTPUT`); other host-step failures are reported as `MODEL_UNAVAILABLE`. Cassette validation errors are thrown with their precise codes when the model is created (or by calling `step` directly).

## Related

- [Agent and tool API](agent-api.md) — host models, tools, `agent.run` / `agent.stream` / `agent.generate`
- [Errors](errors.md) — `DshError` codes, hints and `MISSING_RECEIPT`
- [Agent guide](agent-guide.md) — offline-first workflow for agents and apps
- [Composed apps](composed-app.en.md) — `createApp`, `run`, `generate` and receipts
- [Migration 0.12 → 1.0](migration-0.12-to-1.0.md) — testing changes and the codemod
