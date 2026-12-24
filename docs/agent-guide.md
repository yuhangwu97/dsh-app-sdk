# Agent guide for projects using DSH App SDK

中文说明: [agent-guide.zh-CN.md](agent-guide.zh-CN.md)

Copy this file into your project as `AGENTS.md` (or merge its rules into your existing agent instructions) so coding agents write code that matches the SDK's actual API and safety boundaries. For a shorter machine-readable entry point, point agents at [`llms.txt`](../llms.txt) and the [`dsh-app-sdk` skill](../skills/dsh-app-sdk/SKILL.md).

## Version contract

- Packages: `@yuhangwu97/dsh-app-sdk` (core), `@yuhangwu97/dsh-app-studio` (Studio), `@yuhangwu97/dsh-app-plugin-kit` (plugin-kit) and `@yuhangwu97/dsh-app-client` (browser client), all at `0.12.0`. Core is on npm, and the other three are available as [GitHub Release archives](distribution.md) pending first npm publication. Node.js **22+** for core/host/no-DSH use; **Node.js `^24.22.3 || >=26.13.1`** (DSH 0.3 engine range; Node 25 unsupported) is required for the DSH-backed runtime (`scripted`/DeepSeek/OpenAI models, DSH plugins) and recommended. ESM. CLIs: `dsh-app` (core), `dsh-plugin` (plugin-kit). On Node.js versions outside the DSH 0.3 engine range (Node 22, Node 24 below 24.22.3, Node 25) npm skips optional DSH packages with `EBADENGINE`; `dsh-app doctor` works without optional DSH (`dshInstalled: false`, `client`/`runtime` null, `profile: 'host'`) and reports `nodeMinimum` (`>=22`), `dshNodeMinimum` (`^24.22.3 || >=26.13.1`), `nodeSupportsDsh` and `warnings`. The optional `@deepseek-ai/*` DSH packages are pinned at `0.3.0-rc.4` (npm `latest`/`next` at the time of this upgrade); the official example plugins `@deepseek-ai/dsh-tool-todo` and `@deepseek-ai/dsh-time-context` use the same version on `main`. **Version note:** the published npm `0.12.0` (and the `v0.12.0` Release archives) pin these optional DSH packages and the official presets in `examples/dsh-plugins.json` at `0.2.2-rc.5`, and their DSH-backed runtime needs Node.js `>=24.9.0` (`dsh-app doctor` reports `dshNodeMinimum: '>=24.9.0'`). DSH `0.3.0-rc.4` and the `^24.22.3 || >=26.13.1` range describe `main` (Unreleased) and ship with the next release; Node.js 24.24+ satisfies both.
- **`0.12.0`** adds `createAgent({ instructions })`, `model: 'deepseek'` / `'deepseek-<name>'` shorthand, optional `who` in `agent.run`, `agent.stream()` / `agent.generate()`, async unified `createApp` returning `DshApp` with positional `app.generate(session, input, { output })`, `dsh.extensions.json` plus `dsh-app add skill|mcp|plugin`, `dsh-app migrate`, unified `DshError` ([Errors](errors.md)), the cassette testing toolkit and `dsh-app test` ([Testing](testing.md)), the Studio split into `@yuhangwu97/dsh-app-studio`, `@deepseek-ai/*` imports consolidated in `src/runtime/dsh-adapter/**`, and the 18-runtime-export root entry point (everything else on subpaths; see [Migration 0.12 → 1.0](migration-0.12-to-1.0.md)).
- **`0.11.0` and earlier** expose the larger pre-0.12 root entrypoint (171 runtime values) and use object `model` with a required `who`; when maintaining a project pinned to `< 0.12.0`, write version-specific code and see the migration guide. Do not claim `0.12.0` features there.
- **`@yuhangwu97/dsh-app-plugin-kit` `0.12.0`** is the plugin author/CI package: `dsh-plugin test` (manifest or installed-profile verification), `report` (JSON/Markdown), `badge` (SVG) and `matrix` (self-contained HTML across DSH × SDK versions), plus programmatic helpers; core `/tooling` exports the same verification/report engine. `dsh-plugin` verification runs the DSH-backed runtime and needs Node.js `^24.22.3 || >=26.13.1`; see [Plugin kit](plugin-kit.md).
- **`@yuhangwu97/dsh-app-studio` `0.12.0`** is the separate Studio package: admin console, connector design, model gateway/ledgers, queues/schedules/webhooks, and enterprise/production verifiers. Console and enterprise APIs moved from `@yuhangwu97/dsh-app-sdk/tooling` to `@yuhangwu97/dsh-app-studio`; core `/tooling` keeps plugin catalog/search/install/call, pilots, debugger and `add`/`migrate`/`test` helpers. See [Studio package](studio-package.md).

## Pick the entry point

| Need | Use | Import |
| --- | --- | --- |
| One agent, host business tools, one run | `createAgent`, `tool`, `z` | `@yuhangwu97/dsh-app-sdk` |
| Composed app: knowledge, memory, tools, approvals, typed output, HTTP handler | `await createApp(...)` (async, returns `DshApp`) | root (or `/app` for app-focused imports) |
| Browser calls to a composed app | `createClient`, `createReactChat` / `createVueChat` (`DshChat`) | `@yuhangwu97/dsh-app-sdk/client` |
| Multi-tenant server with host authentication | `createTenantGateway` + `createHttpHandler` | `@yuhangwu97/dsh-app-sdk/gateway` (not root) |
| Load reviewed Skills, DSH plugins, manifests and MCP tools together | `loadExtensions` (or `extensions: './dsh.extensions.json'`) | root (or `/app`) |
| Workflows, durable runs and teams | `workflow()`, `workflow({ durable })` (persisted runs, approval gates, explicit retry/receipt reconciliation), `createAgentTeam`, `memoryCheckpointStore` | root (or `/orchestration`) |
| DAGs, low-level durable builder, approval checkpoints | `dag`, `durableWorkflow`, `approvalCheckpoint` | `@yuhangwu97/dsh-app-sdk/orchestration` (not root; `durableWorkflow` and `dag` are low-level/advanced — prefer `workflow({ durable })` or `workflow()`) |
| Knowledge retrieval and cited answers | `markdownKnowledge`, `textKnowledge`, `askKnowledge` | root (or `/knowledge`) |
| Plugin loaders | `loadPlugins`, `loadApprovedPlugins` | `@yuhangwu97/dsh-app-sdk/runtime` (not root) |
| Capabilities: native web, notifications, tool-capable DSH plugin adoption | `createCapabilityRuntime`, `nativeWebProvider`, `dshPluginProvider`, `webTools`, `notifyChannel`; `dsh.capabilities.json` policy; `dsh-app capabilities` CLI | `@yuhangwu97/dsh-app-sdk/capabilities` (not root) |
| Offline tests | `scripted`, `cassetteModel`, `expectToolCall` | `@yuhangwu97/dsh-app-sdk/testing` |
| Typed errors | `DshError` (`AppError` alias) | root (see [Errors](errors.md)) |
| CLI, plugin-market, pilots and debugger helpers | `dsh-app`, plugin install/search, `startAppDebugger` | `@yuhangwu97/dsh-app-sdk/tooling` (not the root entry) |
| Studio console, connector design, model gateway/ledger, queues/schedules/webhooks, enterprise/production verifiers | `createEnterpriseConsole`, `createConsoleHandler`, `createModelGateway`, `verifyEnterprise`, `verifyProduction`, ... | `@yuhangwu97/dsh-app-studio` (separate package) |
| Plugin authoring / CI verification and compatibility reports | `dsh-plugin test`, `dsh-plugin report`, `dsh-plugin badge`, `dsh-plugin matrix`; core helpers on `/tooling` | `@yuhangwu97/dsh-app-plugin-kit` (separate package / `npx dsh-plugin`) |
| Durable workflow builder types | `DurableWorkflowBuilder`, `DurableConfig`, `DurableRunResult`, `DurableStepOptions`, `DurableApprovalReview`, `DurableParallelOptions`, `DurableBranchOptions` | `@yuhangwu97/dsh-app-sdk/orchestration` |
| PostgreSQL knowledge and checkpoints | `postgresKnowledge`, `postgresCheckpointStore` | `/postgres` (not the root entry) |

The root entrypoint exposes 18 runtime values only: `AppError`, `askKnowledge`, `createAgent`, `createAgentTeam`, `createApp`, `createMemory`, `DshError`, `identity`, `loadDshPlugin`, `loadExtensions`, `loadSkill`, `markdownKnowledge`, `mcpTool`, `memoryCheckpointStore`, `textKnowledge`, `tool`, `workflow`, `z` (plus curated types). `AppError` is an alias of `DshError`. Anything else the 0.12 root exported moves to a core subpath, except console/enterprise symbols, which moved to `@yuhangwu97/dsh-app-studio`. `package.json` has 61 `exports` entries: root + 15 subpaths (including `/capabilities`) + `./package.json` + 44 explicit `./internal/<path>.js` Studio-bridge entries (not public API; there is no `./internal/*` wildcard). The [migration guide](migration-0.12-to-1.0.md) lists every symbol and `dsh-app migrate [dir] [--write] [--await]` rewrites 0.12 root imports and core `/tooling` imports of Studio symbols to `@yuhangwu97/dsh-app-studio` (splitting mixed imports; core `/tooling` symbols stay). `@yuhangwu97/dsh-app-sdk/internal/*.js` is a sibling-package bridge for Studio and is not public API.

## Rules for generated code

1. **Authorize every tool.** `tool({ name, description, input, output, authorize, execute })` requires `authorize(principal, args)` to return `true`. Check tenant, user, resource and argument values; never derive permissions from model output.
2. **Keep credentials on the server.** Model keys, database pools and business credentials stay in host code. The browser uses a short-lived business Bearer session only. Never put secrets in prompts, tool descriptions, logs or errors.
3. **Never auto-retry writes.** For non-idempotent actions, use `approval` on the tool and `createApp({ approvals: { name, version, store } })`, then reconcile uncertain outcomes with `readReceipt` / `app.resume(..., { decision: 'reconcile' })`. Do not resend a request whose outcome is unknown.
4. **Use `requiredTools` for receipts.** A required tool must appear in `result.receipts`; skipping it fails with `MISSING_RECEIPT`.
5. **Do not bypass citation checks.** `askKnowledge` and knowledge-enabled `createApp` revalidate passages; handle `INSUFFICIENT_EVIDENCE` instead of falling back to an ungrounded answer.
6. **Do not use `createAgent` for multi-tenant servers.** It is the single-agent, host-trusted Layer 1 API. Use `createTenantGateway` or `createApp` with `authenticate`, quotas and audit.
7. **Use subpaths for everything outside the 18-symbol root, and the Studio package for console/enterprise APIs.** In `0.12.0+` the root entry does not export tooling, PostgreSQL, gateway, connector, governance, orchestration extras or runtime loaders; import them from `/tooling`, `/postgres`, `/gateway`, `/connectors`, `/governance`, `/orchestration`, `/runtime`, `/knowledge`, `/contracts`, `/app` or `/capabilities`. Console/enterprise APIs (`createEnterpriseConsole`, `createConsoleHandler`, `createModelGateway`, `verifyEnterprise`, `verifyProduction`, `studioMetrics`, ...) come from `@yuhangwu97/dsh-app-studio`, not core `/tooling`. Never import `@yuhangwu97/dsh-app-sdk/internal/<path>.js` from application code (44 whitelisted Studio-bridge entries, not public API). Run `dsh-app migrate [dir] [--write] [--await]` when upgrading existing 0.12 code and review its output.
8. **Treat plugins, Skills and MCP servers as untrusted until reviewed.** `dsh-app add plugin` previews with `--dry-run` and requires `--trust` to install and execute code; `--trust --config <file>` (or `--config=<file>`) also registers the pinned plugin in the extension config's `plugins[]` (fails closed on duplicate IDs/sources/tools or invalid configs; a config-write failure leaves the plugin installed in `plugins.json` and reports `INVALID_INPUT`); `dsh-app add skill` and `dsh-app add mcp` validate one entry and write it to `dsh.extensions.json` only after probing (MCP additions reject cross-server local tool-name collisions and invalid existing configs before writing). Third-party code and MCP servers run with the worker's OS privileges. Pin exact versions, keep install paths out of request handlers, and isolate untrusted extensions.
9. **Await `createApp` and use the positional `generate`.** `createApp` is async and returns one `DshApp`; call `await createApp(...)`. Structured output is `app.generate(session, input, { output, ... })` (the 0.12 object form is gone). `generate`, `stream`, `streamText`, `approvalStatus` and `resume` on single-operation apps raise `NOT_CONFIGURED`.
10. **Use `DshError` for failures.** `DshError` (root; `AppError` is an alias) carries a stable `code`, actionable `hint`, `docUrl`, `retryable` flag and HTTP `status` (plus optional `requestId`); branch on `code`/`retryable`. Never forward raw provider, database or validation messages, prompts or PII. See [Errors](errors.md) and `src/contracts/errors.ts`.
11. **Test offline.** Use `scripted` for fixed steps, `cassetteModel` to record/replay model steps (record once from `'deepseek'`, an OpenAI-compatible model or a host model/step, then replay keyless; host-mode agents only, no DSH plugins), `expectToolCall(name)` to assert receipts, and `dsh-app test` to run `**/*.agent.test.{mjs,js,ts}`. See [Testing](testing.md).
12. **Studio commands require Studio.** `dsh-app console`, `verify --enterprise`, `verify --production`, `diagnose knowledge|knowledge-access` and `init enterprise` dynamically load `@yuhangwu97/dsh-app-studio`; when it is missing they fail with `NOT_CONFIGURED`: `<command> requires @yuhangwu97/dsh-app-studio. Install the Studio package: npm install @yuhangwu97/dsh-app-studio`. Install the matching version (`npm install --save-exact https://github.com/yuhangwu97/dsh-app-sdk/releases/download/v0.12.0/yuhangwu97-dsh-app-studio-0.12.0.tgz` for 0.12.0) alongside the core SDK. Core npm ships no `docs/`, `apps/` or most examples; documentation links point to GitHub. See [Studio package](studio-package.md).

## Canonical snippets

### `createAgent` (0.12.0)

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  instructions: 'Answer from order data only.',
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: 'deepseek', // or 'deepseek-<name>'; needs DEEPSEEK_API_KEY on the server
})

const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
console.log(result.text, result.receipts)

for await (const event of agent.stream('Has order A41 shipped?', { who: { tenant: 'shop', user: 'lin' } })) {
  if (event.type === 'run.error') break
}

const typed = await agent.generate('Summarize order A41', {
  output: z.object({ shipped: z.boolean() }),
  who: { tenant: 'shop', user: 'lin' },
})
console.log(typed.data.shipped)
```

- `run(input, who?, signal?)`: `who` defaults to `{ tenant: 'local', user: 'local' }`; pass a verified `Principal` in real services.
- `stream(input, { who?, signal? })` yields `run.start`, runtime events (for example `text.delta`), `usage`, `run.finish`, or `run.error` with a code.
- `generate(input, { output, who?, signal? })` returns `{ ...result, data }`; invalid model output raises `INVALID_OUTPUT` and is not retried.

### `createAgent` (0.11.0 and earlier)

```js
import { createAgent, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { scripted } from '@yuhangwu97/dsh-app-sdk/testing'

const lookup = tool({
  name: 'lookup_order',
  description: 'Get the shipping status of an authorized order.',
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ status: z.string() }),
  authorize: (who, { id }) => who.tenant === 'shop' && who.user === 'lin' && id === 'A41',
  execute: async () => ({ status: 'shipped' }),
})

const agent = createAgent({
  tools: [lookup],
  requiredTools: ['lookup_order'],
  model: { script: scripted({ tool: 'lookup_order', args: { id: 'A41' } }, 'Order A41 shipped.') },
})
const result = await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
```

In `0.11.0` and earlier, use `{ apiKey: process.env.DEEPSEEK_API_KEY }` (plus optional `name`) for a live DeepSeek model. `scripted()` keeps tests offline.

### Extensions config (0.12.0)

```sh
dsh-app add skill ./skills/refunds --config dsh.extensions.json
dsh-app add mcp https://mcp.example.internal/mcp --id orders --tools lookup_order
```

```js
import { createAgent, loadExtensions } from '@yuhangwu97/dsh-app-sdk'

const agent = createAgent({
  extensions: './dsh.extensions.json', // skills, plugins, manifests and mcp entries
  instructions: 'Answer from order data only.',
  model: 'deepseek',
})
const extensions = await loadExtensions('./dsh.extensions.json')
```

`dsh.extensions.json` allows `version: 1`, `skills`, `plugins`, `manifests` and `mcp`; relative paths resolve against the config directory (including an MCP server's `cwd`) and unknown keys fail closed. Programmatic `tools` cannot be expressed in JSON: pass them through `ExtensionOptions` in code. MCP tools default to tenant `local`; production hosts should grant custom policy through programmatic `mcpTool`. `createApp` composed configs accept `extensions` too (merged tools/skills/plugins with duplicate/required/approval validation). A failed `createAgent({ extensions })` load or merge is retried on the next call rather than cached; a successful state is cached for the agent lifetime. A relative MCP `cwd` resolves against the config file directory (programmatic entries keep their `cwd`); MCP connections and tool calls honor `AbortSignal` (aborted operations fail with `ABORTED`); the MCP SDK loads lazily only when an MCP extension is used.

### Approval-gated write

```js
import { createApp, tool, z } from '@yuhangwu97/dsh-app-sdk'
import { memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/orchestration'

// Host functions: check resource access, submit idempotently, and read the
// authoritative receipt without performing a write.
const refund = tool({
  name: 'refund',
  description: 'Request a refund for a specific order revision.',
  input: z.object({ id: z.string(), revision: z.int().positive() }),
  output: z.object({ reference: z.string() }),
  authorize: (who, args) => canAccessOrder(who, args),
  approval: {
    // Optional; default true. false executes directly with deterministic keys.
    required: ({ revision }) => revision > 1,
    // Exactly one of `summary` (canonical) or `message` (alias).
    summary: ({ id, revision }) => `Refund order ${id} at revision ${revision}`,
    reviewer: (who, args, review) => canReview(who, args, review.owner),
  },
  execute: submitRefund,
  readReceipt: readRefundReceipt, // or approval.reconcile / top-level reconcile (exactly one)
})

const app = await createApp({ tenant: 'shop', authenticate, model, tools: [refund], approvals: { name: 'returns', version: '1', store: memoryCheckpointStore() } })
```

The requester and reviewer must be different users. After an uncertain write, call `app.resume(reviewerSession, runId, { decision: 'reconcile' })` instead of resubmitting. `approval.required` defaults to `true`; a predicate that returns `false` executes the write directly (no durable record/suspension, deterministic `idempotencyKey`/`runId` derived from tenant, approvals name or tool name, tool and canonical args, output validated ≤64 KiB and counted as a completed receipt for `requiredTools`). Without an approvals scope, `required: false` still executes directly after authorization/access checks and output validation, while `required: true` fails with `NOT_CONFIGURED` (`approval`). Give exactly one receipt reader (`readReceipt`, `approval.reconcile` or top-level `reconcile`) and exactly one of `summary`/`message`. Custom planner routers with `plan` must also declare `planRoute`; a plan without `planRoute` raises `INVALID_INPUT`.

### Community plugin (0.12.0)

```sh
dsh-app add plugin dsh-calc-tool@0.1.0 --dry-run   # resolve and preview; executes nothing
dsh-app add plugin dsh-calc-tool@0.1.0 --trust     # after reviewing source and dependencies
```

`dsh-app add plugin` / `add skill` / `add mcp` are available in the `0.12.0` CLI: run `npx --no-install dsh-app add ...` (or `node dist/cli.js add ...` in a source checkout). `add skill` and `add mcp` update `dsh.extensions.json`; `add plugin` previews or installs a pinned plugin, and `add plugin --trust --config <file>` registers it in `dsh.extensions.json`. Then load the extension config with `createAgent({ extensions: './dsh.extensions.json' })`, `createApp({ extensions: './dsh.extensions.json' })` or `loadExtensions('./dsh.extensions.json')`, or load a project manifest with `loadPlugins('./plugins.json')` from `@yuhangwu97/dsh-app-sdk/runtime` (or `loadApprovedPlugins` with an allow-list) and pass `plugins` to `createAgent`. In `0.11.0`, use `dsh-app plugins install <selector> --trust`. Full guide: [community plugins](community.md), [DSH plugins](dsh.md), [Extensions](app-extensions.en.md), [Migration 0.12 → 1.0](migration-0.12-to-1.0.md).

### Errors

```js
import { DshError } from '@yuhangwu97/dsh-app-sdk'

try {
  await agent.run('Has order A41 shipped?', { tenant: 'shop', user: 'lin' })
} catch (error) {
  if (!(error instanceof DshError)) throw error
  console.error(error.code, error.retryable, error.status, error.hint)
}
```

`DshError` exposes `code`, `detail`, `hint`, `docUrl`, `retryable`, `status` and optional `requestId`; `AppError` is the same class. Codes cover the 20 SDK failures plus HTTP-only codes (`UNAUTHORIZED`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `BODY_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `TIMEOUT`). See [Errors](errors.md).

### Testing

- Use `scripted(...)` from `@yuhangwu97/dsh-app-sdk/testing` for fixed deterministic steps; examples use the same pattern.
- Use `cassetteModel(file, options)` from `/testing` to replay a recorded cassette by default; record once with `{ mode: 'record', upstream }` or `recordModel(file, upstream)` where `upstream` is `'deepseek'` / `'deepseek-<name>'` (reads `DEEPSEEK_API_KEY`), an OpenAI-compatible `{ protocol: 'openai', baseURL, name, apiKey? }` model, or a host model/step, then replay with `cassetteModel(file)` or `replayModel(file)` offline and keyless. Cassettes are host models (`protocol: 'host'`): host-mode agents only, no DSH plugins; they store only model outputs (`{ version: 1, steps: [...] }`, 1–10,000 steps, up to 1 MiB) and replay steps in order without re-checking prompts or tools, so assert receipts: `expectToolCall('tool_name')(result)` throws `MISSING_RECEIPT` when the tool did not run. Recording errors: invalid/scripted/unknown upstream → `INVALID_INPUT`; missing DeepSeek key → `NOT_CONFIGURED`; abort → `ABORTED`; provider/network failure → `MODEL_UNAVAILABLE`; malformed response → `INVALID_OUTPUT`. Run `dsh-app test [pattern] [--json]` to discover `**/*.agent.test.{mjs,js,ts}` and execute them with Node's test runner. See [Testing](testing.md).
- `dsh-app dev ./debug.mjs` watches the local entry module and hot-reloads its default-export target in place: same origin and page token, reload notices on stderr, a failed reload keeps the previous target and prints a warning, the previous target's app is closed best-effort on success, `handle.close()` is idempotent and closes the current target's app, and only the entry module reloads (static imports stay cached; query-busted modules cannot be evicted by Node, so restart the debugger for long sessions; offline mode without a module is unchanged). See [Local debugger](dev-tools.en.md).
- Run `npm run build` (core, Studio package and workbench; `npm run build:core` for core only) before `node examples/<name>.mjs` or tests that import the built package.
- In this repository: `npm run build`, `npm run check:layers`, `npm run audit:surface`, and `node --test test/<name>.test.mjs`. See [CONTRIBUTING.md](../CONTRIBUTING.md).
- Prefer offline tests; live provider tests require explicit flags and keys, may incur charges, and must use synthetic data.

## Further reading

- [README](../README.md) · [llms.txt](../llms.txt) · [Capabilities](capabilities.md) · [Agent and tool API](agent-api.md) · [Composed apps](composed-app.en.md) · [Tool approval](tool-approval.en.md) · [Knowledge API](knowledge-api.md) · [Extensions](app-extensions.en.md) · [Errors](errors.md) · [Testing](testing.md) · [Studio package](studio-package.md) · [Plugin kit](plugin-kit.md) · [Migration 0.12 → 1.0](migration-0.12-to-1.0.md) · [Examples](../examples/README.md) · [Security policy](../SECURITY.md)
