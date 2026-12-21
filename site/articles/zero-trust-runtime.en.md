Putting `DEEPSEEK_API_KEY` and database connection strings into an agent process environment is convenient until a prompt-influenced call, a third-party plugin, or an unhandled error log lands next to those secrets. DSH App SDK splits the trusted host from DeepSeek Harness (DSH) across a zero-trust process boundary: credentials and authorization logic stay in the host, while the child receives only ephemeral loopback tokens.

## Why ambient environments and in-process execution leak secrets

Many agent runtimes run the model client, business tools, and extensions inside a single Node.js process that reads `process.env` directly. In enterprise deployments, that layout widens three distinct attack surfaces:

1. **Ambient environment exposure:** Child processes and third-party plugin initializers inherit `process.env` by default, exposing model keys, database passwords, and internal service tokens to untrusted code.
2. **Over-privileged built-ins:** General-purpose harnesses ship with shell and filesystem tools. A prompt injection or configuration drift can read `/proc/self/environ`, the working directory, or adjacent scratch files.
3. **Silent tool inventory drift:** A transitive plugin update or overlay change can register an unreviewed tool or shadow an approved business handler without alerting the host.

Instead of relying on prompt instructions, [`src/runtime/runner.ts`](../../src/runtime/runner.ts) isolates each run in a child process behind a per-run `127.0.0.1` HTTP bridge that mediates every model request and tool invocation:

```text
+-----------------------------------------------------------------------+
| Trusted Host Process (Node.js)                                        |
|  - Real model API keys, DB pools, user sessions, authorize()          |
|  - Ephemeral 127.0.0.1:<port> HTTP bridge (AbortSignal-bound)         |
|    ├─ POST /v1/messages (or /v1/chat/completions)                     |
|    │    Bearer/x-api-key = modelToken -> checkAccess ->               |
|    │    checkToolInventory -> inject real apiKey -> upstream SSE      |
|    └─ POST /invoke                                                    |
|         Bearer = token -> checkAccess -> tool.invoke() -> checkAccess |
+----------------------------▲-----------------------▲------------------+
                             | (APP_MODEL_TOKEN)     | (APP_TOKEN)
+----------------------------|-----------------------|------------------+
| Isolated DSH Child Process (cwd/HOME/TMPDIR = mkdtemp dsh-app-*)      |
|  - Sanitized env only (no real keys, no host process.env)             |
|  - 0600 service.patch.yml: disables persistent-bash / persistent-pwsh |
|    / tool-fs / tool-working-directory                                 |
|  - Injects src/runtime/dsh-adapter/bridge.js (schema metadata + /invoke proxy)    |
+-----------------------------------------------------------------------+
```

## Ephemeral workspace, disabled built-ins, and the dual-token loopback bridge

Every `runOnce()` call creates a fresh directory via `mkdtemp(join(tmpdir(), 'dsh-app-'))` and binds it as the child's `cwd`, `processCwd`, `dshHome`, `HOME`, and `TMPDIR`. In the `finally` block, the host aborts its internal controller, closes the loopback server and all active sockets, shuts down the child runtime, and recursively deletes the temporary root.

The child environment is allow-listed rather than inherited. It receives only `HOME`, `PATH`, `TMPDIR`, an empty `DSH_PRIMARY_RUNTIME`, optional `NARB_DISABLE_NATIVE_CACHE: '1'` (for workers with a `noexec` temporary mount), the loopback base URL (`APP_BRIDGE` and `DEEPSEEK_BASE_URL`), and two distinct `randomUUID()` bearer tokens:

| Token / Route | Purpose | Verification | Size cap & failure handling |
| --- | --- | --- | --- |
| `APP_MODEL_TOKEN` / `DEEPSEEK_API_KEY` | Child calls host model proxy (`/v1/messages` or `/v1/chat/completions`) | Exact `x-api-key` or `Authorization: Bearer` match | `4,000,000`-byte cap; enforces `payload.model === target.name` (`DENIED`), `redirect: 'error'`, and `maxModelCalls` (`MODEL_LIMIT`) |
| `APP_TOKEN` | [`bridge.js`](../../src/runtime/dsh-adapter/bridge.js) calls host `POST /invoke` | Exact `Authorization: Bearer` match and `!probe` | `64,000`-byte cap; unknown tool throws `DENIED`; any callback error triggers `done.abort()` to halt parallel tool dispatches |

The real upstream `model.apiKey` is attached only inside the host's `fetch(target.url)` call; the child never sees it. Upstream non-200 responses or transport errors cancel the response body and collapse into `MODEL_UNAVAILABLE`, stripping upstream auth strings from caller-facing errors. For OpenAI-compatible gateways, `openAiAdapter()` in [`src/runtime/model.ts`](../../src/runtime/model.ts) also pins `retryPolicy: { mode: 'normal', maxRetries: 0 }` and `compat: { supportsStore: false }`, preventing silent child retries from evading `maxModelCalls` and disabling provider-side prompt storage; non-loopback endpoints require HTTPS plus a server-side API key.

Before launching the child, `patchFile()` writes a `0600` `service.patch.yml` that explicitly disables four high-risk DSH built-ins:

- `persistent-bash`
- `persistent-pwsh`
- `tool-fs`
- `tool-working-directory`

Business tool handlers never cross into the child either. The host serializes only `{ name, description, parameters }` and injects the 34-line [`src/runtime/dsh-adapter/bridge.js`](../../src/runtime/dsh-adapter/bridge.js) module. Inside the child, `bridge.js` registers matching stubs whose `execute()` function simply POSTs `{ name, args }` to `APP_BRIDGE + '/invoke'` with `APP_TOKEN`, `redirect: 'error'`, and `exec.signal`. All authorization checks, database pools, and side effects stay inside the host process.

For bundle plugins, `patchFile()` also verifies `realpath(actual) === realpath(name)` after symlinking into `dsh/profiles/sdk-minimal/node_modules`. If DSH's own install tree contains a different copy of the same package, the runner refuses to load that copy silently and falls back to an unambiguous absolute self-insert or throws `PLUGIN_CAPABILITY_MISSING`.

## Pre-model tool inventory enforcement

Disabling built-in services is not enough if an extension can inject an unapproved tool at runtime. Before forwarding any model turn upstream, [`src/runtime/runner.ts`](../../src/runtime/runner.ts) runs `checkToolInventory()`:

1. Extracts every tool name advertised in `payload.tools` (supporting both Anthropic `tool.name` and OpenAI `tool.function.name`).
2. Rejects any tool outside `allowedTools` (host business tools plus approved plugin tool names) or any duplicate entry with `UNEXPECTED_TOOL`, blocking the model call before it leaves the host.
3. When `requireAll` is true (turn 0 of a scoped run without plugins), rejects any missing expected tool with `PLUGIN_CAPABILITY_MISSING`.

[`src/runtime/agent.ts`](../../src/runtime/agent.ts) pairs this with startup probing and post-run receipt verification:

- **Capability probe (`ready()` / `probeRuntime()`):** [`src/runtime/probe.ts`](../../src/runtime/probe.ts) runs a local scripted turn (`probe = true`, where `/invoke` unconditionally returns HTTP 403) to observe registered tools and verify plugin `contextIncludes` markers before serving real traffic.
- **Per-run hardening:** `scopedAgent` snapshots tool and plugin definitions (`snapshotAgent`), rejects slash-prefixed user prompts (`INVALID_INPUT`), caps active Agent Skills at eight, and prepends an explicit boundary stating that skills grant no additional permissions.
- **Host-recorded receipts and redacted telemetry:** If `requiredTools` is configured, the host verifies that each required tool appears in its own `/invoke` `receipts` array rather than trusting model prose, throwing `MISSING_RECEIPT` if a required call never completed. The returned `executedTools` list correlates `toolCallId` events to expose only tool names—never arguments, prompts, or raw outputs.

### Runtime error taxonomy quick reference

Every runtime guard collapses into a fixed `AppError` code defined in [`src/contracts/errors.ts`](../../src/contracts/errors.ts):

| Error code | Guard site | What to inspect |
| --- | --- | --- |
| `UNEXPECTED_TOOL` | `checkToolInventory()` / `inspect()` | Child advertised an unapproved or duplicate tool name; inspect plugin updates and overlays |
| `PLUGIN_CAPABILITY_MISSING` | `patchFile()` / `checkToolInventory()` | Missing expected tool, unreadable entry path, or bundle `realpath` conflict with DSH's own install tree |
| `MODEL_LIMIT` | `runner.ts` model proxy | Model turns exceeded `maxModelCalls` (default `8`) |
| `MISSING_RECEIPT` | `agent.ts` post-run check | Model finished without a host-confirmed `/invoke` receipt for a tool in `requiredTools` |
| `INVALID_INPUT` / `INVALID_OUTPUT` | `tool.ts` / `agent.ts` | Slash-prefixed prompt, schema depth > 4, open object, forbidden key, or output exceeding `64,000` bytes |

## Bounded nested schemas and strict tool boundaries

Arguments arriving at `/invoke` are model-generated and untrusted. [`src/runtime/tool.ts`](../../src/runtime/tool.ts) compiles each Zod input schema via `z.toJSONSchema(spec.input, { io: 'input' })` into a bounded JSON Schema subset at definition time and re-validates every invocation inside the host:

- **Bounded shapes:** Supports scalars (`string`, `integer`, `number`, `boolean`, rejecting `NaN`, `Infinity`, and `-0`), closed objects (`additionalProperties: false` required), and typed arrays (`items` required). Enforces `MAX_SCHEMA_DEPTH = 4`, `MAX_OBJECT_KEYS = 32` per object, and `MAX_TOTAL_KEYS = 64` across the full schema.
- **Blocked keys and combinators:** Rejects `__proto__`, `constructor`, and `prototype` against prototype pollution; rejects `$ref`, `anyOf`, `oneOf`, `allOf`, `not`, `prefixItems`, `patternProperties`, `propertyNames`, and circular schemas so the model wire schema cannot diverge from host parsing.
- **Dual-side enforcement:** At runtime, `invoke()` runs recursive `assertStrictKeysInMap()` plus `spec.input.strict().safeParse(args)` (`INVALID_INPUT`), freezes the caller via `identity()`, requires `spec.authorize(principal, data) === true` (`DENIED`), runs `context.checkAccess?.()`, validates the return value with `spec.output.safeParse()`, and rejects JSON payloads over `64,000` bytes (`INVALID_OUTPUT`).

```ts
import { z } from 'zod'
import { tool } from '@yuhangwu97/dsh-app-sdk'

export const refundOrder = tool({
  name: 'refund_order',
  description: 'Issue a bounded refund for a verified order line item.',
  input: z.strictObject({
    orderId: z.string().regex(/^ORD-[0-9]{6}$/),
    items: z.array(z.strictObject({ sku: z.string().min(1), qty: z.int().positive() })).max(10),
  }),
  output: z.strictObject({ receiptId: z.string(), cents: z.int().nonnegative() }),
  authorize: (principal, data) => orders.canRefund(principal, data.orderId),
  execute: (data, ctx) => orders.refund(ctx.principal, data, ctx.signal),
})
```

## Honest trade-offs: isolation vs. cold-start latency

Spawning a fresh DSH child process, writing `service.patch.yml`, initializing the harness, and cleaning up a temporary directory on every run adds real fixed latency. In the [load and recovery checks](../../docs/production-checks.md) (Node.js 24.22.3, Apple silicon, local scripted model, 8 tenants, 4 clients, per-tenant concurrency limit 2):

| Workload | Throughput (req/s) | P50 / P95 / P99 (ms) | Primary cost |
| --- | ---: | ---: | --- |
| In-process memory search | 7,707.38 | 8 / 16 / 23 | Host-side search and auth only |
| Scripted model Q&A (full DSH child) | 5.37 | 597 / 1,707 / 2,283 | Temp workspace, child spawn/init, loopback bridge, teardown |

That gap sets clear engineering rules:

1. **Right fit for LLM loops:** When upstream streaming inference already takes 1.5–8 seconds, paying hundreds of milliseconds for hard process-level credential isolation is a worthwhile trade.
2. **Wrong fit for hot read paths:** Deterministic search or record lookups should call `gateway.search()` or direct backend APIs rather than spawning a DSH runtime.
3. **Know what the bridge does not isolate:** As documented in [`SECURITY.md`](../../SECURITY.md) and the [worker isolation check](../../docs/isolation-check.md), the loopback bridge isolates **host secrets and host business handlers**, not OS resources reachable by third-party JavaScript. Installing a plugin with `--trust` executes its JS inside the child with the child's UID, filesystem, and network access. Untrusted plugins require dedicated per-tenant Linux containers (separate PID, network, and mount namespaces, read-only rootfs, non-root UID, dropped capabilities, `no-new-privileges`), and mutually untrusted plugins sharing one container are not sandboxed from each other.

## Production security checklist

| Control | Recommended baseline | Reference |
| --- | --- | --- |
| Keys & DB pools | Keep strictly inside the host process and secret manager; never store credentials in `plugins.json` or public container env | [`SECURITY.md`](../../SECURITY.md) |
| Tool boundaries | Define nested inputs with `z.strictObject()`, verify resource ownership in `authorize`, and cap output schemas | [`src/runtime/tool.ts`](../../src/runtime/tool.ts) |
| Model budgets | Pin `maxModelCalls`, `maxTokens`, and `timeoutMs` in code, plus hard spend caps at the upstream provider | [`src/runtime/agent.ts`](../../src/runtime/agent.ts) |
| Third-party plugins | Disable by default in private deployments; if enabled, isolate per tenant in read-only containers with restricted egress | [`docs/isolation-check.md`](../../docs/isolation-check.md) |
| Release gates | Run layer checks, container isolation tests, and the six production checks before cutover; archive commit SHAs and JSON reports | [`docs/architecture.md`](../../docs/architecture.md), [`docs/production.md`](../../docs/production.md) |
